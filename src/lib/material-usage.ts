export type MaterialScope = {
  wall?: { SQM?: number | null; c_bagCount?: number | null } | null;
  ceiling?: { SQM?: number | null; c_bagCount?: number | null } | null;
};
export const validBags = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export const roundBags = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function materialBudget(scope: MaterialScope | null | undefined) {
  const wall = scope?.wall;
  const ceiling = scope?.ceiling;
  const hasWall = (wall?.SQM ?? 0) > 0 || (wall?.c_bagCount ?? 0) > 0;
  const hasCeiling = (ceiling?.SQM ?? 0) > 0 || (ceiling?.c_bagCount ?? 0) > 0;
  const quantity = (present: boolean, value: unknown) => !present ? 0 : validBags(value) ? value : null;
  const wallBags = quantity(hasWall, wall?.c_bagCount);
  const ceilingBags = quantity(hasCeiling, ceiling?.c_bagCount);
  return {
    hasCeiling, wallBags, ceilingBags,
    total: wallBags === null || ceilingBags === null ? null : roundBags(wallBags + ceilingBags),
  };
}

export function materialUsage(
  scope: MaterialScope | null | undefined,
  sheet: { actualBags?: number | null; ceilingInstall_bagsInstalled?: number | null } | null | undefined,
) {
  const budget = materialBudget(scope);
  const total = validBags(sheet?.actualBags) ? sheet.actualBags : null;
  const ceiling = sheet?.ceilingInstall_bagsInstalled;
  const inconsistent = ceiling != null && (!validBags(ceiling) || (total !== null && ceiling > total));
  const warnings = budget.hasCeiling && ceiling == null ? ["Ceiling usage missing"]
    : budget.hasCeiling && ceiling === 0 ? ["Zero ceiling bags recorded for quoted ceiling work"]
    : [];
  const estimate = budget.hasCeiling && ceiling == null;
  const ceilingBags = total === null || inconsistent ? null
    : validBags(ceiling) ? ceiling
    : estimate ? (budget.ceilingBags === null ? null : Math.min(total, budget.ceilingBags))
    : 0;
  return {
    budget, total, ceilingBags,
    wallBags: total === null || ceilingBags === null ? null : roundBags(total - ceilingBags),
    estimated: estimate, warnings,
    issue: inconsistent ? (validBags(ceiling) ? "Ceiling bags exceed total bags" : "Ceiling bag count is invalid") : null,
  };
}

export function materialVarianceLine(actual: number, budget: number) {
  const change = roundBags(actual - budget);
  return `${actual} used / ${budget} budgeted · ${change === 0 ? "on budget" : `${Math.abs(change)} ${change > 0 ? "over" : "under"}`}`;
}

export function materialGapNeedsReview(actual: number, budget: number) {
  const gap = Math.abs(roundBags(actual - budget));
  return gap >= 2 && (budget === 0 || gap >= budget * 0.2);
}
