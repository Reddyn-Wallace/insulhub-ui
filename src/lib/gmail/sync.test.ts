import { expect, it, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { decide, parseMessage, conversationText, type Message } from "./messages";
import { changes, GmailError, profile, threadMail, validThread } from "./sync";
import { jobCard } from "./jobs";
import { resolve, save } from "./store";
import { POST } from "@/app/api/gmail/route";
import { GET } from "@/app/api/cron/gmail/route";
const m = vi.hoisted(() => ({ sql: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/overlay-db", () => ({ overlaySql: m.sql }));
vi.mock("@/lib/job-sms-access", () => ({ jobSmsIdentity: m.user }));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
const b = { owner: "staff", sender: "sender", mailbox: "staff@example.test" };
const customer = "owner@example.test",
  id = "abcd1234";
const raw = (sent = false, text = "Please call"): Message => ({
  id: "abcd9876",
  threadId: id,
  internalDate: "1799888000000",
  labelIds: sent ? ["SENT"] : ["INBOX"],
  payload: {
    mimeType: "text/plain",
    body: { data: Buffer.from(text).toString("base64url") },
    headers: [
      { name: "From", value: sent ? b.mailbox : "Owner <" + customer + ">" },
      { name: "To", value: sent ? customer : b.mailbox },
      { name: "Subject", value: "Question" },
    ],
  },
});
const mail = parseMessage(raw(), b.mailbox)!;
const a = { job: "job", source: "Campaign", contact: customer };
it("uses the mailbox and sent flag in both directions", () => {
  expect(mail).toMatchObject({ contact: customer, outgoing: false, body: "Please call" });
  expect(parseMessage(raw(true), b.mailbox)).toMatchObject({ contact: customer, outgoing: true });
  expect(parseMessage(raw(), "other@example.test")).toBeNull();
  expect(parseMessage({ ...raw(), labelIds: ["DRAFT"] }, b.mailbox)).toBeNull();
  expect(parseMessage({ ...raw(), labelIds: ["SPAM"] }, b.mailbox)).toBeNull();
});
it("prefers plain text, ignores files and recognises formal quote tracking", () => {
  const msg = raw();
  const uuid = "11111111-1111-4111-8111-111111111111";
  msg.payload = {
    headers: msg.payload.headers,
    parts: [
      { ...msg.payload, filename: "private.txt" },
      raw(false, "Yes please").payload,
      {
        mimeType: "text/html",
        body: {
          data: Buffer.from("<img src='/api/jobs/quote-email/open/" + uuid + "'>").toString("base64url"),
        },
      },
    ],
  };
  expect(parseMessage(msg, b.mailbox)).toMatchObject({ body: "Yes please", tokens: [uuid] });
  expect(conversationText("Thanks\nOn Sunday Andrew wrote:\n> hi")).toBe("Thanks");
});
it("rejects ambiguous links and unrelated correspondents", () => {
  expect(decide([a, a], [mail])).toEqual(a);
  expect(decide([a, { ...a, job: "other" }], [mail])).toBeNull();
  expect(decide([a], [{ ...mail, contact: "other@example.test" }])).toBeNull();
});
it("only imports messages for the selected contact", async () => {
  m.sql.mockResolvedValue([]);
  await save(b, id, a, [mail, { ...mail, contact: "coworker@example.test", body: "private" }]);
  expect(JSON.stringify(m.sql.mock.calls)).not.toContain("private");
  expect(JSON.stringify(m.sql.mock.calls)).toContain("Please call");
});
it("preserves manual correction and ignores across subsequent messages", async () => {
  for (const source of ["Manual", "Ignored"]) {
    m.sql.mockResolvedValueOnce([
      { thread_id: id, job_id: source === "Manual" ? "new" : null, contact: customer, source },
      { thread_id: id, job_id: "old", contact: customer, source: "Job email" },
    ]);
    expect((await resolve(b, id, [mail])).link?.job).toBe(source === "Manual" ? "new" : undefined);
  }
});
it("validates Gmail IDs and rejects an unexpected account", async () => {
  expect(validThread("../profile")).toBe(false);
  await expect(
    profile(vi.fn().mockResolvedValue({ emailAddress: "unknown@example.test", historyId: "1" }), b),
  ).rejects.toThrow();
  await expect(threadMail(vi.fn().mockResolvedValue({ id: "wrong" }), b, id)).rejects.toThrow();
});
it("never skips a page of changes or fetches a thread twice within a page", async () => {
  const item = { message: { threadId: id } };
  const read = vi.fn().mockResolvedValue({
    historyId: "9007199254740999",
    history: [{ id: "22", messagesAdded: [item, item] }],
    nextPageToken: "more",
  });
  expect(await changes(read, "21", new Date())).toEqual({ ids: [id], next: "22", complete: false });
});
it("recovers from an expired cursor but propagates retryable errors", async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new GmailError(404))
    .mockResolvedValueOnce({ historyId: "80" })
    .mockResolvedValueOnce({ threads: [{ id }] });
  expect(await changes(read, "30", new Date())).toMatchObject({ next: "80", ids: [id] });
  await expect(changes(vi.fn().mockRejectedValue(new GmailError(429)), "30", new Date())).rejects.toThrow();
});
it("enforces job access before history and requires the scheduler credential", async () => {
  m.user.mockRejectedValue(new Error());
  const req = new NextRequest("https://example.test/api/gmail", {
    method: "POST",
    body: JSON.stringify({ action: "history", job: "a".repeat(24) }),
  });
  expect((await POST(req)).status).toBe(401);
  expect((await GET(req)).status).toBe(401);
  expect(m.sql).not.toHaveBeenCalled();
});
it("projects CRM stages without exposing metadata", () => {
  const base = { _id: id, stage: "QUOTE", jobNumber: 1, notes: "Hi\n[INSTALL_META]secret[/INSTALL_META]" };
  expect(jobCard(base)).toMatchObject({ status: "Quoted", note: "Hi" });
  expect(jobCard({ ...base, quote: { status: "DECLINED" } }).status).toBe("Dead");
  expect(jobCard({ ...base, stage: "COMPLETED", installation: { installDate: "2026-11-20" } }).status).toBe(
    "Completed",
  );
});

it("only links a formal quote when its recipient matches", async () => {
  const item = { ...mail, subject: "Re: Quote #Q12345" };
  for (const contact of [customer, "someone@example.test"]) {
    m.sql.mockResolvedValueOnce([]).mockResolvedValueOnce([{ job_id: "formal", source: "Quote", contact }]);
    const result = await resolve(b, id, [item]);
    expect(result.link?.job).toBe(contact === customer ? "formal" : undefined);
  }
});

it.each([1, 2, 0])("automatically links only one exact active customer match (found %i)", async (count) => {
  m.user.mockResolvedValue({ me: { _id: b.owner } });
  m.sql
    .mockResolvedValueOnce([
      {
        id: b.sender,
        sender_value: b.mailbox,
        owner_user_id: b.owner,
        provider_access_token: "fixture",
        provider_token_expires_at: "2099-01-01",
      },
    ])
    .mockResolvedValue([]);
  const cards = Array.from({ length: count }, (_, i) => ({
    _id: String(i).repeat(24),
    stage: "QUOTE",
    jobNumber: i + 1,
    client: { contactDetails: { email: customer } },
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("profile")
          ? { emailAddress: b.mailbox, historyId: "22" }
          : url.includes("/threads/")
            ? { id, messages: [raw()] }
            : { data: { jobs: { total: count, results: cards } } },
      ),
    ),
  );
  const res = await POST(
    new NextRequest("https://example.test/api/gmail", {
      method: "POST",
      headers: { "x-access-token": "fixture" },
      body: JSON.stringify({ action: "open", mailbox: b.mailbox, thread: id }),
    }),
  );
  expect(res.status).toBe(200);
  const data = await res.json();
  if (count === 1) expect(data.card.id).toBe(cards[0]._id);
  else expect(data.cards).toHaveLength(count);
  expect(JSON.stringify(m.sql.mock.calls).includes("INSERT INTO gmail_links")).toBe(count === 1);
});
