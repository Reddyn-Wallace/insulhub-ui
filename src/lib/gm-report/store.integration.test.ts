import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
const state = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock("@/lib/overlay-db", () => ({
  overlaySql: async (s: TemplateStringsArray, ...v: unknown[]) => {
    let q = s[0];
    v.forEach((_, i) => (q += `$${i + 1}${s[i + 1]}`));
    return (await state.pool!.query(q, v)).rows;
  },
}));
import {
  createReport,
  getReport,
  saveCommentary,
  startRefresh,
  publishRefresh,
  cancelRefresh,
  finaliseReport,
  readSettings,
  saveSettings,
  saveMaterialCorrection,
} from "./store";
import { buildSnapshot } from "./model";
import {
  readUnchangedAcceptanceDates,
  writeAcceptanceFacts,
} from "./accepted-date-cache";
const url =
  process.env.GM_REPORT_TEST_DATABASE_URL ||
  process.env.INSTALLATION_SPLITS_TEST_DATABASE_URL;
const settings = {
  wallBagCost: 100,
  ceilingBagCost: 200,
  weeklyWages: 10000,
  weeklyOpex: 5000,
  profitBudget: 0,
  salesSqmBudget: 400,
  councilAliases: [],
};
describe.skipIf(!url)("GM snapshot PostgreSQL lifecycle", () => {
  beforeAll(async () => {
    if (
      !url ||
      new URL(url).hostname !== "127.0.0.1" ||
      new URL(url).port !== "55687" ||
      new URL(url).pathname !== "/crm_tests"
    )
      throw Error("Disposable local database only");
    const setup = new Pool({ connectionString: url });
    await setup.query("CREATE SCHEMA IF NOT EXISTS gm_report_test");
    await setup.end();
    state.pool = new Pool({
      connectionString: url,
      options: "-c search_path=gm_report_test",
    });
    const sql = readFileSync("scripts/gm-report-schema.sql", "utf8");
    await state.pool.query(sql);
    await state.pool.query(sql);
    await state.pool.query("TRUNCATE gm_report_accepted_dates");
    await state.pool.query(
      "TRUNCATE gm_report_material_corrections,gm_report_events,gm_reports,gm_report_settings",
    );
  });
  afterAll(async () => {
    await state.pool?.end();
  });
  it("stores acceptance facts in a batch, reuses unchanged dates and protects newer lookups", async () => {
    await writeAcceptanceFacts([
      {
        jobId: "cached",
        acceptedAt: "2026-11-10T00:00:00Z",
        checkedAt: "2026-11-11T00:00:00Z",
      },
      { jobId: "missing", acceptedAt: null, checkedAt: "2026-11-11T00:00:00Z" },
    ]);
    const jobs = [
      { _id: "cached", updatedAt: "2026-11-09T00:00:00Z" },
      { _id: "missing", updatedAt: "2026-11-09T00:00:00Z" },
    ];
    expect(await readUnchangedAcceptanceDates(jobs)).toEqual(
      new Map([["cached", "2026-11-10T00:00:00.000Z"]]),
    );
    expect(
      await readUnchangedAcceptanceDates([
        { _id: "cached", updatedAt: "2026-11-12T00:00:00Z" },
      ]),
    ).toEqual(new Map());
    await writeAcceptanceFacts([
      {
        jobId: "cached",
        acceptedAt: "2026-11-03T00:00:00Z",
        checkedAt: "2026-11-04T00:00:00Z",
      },
    ]);
    expect((await readUnchangedAcceptanceDates(jobs)).get("cached")).toBe(
      "2026-11-10T00:00:00.000Z",
    );
    await writeAcceptanceFacts([
      {
        jobId: "missing",
        acceptedAt: "2026-11-10T00:00:00Z",
        checkedAt: "2026-11-12T00:00:00Z",
      },
    ]);
    expect((await readUnchangedAcceptanceDates(jobs)).get("missing")).toBe(
      "2026-11-10T00:00:00.000Z",
    );
  });
  it("requires explicit initial settings and protects concurrent settings writes", async () => {
    expect(await readSettings()).toBeNull();
    expect((await saveSettings(settings, 0, "admin")).revision).toBe(1);
    await expect(saveSettings(settings, 0, "admin")).rejects.toMatchObject({
      status: 409,
    });
  });
  it("creates one weekly draft and preserves independently saved commentary through refresh", async () => {
    const [a, b] = await Promise.all([
      createReport("2026-11-09", "admin"),
      createReport("2026-11-09", "admin"),
    ]);
    expect(a.week).toBe(b.week);
    const lease = await startRefresh(a.week, "admin");
    const saved = await saveCommentary(
      a.week,
      { profit: "Good week", upcoming: "", pipeline: "" },
      a.revision,
      "admin",
    );
    const snapshot = buildSnapshot(a.week, [], {}, [], settings);
    const updated = await publishRefresh(a.week, lease, snapshot, "admin");
    expect(updated.commentary.profit).toBe("Good week");
    expect(updated.revision).toBe(saved.revision + 1);
  });
  it("rejects stale commentary writes rather than silently replacing another GM edit", async () => {
    const r = (await getReport("2026-11-09"))!;
    await saveCommentary(
      r.week,
      { profit: "Edited", upcoming: "", pipeline: "" },
      r.revision,
      "admin",
    );
    await expect(
      saveCommentary(r.week, r.commentary, r.revision, "other"),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("keeps last successful snapshot after refresh failure, recovers leases and prevents concurrent refresh", async () => {
    const r = (await getReport("2026-11-09"))!;
    const lease = await startRefresh(r.week, "admin");
    await expect(startRefresh(r.week, "other")).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      finaliseReport(r.week, r.revision, "admin"),
    ).rejects.toMatchObject({ status: 409 });
    await cancelRefresh(r.week, lease);
    expect((await getReport(r.week))!.snapshot).toEqual(r.snapshot);
  });
  it("rejects incomplete data and permanently locks finalised reports including late refresh/saves", async () => {
    let r = (await getReport("2026-11-09"))!;
    const lease = await startRefresh(r.week, "admin");
    const snapshot = { ...r.snapshot!, issues: ["Missing actual bag usage"] };
    r = await publishRefresh(r.week, lease, snapshot, "admin");
    await expect(
      finaliseReport(r.week, r.revision, "admin"),
    ).rejects.toMatchObject({ status: 400 });
    const next = await startRefresh(r.week, "admin");
    r = await publishRefresh(
      r.week,
      next,
      buildSnapshot(r.week, [], {}, [], settings),
      "admin",
    );
    r = await finaliseReport(r.week, r.revision, "admin");
    expect(r.status).toBe("finalised");
    expect((await finaliseReport(r.week, r.revision, "admin")).status).toBe(
      "finalised",
    );
    await expect(
      saveCommentary(r.week, r.commentary, r.revision, "admin"),
    ).rejects.toMatchObject({ status: 409 });
    await expect(startRefresh(r.week, "admin")).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      publishRefresh(r.week, next, r.snapshot!, "admin"),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("appends an idempotent material correction without updating a finalised report", async () => {
    const week = "2026-11-16";
    const draft = await createReport(week, "admin");
    await saveCommentary(week, { profit: "Preserved", upcoming: "Unchanged", pipeline: "Unchanged" }, draft.revision, "admin");
    const lease = await startRefresh(week, "admin");
    const refreshed = await publishRefresh(week, lease, buildSnapshot(week, [], {}, [], settings), "admin");
    const prior = await finaliseReport(week, refreshed.revision, "admin");
    const originalWeek = prior.snapshot!.current;
    const corrected = { ...originalWeek, pnl: { ...originalWeek.pnl, profit: 123 } };
    const result = await saveMaterialCorrection(week, prior.revision, "a".repeat(64), corrected, "admin");
    expect(result?.snapshot).toEqual(prior.snapshot);
    expect(result?.commentary).toEqual(prior.commentary);
    expect(result?.materialCorrection?.week).toEqual(corrected);
    expect(result?.finalisedAt).toBe(prior.finalisedAt);
    expect(result?.revision).toBe(prior.revision);
    await expect(saveMaterialCorrection(week, prior.revision, "a".repeat(64), corrected, "admin")).resolves.toEqual(result);
    await expect(saveMaterialCorrection(week, prior.revision, "b".repeat(64), corrected, "admin")).rejects.toMatchObject({ status: 409 });
    await expect(state.pool!.query("UPDATE gm_report_material_corrections SET actor_id='other'")).rejects.toThrow(/append-only/);
  });

});
