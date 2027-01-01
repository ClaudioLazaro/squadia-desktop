-- Durable worker leases, monotonic fencing tokens and DB-side fair claim ordering
-- for creative_jobs. Status "unknown" is a reconciled-only settled state used
-- when the outcome of an external side effect cannot be confirmed.

ALTER TABLE plugin_squadia_creative_55108a1ae6.creative_jobs
  ADD COLUMN IF NOT EXISTS lease_owner text;

ALTER TABLE plugin_squadia_creative_55108a1ae6.creative_jobs
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;

ALTER TABLE plugin_squadia_creative_55108a1ae6.creative_jobs
  ADD COLUMN IF NOT EXISTS fencing_token bigint NOT NULL DEFAULT 0;

ALTER TABLE plugin_squadia_creative_55108a1ae6.creative_jobs
  ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 0;

ALTER TABLE plugin_squadia_creative_55108a1ae6.creative_jobs
  ADD COLUMN IF NOT EXISTS run_after timestamptz;

CREATE INDEX IF NOT EXISTS creative_jobs_claim_fence_idx
  ON plugin_squadia_creative_55108a1ae6.creative_jobs (status, cancel_requested, priority DESC, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS creative_jobs_lease_expiry_idx
  ON plugin_squadia_creative_55108a1ae6.creative_jobs (status, lease_expires_at);
