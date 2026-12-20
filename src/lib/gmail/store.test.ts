import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { history, links, resolve, save } from "./store";
import { sync } from "./sync";
import { parseMessage } from "./messages";
const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/overlay-db", () => ({
  overlaySql: (parts: TemplateStringsArray, ...values: unknown[]) =>
    query(
      parts.reduce((s, p, i) => s + (i ? "$" + i : "") + p, ""),
      values,
    ),
}));

describe.skipIf(!process.env.JOB_EMAIL_TEST_DATABASE_URL)("Gmail PostgreSQL storage", () => {
  it("imports a campaign reply once, corrects a match, ignores future replies, and isolates mailboxes", async () => {
    const schema = "gmail_" + randomUUID().replaceAll("-", "");
    const pool = new Pool({
      connectionString: process.env.JOB_EMAIL_TEST_DATABASE_URL,
      options: "-c search_path=" + schema,
    });
    const sender = randomUUID(),
      campaign = randomUUID(),
      mailbox = "staff@example.test",
      owner = "owner";
    const b = { sender, mailbox, owner };
    const id = "123abcde",
      customer = "customer@example.test";
    const msg = {
      id: "a1b2c3d4",
      threadId: id,
      internalDate: "1799888000000",
      labelIds: ["INBOX"],
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: customer },
          { name: "To", value: mailbox },
        ],
        body: { data: Buffer.from("Thanks").toString("base64url") },
      },
    };
    const messages = [parseMessage(msg, mailbox)!];
    try {
      await pool.query("CREATE SCHEMA " + schema);
      await pool.query(
        "CREATE TABLE campaigns(id uuid primary key,sender_id uuid,channel text,send_authorized_user_id text);CREATE TABLE campaign_recipients(id uuid primary key,campaign_id uuid,selected boolean,status text,insulhub_job_id text,provider_message_id text,destination text);",
      );
      for (const migration of ["job-email", "campaign-open-tracking", "quote-history"]) {
        const ddl = await readFile("scripts/" + migration + "-schema.sql", "utf8");
        await pool.query(ddl);
        await pool.query(ddl);
      }
      query.mockImplementation(async (q, params) => (await pool.query(q, params)).rows);
      await pool.query("INSERT INTO campaigns VALUES ($1,$2,'email','owner')", [campaign, sender]);
      await pool.query(
        "INSERT INTO campaign_recipients(id,campaign_id,status,insulhub_job_id,provider_thread_id,destination) VALUES($1,$2,'sent','job1',$3,$4)",
        [randomUUID(), campaign, id, customer],
      );
      await pool.query("INSERT INTO gmail_sync(sender_id,owner_id,mailbox,cursor_id) VALUES($1,$2,$3,'10')", [
        sender,
        owner,
        mailbox,
      ]);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          Response.json(
            url.includes("profile")
              ? { emailAddress: mailbox, historyId: "11" }
              : url.includes("history?")
                ? { historyId: "11", history: [{ id: "11", messagesAdded: [{ message: { threadId: id } }] }] }
                : { id, messages: [msg] },
          ),
        ),
      );
      const row = {
        id: sender,
        sender_value: mailbox,
        owner_user_id: owner,
        provider_access_token: "fixture",
        provider_token_expires_at: "2099-01-01",
      };
      await sync(row);
      await sync(row);
      expect(await history("job1")).toHaveLength(1);
      expect((await pool.query("SELECT cursor_id FROM gmail_sync")).rows[0].cursor_id).toBe("11");
      expect((await links({ ...b, sender: randomUUID(), mailbox: "other@example.test" }, [id])).size).toBe(0);
      await save(b, id, { job: "job2", source: "Manual", contact: customer }, messages, true);
      expect((await resolve(b, id, messages)).link?.job).toBe("job2");
      expect(await history("job1")).toHaveLength(0);
      expect(await history("job2")).toHaveLength(1);
      await save(b, id, { job: "", source: "Ignored", contact: customer }, [], true);
      await sync(row);
      expect((await resolve(b, id, messages)).link).toBeNull();
      expect(await history("job2")).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
      await pool.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
      await pool.end();
    }
  });
});
