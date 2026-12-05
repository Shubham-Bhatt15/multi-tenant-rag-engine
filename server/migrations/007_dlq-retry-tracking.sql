-- Up Migration
ALTER TABLE ingestion_dlq
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN retried_at timestamptz,
  ADD COLUMN retried_by uuid REFERENCES users(id);

CREATE INDEX ingestion_dlq_org_created_idx
  ON ingestion_dlq (org_id, created_at DESC, id DESC);

-- Down Migration
DROP INDEX IF EXISTS ingestion_dlq_org_created_idx;
ALTER TABLE ingestion_dlq
  DROP COLUMN retried_by,
  DROP COLUMN retried_at,
  DROP COLUMN created_at;