# Multi-Tenant Permission-Aware Knowledge & Workflow Engine

A backend for multi-tenant document management with role-based access control, database-enforced tenant isolation, and reliability primitives (idempotency, rate limiting, audit logging). It is the foundation for an async ingestion pipeline and permission-filtered hybrid RAG.

**Status:** Phase 1 complete (38 automated tests passing). Phases 2 to 5 are in progress.

## Stack

Node.js, TypeScript, Express, PostgreSQL 16 (pgvector), Redis, Zod, Vitest, Docker Compose.

## Quick start

```bash
docker compose up -d
cd server
cp .env.example .env
npm install
npm run migrate up
npm run dev
npm test
```

Postgres is exposed on port **5433** to avoid clashing with a local install.

## Architecture

```
Client
  -> rateLimit        (Redis fixed window, 429 + Retry-After)
  -> authenticate     (JWT -> user id, org id, role)
  -> requireRole      (viewer < editor < admin)
  -> multer           (upload parsing, size and type limits)
  -> idempotency      (Postgres claim, replay / 422 / 409)
  -> handler
  -> withTenant       (BEGIN + set_config('app.org_id', ..., true))
  -> PostgreSQL       (Row-Level Security on every tenant table)
```

## Tenant isolation (defense in depth)

1. `org_id` always comes from the verified JWT, never from the request body.
2. Every service query has an explicit `WHERE org_id = ...`.
3. PostgreSQL Row-Level Security enforces `org_id = current_setting('app.org_id')` on every tenant table. The app connects as a non-superuser role (superusers bypass RLS) and policies use `FORCE ROW LEVEL SECURITY`.
4. The tenant setting is transaction-local (`set_config(..., true)`), so pooled connections cannot leak one tenant's context to another request. Policies treat an empty value as NULL, so they fail closed.
5. A composite foreign key `(document_id, org_id)` makes cross-tenant parent/child rows impossible.

Tests prove each layer. With RLS deliberately disabled, the database-level tests fail while the API-level tests still pass, which shows each layer catching what the other would miss.

## RBAC

The role enum is ordered `viewer < editor < admin`, so SQL can filter with `min_role <= user_role`. Documents a user may not see return `404`, not `403`, so their existence is not leaked. Users cannot create documents above their own role.

## Reliability

- **Idempotency keys:** same key and body replays the stored response (`Idempotent-Replay: true`); same key with a different body returns `422`; a concurrent duplicate returns `409`. The claim is a single atomic `INSERT ... ON CONFLICT DO NOTHING`, and the response is saved before it is sent. Failed requests release their key.
- **Rate limiting:** Redis fixed window with atomic `INCR`, per-user on the API and per-IP on `/auth`. Fails open if Redis is unavailable.
- **Audit log:** append-only, enforced by revoked privileges plus triggers, and written in the same transaction as the change it records. Admins read it through `GET /audit-logs` with keyset pagination.

## API (Phase 1)

| Method | Path | Role | Notes |
|---|---|---|---|
| POST | `/auth/register-org` | public | creates an org and its first admin |
| POST | `/auth/login` | public | returns a JWT |
| POST | `/users` | admin | invite an editor or viewer |
| POST | `/documents` | editor+ | multipart upload, optional `Idempotency-Key` |
| GET | `/documents`, `/documents/:id` | viewer+ | filtered by `min_role` |
| GET | `/audit-logs` | admin | `limit`, `before`, `action` |

## Benchmarks (Phase 1 baseline)

20 connections, 15 s each, API and databases on one machine. Details in [docs/benchmarks.md](docs/benchmarks.md).

| Endpoint | req/s | p50 | p99 |
|---|---|---|---|
| GET /health | 14,126 | 1 ms | 4 ms |
| GET /documents | 710 | 25 ms | 70 ms |
| GET /audit-logs | 719 | 24 ms | 73 ms |

## Design decisions and problems

See [docs/problems-i-hit.md](docs/problems-i-hit.md) for the bugs, root causes, and lessons from building this.

## Roadmap

- [x] Phase 1: schema, auth, RBAC, RLS, idempotency, rate limiting, audit log
- [ ] Phase 2: BullMQ ingestion, chunk-level SHA-256 dedup, retries, dead-letter queue
- [ ] Phase 3: hybrid search (pgvector + FTS + RRF), reranker, SSE chat with citations
- [ ] Phase 4: tool-calling agent with approval workflow
- [ ] Phase 5: evaluation harness (Recall@5, MRR, faithfulness) and load benchmarks
## Phase 3 demo: permission-aware search

Five made-up documents, one of them admin-only (salary), searched with the local embedding and reranking models.

| Caller | Question | answerable | Hits |
|---|---|---|---|
| Admin | What is the salary budget? | true | 1 |
| Viewer | What is the salary budget? | false | 0 |
| Viewer | How many vacation days do I get? | true | 1 |

This is a manual check, not an accuracy benchmark. The confidence cut-off (-6) is provisional.

## Phase 3: retrieval and chat
Permission-aware hybrid search, Redis cache, cross-encoder reranking and streaming chat with citations. Design notes: docs/retrieval-design.md

Manual check with real models: asked about an admin-only salary document, the viewer got a refusal with no sources; the admin got a cited answer.

Chat needs GEMINI_API_KEY in server/.env. Use made-up data only on the free tier.

## Phase 4: agent with approvals

POST /agent asks Gemini to propose one tool call. The server checks the tool name, the caller's role and the arguments before doing anything. Deletes are saved as PENDING_APPROVAL; an admin lists them (GET /actions) and approves or rejects them. A row lock is used so an action is reviewed only once.

### Known gaps
- An admin can approve their own request.
- One tool call per message; no multi-step planning.
- Real Gemini tool choice was checked by hand only.
- The pending list is limited to 50, with no pagination.
