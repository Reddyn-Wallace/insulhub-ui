BEGIN;
CREATE TABLE IF NOT EXISTS crm_quote_history_state (
  job_id text PRIMARY KEY,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  quote_fields jsonb,
  pending_at timestamptz,
  last_send_hash text
);
CREATE TABLE IF NOT EXISTS crm_quote_history_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id text NOT NULL REFERENCES crm_quote_history_state(job_id),
  revision integer NOT NULL CHECK (revision >= 0),
  kind text NOT NULL CHECK (kind IN ('baseline','edit','status','accepted','send','pdf','files','external','recovered','unconfirmed')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id text,
  actor_name text,
  total numeric(16,2),
  changes jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS crm_quote_history_events_job_id ON crm_quote_history_events(job_id, id DESC);
CREATE INDEX IF NOT EXISTS crm_quote_history_events_last_send ON crm_quote_history_events(job_id, id DESC) WHERE kind = 'send';
CREATE TABLE IF NOT EXISTS crm_quote_version_snapshots (
  job_id text NOT NULL REFERENCES crm_quote_history_state(job_id),
  revision integer NOT NULL CHECK (revision > 0),
  event_id bigint NOT NULL REFERENCES crm_quote_history_events(id),
  quote_fields jsonb,
  PRIMARY KEY (job_id, revision)
);
CREATE INDEX IF NOT EXISTS crm_quote_history_events_job_revision ON crm_quote_history_events(job_id, revision, id);
CREATE TABLE IF NOT EXISTS crm_quote_email_tracking (
  token uuid PRIMARY KEY,
  send_event_id bigint UNIQUE REFERENCES crm_quote_history_events(id) ON DELETE CASCADE,
  likely_open_count integer NOT NULL DEFAULT 0,
  last_likely_open_at timestamptz
);
CREATE TABLE IF NOT EXISTS crm_quote_email_opens (
  token uuid NOT NULL REFERENCES crm_quote_email_tracking(token) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL,
  PRIMARY KEY (token, opened_at)
);
ALTER TABLE crm_quote_email_tracking ADD COLUMN IF NOT EXISTS recipient text NOT NULL DEFAULT '';
ALTER TABLE crm_quote_email_tracking ADD COLUMN IF NOT EXISTS quote_number text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS crm_quote_recipient_idx ON crm_quote_email_tracking(recipient) WHERE send_event_id IS NOT NULL;
COMMIT;
