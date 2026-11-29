-- Up Migration
ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_path text;

-- Down Migration
ALTER TABLE documents DROP COLUMN IF EXISTS storage_path ;