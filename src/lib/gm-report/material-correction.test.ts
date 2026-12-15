import { describe, expect, it } from "vitest";
import { correctedMaterials } from "./material-correction";
import type { Job, Snapshot } from "./types";

const snapshot = {
  settings: { wallBagCost: 1000, ceilingBagCost: 2000 },
  current: {
    pnl: { wallCogs: 12000, ceilingCogs: 6000, profit: 10000, budget: 8000, variance: 2000 },
    rows: [
      { id: "job:whole", jobId: "job", number: "1", completed: true, percent: 100,
        wallSqm: 65, ceilingSqm: 18, wallBags: 12, ceilingBags: 3, budgetWallBags: 10,
        basis: "Actual recorded; ceiling estimated", estimated: true, issues: [] },
    ],
  },
} as unknown as Snapshot;
const job: Job = {
  _id: "job", quote: { wall: { SQM: 65, c_bagCount: 10 }, ceiling: { SQM: 18, c_bagCount: 3 } },
  installerChecksheet: { actualBags: 12, ceilingInstall_bagsInstalled: 4 },
};
describe("finalised material correction", () => {
  it("reprices only bags using frozen rates and keeps the original snapshot unchanged", () => {
    const before = structuredClone(snapshot);
    const result = correctedMaterials(snapshot, [job]);
    expect(result.week.pnl).toMatchObject({ wallCogs: 8000, ceilingCogs: 8000, profit: 12000, variance: 4000 });
    expect(result.week.rows[0]).toMatchObject({ actualTotalBags: 12, budgetTotalBags: 13, wallBags: 8, ceilingBags: 4, estimated: false });
    expect(result.increase).toBe(2000);
    expect(snapshot).toEqual(before);
  });
  it("rejects changed job scope, changed bag totals, and missing ceiling instead of guessing", () => {
    expect(() => correctedMaterials(snapshot, [{ ...job, quote: { ...job.quote, wall: { SQM: 60, c_bagCount: 10 } } }])).toThrow(/changed/);
    expect(() => correctedMaterials(snapshot, [{ ...job, installerChecksheet: { actualBags: 11, ceilingInstall_bagsInstalled: 4 } }])).toThrow(/changed/);
    expect(() => correctedMaterials(snapshot, [{ ...job, installerChecksheet: { actualBags: 12 } }])).toThrow(/missing/i);
  });
  it("does not substitute a fresh source value for an old split visit", () => {
    const copy = structuredClone(snapshot);
    copy.current.rows[0].percent = 50;
    expect(() => correctedMaterials(copy, [job])).toThrow(/split/i);
  });
});
