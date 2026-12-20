import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { ControlError } from "@/lib/dead-followups/controls";
import {
  QUOTE_HISTORY_FIELDS, quoteDiff, quoteTotal, record, revisionContent, snapshotQuote, type QuoteEvent,
  type QuoteEmailSends, type QuoteEventKind, type QuoteHistory, type QuoteSnapshot,
} from "./model";

import { quoteVersionValues, reconstructQuoteVersion, type QuoteVersion } from "./versions";

export const quoteHistoryEnabled = () => {
  const configured = process.env.QUOTE_HISTORY_ENABLED;
  return configured === undefined ? process.env.VERCEL_ENV === "production" : configured === "true";
};
const recoveryDelay = 60_000;
let pool: Pool | undefined;

export function quoteHistoryRepository() {
  if (!process.env.DATABASE_URL) throw new ControlError("Quote history storage needs setup.", 503);
  pool ??= new Pool({
    connectionString: process.env.DATABASE_URL, max: 4,
    connectionTimeoutMillis: 5000, statement_timeout: 10000,
  });
  return new QuoteHistoryRepository(pool);
}

type Actor = { id: string; name: string };
type JobRead = { recipient?: string; snapshot: QuoteSnapshot | null; actor: Actor };
type State = { revision: number; quote_fields: QuoteSnapshot | null; pending_at: Date | null; last_send_hash: string | null };
type EventRow = { id: string; kind: QuoteEventKind; revision: number; occurred_at: Date; actor_name: string | null; total: string | null; changes: QuoteEvent["changes"] };
type TrackedSendRow = EventRow & { likely_open_count: number | null; last_likely_open_at: Date | null };
export type Confirmation = {
  snapshot: QuoteSnapshot | null;
  kind: "edit" | "send" | "accepted" | "files" | "pdf" | "external";
};

export async function readQuoteHistoryJob(token: string, id: string): Promise<JobRead> {
  const response = await fetch("https://api.insulhub.nz/graphql", {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { "content-type": "application/json", "x-access-token": token },
    body: JSON.stringify({
      query: `query QuoteHistoryJob($_id:ObjectId!){me{_id firstname lastname} job(_id:$_id){_id stage sitePlanNotes client{contactDetails{email}} quote{${QUOTE_HISTORY_FIELDS}}}}`,
      variables: { _id: id },
    }),
  });
  if (response.status === 401 || response.status === 403) throw new ControlError("Sign in again.", response.status);
  if (!response.ok) throw new ControlError("Could not verify quote access.", 503);
  const result = await response.json();
  if (result.errors?.length) throw new ControlError("Could not verify quote access.", 503);
  const me = record(result.data?.me);
  const job = record(result.data?.job);
  if (typeof me._id !== "string" || !me._id) throw new ControlError("Sign in again.", 401);
  if (job._id !== id) throw new ControlError("Quote not found.", 404);
  if (!("quote" in job) || typeof job.stage !== "string") throw new ControlError("Could not verify current quote.", 503);
  return {
    snapshot: snapshotQuote(job),
    recipient: String(record(record(job.client).contactDetails).email || "").trim().toLowerCase(),
    actor: { id: me._id, name: [me.firstname, me.lastname].filter(value => typeof value === "string").join(" ").trim() || me._id },
  };
}

function revisionHash(snapshot: QuoteSnapshot | null) {
  return createHash("sha256").update(revisionContent(snapshot)).digest("hex");
}

function event(row: EventRow): QuoteEvent {
  return {
    id: row.id, kind: row.kind, revision: row.revision, at: row.occurred_at.toISOString(),
    actor: row.actor_name, total: row.total === null ? null : Number(row.total), changes: row.changes,
  };
}

function openTracking(row: TrackedSendRow) {
  return row.likely_open_count === null ? undefined : {
    count: row.likely_open_count,
    lastOpenedAt: row.last_likely_open_at?.toISOString() ?? null,
  };
}

export class QuoteHistoryRepository {
  constructor(private readonly db: Pool) {}

  private async locked<T>(id: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db.connect();
    let locked = false;
    let discard = false;
    try {
      const result = await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked", [`crm-quote-history:${id}`]);
      locked = result.rows[0].locked;
      if (!locked) throw new ControlError("Quote history is being updated. Try again shortly.", 409);
      return await work(client);
    } finally {
      if (locked) {
        try {
          await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [`crm-quote-history:${id}`]);
        } catch {
          discard = true;
        }
      }
      client.release(discard);
    }
  }

  private async state(client: PoolClient, id: string): Promise<State> {
    await client.query("INSERT INTO crm_quote_history_state(job_id) VALUES ($1) ON CONFLICT DO NOTHING", [id]);
    const { rows } = await client.query<State>("SELECT * FROM crm_quote_history_state WHERE job_id=$1", [id]);
    return rows[0];
  }

  private async append(client: PoolClient, id: string, revision: number, kind: QuoteEventKind,
    snapshot: QuoteSnapshot | null, changes: QuoteEvent["changes"], actor?: Actor) {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO crm_quote_history_events(job_id,revision,kind,actor_id,actor_name,total,changes)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [id, revision, kind, actor?.id ?? null, actor?.name ?? null, quoteTotal(snapshot), JSON.stringify(changes)],
    );
    return rows[0].id;
  }

  private async rememberVersion(client: PoolClient, id: string, revision: number, snapshot: QuoteSnapshot | null) {
    if (revision === 0) return;
    await client.query(
      `INSERT INTO crm_quote_version_snapshots(job_id, revision, event_id, quote_fields)
       SELECT $1, $2, id, $3 FROM crm_quote_history_events
       WHERE job_id=$1 AND revision=$2 ORDER BY id DESC LIMIT 1
       ON CONFLICT (job_id, revision) DO NOTHING`, [id, revision, snapshot],
    );
  }

  private async save(client: PoolClient, id: string, state: State, snapshot: QuoteSnapshot | null,
    kind: QuoteEventKind, actor?: Actor, emailToken?: string) {
    const { changes, revised } = quoteDiff(state.quote_fields, snapshot);
    const revision = state.revision + Number(revised);
    const lastSendHash = kind === "send" ? revisionHash(snapshot) : state.last_send_hash;
    if (!changes.length && !state.pending_at && kind !== "send" && kind !== "accepted") return state;

    await client.query("BEGIN");
    try {
      if (revised) await this.rememberVersion(client, id, state.revision, state.quote_fields);
      if (changes.length) {
        const editKind = kind === "send" || kind === "accepted" || kind === "edit"
          ? revised ? "edit" : kind !== "accepted" ? "status" : "accepted"
          : kind;
        await this.append(client, id, revision, editKind, snapshot, kind === "baseline" ? [] : changes, actor);
      }
      if (kind === "send" || (kind === "accepted" && (revised || !changes.length))) {
        const eventId = await this.append(client, id, revision, kind, snapshot, [], actor);
        if (kind === "send" && emailToken) {
          await client.query("UPDATE crm_quote_email_tracking SET send_event_id=$2 WHERE token=$1", [emailToken, eventId]);
        }
      }
      if (kind === "recovered" && !changes.length) {
        await this.append(client, id, revision, "unconfirmed", snapshot, []);
      }
      if (revised) await this.rememberVersion(client, id, revision, snapshot);
      await client.query(
        "UPDATE crm_quote_history_state SET revision=$2, quote_fields=$3, pending_at=NULL, last_send_hash=$4 WHERE job_id=$1",
        [id, revision, snapshot, lastSendHash],
      );
      await client.query("COMMIT");
      return { revision, quote_fields: snapshot, pending_at: null, last_send_hash: lastSendHash };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }

  private async observe(client: PoolClient, id: string, state: State, current: QuoteSnapshot | null) {
    if (state.pending_at && Date.now() - state.pending_at.getTime() < recoveryDelay) return state;
    const kind = state.pending_at ? "recovered" : state.revision === 0 ? "baseline" : "external";
    return this.save(client, id, state, current, kind);
  }

  async list(id: string, read: () => Promise<JobRead>, cursor: string | null): Promise<QuoteHistory> {
    return this.locked(id, async client => {
      const current = await read();
      const state = await this.observe(client, id, await this.state(client, id), current.snapshot);
      const { rows } = await client.query<EventRow>(
        `SELECT * FROM crm_quote_history_events WHERE job_id=$1 AND ($2::bigint IS NULL OR id<$2)
         ORDER BY id DESC LIMIT 31`, [id, cursor],
      );
      const { rows: [send] } = await client.query<TrackedSendRow>(
        `SELECT e.*, t.likely_open_count, t.last_likely_open_at FROM crm_quote_history_events e
         LEFT JOIN crm_quote_email_tracking t ON t.send_event_id=e.id
         WHERE e.job_id=$1 AND e.kind='send' ORDER BY e.id DESC LIMIT 1`, [id],
      );
      const lastSend = send ? { ...event(send), openTracking: openTracking(send) } : null;
      return {
        revision: state.revision, events: rows.slice(0, 30).map(event), next: rows.length > 30 ? rows[29].id : null,
        lastSend, changedSinceSend: !!lastSend && state.last_send_hash !== revisionHash(current.snapshot),
        pending: !!state.pending_at,
      };
    });
  }

  async emailSends(id: string, read: () => Promise<JobRead>, cursor: string | null): Promise<QuoteEmailSends> {
    await read();
    const { rows } = await this.db.query<TrackedSendRow & { opens: Date[] }>(
      `SELECT e.id, e.revision, e.occurred_at, e.actor_name, t.likely_open_count, t.last_likely_open_at,
         ARRAY(SELECT o.opened_at FROM crm_quote_email_opens o WHERE o.token=t.token ORDER BY o.opened_at DESC) AS opens
       FROM crm_quote_history_events e LEFT JOIN crm_quote_email_tracking t ON t.send_event_id=e.id
       WHERE e.job_id=$1 AND e.kind='send' AND ($2::bigint IS NULL OR e.id<$2)
       ORDER BY e.id DESC LIMIT 16`, [id, cursor],
    );
    return {
      sends: rows.slice(0, 15).map(row => ({
        id: row.id, revision: row.revision, at: row.occurred_at.toISOString(), actor: row.actor_name,
        openTracking: openTracking(row), opens: row.opens.map(at => at.toISOString()),
      })),
      next: rows.length > 15 ? rows[14].id : null,
    };
  }

  async recordEmailOpen(token: string) {
    await this.db.query(
      `WITH recorded AS (
         UPDATE crm_quote_email_tracking
         SET likely_open_count=likely_open_count+1, last_likely_open_at=statement_timestamp()
         WHERE token=$1 AND (last_likely_open_at IS NULL OR last_likely_open_at <= statement_timestamp() - interval '1 minute')
         RETURNING token, last_likely_open_at
       )
       INSERT INTO crm_quote_email_opens(token, opened_at) SELECT token, last_likely_open_at FROM recorded`, [token],
    );
  }

  async version(id: string, read: () => Promise<JobRead>, wanted: number | "latest"): Promise<QuoteVersion> {
    return this.locked(id, async client => {
      const current = await read();
      const state = await this.observe(client, id, await this.state(client, id), current.snapshot);
      const revision = wanted === "latest" ? state.revision : wanted;
      if (revision < 1 || revision > state.revision) throw new ControlError("Quote version not found.", 404);
      const { rows: [metadata] } = await client.query<Pick<EventRow, "actor_name" | "occurred_at" | "kind">>(
        `SELECT actor_name, occurred_at, kind FROM crm_quote_history_events
         WHERE job_id=$1 AND revision=$2 ORDER BY id LIMIT 1`, [id, revision],
      );
      if (!metadata) throw new ControlError("Quote version not found.", 404);

      const { rows: [anchor] } = await client.query<{ revision: number; event_id: string; quote_fields: QuoteSnapshot | null }>(
        `SELECT revision, event_id, quote_fields FROM crm_quote_version_snapshots
         WHERE job_id=$1 AND revision >= $2 ORDER BY revision LIMIT 1`, [id, revision],
      );
      const isCurrent = revision === state.revision;
      const reconstructed = !isCurrent && anchor?.revision !== revision;
      const snapshot = isCurrent || !anchor ? state.quote_fields : anchor.quote_fields;
      let values = quoteVersionValues(snapshot);
      if (reconstructed) {
        const { rows } = await client.query<Pick<EventRow, "changes">>(
          `SELECT changes FROM crm_quote_history_events
           WHERE job_id=$1 AND revision > $2 AND ($3::bigint IS NULL OR id <= $3)
             AND changes <> '[]'::jsonb ORDER BY id DESC`, [id, revision, anchor?.event_id ?? null],
        );
        values = rows.length ? reconstructQuoteVersion(snapshot, rows.map(row => row.changes)) : null;
      }

      return {
        revision, latest: state.revision, reconstructed, values,
        at: metadata.occurred_at.toISOString(), actor: metadata.actor_name,
        observed: metadata.kind === "baseline" || metadata.kind === "external" || metadata.kind === "recovered",
      };
    });
  }

  async capture<T>(id: string, read: () => Promise<JobRead>, dispatch: (emailToken?: string) => Promise<T>,
    confirm: (result: T, before: QuoteSnapshot | null) => Promise<Confirmation | null>, trackEmail = false): Promise<T> {
    return this.locked(id, async client => {
      const before = await read();
      const stored = await this.state(client, id);
      if (stored.pending_at) throw new ControlError("The previous quote update could not be confirmed. Wait a minute and reload this job before trying again.", 409);
      const state = await this.observe(client, id, stored, before.snapshot);
      // Record intent before calling InsulHub. A timeout must never replay the external request.
      const pending = await client.query<{ pending_at: Date }>(
        "UPDATE crm_quote_history_state SET pending_at=now() WHERE job_id=$1 RETURNING pending_at", [id],
      );
      // The first image load can arrive before the mailer acknowledges the send.
      let emailToken: string | undefined;
      if (trackEmail) {
        try {
          const token = randomUUID();
          await client.query("INSERT INTO crm_quote_email_tracking(token,recipient,quote_number) VALUES ($1,$2,$3)", [token,before.recipient || "",String(before.snapshot?.quoteNumber||"")]);
          emailToken = token;
        } catch {
          console.warn("Quote email open tracking could not be prepared.");
        }
      }
      const result = await dispatch(emailToken);
      try {
        const confirmation = await confirm(result, before.snapshot);
        if (confirmation) {
          await this.save(client, id, { ...state, pending_at: pending.rows[0].pending_at },
            confirmation.snapshot, confirmation.kind, confirmation.kind === "external" ? undefined : before.actor, emailToken);
        }
      } catch {
        // Preserve the upstream result so a successful send is never retried due to overlay failure.
        // A later authorised read reconciles the snapshot without inventing attribution or a send.
        console.warn("Quote history confirmation could not be recorded.");
      }
      return result;
    });
  }
}
