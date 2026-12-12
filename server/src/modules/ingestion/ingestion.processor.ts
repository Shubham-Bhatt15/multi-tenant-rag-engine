import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { UnrecoverableError } from "bullmq";
import { withTenant } from "../../db/withTenant.js";
import type { IngestionJobData } from "../../queue/ingestion.queue.js";
import { auditLog } from "../audit/audit.service.js";
import { invalidateOrgSearch } from "../search/search.cache.js";
import { chunkText } from "./chunker.js";
import { EMBED_DIM, embedBatch, embeddingModelName, toPgVector, type EmbedFn } from "./embedder.js";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const TEXT_TYPES = new Set(["text/plain", "text/markdown"]);

export interface IngestionStats { chunksTotal: number; chunksReused: number; embedded: number }

export async function processIngestion(
  data: IngestionJobData,
  deps: { embed?: EmbedFn | undefined } = {}
): Promise<IngestionStats> {
  const embed = deps.embed ?? embedBatch;
  const { orgId, documentId, jobRowId } = data;
  const model = embeddingModelName();

  // 1. Mark active and load the document. Short transaction: no network/model work inside it.
  const doc = await withTenant(orgId, async (c) => {
    await c.query(
      "UPDATE ingestion_jobs SET status='active', attempts = attempts + 1, updated_at = now() WHERE id = $1",
      [jobRowId]
    );
    const { rows } = await c.query(
      `UPDATE documents SET status='processing', updated_at = now()
       WHERE id = $1 RETURNING storage_path, mime_type, min_role`,
      [documentId]
    );
    return rows[0] as { storage_path: string; mime_type: string; min_role: string } | undefined;
  });

  // Permanent problems: retrying will never fix them, so don't waste attempts.
  if (!doc) throw new UnrecoverableError("Document not found");
  if (!TEXT_TYPES.has(doc.mime_type)) {
    throw new UnrecoverableError(`Unsupported type ${doc.mime_type} (PDF parsing is a Day 7 stretch)`);
  }

  // 2. Read and chunk
  let text: string;
  try {
    text = await readFile(doc.storage_path, "utf8");
  } catch (err: any) {
    if (err.code === "ENOENT") throw new UnrecoverableError("Stored file is missing");
    throw err;                                   // other I/O errors may be transient: retry
  }
  const chunks = chunkText(text);
  if (chunks.length === 0) throw new UnrecoverableError("Document has no text");
  const hashes = chunks.map(sha256);

  // 3. Dedup: look up embeddings we already have for these hashes, in THIS org, from the SAME model.
  const known = new Map<string, string>();       // hash -> embedding as pgvector text
  const found = await withTenant(orgId, (c) =>
    c.query(
      `SELECT DISTINCT ON (content_hash) content_hash AS hash, embedding::text AS emb
       FROM document_chunks
       WHERE org_id = $1 AND embedding_model = $2 AND embedding IS NOT NULL
         AND content_hash = ANY($3::bpchar[])
       ORDER BY content_hash`,
      [orgId, model, hashes]
    )
  );
  for (const r of found.rows) known.set(r.hash, r.emb);

  // 4. Embed only the unique chunks we have never seen
  const missing = new Map<string, string>();     // hash -> text
  chunks.forEach((t, i) => { const h = hashes[i]!; if (!known.has(h)) missing.set(h, t); });

  if (missing.size > 0) {
    const keys = [...missing.keys()];
    const vectors = await embed([...missing.values()]);
    if (vectors.length !== keys.length) throw new Error("Embedder returned the wrong number of vectors");
    vectors.forEach((v, i) => {
      if (v.length !== EMBED_DIM) throw new UnrecoverableError(`Embedding has ${v.length} dims, expected ${EMBED_DIM}`);
      known.set(keys[i]!, toPgVector(v));
    });
  }

  // 5. Write everything in one transaction. Delete-then-insert makes a retry safe (idempotent).
  const stats: IngestionStats = {
    chunksTotal: chunks.length,
    chunksReused: chunks.length - missing.size,
    embedded: missing.size,
  };

  await withTenant(orgId, async (c) => {
    await c.query("DELETE FROM document_chunks WHERE document_id = $1", [documentId]);
    await c.query(
      `INSERT INTO document_chunks
         (org_id, document_id, chunk_index, content, content_hash, min_role, embedding, embedding_model)
       SELECT $1::uuid, $2::uuid, t.idx, t.content, t.hash, $3::user_role, t.emb::vector, $4
       FROM unnest($5::int[], $6::text[], $7::text[], $8::text[]) AS t(idx, content, hash, emb)`,
      [
        orgId, documentId, doc.min_role, model,
        chunks.map((_, i) => i), chunks, hashes, hashes.map((h) => known.get(h)!),
      ]
    );
    await c.query("UPDATE documents SET status='ready', error=NULL, updated_at = now() WHERE id = $1", [documentId]);
    await c.query(
      `UPDATE ingestion_jobs SET status='completed', chunks_total=$2, chunks_reused=$3, updated_at = now()
       WHERE id = $1`,
      [jobRowId, stats.chunksTotal, stats.chunksReused]
    );
    await auditLog(c, {
      orgId, actorId: null, action: "document.ingested",
      resourceType: "document", resourceId: documentId, metadata: { ...stats, model },
    });
  });

  // 6. Only after COMMIT: make this org's cached searches unreachable. Never throws.
  await invalidateOrgSearch(orgId);

  return stats;
}