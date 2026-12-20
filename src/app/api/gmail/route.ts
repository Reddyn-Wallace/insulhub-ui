import type { NextRequest } from "next/server";
import { jobSmsIdentity } from "@/lib/job-sms-access";
import { tokenFromRequest } from "@/lib/insulhub-auth";
import { overlaySql as sql } from "@/lib/overlay-db";
import { history, links, resolve, save } from "@/lib/gmail/store";
import { account, profile, threadMail, validThread, GmailError } from "@/lib/gmail/sync";
import { jobs } from "@/lib/gmail/jobs";
export const maxDuration = 45;
const reply = (v: unknown, status = 200) =>
  Response.json(v, { status, headers: { "Cache-Control": "private, no-store" } });
const invalid = () => reply({ error: "Invalid request." }, 400);
export async function POST(req: NextRequest) {
  try {
    const input = await req.json();
    const { action, thread, mailbox, job } = input;
    if (action === "history" && (typeof job !== "string" || !/^[a-f0-9]{24}$/i.test(job))) return invalid();
    const user = await jobSmsIdentity(req, action === "history" ? job : undefined).catch(() => null);
    if (!user) return reply({ error: "Sign in to InsulHub to continue." }, 401);
    const owner = user.me._id;
    if (action === "history") return reply({ messages: await history(job) });
    if (action === "status") {
      const accounts =
        await sql`SELECT g.sender_id,g.last_error FROM communication_senders s JOIN gmail_sync g ON s.id=g.sender_id
    WHERE s.owner_user_id=${owner} AND s.owner_user_id=g.owner_id AND lower(s.sender_value)=g.mailbox AND g.activated_at>=s.connected_at`;
      return reply({ accounts });
    }
    if (action === "stop") {
      await sql`DELETE FROM gmail_sync WHERE sender_id=${input.sender} AND owner_id=${owner}`;
      return reply({ ok: true });
    }
    if (typeof mailbox !== "string" || !mailbox || mailbox.length > 254) return invalid();
    const [row] = await sql`SELECT s.* FROM communication_senders s JOIN gmail_sync g ON g.sender_id=s.id
   WHERE g.owner_id=${owner} AND s.owner_user_id=g.owner_id AND g.mailbox=${mailbox} AND lower(s.sender_value)=g.mailbox
   AND g.activated_at>=s.connected_at AND s.provider='gmail' AND s.is_active AND s.connection_status='connected' LIMIT 1`;
    if (!row) return reply({ error: "Enable Gmail sync for this work account in InsulHub settings." }, 403);
    const crm = jobs(tokenFromRequest(req));
    if (action === "badges") {
      if (!Array.isArray(input.ids) || input.ids.length > 50 || !input.ids.every(validThread))
        return invalid();
      const refs = await links({ mailbox, owner, sender: String(row.id) }, input.ids);
      const pairs = [...refs].filter(([, a]) => a[0].job && a.every((r) => r.job === a[0].job));
      const cards = await crm.cards(pairs.map(([, a]) => a[0].job));
      return reply({
        badges: Object.fromEntries(
          pairs.map(([id, a]) => {
            const c = cards.find((v) => v.id === a[0].job);
            return [id, c ? { status: c.status, total: c.total, date: c.date } : null];
          }),
        ),
      });
    }
    if (action === "search") {
      if (typeof input.query !== "string" || input.query.trim().length < 2 || input.query.length > 100)
        return invalid();
      return reply(await crm.search(input.query.trim()));
    }
    if (!["open", "link", "ignore", "choose"].includes(action)) return invalid();
    const { b, read } = await account(row);
    await profile(read, b);
    let id = thread;
    if (!validThread(id) && validThread(input.message)) {
      const message = await read<{ threadId: string }>("messages/" + input.message + "?format=minimal");
      id = message.threadId;
    }
    if (!validThread(id)) return invalid();
    const mail = await threadMail(read, b, id);
    if (!mail.length) return reply({ error: "No customer messages in this conversation." }, 422);
    const contacts = [...new Set(mail.map((m) => m.contact))];
    const contact = contacts[0];
    if (action === "ignore") {
      await save(b, id, { job: "", source: "Ignored", contact }, [], true);
      return reply({ thread: id, ignored: true });
    }
    if (action === "link") {
      if (typeof job !== "string" || contacts.length !== 1) return invalid();
      const [card] = await crm.cards([job]);
      if (!card || card.id !== job) return invalid();
      await save(b, id, { job, source: "Manual", contact }, mail, true);
      return reply({ thread: id, card, source: "Manual" });
    }
    const { link, blocked, ignored } = await resolve(b, id, mail);
    if (action === "open" && ignored) return reply({ thread: id, ignored: true });
    if (action === "open" && link) {
      const [card] = await crm.cards([link.job]);
      if (!card) return reply({ error: "You do not have access to the linked job." }, 403);
      await save(b, id, link, mail);
      return reply({ thread: id, card, source: link.source });
    }
    if (contacts.length !== 1)
      return reply({ error: "This thread includes multiple customers. Check it in Gmail." }, 409);
    const { cards, total } = await crm.search(contact);
    const exact = cards.filter((c) => c.email === contact);
    if (
      action === "open" &&
      !blocked &&
      total === 1 &&
      exact.length === 1 &&
      !["Archived", "Completed"].includes(exact[0].status)
    ) {
      await save(b, id, { job: exact[0].id, contact, source: "Email address" }, mail);
      return reply({ thread: id, card: exact[0], source: "Email address" });
    }
    return reply({ thread: id, cards: exact, contact });
  } catch (e) {
    return reply(
      {
        error:
          e instanceof GmailError && [401, 403].includes(e.status)
            ? "Reconnect this Gmail account in InsulHub."
            : "Could not load this conversation. Try again.",
      },
      503,
    );
  }
}
