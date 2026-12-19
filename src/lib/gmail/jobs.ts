import { latestJobNote } from "@/lib/job-note-preview";
type Job = {
  _id: string;
  jobNumber: number;
  stage: string;
  archivedAt?: string;
  notes?: string;
  lead?: {
    leadStatus?: string;
    quoteBookingDate?: string;
    allocatedTo?: { firstname: string; lastname: string };
  };
  quote?: { c_total?: number; status?: string; quoteNumber?: string };
  installation?: { installDate?: string };
  client?: {
    contactDetails?: {
      email?: string;
      name?: string;
      phoneMobile?: string;
      streetAddress?: string;
      city?: string;
      suburb?: string;
    };
  };
};
const fields =
  "_id jobNumber stage archivedAt notes lead{leadStatus quoteBookingDate allocatedTo{firstname lastname}} quote{c_total status quoteNumber} installation{installDate} client{contactDetails{email name phoneMobile streetAddress suburb city}}";
export function jobCard(j: Job) {
  const c = j.client?.contactDetails;
  const agent = j.lead?.allocatedTo;
  const status = j.archivedAt
    ? "Archived"
    : j.stage === "COMPLETED"
      ? "Completed"
      : j.stage === "SCHEDULED" || j.installation?.installDate
        ? "Booked"
        : j.quote?.status === "ACCEPTED"
          ? "Accepted"
          : j.lead?.leadStatus === "DEAD" || j.quote?.status === "DECLINED"
            ? "Dead"
            : j.stage === "QUOTE"
              ? "Quoted"
              : j.stage === "LEAD"
                ? "Lead"
                : j.stage;
  return {
    id: j._id,
    number: j.jobNumber,
    status,
    stage: j.stage,
    name: c?.name,
    phone: c?.phoneMobile,
    email: c?.email?.trim().toLowerCase(),
    address: [c?.streetAddress, c?.suburb, c?.city].filter(Boolean).join(", "),
    agent: agent && [agent.firstname, agent.lastname].filter(Boolean).join(" "),
    total: j.quote?.c_total,
    quote: j.quote?.quoteNumber,
    date:
      status === "Booked" ? j.installation?.installDate : status === "Lead" ? j.lead?.quoteBookingDate : null,
    note: latestJobNote(j.notes).slice(0, 600),
  };
}
export function jobs(token: string) {
  async function query<T>(query: string, variables: Record<string, string>) {
    const r = await fetch("https://api.insulhub.nz/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", "x-access-token": token },
      signal: AbortSignal.timeout(9000),
      cache: "no-store",
      redirect: "error",
      body: JSON.stringify({ query, variables }),
    });
    if (!r.ok) throw Error("CRM unavailable");
    const result = await r.json();
    if (!result.data || result.errors?.length) throw Error("CRM access denied");
    return result.data as T;
  }
  return {
    async search(value: string) {
      const { jobs } = await query<{ jobs: { total: number; results: Job[] } }>(
        "query GmailSearch($term:String){jobs(search:$term,limit:15){total results{" + fields + "}}}",
        { term: value },
      );
      return { total: jobs.total, cards: jobs.results.map(jobCard) };
    },
    async cards(ids: string[]) {
      const keys = [...new Set(ids)].filter((x) => /^[0-9a-f]{24}$/i.test(x));
      if (!keys.length) return [];
      const variables = Object.fromEntries(keys.map((id, i) => ["id" + i, id]));
      const defs = keys.map((_, i) => "$id" + i + ":ObjectId!").join(",");
      const body = keys.map((_, i) => "j" + i + ":job(_id:$id" + i + "){" + fields + "}").join(" ");
      const data = await query<Record<string, Job | null>>(
        "query GmailJobs(" + defs + "){" + body + "}",
        variables,
      );
      return Object.values(data)
        .filter((j): j is Job => !!j && keys.includes(j._id))
        .map(jobCard);
    },
  };
}
