CREATE TABLE IF NOT EXISTS job_email_messages (
  id uuid PRIMARY KEY,
  insulhub_job_id text NOT NULL,
  job_number integer,
  sender_id uuid NOT NULL,
  sender_label text NOT NULL,
  sender_value text NOT NULL,
  actor_id text NOT NULL,
  actor_name text NOT NULL,
  destination text NOT NULL,
  contact_name text NOT NULL DEFAULT '',
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  rendered_body text NOT NULL,
  rendered_html text NOT NULL,
  template_title text NOT NULL DEFAULT '',
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('sending','sent','failed','unknown')),
  rfc_message_id text NOT NULL UNIQUE,
  provider_message_id text NOT NULL DEFAULT '',
  provider_thread_id text NOT NULL DEFAULT '',
  failure_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Sender references intentionally survive account removal; snapshots preserve the record.
CREATE INDEX IF NOT EXISTS job_email_messages_job_created_idx ON job_email_messages(insulhub_job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS job_email_messages_thread_idx ON job_email_messages(sender_id, provider_thread_id) WHERE provider_thread_id <> '';

ALTER TABLE job_email_messages
  ADD COLUMN IF NOT EXISTS open_tracking_token uuid,
  ADD COLUMN IF NOT EXISTS likely_open_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_likely_open_at timestamptz,
  ADD COLUMN IF NOT EXISTS ambiguous_open_seen boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS job_email_messages_open_tracking_token_idx
  ON job_email_messages (open_tracking_token)
  WHERE open_tracking_token IS NOT NULL;

-- Mailbox + owner scope survives sender edits and prevents cross-account thread matches.
CREATE TABLE IF NOT EXISTS gmail_sync (
  sender_id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  mailbox text NOT NULL,
  cursor_id text NOT NULL,
  activated_at timestamptz NOT NULL DEFAULT now(),
  checkpoint timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  last_error text
);
CREATE TABLE IF NOT EXISTS gmail_links (
  mailbox text NOT NULL,
  owner_id text NOT NULL,
  thread_id text NOT NULL,
  job_id text,
  contact text NOT NULL,
  source text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mailbox,owner_id,thread_id)
);
CREATE INDEX IF NOT EXISTS gmail_job_links ON gmail_links(job_id);
CREATE TABLE IF NOT EXISTS gmail_messages (
  mailbox text NOT NULL,
  owner_id text NOT NULL,
  thread_id text NOT NULL,
  message_id text NOT NULL,
  rfc_id text NOT NULL,
  sent_at timestamptz NOT NULL,
  outgoing boolean NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  PRIMARY KEY (mailbox,owner_id,message_id),
  FOREIGN KEY (mailbox,owner_id,thread_id) REFERENCES gmail_links(mailbox,owner_id,thread_id)
);
CREATE INDEX IF NOT EXISTS gmail_messages_thread ON gmail_messages(mailbox,owner_id,thread_id,sent_at);

-- Keep a single claim across tabs and staff. Only a definite rejection releases it.
CREATE UNIQUE INDEX IF NOT EXISTS job_email_feedback_review_once
  ON job_email_messages (insulhub_job_id)
  WHERE template_title = 'Google review · Feedback call' AND status <> 'failed';
