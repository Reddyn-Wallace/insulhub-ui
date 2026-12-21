import "server-only";
import { overlaySql } from "@/lib/overlay-db";
import { parseInstallMeta } from "@/lib/install-planning";
import type { Planning } from "@/lib/booking";
import { CALENDAR_STAGES } from "@/lib/installation-splits/views";
import { reconcileKnownSplits } from "@/lib/installation-splits/reconcile";
import { readSplits } from "@/lib/installation-splits/store";
import { sourceQuery } from "./access";
import { buildSnapshot, isSaleCandidate, ReportError, scopeSignature } from "./model";
import { SourceReadError } from "./source-error";
import {
  readUnchangedAcceptanceDates,
  writeAcceptanceFacts,
  type AcceptanceFact,
} from "./accepted-date-cache";
import type { Job, Placeholder, Settings, Snapshot } from "./types";
// acceptedAt is non-null in the schema but absent from bulk job results. Read it
// through job(_id:) below, as the existing Sales & Usage report does.
export const GM_JOBS_QUERY = `query GMReportJobs($skip:Int,$limit:Int){jobs(stages:[LEAD,QUOTE,SCHEDULED,INSTALLATION,INVOICE,COMPLETED],skip:$skip,limit:$limit){total results{_id jobNumber stage archivedAt createdAt updatedAt notes quote{status c_total consentFee c_gst totalOverridden wall{SQM c_bagCount} ceiling{SQM c_bagCount} extras{name price}} installation{installDate installStatus checkSheetSignedAsComplete} installerChecksheet{complete actualBags ceilingInstall_bagsInstalled} client{contactDetails{name streetAddress suburb city}}}}}`;
export async function loadSnapshot(
  token: string,
  week: string,
  settings: Settings,
) {
  const jobs: Job[] = [];
  let total: number | null = null;
  for (let skip = 0; skip < 25000; skip += 250) {
    const data = await sourceQuery<{ jobs: { total: number; results: Job[] } }>(
      token,
      GM_JOBS_QUERY,
      { skip, limit: 250 },
    );
    if (
      !data.jobs ||
      !Number.isInteger(data.jobs.total) ||
      !Array.isArray(data.jobs.results) ||
      data.jobs.results.some((j) => !j || typeof j._id !== "string")
    )
      throw new ReportError("CRM returned incomplete job data.", 503);
    if (total === null) total = data.jobs.total;
    if (total !== data.jobs.total)
      throw new ReportError(
        "CRM jobs changed while loading. Refresh again.",
        409,
      );
    jobs.push(...data.jobs.results);
    if (jobs.length >= total) break;
    if (!data.jobs.results.length)
      throw new ReportError("CRM job load was incomplete.", 503);
  }
  if (total !== jobs.length || new Set(jobs.map((j) => j._id)).size !== total)
    throw new ReportError("CRM job load was incomplete. Please retry.", 503);
  const accepted = jobs.filter(
    (job) => !job.acceptedAt && isSaleCandidate(job),
  );
  const cachedDates = await readUnchangedAcceptanceDates(accepted);
  const pending = accepted.filter((j) => {
    const date = cachedDates.get(j._id);
    if (!date) return true;
    j.acceptedAt = date;
    return false;
  });
  const facts: AcceptanceFact[] = [];
  for (let i = 0; i < pending.length; i += 24)
    await Promise.all(
      pending.slice(i, i + 24).map(async (j) => {
        // Start time ensures an edit during this request invalidates the cache.
        const checkedAt = new Date().toISOString();
        try {
          const d = await sourceQuery<{
            job: { _id: string; acceptedAt?: string | null };
          }>(
            token,
            "query GMReportAcceptedAt($_id:ObjectId!){job(_id:$_id){_id acceptedAt}}",
            { _id: j._id },
          );
          if (d.job?._id !== j._id)
            throw new ReportError(
              "Sale acceptance date lookup was incomplete.",
              503,
            );
          j.acceptedAt = d.job.acceptedAt;
          j.acceptedAtMissing = !d.job.acceptedAt;
        } catch (error) {
          // A legacy job without a date is a known data gap, not a failed refresh.
          // All network/auth/other field errors still abort and retain the old snapshot.
          if (
            !(error instanceof SourceReadError) ||
            !error.isMissingAcceptanceDate
          )
            throw error;
          j.acceptedAt = null;
          j.acceptedAtMissing = true;
        }
        facts.push({
          jobId: j._id,
          acceptedAt: j.acceptedAt || null,
          checkedAt,
        });
      }),
    );
  await writeAcceptanceFacts(facts);
  const installJobs = jobs.filter(
    (job) => !job.archivedAt && CALENDAR_STAGES.includes(job.stage || ""),
  );
  const [splits, ph, planning] = await Promise.all([
    readSplits(jobs.map((j) => j._id)).then(splits => reconcileKnownSplits(splits, installJobs)),
    overlaySql`SELECT id,starts_at,ends_at,title,note FROM calendar_placeholders WHERE resolved_at IS NULL`,
    overlaySql`SELECT insulhub_job_id, status, bookings FROM job_install_planning WHERE insulhub_job_id = ANY(${installJobs.map((job) => job._id)}::text[])`,
  ]);
  const bookingByJob = new Map<string, Planning>();
  for (const row of planning) {
    if (
      typeof row.insulhub_job_id === "string" &&
      (row.status === "booked" || row.status === "confirmed" || row.status === "pencilled")
    )
      bookingByJob.set(row.insulhub_job_id, {status:row.status, bookings:row.bookings as Planning["bookings"]});
  }
  for (const job of installJobs)
    job.planning = bookingByJob.get(job._id) ?? parseInstallMeta(job.notes);
  const placeholders: Placeholder[] = ph.map((p) => ({
    id: String(p.id),
    startsAt: new Date(String(p.starts_at)).toISOString(),
    endsAt: p.ends_at ? new Date(String(p.ends_at)).toISOString() : null,
    title: String(p.title),
    note: p.note ? String(p.note) : null,
  }));
  return buildSnapshot(week, jobs, splits, placeholders, settings);
}

export async function verifySnapshotScopes(token: string, snapshot: Snapshot) {
  const jobs = [...new Map(
    [snapshot.current, ...snapshot.upcoming].flatMap((week) => week.rows)
      .map((row) => [row.jobId, row] as const),
  ).values()];
  if (jobs.some((job) => !job.scopeSignature))
    throw new ReportError("Refresh this draft to pick up the latest material usage before finalising.", 409);
  for (let i = 0; i < jobs.length; i += 12) {
    const batch = jobs.slice(i, i + 12);
    const args = batch.map((_, index) => `$id${index}:ObjectId!`).join(",");
    const selections = batch.map((_, index) =>
      `j${index}:job(_id:$id${index}){_id archivedAt quote{c_total wall{SQM c_bagCount} ceiling{SQM c_bagCount}}}`).join(" ");
    const vars = Object.fromEntries(batch.map((row, index) => [`id${index}`, row.jobId]));
    const result = await sourceQuery<Record<string, Job | null>>(token, `query GMVerifyScope(${args}){${selections}}`, vars);
    if (batch.some((row, index) => {
      const live = result[`j${index}`];
      return !live || live._id !== row.jobId || live.archivedAt || scopeSignature(live.quote) !== row.scopeSignature;
    }))
      throw new ReportError("A job’s saved scope changed. Refresh data before finalising the report.", 409);
  }
}

export async function loadCorrectionMaterials(token: string, snapshot: Snapshot): Promise<Job[]> {
  const ids = [...new Set(snapshot.current.rows.filter((row) => row.completed).map((row) => row.jobId))];
  if (ids.length > 100 || ids.some((id) => !/^[a-f0-9]{24}$/i.test(id)))
    throw new ReportError("This report needs a manual material review.", 409);
  const jobs: Job[] = [];
  for (let i = 0; i < ids.length; i += 12) {
    const batch = ids.slice(i, i + 12);
    const variables = Object.fromEntries(batch.map((id, ix) => [`id${ix}`, id]));
    const params = batch.map((_, ix) => `$id${ix}:ObjectId!`).join(",");
    const query = batch.map((_, ix) => `j${ix}:job(_id:$id${ix}){_id archivedAt quote{wall{SQM c_bagCount} ceiling{SQM c_bagCount}} installerChecksheet{actualBags ceilingInstall_bagsInstalled}}`).join(" ");
    const data = await sourceQuery<Record<string, Job | null>>(token, `query GMCorrectionMaterials(${params}){${query}}`, variables);
    for (const job of Object.values(data)) if (job) jobs.push(job);
  }
  return jobs;
}
