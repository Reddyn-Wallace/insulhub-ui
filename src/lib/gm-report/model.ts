import { bookingFor } from "../booking";
import { materialGapNeedsReview, materialUsage, roundBags, validBags } from "../material-usage";
import { calendarRows } from "../installation-splits/model";
import { CALENDAR_STAGES } from "../installation-splits/views";
import { reconcileUsage } from "../installation-splits/projection";
import { toNzDateKey } from "../reports/sales-installs-types";
import type {
  Settings,
  Snapshot,
  Job,
  Placeholder,
  Splits,
  Row,
  Pnl,
  Week,
} from "./types";
export class ReportError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export const money = (n: number) =>
  Math.round((n + Number.EPSILON) * 100) / 100;
export const addDays = (day: string, count: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
};
export function weekKey(date: string): string {
  const key = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : toNzDateKey(date);
  if (
    !key ||
    !Number.isFinite(Date.parse(key)) ||
    new Date(key).toISOString().slice(0, 10) !== key
  )
    throw new ReportError("Choose a valid week.");
  const d = new Date(`${key}T12:00:00Z`);
  return addDays(key, -((d.getUTCDay() + 6) % 7));
}
export function isSaleCandidate(job: Job) {
  return !job.archivedAt && CALENDAR_STAGES.includes(job.stage || "");
}

function missingSaleDateCouldAffectWeek(job: Job, week: string, end: string) {
  if (!job.acceptedAtMissing || !isSaleCandidate(job)) return false;
  const created = toNzDateKey(job.createdAt);
  if (created && created >= end) return false;
  // An existing installation date is only an upper bound when the job is complete.
  const installed = toNzDateKey(job.installation?.installDate);
  return job.stage !== "COMPLETED" || !installed || installed >= week;
}

const numeric = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0;
export function parseSettings(input: unknown): Settings {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ReportError("Check the report settings.");
  const x = input as Settings;
  const keys = [
    "wallBagCost",
    "ceilingBagCost",
    "weeklyWages",
    "weeklyOpex",
    "profitBudget",
    "salesSqmBudget",
    "councilAliases",
  ];
  if (
    Object.keys(x).some((k) => !keys.includes(k)) ||
    keys.slice(0, 6).some((k) => {
      const v = x[k as keyof Settings];
      return (
        typeof v !== "number" ||
        !Number.isFinite(v) ||
        Math.abs(v) > 1e10 ||
        (k !== "profitBudget" && v < 0) ||
        (k !== "salesSqmBudget" && !Number.isInteger(v))
      );
    }) ||
    !Array.isArray(x.councilAliases) ||
    x.councilAliases.length > 50 ||
    x.councilAliases.some(
      (a) => typeof a !== "string" || !a.trim() || a.length > 150,
    )
  )
    throw new ReportError(
      "Enter valid costs and targets. Money must be in whole cents.",
    );
  return { ...x, councilAliases: x.councilAliases.map((a) => a.trim()) };
}
const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
function fees(job: Job, settings: Settings) {
  const lines: { name: string; cents: number }[] = [],
    issues: string[] = [];
  for (const extra of job.quote?.extras || []) {
    const name = extra.name || "",
      key = normalise(name);
    const match =
      settings.councilAliases.some((a) => normalise(a) === key) ||
      /\bcouncil\b.*\b(fee|fees|application|exemption)\b/.test(key) ||
      /\b(fee|fees|application|exemption)\b.*\bcouncil\b/.test(key);
    if (match) {
      if (numeric(extra.price))
        lines.push({ name, cents: Math.round(extra.price * 100) });
      else issues.push("Council fee amount is missing.");
    } else if (/\bcouncil\b/.test(key) && extra.price !== 0)
      issues.push(`Review council extra: ${name}`);
  }
  return { lines, issues };
}
// Integer cents, including the last-visit rounding residue, must reconcile to a whole job.
function shares(total: number, percents: number[]) {
  let assigned = 0;
  return percents.map((p, i) => {
    const n =
      i === percents.length - 1
        ? total - assigned
        : Math.floor((total * p) / 100);
    assigned += n;
    return n;
  });
}
function quoteRevenue(quote: Job["quote"]) {
  const gross = quote?.c_total;
  if (!numeric(gross))
    return { gross: 0, net: 0, issue: "Quote revenue is missing." };
  const consent = quote?.consentFee ?? 0;
  // The CRM adds a separate consent fee after calculating GST on the contract price.
  if (!numeric(consent) || consent > gross)
    return {
      gross: Math.round(gross * 100),
      net: 0,
      issue: "Check the consent fee against the CRM quote total.",
    };
  const net = Math.round(((gross - consent) / 1.15 + consent) * 100);
  const grossCents = Math.round(gross * 100);
  if (
    consent > 0 &&
    quote?.totalOverridden === true &&
    (!numeric(quote.c_gst) ||
      Math.abs(Math.round(quote.c_gst * 100) - (grossCents - net)) > 1)
  ) {
    return {
      gross: grossCents,
      net: 0,
      issue: "Check GST on the overridden quote with a separate consent fee.",
    };
  }
  return { gross: grossCents, net };
}

function calculatePnl(rows: Row[], settings: Settings): Pnl {
  const sum = (f: (row: Row) => number) =>
    Math.round(rows.reduce((total, row) => total + f(row), 0));
  const revenue = sum((row) => row.revenue);
  const wallCogs = sum((row) => (row.wallBags ?? 0) * settings.wallBagCost);
  const ceilingCogs = sum(
    (row) => (row.ceilingBags ?? 0) * settings.ceilingBagCost,
  );
  const council = sum((row) => row.council);
  const profit =
    revenue -
    wallCogs -
    ceilingCogs -
    council -
    settings.weeklyWages -
    settings.weeklyOpex;
  return {
    revenue,
    wallCogs,
    ceilingCogs,
    council,
    wages: settings.weeklyWages,
    opex: settings.weeklyOpex,
    profit,
    budget: settings.profitBudget,
    variance: profit - settings.profitBudget,
  };
}

function siteAddress(job: Job) {
  const contact = job.client?.contactDetails;
  return [contact?.streetAddress, contact?.suburb, contact?.city]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ");
}

export function scopeSignature(quote: Job["quote"]): string {
  return JSON.stringify([
    quote?.wall?.SQM ?? null, quote?.wall?.c_bagCount ?? null,
    quote?.ceiling?.SQM ?? null, quote?.ceiling?.c_bagCount ?? null,
    quote?.c_total ?? null,
  ]);
}

function project(
  job: Job,
  splits: Splits,
  settings: Settings,
  today: string,
): Row[] {
  const split = splits[job._id],
    wall = job.quote?.wall?.SQM,
    ceiling = job.quote?.ceiling?.SQM;
  const w = numeric(wall) ? wall : 0,
    c = numeric(ceiling) ? ceiling : 0;
  const complete =
    job.stage === "COMPLETED" ||
    job.installerChecksheet?.complete === true ||
    job.installation?.checkSheetSignedAsComplete === true ||
    ["INSTALLED_AS_QUOTED", "INSTALLED_WITH_VARIATIONS_FROM_QUOTE"].includes(
      (job.installation?.installStatus || "").trim().toUpperCase(),
    );
  const visits = split
    ? split.visits
    : [
        {
          id: "whole",
          date: toNzDateKey(job.installation?.installDate) || null,
          percent: 100,
          state: complete ? ("completed" as const) : ("planned" as const),
        },
      ];
  const rawTotal = job.quote?.c_total;
  const amounts = quoteRevenue(job.quote);
  const weights = visits.map((visit) => visit.percent);
  const revenues = shares(amounts.net, weights);
  const grossRevenues = shares(amounts.gross, weights);
  const calendarRevenues = split
    ? calendarRows(split).map((visit) => Math.round(visit.value * 100))
    : grossRevenues;
  const council = fees(job, settings),
    councilTotals = shares(
      council.lines.reduce((s, l) => s + l.cents, 0),
      visits.map((v) => v.percent),
    );
  const materials = materialUsage(job.quote, job.installerChecksheet);
  const { budget } = materials;
  const currentSplit = split
    ? {
        ...split,
        area: w + c,
        wallArea: w,
        ceilingArea: c,
        value: rawTotal ?? 0,
        budgetBags: budget.total,
      }
    : null;
  const usage = currentSplit ? reconcileUsage(job, currentSplit) : null;
  const budgetShares = (bags: number | null) =>
    currentSplit && bags !== null
      ? calendarRows({ ...currentSplit, area: bags }).map((row) => row.area)
      : visits.map(() => bags);
  const wallBudgets = budgetShares(budget.wallBags);
  const ceilingBudgets = budgetShares(budget.ceilingBags);
  // Apportion the whole-job product breakdown by recorded or allocated total usage,
  // not by the quoted visit proportions. Carry rounding across visits.
  const finalVisitTotals = visits.map((v) => usage?.rows.find((r) => r.id === v.id)?.bags ?? null);
  const canAllocateCeiling = Boolean(usage?.final && !usage.warning && materials.ceilingBags !== null &&
    materials.total !== null && finalVisitTotals.every(validBags));
  let runningVisitBags = 0;
  let runningCeilingBags = 0;
  const finalVisitCeiling = finalVisitTotals.map((total) => {
    if (!canAllocateCeiling || !validBags(total)) return null;
    runningVisitBags += total;
    const cumulative = materials.total! === 0 ? 0
      : roundBags(materials.ceilingBags! * runningVisitBags / materials.total!);
    const part = roundBags(cumulative - runningCeilingBags);
    runningCeilingBags = cumulative;
    return part;
  });
  return visits.map((visit, index) => {
    const issues = [...council.issues];
    const recordedComplete = visit.state === "completed";
    const assumedCompleted =
      !recordedComplete &&
      !!split &&
      visit.percent < 100 &&
      !!visit.date &&
      visit.date < today;
    const share = visit.percent / 100;
    if (amounts.issue) issues.push(amounts.issue);
    if (w + c === 0)
      issues.push("Quoted area is missing or zero. Check the CRM quote.");
    if ((budget.wallBags ?? 0) > 0 && w <= 0)
      issues.push("Wall area is missing or zero despite wall bag usage.");
    if ((budget.ceilingBags ?? 0) > 0 && c <= 0)
      issues.push("Ceiling area is missing or zero despite ceiling bag usage.");
    const budgetWallBags = wallBudgets[index];
    const budgetCeilingBags = ceilingBudgets[index];
    const budgetTotalBags = budgetWallBags === null || budgetCeilingBags === null
      ? null : roundBags(budgetWallBags + budgetCeilingBags);
    let wallBags = budgetWallBags;
    let ceilingBags = budgetCeilingBags;
    let actualTotalBags: number | null = null;
    const usageWarnings: string[] = [];
    let basis = "Estimated";
    let estimated = w + c > 0;
    if (recordedComplete) {
      usageWarnings.push(...materials.warnings);
      if (materials.issue) issues.push(materials.issue);
      if (usage) {
        const row = usage.rows.find((r) => r.id === visit.id);
        const recorded = split?.visits.find((v) => v.id === visit.id)?.actualBags;
        if (validBags(recorded)) {
          actualTotalBags = recorded;
          basis = "Actual recorded";
        } else if (row?.basis === "actual-total-allocation" && validBags(row.bags)) {
          actualTotalBags = row.bags;
          basis = "Allocated from actual total";
        }
        if (usage.warning) issues.push(usage.warning);
        if (actualTotalBags !== null) {
          const allocated = finalVisitCeiling[index];
          const hasCeiling = budget.hasCeiling || (materials.ceilingBags ?? 0) > 0;
          ceilingBags = materials.issue ? null : allocated !== null ? allocated
            : !hasCeiling ? 0
            : budgetCeilingBags === null ? null : Math.min(actualTotalBags, budgetCeilingBags);
          wallBags = ceilingBags === null ? null : roundBags(actualTotalBags - ceilingBags);
          estimated = basis !== "Actual recorded" || hasCeiling;
          if (hasCeiling) basis += "; ceiling split estimated";
        }
      } else {
        actualTotalBags = materials.total;
        wallBags = materials.wallBags;
        ceilingBags = materials.ceilingBags;
        if (actualTotalBags === null) issues.push("Actual bag usage is missing.");
        else basis = materials.estimated ? "Actual recorded; ceiling split estimated" : "Actual recorded";
        estimated = materials.estimated;
      }
      if (actualTotalBags !== null && budgetTotalBags !== null && materialGapNeedsReview(actualTotalBags, budgetTotalBags))
        usageWarnings.push("Check material variance against the saved scope");
    }
    if (budgetTotalBags === null) issues.push("Bag estimate is missing from the saved scope.");
    if (wallBags === null || ceilingBags === null) issues.push("Material cost split is unavailable.");
    return {
      id: `${job._id}:${visit.id}`,
      jobId: job._id,
      number: String(job.jobNumber ?? ""),
      customer: job.client?.contactDetails?.name || "Unnamed customer",
      address: siteAddress(job),
      date: visit.date || "",
      percent: visit.percent,
      completed: recordedComplete || assumedCompleted,
      bookingStatus: job.planning ? bookingFor(job.planning, visit.date, split ? split.visits[index].bookingId ?? visit.id : undefined).status : job.bookingStatus,
      ...(assumedCompleted ? { assumedCompleted: true } : {}),
      wallSqm: money(w * share),
      ceilingSqm: money(c * share),
      sqm: money((w + c) * share),
      revenue: revenues[index],
      grossRevenue: grossRevenues[index],
      calendarRevenue: calendarRevenues[index],
      wallBags,
      budgetWallBags,
      budgetTotalBags,
      actualTotalBags,
      usageWarnings,
      scopeSignature: scopeSignature(job.quote),
      ceilingBags,
      council: councilTotals[index],
      councilLines: council.lines,
      basis,
      estimated,
      issues,
    };
  });
}
export function buildSnapshot(
  week: string,
  jobs: Job[],
  splits: Splits,
  placeholders: Placeholder[],
  settings: Settings,
  now = new Date().toISOString(),
): Snapshot {
  if (weekKey(week) !== week)
    throw new ReportError("Choose a Monday week start.");
  parseSettings(settings);
  const unique = [
    ...new Map(
      jobs.filter((j) => !j.archivedAt).map((j) => [j._id, j]),
    ).values(),
  ];
  const today = toNzDateKey(now);
  const rows = unique
    .filter((j) => CALENDAR_STAGES.includes(j.stage || ""))
    .flatMap((j) => project(j, splits, settings, today));
  function buildWeek(start: string, forecast: boolean): Week {
    const end = addDays(start, 7),
      selected = rows
        .filter((r) => r.date >= start && r.date < end)
        .sort(
          (a, b) =>
            a.date.localeCompare(b.date) || a.number.localeCompare(b.number),
        );
    const counted = forecast ? selected : selected.filter((r) => r.completed);
    return {
      week: start,
      rows: selected,
      placeholders: placeholders
        .filter((p) => {
          const d = toNzDateKey(p.startsAt);
          return d >= start && d < end;
        })
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
      sqm: money(counted.reduce((s, r) => s + r.sqm, 0)),
      estimated: counted.some((r) => r.estimated),
      issues: counted.flatMap((r) =>
        r.issues.map((issue) => `Job ${r.number || r.jobId}: ${issue}`),
      ),
      pnl: calculatePnl(counted, settings),
    };
  }
  const current = buildWeek(week, false),
    upcoming = [
      buildWeek(addDays(week, 7), true),
      buildWeek(addDays(week, 14), true),
    ];
  // Pipeline is what is still booked at the snapshot time, including overdue remaining visits.
  const pending = rows.filter((r) => !r.completed),
    sqm = money(pending.filter((r) => r.date).reduce((s, r) => s + r.sqm, 0));
  const weekEnd = addDays(week, 7);
  const sold = unique
    .filter((j) => {
      const d = toNzDateKey(j.acceptedAt);
      return isSaleCandidate(j) && d >= week && d < weekEnd;
    })
    .map((j) => {
      const wallSqm = j.quote?.wall?.SQM ?? 0,
        ceilingSqm = j.quote?.ceiling?.SQM ?? 0;
      const amounts = quoteRevenue(j.quote);
      return {
        id: j._id,
        number: String(j.jobNumber ?? ""),
        customer: j.client?.contactDetails?.name || "Unnamed customer",
        address: siteAddress(j),
        date: toNzDateKey(j.acceptedAt),
        wallSqm,
        ceilingSqm,
        sqm: wallSqm + ceilingSqm,
        revenue: amounts.net,
        revenueIssue: amounts.issue,
      };
    });
  const salesSqm = money(sold.reduce((s, j) => s + j.sqm, 0));
  return {
    version: 1,
    week,
    builtAt: now,
    retrospective: addDays(week, 7) < weekKey(now),
    settings: { ...settings, councilAliases: [...settings.councilAliases] },
    leads: Array.from({ length: 7 }, (_, i) => {
      const date = addDays(week, i);
      return {
        date,
        count: unique.filter((j) => toNzDateKey(j.createdAt) === date).length,
      };
    }),
    current,
    upcoming,
    pipeline: {
      sqm,
      days: money(sqm / 80),
      weeks: money(sqm / 400),
      unscheduledSqm: money(
        pending.filter((r) => !r.date).reduce((s, r) => s + r.sqm, 0),
      ),
    },
    sales: {
      jobs: sold,
      undatedJobs: unique
        .filter((j) => missingSaleDateCouldAffectWeek(j, week, weekEnd))
        .map((j) => ({
          id: j._id,
          number: String(j.jobNumber ?? ""),
          customer: j.client?.contactDetails?.name || "Unnamed customer",
          sqm: money((j.quote?.wall?.SQM ?? 0) + (j.quote?.ceiling?.SQM ?? 0)),
        })),
      sqm: salesSqm,
      budget: settings.salesSqmBudget,
      variance: money(salesSqm - settings.salesSqmBudget),
    },
    issues: [...current.issues, ...upcoming.flatMap((w) => w.issues)],
  };
}
