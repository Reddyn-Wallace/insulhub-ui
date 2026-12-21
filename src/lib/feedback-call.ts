import { isInstalled } from "./awaiting-completion";
import { gql } from "@/lib/graphql";
import { UPDATE_JOB_NOTES } from "@/lib/mutations";

function lastEntry(notes?: string | null) {
  return notes?.match(/^\d{1,2}\/\d{1,2}\/\d{2,4} - Feedback call: Spoke to customer - .+$/gm)?.at(-1);
}

export function lastCall(notes?: string | null) {
  const match = lastEntry(notes);
  if (!match) return null;
  const [date, , ...details] = match.split(" - ");
  const [caller, ...feedback] = details.join(" - ").split(" · ");
  return { date, caller, feedback: feedback.join(" · ") };
}

export async function recordCall(id: string, previous: string | undefined, feedback: string) {
  const text = feedback.trim().replace(/\s+/g, " ");
  if (!text) throw Error("Add a note before saving feedback.");
  const me = JSON.parse(localStorage.getItem("me") || "{}");
  const caller = [me.firstname, me.lastname].filter(Boolean).join(" ").trim() || me.email;
  if (!caller) throw Error("Sign in again so we can record who called.");
  const date = new Date().toLocaleDateString("en-NZ", { timeZone: "Pacific/Auckland", day: "2-digit", month: "2-digit", year: "2-digit" });
  const entry = `${date} - Feedback call: Spoke to customer - ${caller} · ${text}`;

  // The CRM replaces the entire notes field. Re-read before appending to a long-open job.
  const { job } = await gql<{job: {installation?: {installStatus?: string} | null; notes?: string}}>(
    "query FeedbackCallJob($_id: ObjectId!) { job(_id: $_id) { installation { installStatus } notes } }", { _id: id }
  );
  if (!job || !isInstalled(job)) throw Error("Mark the job as installed before logging a feedback call.");
  if (lastEntry(job.notes) !== lastEntry(previous)) {
    if (job.notes && lastEntry(job.notes) === entry) return job.notes;
    throw Error("Another call was logged. Refresh to review it before saving.");
  }
  const notes = [job.notes?.trimEnd(), entry].filter(Boolean).join("\n");
  const { updateJob } = await gql<{updateJob: {notes: string}}>(UPDATE_JOB_NOTES, { input: { _id: id, notes } });
  if (!updateJob?.notes?.includes(entry)) throw Error("Couldn’t confirm the call was saved. Check the job notes.");
  return updateJob.notes;
}
