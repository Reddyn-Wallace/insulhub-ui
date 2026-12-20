import { overlaySql as sql } from "@/lib/overlay-db";
import { getGmailAccess } from "@/lib/communication-delivery";
import { parseMessage, type Thread } from "./messages";
import { resolve, save, type Box } from "./store";

type Row = Record<string, unknown>;
export class GmailError extends Error {
  constructor(public status: number) {
    super("Gmail unavailable");
  }
}
export function gmail(token: string) {
  return async function read<T>(path: string): Promise<T> {
    const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(9000),
    });
    if (!r.ok) throw new GmailError(r.status);
    return r.json();
  };
}
export type Reader = ReturnType<typeof gmail>;
export async function account(row: Row) {
  const b = {
    mailbox: String(row.sender_value).trim().toLowerCase(),
    owner: String(row.owner_user_id),
    sender: String(row.id),
  };
  const { token, refreshed } = await getGmailAccess({
    strictGmailConnection: true,
    provider: "gmail",
    accessToken: String(row.provider_access_token || ""),
    refreshToken: String(row.provider_refresh_token || ""),
    tokenExpiresAt: String(row.provider_token_expires_at || ""),
  });
  const read = gmail(token);
  if (refreshed) {
    await sql`UPDATE communication_senders SET provider_access_token=${token},provider_token_expires_at=${refreshed.tokenExpiresAt}
   WHERE id=${b.sender} AND owner_user_id=${b.owner} AND provider_refresh_token=${row.provider_refresh_token}`;
  }
  return { b, read };
}
export async function profile(read: Reader, b: Box) {
  const result = await read<{ emailAddress: string; historyId: string }>("profile");
  if (result.emailAddress.toLowerCase() !== b.mailbox || !/^\d+$/.test(result.historyId))
    throw new GmailError(403);
  return result.historyId;
}
export const validThread = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f0-9]{6,32}$/i.test(id);
export async function threadMail(read: Reader, b: Box, id: string, headersOnly = false) {
  if (!validThread(id)) throw Error("Invalid thread");
  const data = await read<Thread>("threads/" + id + (headersOnly ? "?format=metadata" : "?format=full"));
  if (data.id !== id) throw Error("Gmail thread mismatch");
  return data.messages
    .filter((m) => m.threadId === id)
    .map((m) => parseMessage(m, b.mailbox))
    .filter((m) => m !== null);
}

type Delta = {
  historyId: string;
  nextPageToken?: string;
  history?: { id: string; messagesAdded?: { message: { threadId: string } }[] }[];
};
export async function changes(read: Reader, cursor: string, since: Date) {
  try {
    const data = await read<Delta>(
      "history?historyTypes=messageAdded&maxResults=15&startHistoryId=" + encodeURIComponent(cursor),
    );
    const ids = data.history?.flatMap((h) => h.messagesAdded?.map((a) => a.message.threadId) || []) || [];
    // Gmail history is ordered. Only advance past history records on this page.
    const next = data.nextPageToken ? data.history?.at(-1)?.id : data.historyId;
    if (!next || (next === cursor && data.nextPageToken)) throw Error("No history progress");
    return { ids: [...new Set(ids)], next, complete: !data.nextPageToken };
  } catch (err) {
    if (!(err instanceof GmailError) || err.status !== 404) throw err;
    // A stale history cursor requires a bounded re-list. Take the new watermark before listing.
    const next = (await read<{ historyId: string }>("profile")).historyId;
    const ids: string[] = [];
    let page = "";
    do {
      const params = new URLSearchParams({
        q: "after:" + Math.floor(since.getTime() / 1000 - 60),
        maxResults: "100",
        pageToken: page,
      });
      const list = await read<{ threads?: { id: string }[]; nextPageToken?: string }>("threads?" + params);
      ids.push(...(list.threads || []).map((t) => t.id));
      page = list.nextPageToken || "";
    } while (page);
    return { ids, next, complete: true };
  }
}
export async function sync(row: Row) {
  const lease = await sql`UPDATE gmail_sync SET lease_until=now()+interval '100 seconds'
   WHERE sender_id=${row.id} AND owner_id=${row.owner_user_id} AND mailbox=lower(${row.sender_value}::text)
    AND (lease_until IS NULL OR lease_until<now()) RETURNING cursor_id,checkpoint`;
  if (!lease.length) return;
  const { cursor_id, checkpoint } = lease[0];
  const started = new Date().toISOString();
  try {
    const { read, b } = await account(row);
    await profile(read, b);
    const delta = await changes(read, String(cursor_id), new Date(String(checkpoint)));
    for (let i = 0; i < delta.ids.length; i += 4) {
      await Promise.all(
        delta.ids.slice(i, i + 4).map(async (id) => {
          try {
            const headers = await threadMail(read, b, id, true);
            if (!headers.length) return;
            const candidate = await resolve(b, id, headers);
            if (candidate.ignored) return;
            if (!candidate.link) {
              // Formal quotes may have been dispatched outside Gmail. Check the confirmed
              // recipient before fetching a message body to look for its unique tracking URL.
              if (process.env.QUOTE_HISTORY_ENABLED === "false") return;
              const recipients = JSON.stringify(headers.map((h) => h.contact));
              const known = await sql`SELECT 1 FROM crm_quote_email_tracking
               WHERE send_event_id IS NOT NULL AND recipient IN (SELECT jsonb_array_elements_text(${recipients}::jsonb)) LIMIT 1`;
              if (!known.length) return;
            }
            const messages = await threadMail(read, b, id);
            const { link } = await resolve(b, id, messages);
            if (link) await save(b, id, link, messages);
          } catch (err) {
            if (!(err instanceof GmailError && err.status === 404)) throw err;
          }
        }),
      );
    }
    await sql`UPDATE gmail_sync SET cursor_id=${delta.next},lease_until=NULL,last_error=NULL,
    checkpoint=CASE WHEN ${delta.complete} THEN ${started}::timestamptz ELSE checkpoint END
    WHERE sender_id=${row.id} AND cursor_id=${cursor_id} AND owner_id=${b.owner} AND mailbox=${b.mailbox}`;
  } catch (error) {
    await sql`UPDATE gmail_sync SET last_error='Sync interrupted. Check Google access.',lease_until=NULL
    WHERE sender_id=${row.id} AND cursor_id=${cursor_id} AND owner_id=${row.owner_user_id}`;
    throw error;
  }
}
