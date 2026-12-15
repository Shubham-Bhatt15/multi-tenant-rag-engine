# Benchmarks

## Phase 1 baseline (auth, RBAC, RLS, rate limiting)

**Date:** 30 Nov 2026
**Tool:** autocannon v9, 20 connections, 15 s per endpoint
**Machine:** [CPU model, cores], [RAM], Windows [version]
**Setup:** Node [version] (`node -v`), Express API, PostgreSQL 16 + pgvector and Redis 7 in Docker on the same machine as the API and load generator. pg pool size 10 (default).
**Config:** `RATE_LIMIT_API_MAX=1000000` so the limiter counts requests without blocking them. Dev server (`tsx`), not a production build.
**Data:** one org, 50 seeded documents.

| Endpoint | req/s (avg) | p50 | p97.5 | p99 | non-2xx |
|---|---|---|---|---|---|
| GET /health | 14,126 | 1 ms | 3 ms | 4 ms | 0 |
| GET /documents?limit=20 (JWT + rate limit + RLS tx) | 710 | 25 ms | 58 ms | 70 ms | 0 |
| GET /audit-logs?limit=20 (JWT + rate limit + RLS tx) | 719 | 24 ms | 55 ms | 73 ms | 0 |

## Reading the numbers

`/health` does no work, so it approximates the Express ceiling. The two DB-backed endpoints are about 20x slower and within 1% of each other, which suggests fixed per-request overhead dominates, not the query. Each request pays for:

1. JWT verification
2. One Redis round trip (`MULTI INCR/EXPIRE`) for the rate limiter
3. `withTenant`: `BEGIN`, `set_config`, the query, `COMMIT` (four Postgres round trips) plus pool acquisition

## Optimization hypotheses (to test later, one at a time)

| Hypothesis | Change | Result |
|---|---|---|
| Pool is the bottleneck (20 connections, pool of 10) | `max: 20` | not yet measured |
| Too many round trips | merge `BEGIN` + `set_config`; fewer statements per tx | not yet measured |
| Read endpoints don't need write transactions | `BEGIN READ ONLY` | not yet measured |
| Rate limiter cost | run with limiter disabled and compare | not yet measured |

## Lessons

- The first run measured 33k `429` responses, because `tsx watch` does not reload `.env`. Always check the non-2xx count before trusting a benchmark.
- Run each benchmark twice and record the second run (warm pool).

## How to reproduce

```bash
docker compose up -d
cd server && npm run dev        # with raised RATE_LIMIT_* in .env
cd ../eval && npm i && node bench-phase1.mjs
```

## Ingestion pipeline

Setup: 50 synthetic text docs (~5 KB, 8 chunks each), local MiniLM embedder,
1 worker process, Windows laptop, Docker Postgres + Redis, clean DB (~1k chunks).
Dedup and C=4 rows use DB timestamps (max(updated_at) - min(created_at));
the C=1 and C=2 rows are client-observed (+/-1 s).

| Scenario | Concurrency | Drain time | Docs/s | Chunks reused |
|---|---|---|---|---|
| All unique | 1 | ~15 s | ~3.3 | 0% |
| All unique | 2 | ~11.5 s | ~4.3 | 0% |
| All unique | 4 | ~15 s | ~3.3 | 0% |
| 50% near-duplicates | 2 | 6.8 s | 7.37 | 45.5% |

- Dedup skipped 45.5% of embedding calls and cut drain time by ~41% (11.5 s to 6.8 s).
- Concurrency 2 (the default) was fastest. 1 to 2 gave a modest gain; 4 was
  slower than 2 (likely CPU contention, not profiled). No failed jobs at any setting.
- Single runs per setting; run-to-run noise is about +/-10%.
- An earlier client-side poller inflated times to 35-60 s; see problems-i-hit.md.
## Retrieval evaluation (baseline)

30 synthetic one-chunk documents, 32 answerable and 10 unanswerable questions written for this project. Local models on a laptop, sequential queries, second of two runs.

| Method | Recall@1 | Recall@5 | MRR@5 | p50 ms | p95 ms |
|---|---|---|---|---|---|
| Vector | 0.844 | 0.969 | 0.898 | 14 | 58 |
| Hybrid | 0.844 | 0.969 | 0.898 | 12 | 18 |
| Hybrid + rerank | 0.875 | 0.938 | 0.901 | 278 | 387 |

- Reranking showed no clear quality gain on this set and was much slower.
- Full-text search matched something for only 2 of 32 questions.
- At the -6 cut-off the right chunk was kept for 24/32; 10/10 unanswerable questions were refused.
- Small set: one question is about 3 points, and the 20-result shortlist is two thirds of the corpus.

## Follow-up: any-word matching, cut-off and holdout

Tuning set (32 answerable): matching any word lowered Recall@1 from 27/32 to 24/32 without reranking, so all-words matching stays.

The cut-off was changed from -6 to -9, chosen on the tuning set (right chunk kept 24/32 -> 27/32, unanswerable refused 10/10 -> 9/10).

Holdout (8 answerable, 2 unanswerable, same author, written after seeing tuning results), run once:

| Method | Recall@1 | Recall@5 |
|---|---|---|
| Vector / Hybrid | 7/8 | 8/8 |
| Hybrid + rerank | 8/8 | 8/8 |

At -9 the holdout kept 8/8 and refused 1/2; -6 would have kept 8/8 and refused 2/2. The value was not changed afterwards. The set is too small for firm conclusions.

This supersedes earlier mentions of a -6 cut-off.

## Search load and cache benchmark

One Windows laptop, local models, server started with `tsx watch`. Worker startup line: `[ingest] worker started on queue "ingestion" (concurrency 2)`. Each run uploads 30 short documents to a new org; 100 requests per phase. A miss uses a unique query; a hit repeats 10 queries (best case).

Median latency (p50) and requests per second, three runs with the local reranker:

| Concurrency | Phase | Run 1 | Run 2 | Run 3 |
|---|---|---|---|---|
| 1 | miss | 454 ms, 2/s | 2078 ms, 1/s | 379 ms, 3/s |
| 10 | miss | 2227 ms, 4/s | 2268 ms, 4/s | 1586 ms, 6/s |
| 25 | miss | 5165 ms, 5/s | 6063 ms, 4/s | 5654 ms, 4/s |
| 1 | hit | 3 ms, 310/s | 5 ms, 146/s | 5 ms, 213/s |
| 10 | hit | 12 ms, 764/s | 15 ms, 558/s | 13 ms, 470/s |
| 25 | hit | 30 ms, 834/s | 29 ms, 845/s | 28 ms, 845/s |

- Run 2's concurrency-1 miss latency is unexplained.
- Diagnostic, one run with the fake reranker (not a product result): misses at concurrency 25 had p50 214 ms at 107/s, so the reranker is the main cost of an uncached search.
