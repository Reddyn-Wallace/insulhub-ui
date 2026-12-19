export type Part = {
  mimeType?: string;
  filename?: string;
  body?: { data?: string };
  headers?: { name: string; value: string }[];
  parts?: Part[];
};
export type Message = {
  id: string;
  threadId: string;
  internalDate: string;
  labelIds?: string[];
  payload: Part;
};
export type Thread = { id: string; messages: Message[] };
export type Anchor = { job: string; contact: string; source: string };

const validEmail = /^[\w.%+'-]+@[\w.-]+\.[a-z]{2,}$/i;
function addresses(header: string) {
  // Prefer angle addresses to avoid mistaking a display name for a participant.
  return header
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((v) => (v.match(/<([^<>]+)>\s*$/)?.[1] || v).trim().toLowerCase())
    .filter(Boolean);
}
function parts(p: Part): Part[] {
  if (p.filename || p.mimeType === "message/rfc822") return [];
  if (p.parts) return p.parts.flatMap(parts);
  return p.body?.data && ["text/plain", "text/html"].includes(p.mimeType || "") ? [p] : [];
}
function readable(html: string) {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(br\b[^>]*|\/p|\/div|\/li)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/gi, "&");
}
export function parseMessage(m: Message, mailbox: string) {
  if (m.labelIds?.some((l) => ["SPAM", "TRASH", "DRAFT"].includes(l))) return null;
  const header = (name: string) => m.payload.headers?.find((h) => h.name.toLowerCase() === name)?.value || "";
  const from = addresses(header("from")),
    to = addresses(header("to"));
  const outgoing = !!m.labelIds?.includes("SENT");
  const contact = outgoing ? to[0] : from[0];
  if (
    from.length !== 1 ||
    !validEmail.test(contact) ||
    contact === mailbox ||
    (outgoing && (from[0] !== mailbox || to.length !== 1 || header("bcc"))) ||
    (!outgoing && !to.includes(mailbox))
  )
    return null;
  const content = parts(m.payload);
  const decode = (type: string) =>
    Buffer.from(content.find((p) => p.mimeType === type)?.body?.data || "", "base64url").toString("utf8");
  const html = decode("text/html");
  const body = (decode("text/plain") || readable(html)).replace(/\u0000/g, "").trim();
  return {
    id: m.id,
    contact,
    outgoing,
    body,
    subject: header("subject").replace(/\u0000/g, ""),
    sent: new Date(Number(m.internalDate)).toISOString(),
    rfc: header("message-id").trim(),
    refs: (header("in-reply-to") + " " + header("references")).match(/<[^<>\s]+>/g) || [],
    tokens: Array.from(html.matchAll(/\/api\/jobs\/quote-email\/open\/([0-9a-f-]{36})/gi), (v) => v[1]),
  };
}
export type Parsed = NonNullable<ReturnType<typeof parseMessage>>;
export function decide(anchors: Anchor[], messages: Parsed[]) {
  const jobs = new Set(anchors.map((a) => a.job));
  if (jobs.size !== 1) return null;
  const anchor = anchors[0];
  if (!anchor.job || !messages.some((m) => m.contact === anchor.contact)) return null;
  return anchor;
}
export function conversationText(text: string) {
  const first = text.split(/\r?\n(?:On .{1,600} wrote:|>+ |-{2,}\s*Original Message\s*-{2,})/i)[0].trim();
  return first || text;
}
