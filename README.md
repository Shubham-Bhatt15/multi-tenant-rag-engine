# Multi-Tenant Permission-Aware Knowledge & Workflow Engine

A backend where each organisation uploads documents, users search and chat over only what their role allows, and an agent can request actions that need admin approval.

## Stack
Node.js, TypeScript, Express, PostgreSQL 16 + pgvector, Redis, BullMQ, Zod, Vitest, Docker Compose. Local embedding (all-MiniLM-L6-v2) and reranking (ms-marco-MiniLM-L-6-v2) models, Gemini for chat and tool proposals.

## Architecture
```
Upload -> API -> BullMQ -> worker: chunk, dedup (SHA-256), embed -> PostgreSQL

Search -> auth -> Redis cache -> vector + full-text (role filtered) -> RRF -> reranker -> cut-off
Chat   -> same retrieval (uncached) -> only permitted chunks go to the model -> SSE stream
Agent  -> model proposes a tool -> server checks role and arguments -> approval queue
```

## Security
- The organisation and role come from the verified token, never the request.
- PostgreSQL Row-Level Security isolates organisations. The app connects as a non-superuser.
- A `min_role` filter in the retrieval SQL limits access inside an organisation, so forbidden chunks never reach the model.
- Cache keys include organisation and role.
- Deletes requested through the agent or /actions wait for admin approval.
- The audit log is append-only.

## Reliability
Background ingestion with retries, dead-letter queue and admin retry; idempotency keys; rate limiting that fails open; search falls back to hybrid order if the reranker fails.

## Quick start
```bash
docker compose up -d        # from the repo root
cd server
cp .env.example .env        # add GEMINI_API_KEY for chat and agent
npm install
npm run migrate up
npm run dev                 # terminal 1
npm run worker              # terminal 2
# one-time seed for the scale tests (PowerShell, from the repo root)
cd ..
Get-Content eval\seed-retrieval.sql -Raw | docker compose exec -T postgres psql -U postgres -d knowledge -v ON_ERROR_STOP=1
docker compose exec -T postgres psql -U postgres -d knowledge -c "ANALYZE document_chunks"
cd server
npx vitest run              # stop the worker first
```
Postgres is on port 5433. Only text and Markdown files are ingested.

## Main endpoints
| Method | Path | Who |
|---|---|---|
| POST | /auth/register-org, /auth/login | public |
| POST | /users | admin |
| POST | /documents | editor+ |
| GET | /documents, /search?q= | any signed-in user, role filtered |
| POST | /chat, /agent | any signed-in user |
| POST | /actions | editor+ |
| GET | /actions | admin |
| POST | /actions/:id/review | admin |
| GET | /audit-logs | admin |

## Results
Small synthetic set (30 one-chunk documents, 32 answerable questions):

| Method | Recall@1 | Recall@5 | p50 |
|---|---|---|---|
| Vector | 0.844 | 0.969 | 9-14 ms |
| Hybrid | 0.844 | 0.969 | 9-12 ms |
| Hybrid + rerank | 0.875 | 0.938 | 233-278 ms |

- Reranking showed no clear quality gain here and is much slower.
- Under load, cached searches had a median of about 30 ms at 25 concurrent requests. Uncached searches levelled off at about 4-6 requests per second, mainly due to the reranker.
- Filtered vector search: in a 95% admin-only test org, a viewer got 19 of 50 results until iterative index scans were enabled.

Method, caveats and ingestion benchmarks: [docs/benchmarks.md](docs/benchmarks.md).

## Known limitations
- Answer faithfulness and citation accuracy are not evaluated.
- The confidence cut-off (-9) comes from a very small set.
- /chat has no fallback if the reranker fails.
- Retrieval does not filter by embedding model.
- An admin can approve their own request; the agent makes one tool call per message.

## Notes
- [Retrieval design](docs/retrieval-design.md)
- [Problems I hit](docs/problems-i-hit.md)

