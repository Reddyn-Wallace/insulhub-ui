CREATE TABLE IF NOT EXISTS job_installation_splits (
  insulhub_job_id text PRIMARY KEY,
  version integer NOT NULL CHECK (version > 0),
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS job_installation_split_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  insulhub_job_id text NOT NULL REFERENCES job_installation_splits(insulhub_job_id),
  version integer NOT NULL,
  actor_id text NOT NULL,
  action jsonb NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(insulhub_job_id, version)
);

-- Keep legacy rows intact. The CRM resolves old confirmations as booked for
-- active work, and retains the original status for historical snapshots.
DO $$
BEGIN
  IF to_regclass('job_install_planning') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
    AND table_name = 'job_install_planning' AND column_name = 'booking_revision'
  ) THEN
    ALTER TABLE job_install_planning
      ADD COLUMN bookings jsonb NOT NULL DEFAULT '{}',
      ADD COLUMN booking_revision integer NOT NULL DEFAULT 0,
      ALTER COLUMN status SET DEFAULT 'pencilled',
      DROP CONSTRAINT IF EXISTS job_install_planning_status_check,
      ADD CONSTRAINT job_install_planning_status_check CHECK (status IN ('pencilled','booked','confirmed'));
  END IF;
END $$;
