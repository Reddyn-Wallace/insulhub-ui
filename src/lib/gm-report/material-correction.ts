import { materialGapNeedsReview, materialUsage } from "../material-usage";
import { ReportError } from "./model";
import type { Job, Snapshot, Week } from "./types";

// Never rebuild a historical week from today's job list. Use only the frozen
// delivered jobs, bag totals and rates, plus the separately recorded ceiling count.
export function correctedMaterials(snapshot: Snapshot, sources: Job[]): { week: Week; increase: number } {
  const byId = new Map(sources.map((job) => [job._id, job]));
  if (snapshot.current.rows.every((row) => !row.completed))
    throw new ReportError("There are no completed jobs to correct.");
  const rows = snapshot.current.rows.map((row) => {
    if (!row.completed) return row;
    if (row.percent !== 100 || row.assumedCompleted || !row.basis.startsWith("Actual recorded") || row.actualTotalBags !== undefined)
      throw new ReportError("This correction requires legacy whole-job actuals, not a split, estimate, or corrected snapshot.", 409);
    const source = byId.get(row.jobId);
    const result = materialUsage(source?.quote, source?.installerChecksheet);
    if (!source || source.archivedAt || result.total !== row.wallBags ||
        (source.quote?.wall?.SQM ?? 0) !== row.wallSqm ||
        (source.quote?.ceiling?.SQM ?? 0) !== row.ceilingSqm ||
        result.budget.wallBags !== row.budgetWallBags ||
        result.budget.ceilingBags !== row.ceilingBags)
      throw new ReportError(`Job ${row.number} has changed since finalisation. The correction was not saved.`, 409);
    if (result.estimated || result.wallBags === null || result.ceilingBags === null || result.issue)
      throw new ReportError(`Job ${row.number} has missing or inconsistent bag counts. The correction was not saved.`, 409);
    const warnings = [...result.warnings];
    if (result.total !== null && result.budget.total !== null && materialGapNeedsReview(result.total, result.budget.total))
      warnings.push("Check material variance against the saved scope");
    return {
      ...row, wallBags: result.wallBags, ceilingBags: result.ceilingBags,
      actualTotalBags: result.total, budgetTotalBags: result.budget.total,
      basis: "Actual recorded", estimated: false, usageWarnings: warnings,
    };
  });
  const included = rows.filter((r) => r.completed);
  const { wallBagCost, ceilingBagCost } = snapshot.settings;
  const wallCogs = Math.round(included.reduce((n, r) => n + r.wallBags! * wallBagCost, 0));
  const ceilingCogs = Math.round(included.reduce((n, r) => n + r.ceilingBags! * ceilingBagCost, 0));
  const oldPnl = snapshot.current.pnl;
  const increase = oldPnl.wallCogs + oldPnl.ceilingCogs - wallCogs - ceilingCogs;
  const pnl = { ...oldPnl, wallCogs, ceilingCogs, profit: oldPnl.profit + increase, variance: oldPnl.variance + increase };
  return { week: { ...snapshot.current, rows, pnl, estimated: included.some((r) => r.estimated) }, increase };
}
