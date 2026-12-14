## Search result cache

### Purpose
Repeated searches are served from Redis, skipping query embedding and the
database. The speed gain has not been benchmarked yet.

### Cache key
search:{orgId}:{version}:{role}:{limit}:{sha256(query)}

A cache hit never reaches PostgreSQL, so neither Row-Level Security nor the
min_role filter runs. The key itself must enforce who can see what.

- **orgId** separates tenants. Without it, one company could receive
  another company's results for the same query.
- **role** separates permission levels. Without it, a viewer could receive
  results cached for an admin, including admin-only chunks. With role removed,
  the test failed (expected MISS, received HIT).
- **limit** is included because it changes the result.
- **query** is trimmed and hashed to keep keys a fixed length.

### Invalidation
Each organisation has a version number that is part of every key. After
ingestion commits, the worker increments it. Old entries are no longer looked
up and expire on their own, so no key scanning or bulk deletion is needed.

Without the increment, a search kept returning the cached result after a new
document had been ingested. The test failed (expected MISS, received HIT).

The increment happens after COMMIT. Doing it earlier would let a concurrent
search save old data under the new version.

### Failure behaviour and limits
- If Redis is unavailable, search falls back to the database (fail open).
- Entries expire after 60 seconds.
- If the increment fails, or the worker crashes between COMMIT and the
  increment, results can be stale for up to 60 seconds.
- There is no document delete or min_role change path yet. Any such path must
  also increment the version, or removed access could linger in the cache.

  ## Problem

Each search must return only chunks from the caller's organisation that their
role is allowed to see. Row-Level Security enforces the organisation boundary,
but the role check (min_role) is a filter in the retrieval SQL. The HNSW vector
index first collects a limited batch of nearest candidates, and the filter is
applied afterwards. When a viewer can see only a small share of the data, most
candidates are discarded. In a seeded organisation with 5,000 chunks, 95% of
them admin-only, a viewer requesting 50 results received only 19, even though
enough viewer-visible chunks existed.

## Retrieval approach

Two searches each return up to 50 candidates: vector similarity (HNSW, cosine)
and PostgreSQL full-text search. Their ranks are combined with Reciprocal Rank
Fusion (k=60). Ranks are used because cosine distance and ts_rank are on
different scales and cannot be added meaningfully.

## Fix for filtered vector search

| hnsw.iterative_scan | Rows returned (of 50) | Buffers |
|---|---|---|
| off | 19 | not recorded |
| relaxed_order | 50 | 1528 |
| strict_order | 50 | 1546 |

We use strict_order, set with SET LOCAL inside each search transaction. It
keeps results in distance order for about 1% more buffers than relaxed_order.
Scanning is still capped by hnsw.max_scan_tuples (default 20000). A test of the
hybrid path fails without the setting (15 vector-ranked hits instead of 50).

## Alternatives considered
Raising ef_search, over-fetching then trimming, a partial HNSW index per role,
partitioning, and exact search for small tenants. These were not benchmarked.

## Open questions and known gaps
- About 390 candidates were scanned with iterative scan off, although ef_search
  was 40. The cause has not been investigated.
- Retrieval does not filter by embedding_model.
- The seed data uses random vectors, so it tests filtering, not recall.
## Reranking, confidence cut-off and chat

- A cross-encoder rescores a shortlist of at least 20 hybrid results. If it fails, /search returns the hybrid order and does not cache it.
- Chunks scoring below -6 are dropped. This value is provisional.
- POST /chat retrieves as the caller, sends only permitted chunks to the model, and streams the answer (SSE) with numbered sources. With no sources, the model is not called.

### Known gaps
- The reranker fail-open path and the cut-off inside the routes have no direct tests.
- /chat has no fallback if the reranker fails; the request returns an error.
- A client disconnect stops forwarding but does not immediately abort the model call.
- Citations are requested in the prompt; they are not verified against the sources.
- Answer quality has not been evaluated.
