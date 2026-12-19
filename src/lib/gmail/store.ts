import { overlaySql as sql } from "@/lib/overlay-db";
import { decide, type Anchor, type Parsed } from "./messages";

export type Box = { owner: string; mailbox: string; sender: string };
type RecordRow = Record<string, unknown>;
export function anchor(row: RecordRow): Anchor {
  return {
    job: String(row.job_id || ""),
    contact: String(row.contact || "")
      .trim()
      .toLowerCase(),
    source: String(row.source),
  };
}

// Order matters. A staff correction (including Ignore) overrides the original send.
export async function links(b: Box, ids: string[], messages: Parsed[] = []) {
  if (!ids.length) return new Map<string, Anchor[]>();
  const threads = ids.join(",");
  const gmailIds = messages
    .filter((m) => m.outgoing)
    .map((m) => m.id)
    .join(",");
  const refs = JSON.stringify(messages.flatMap((m) => m.refs));
  const rows = await sql`
    SELECT thread_id,job_id,contact,source,1 AS priority FROM gmail_links
      WHERE owner_id=${b.owner} AND mailbox=${b.mailbox} AND thread_id=ANY(string_to_array(${threads},','))
    UNION ALL
    SELECT provider_thread_id,insulhub_job_id,destination,'Job email',2 FROM job_email_messages
      WHERE sender_id=${b.sender} AND lower(sender_value)=${b.mailbox} AND actor_id=${b.owner} AND status='sent'
      AND (provider_thread_id=ANY(string_to_array(${threads},',')) OR provider_message_id=ANY(string_to_array(${gmailIds},','))
        OR rfc_message_id IN (SELECT jsonb_array_elements_text(${refs}::jsonb)))
    UNION ALL
    SELECT r.provider_thread_id,r.insulhub_job_id,r.destination,'Campaign',2 FROM campaign_recipients r JOIN campaigns c ON c.id=r.campaign_id
      WHERE c.sender_id=${b.sender} AND (c.send_authorized_user_id=${b.owner} OR c.send_authorized_user_id IS NULL) AND c.channel='email' AND r.status='sent'
      AND (r.provider_thread_id=ANY(string_to_array(${threads},',')) OR r.provider_message_id=ANY(string_to_array(${gmailIds},',')))
    ORDER BY priority`;
  const result = new Map<string, Anchor[]>();
  for (const r of rows) {
    const id = ids.length === 1 ? ids[0] : String(r.thread_id);
    const list = result.get(id) || [];
    if (list[0]?.source === "Manual" || list[0]?.source === "Ignored") continue;
    result.set(id, [...list, anchor(r)]);
  }
  return result;
}
export async function resolve(b: Box, thread: string, messages: Parsed[]) {
  const matches = (await links(b, [thread], messages)).get(thread) || [];
  if (matches[0]?.source === "Ignored") return { link: null, blocked: true, ignored: true };
  const tokens = messages.flatMap((m) => m.tokens);
  const numbers = messages.flatMap((m) =>
    Array.from(m.subject.matchAll(/\bquote\s*(?:number|no\.?)?\s*[:#-]?\s*([\w-]*\d[\w-]*)\b/gi), (v) =>
      v[1].toLowerCase(),
    ),
  );
  if (
    (tokens.length || numbers.length) &&
    matches[0]?.source !== "Manual" &&
    process.env.QUOTE_HISTORY_ENABLED !== "false"
  ) {
    const quotes = await sql`SELECT e.job_id,t.recipient AS contact,'Quote' AS source
      FROM crm_quote_email_tracking t JOIN crm_quote_history_events e ON e.id=t.send_event_id
      WHERE (t.token::text=ANY(string_to_array(${tokens.join(",")},',')) OR
        lower(t.quote_number)=ANY(string_to_array(${numbers.join(",")},','))) AND e.kind='send' `;
    matches.push(...quotes.map(anchor).filter((a) => messages.some((m) => m.contact === a.contact)));
  }
  return { link: decide(matches, messages), blocked: !!matches.length, ignored: false };
}
export async function save(b: Box, thread: string, choice: Anchor, messages: Parsed[], manual = false) {
  if (manual) {
    await sql`INSERT INTO gmail_links(mailbox,owner_id,thread_id,job_id,contact,source)
     VALUES(${b.mailbox},${b.owner},${thread},${choice.job || null},${choice.contact},${choice.job ? "Manual" : "Ignored"})
     ON CONFLICT(mailbox,owner_id,thread_id) DO UPDATE SET job_id=excluded.job_id,contact=excluded.contact,source=excluded.source,updated_at=now()`;
  } else {
    await sql`INSERT INTO gmail_links(mailbox,owner_id,thread_id,job_id,contact,source)
     VALUES(${b.mailbox},${b.owner},${thread},${choice.job},${choice.contact},${choice.source})
     ON CONFLICT DO NOTHING`;
  }
  if (!choice.job) {
    await sql`DELETE FROM gmail_messages WHERE mailbox=${b.mailbox} AND owner_id=${b.owner} AND thread_id=${thread}`;
    return;
  }
  // Only messages exchanged with the linked contact. Never import forwarded staff discussions.
  const selected = messages.filter((m) => m.contact === choice.contact);
  if (!selected.length) return;
  await sql`INSERT INTO gmail_messages(mailbox,owner_id,thread_id,message_id,rfc_id,sent_at,outgoing,subject,body)
    SELECT l.mailbox,l.owner_id,l.thread_id,m.id,m.rfc,m.sent,m.outgoing,m.subject,m.body
    FROM gmail_links l CROSS JOIN jsonb_to_recordset(${JSON.stringify(selected)}::jsonb)
    AS m(id text,rfc text,sent timestamptz,outgoing boolean,subject text,body text)
    WHERE l.mailbox=${b.mailbox} AND l.owner_id=${b.owner} AND l.thread_id=${thread}
      AND l.job_id=${choice.job} AND l.contact=${choice.contact}
    ON CONFLICT DO NOTHING`;
}
export async function history(job: string) {
  const rows = await sql`SELECT m.thread_id,m.message_id,m.rfc_id,m.sent_at,m.subject,m.body,
    CASE WHEN m.outgoing THEN m.mailbox ELSE l.contact END AS author, m.outgoing
    FROM gmail_links l JOIN gmail_messages m USING(mailbox,owner_id,thread_id)
    WHERE l.job_id=${job} ORDER BY m.sent_at DESC LIMIT 250`;
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = String(r.rfc_id || r.message_id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
