-- Up Migration
CREATE EXTENSION IF NOT EXISTS vector;

-- Enum order defines the hierarchy: viewer < editor < admin.
-- So `min_role <= user_role` works natively in SQL.
CREATE TYPE user_role       AS ENUM ('viewer', 'editor', 'admin');
CREATE TYPE document_status AS ENUM ('pending', 'processing', 'ready', 'failed');
CREATE TYPE job_status      AS ENUM ('queued', 'active', 'completed', 'failed', 'dead');
CREATE TYPE action_status   AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'EXECUTED', 'FAILED');

CREATE TABLE organizations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  slug       text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email         text NOT NULL UNIQUE,            -- one org per user (keeps v1 simple)
  password_hash text NOT NULL,
  role          user_role NOT NULL DEFAULT 'viewer',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_users_org ON users(org_id);

CREATE TABLE documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  uploaded_by  uuid NOT NULL REFERENCES users(id),
  title        text NOT NULL,
  filename     text NOT NULL,
  mime_type    text NOT NULL,
  content_hash char(64) NOT NULL,                -- SHA-256 of the whole file
  min_role     user_role NOT NULL DEFAULT 'viewer',
  status       document_status NOT NULL DEFAULT 'pending',
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id)                             -- target for composite FK below
);
CREATE INDEX idx_documents_org_status ON documents(org_id, status);
CREATE INDEX idx_documents_org_hash   ON documents(org_id, content_hash);

CREATE TABLE document_chunks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL,
  document_id  uuid NOT NULL,
  chunk_index  int  NOT NULL,
  content      text NOT NULL,
  content_hash char(64) NOT NULL,                -- SHA-256 of the chunk -> dedup key
  min_role     user_role NOT NULL,               -- denormalized from documents for fast filtering
  embedding    vector(384),                      -- NULL until the worker embeds it
  tsv          tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, chunk_index),
  -- composite FK: a chunk can never belong to a different org than its document
  FOREIGN KEY (document_id, org_id) REFERENCES documents(id, org_id) ON DELETE CASCADE
);
CREATE INDEX idx_chunks_org_role   ON document_chunks(org_id, min_role);
CREATE INDEX idx_chunks_org_hash   ON document_chunks(org_id, content_hash);   -- reuse embeddings
CREATE INDEX idx_chunks_tsv        ON document_chunks USING GIN (tsv);
CREATE INDEX idx_chunks_embedding  ON document_chunks USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE TABLE idempotency_keys (
  org_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key            text NOT NULL,
  request_hash   text NOT NULL,                  -- same key + different body => 422
  state          text NOT NULL DEFAULT 'in_progress' CHECK (state IN ('in_progress','completed')),
  response_code  int,
  response_body  jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, key)
);

CREATE TABLE ingestion_jobs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  status      job_status NOT NULL DEFAULT 'queued',
  attempts    int NOT NULL DEFAULT 0,
  chunks_total   int,
  chunks_reused  int,                            -- dedup metric for your README
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_jobs_org_status ON ingestion_jobs(org_id, status);

CREATE TABLE ingestion_dlq (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  job_id      uuid REFERENCES ingestion_jobs(id) ON DELETE SET NULL,
  payload     jsonb NOT NULL,
  error       text NOT NULL,
  attempts    int NOT NULL,
  failed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workflow_actions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES users(id),
  action_type  text NOT NULL,
  payload      jsonb NOT NULL,
  status       action_status NOT NULL DEFAULT 'PENDING_APPROVAL',
  reviewed_by  uuid REFERENCES users(id),
  reviewed_at  timestamptz,
  result       jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_actions_org_status ON workflow_actions(org_id, status);

CREATE TABLE audit_logs (
  id            bigserial PRIMARY KEY,
  org_id        uuid NOT NULL,
  actor_id      uuid,
  action        text NOT NULL,                   -- e.g. 'document.upload', 'action.approve'
  resource_type text,
  resource_id   text,
  metadata      jsonb NOT NULL DEFAULT '{}',
  ip            inet,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_org_time ON audit_logs(org_id, created_at DESC);

-- Immutability: block UPDATE / DELETE / TRUNCATE at the DB level
CREATE FUNCTION audit_logs_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_block_mutation();

CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_block_mutation();

-- Down Migration
DROP TABLE IF EXISTS audit_logs, workflow_actions, ingestion_dlq, ingestion_jobs,
  idempotency_keys, document_chunks, documents, users, organizations CASCADE;
DROP FUNCTION IF EXISTS audit_logs_block_mutation();
DROP TYPE IF EXISTS action_status, job_status, document_status, user_role;