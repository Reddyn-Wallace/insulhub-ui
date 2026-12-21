import { readFileSync } from "node:fs";
import { newDb } from "pg-mem";
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const storage = vi.hoisted(() => ({ query: null as unknown as (text: string, values: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }));
vi.mock("@/lib/job-sms-access", () => ({ jobSmsIdentity: async () => ({ me: { firstname: "Test", lastname: "Staff" } }) }));
vi.mock("@/lib/insulhub-auth", () => ({ requireInsulhubAuth: async () => null }));
vi.mock("@/lib/overlay-db", () => ({
  ensureOverlaySchema: async () => {},
  overlaySql: async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const text = parts.reduce((sql, part, index) => sql + (index ? `$${index}` : "") + part, "");
    return (await storage.query(text, values)).rows;
  },
}));
import { PUT } from "@/app/api/install-planning/route";
beforeEach(() => {
  const db = newDb();
  const schema = readFileSync("src/lib/overlay-db.ts", "utf8").match(/CREATE TABLE IF NOT EXISTS job_install_planning \([\s\S]*?\n    \)/)![0];
  db.public.none(schema.replace("id uuid PRIMARY KEY DEFAULT gen_random_uuid()", "id serial PRIMARY KEY"));
  const pool = new (db.adapters.createPg().Pool)();
  storage.query = (text, values) => pool.query(text, values);
});
async function save(input: Record<string, unknown>) {
  const response = await PUT(new NextRequest("http://localhost/api/install-planning", { method: "PUT", body: JSON.stringify({ jobId: "job", ...input }) }));
  expect(response.status).toBe(200);
  return (await response.json()).planning;
}
it("saves parking, preserves it through scheduling edits, and allows clearing", async () => {
  const initial = await save({ accessNotes: "Side gate", parkingNotes: " Driveway ", status: "pencilled" });
  expect(initial.parkingNotes).toBe("Driveway");
  expect(await save({ status: "confirmed", bookingDate: "2026-12-20", planningNote: "Booked" })).toMatchObject({ accessNotes: "Side gate", parkingNotes: "Driveway", status: "confirmed" });
  const stored = await storage.query("SELECT parking_notes FROM job_install_planning WHERE insulhub_job_id = $1", ["job"]);
  expect(stored.rows[0].parking_notes).toBe("Driveway");
  expect((await save({ parkingNotes: "" })).parkingNotes).toBe("");
});

it("confirms only the selected visit and retains its original staff stamp", async () => {
  const day = "2027-01-25";
  const first = await save({status:"confirmed", bookingDate:day, visitId:"first"});
  expect(first.bookings["visit:first"]).toMatchObject({status:"confirmed", confirmedBy:"Test Staff", date:day});
  expect(first.bookings["visit:first"].confirmedAt).toBeTruthy();
  const next = await save({status:"booked", bookingDate:day, visitId:"next"});
  expect(next.bookings["visit:first"]).toEqual(first.bookings["visit:first"]);
  expect(next.bookings["visit:next"]).toEqual({status:"booked",date:day});
  const moved = await save({status:"pencilled",bookingDate:"2027-01-26",visitId:"first"});
  expect(moved.bookings["visit:first"].confirmedAt).toBeUndefined();
});
