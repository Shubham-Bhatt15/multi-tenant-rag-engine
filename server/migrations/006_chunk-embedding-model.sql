-- Up Migration
ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS embedding_model text;

-- Down Migration
ALTER TABLE document_chunks DROP COLUMN IF EXISTS embedding_model;