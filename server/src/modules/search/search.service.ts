import type { PoolClient } from "pg";
import { withTenant } from "../../db/withTenant.js";
import { embedBatch, toPgVector } from "../ingestion/embedder.js"

export type Role = "viewer" | "editor" | "admin";
export interface Caller { id: string; orgId: string; role:Role }

export interface SearchHit {
    id: string;
    document_id: string;
    chunk_index: number;
    content: string;
    vec_rank: number | null;
    fts_rank: number | null;
    rrf: number;
}

const CANDIDATES =  50;
const RRF_K = 60;

async function enableIterativeScan(c: PoolClient): Promise<void> {
    await c.query("SET LOCAL hnsw.iterative_scan = strict_order");
}

export async function vectorLeg(
  c: PoolClient, embedding: string, role: Role, limit: number
): Promise<{ id: string; dist: number }[]> {
  await enableIterativeScan(c);
  const r = await c.query(
    `SELECT id, embedding <=> $1::vector AS dist
       FROM document_chunks
      WHERE embedding IS NOT NULL
        AND min_role <= $2::user_role
      ORDER BY embedding <=> $1::vector
      LIMIT $3`,
    [embedding, role, limit]
  );
  return r.rows;
}

// "all": every important word must match. "any": one is enough.
const TSQUERY = {
  all: "websearch_to_tsquery('english', $3)",
  any: "CAST(replace(plainto_tsquery('english', $3)::text, '&', '|') AS tsquery)",
} as const;

export async function searchChunks(
  caller: Caller, q: string, limit: number, ftsMode: keyof typeof TSQUERY = "all"
): Promise<SearchHit[]> {
  const [vec] = await embedBatch([q]);
  const embedding = toPgVector(vec!);
  return withTenant(caller.orgId, async (c) => {
    await enableIterativeScan(c);
    const r = await c.query(
      `WITH vec AS (
         SELECT id, row_number() OVER (ORDER BY dist) AS rnk
           FROM (SELECT id, embedding <=> $1::vector AS dist
                   FROM document_chunks
                  WHERE embedding IS NOT NULL AND min_role <= $2::user_role
                  ORDER BY embedding <=> $1::vector
                  LIMIT $4) s
       ),
      fts AS (
         SELECT id, row_number() OVER (ORDER BY score DESC) AS rnk
           FROM (SELECT c.id, ts_rank_cd(c.tsv, tq) AS score
                   FROM document_chunks c, ${TSQUERY[ftsMode]} AS tq
                  WHERE c.tsv @@ tq AND c.min_role <= $2::user_role
                  ORDER BY score DESC
                  LIMIT $4) s
       ),
       fused AS (
         SELECT COALESCE(v.id, f.id) AS id, v.rnk AS vec_rank, f.rnk AS fts_rank,
                COALESCE(1.0/($5 + v.rnk), 0) + COALESCE(1.0/($5 + f.rnk), 0) AS rrf
           FROM vec v FULL OUTER JOIN fts f ON f.id = v.id
       )
       SELECT d.id, d.document_id, d.chunk_index, d.content,
              fused.vec_rank::int AS vec_rank, fused.fts_rank::int AS fts_rank,
              fused.rrf::float8 AS rrf
         FROM fused JOIN document_chunks d ON d.id = fused.id
        ORDER BY fused.rrf DESC, d.id
        LIMIT $6`,
      [embedding, caller.role, q, CANDIDATES, RRF_K, limit]
    );
    return r.rows as SearchHit[];
  });
}