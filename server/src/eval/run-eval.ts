import { createHash, randomUUID } from "node:crypto";
import { env } from "../config/env.js";
import { withTenant } from "../db/withTenant.js";
import { registerOrg } from "../modules/auth/auth.service.js";
import { embedBatch, embeddingModelName, toPgVector } from "../modules/ingestion/embedder.js";
import { searchChunks, vectorLeg, type Caller } from "../modules/search/search.service.js";
import { rerank, MIN_SCORE } from "../modules/search/reranker.js";
import { DOCS, ANSWERABLE as TUNING_Q, UNANSWERABLE as TUNING_NONE } from "./dataset.js";
import { HOLDOUT_ANSWERABLE, HOLDOUT_UNANSWERABLE } from "./holdout.js";

const useHoldout = process.env.HOLDOUT === "1";
const ANSWERABLE = useHoldout ? HOLDOUT_ANSWERABLE : TUNING_Q;
const UNANSWERABLE = useHoldout ? HOLDOUT_UNANSWERABLE : TUNING_NONE;

if (env.EMBEDDER !== "local" || env.RERANKER !== "local") {
  throw new Error("Evaluation needs EMBEDDER=local and RERANKER=local");
}

async function seed(): Promise<{ caller: Caller; keyOf: Map<string, string> }> {
  const s = randomUUID().slice(0, 8);
  const reg = await registerOrg(`eval-${s}`, `eval-${s}@test.dev`, "Passw0rd!123");
  const userId: string = JSON.parse(
    Buffer.from(reg.token.split(".")[1]!, "base64url").toString()
  ).sub;

  const keys = Object.keys(DOCS);
  const vectors = await embedBatch(keys.map((k) => DOCS[k]!));
  const keyOf = new Map<string, string>();

  await withTenant(reg.orgId, async (c) => {
    for (const [i, key] of keys.entries()) {
      const content = DOCS[key]!;
      const hash = createHash("sha256").update(content).digest("hex");
      const docId = randomUUID();
      await c.query(
        `INSERT INTO documents
           (id, org_id, uploaded_by, title, filename, mime_type, content_hash, status)
         VALUES ($1,$2,$3,$4,$5,'text/plain',$6,'ready')`,
        [docId, reg.orgId, userId, key, `${key}.txt`, hash]
      );
      const r = await c.query(
        `INSERT INTO document_chunks
           (org_id, document_id, chunk_index, content, content_hash, min_role, embedding, embedding_model)
         VALUES ($1,$2,0,$3,$4,'viewer',$5::vector,$6) RETURNING id`,
        [reg.orgId, docId, content, hash, toPgVector(vectors[i]!), embeddingModelName()]
      );
      keyOf.set(r.rows[0].id, key);
    }
  });
  return { caller: { id: userId, orgId: reg.orgId, role: "viewer" }, keyOf };
}

async function vectorOnly(caller: Caller, q: string): Promise<string[]> {
  const [vec] = await embedBatch([q]);
  const rows = await withTenant(caller.orgId, (c) =>
    vectorLeg(c, toPgVector(vec!), caller.role, 5)
  );
  return rows.map((r) => r.id);
}

const percentile = (xs: number[], p: number) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1]!;
};

const { caller, keyOf } = await seed();

const methods: Record<string, (q: string) => Promise<string[]>> = {
  vector: (q) => vectorOnly(caller, q),
  hybrid: async (q) => (await searchChunks(caller, q, 20)).slice(0, 5).map((h) => h.id),
  "hybrid+rerank": async (q) =>
    (await rerank(q, await searchChunks(caller, q, 20), 5)).map((h) => h.id),
    "hybrid-any": async (q) =>
    (await searchChunks(caller, q, 20, "any")).slice(0, 5).map((h) => h.id),
  "hybrid-any+rerank": async (q) =>
    (await rerank(q, await searchChunks(caller, q, 20, "any"), 5)).map((h) => h.id),
};

// Load both models before timing anything.
for (const run of Object.values(methods)) await run("warm up question");

const table: Record<string, Record<string, string | number>> = {};
for (const [name, run] of Object.entries(methods)) {
  let top1 = 0, top5 = 0, reciprocal = 0;
  const times: number[] = [];
  const misses: string[] = [];
  for (const [q, expected] of ANSWERABLE) {
    const start = performance.now();
    const ids = await run(q);
    times.push(performance.now() - start);
    const rank = ids.findIndex((id) => keyOf.get(id) === expected) + 1;
    if (rank === 1) top1++; else misses.push(`${q} (rank ${rank || "none"})`);
    if (rank > 0) { top5++; reciprocal += 1 / rank; }
  }
  const n = ANSWERABLE.length;
  table[name] = {
    "Recall@1": (top1 / n).toFixed(3),
    "Recall@5": (top5 / n).toFixed(3),
    "MRR@5": (reciprocal / n).toFixed(3),
    "p50 ms": Math.round(percentile(times, 50)),
    "p95 ms": Math.round(percentile(times, 95)),
  };
  console.log(`\nNot ranked first by ${name}:`, misses);
}

// Sweep the cut-off and count how often full-text search matches anything.
const expectedScores: number[] = [];
const bestUnanswerable: number[] = [];
let ftsMatched = 0;

for (const [q, expected] of ANSWERABLE) {
  const shortlist = await searchChunks(caller, q, 20);
  if (shortlist.some((h) => h.fts_rank !== null)) ftsMatched++;
  const hits = await rerank(q, shortlist, 5);
  expectedScores.push(hits.find((h) => keyOf.get(h.id) === expected)?.rerank_score ?? -Infinity);
}
for (const q of UNANSWERABLE) {
  const hits = await rerank(q, await searchChunks(caller, q, 20), 5);
  bestUnanswerable.push(hits[0]?.rerank_score ?? -Infinity);
}

console.log(`\nDocuments: ${keyOf.size}, answerable: ${ANSWERABLE.length}, unanswerable: ${UNANSWERABLE.length}`);
console.table(table);
console.log(`Full-text matched something for ${ftsMatched}/${ANSWERABLE.length} questions`);
console.table(
  [-6, -8, -9, -10, -11].map((cutoff) => ({
    cutoff,
    "right chunk kept": `${expectedScores.filter((s) => s >= cutoff).length}/${ANSWERABLE.length}`,
    refused: `${bestUnanswerable.filter((s) => s < cutoff).length}/${UNANSWERABLE.length}`,
  }))
);
console.log(`Current cut-off: ${MIN_SCORE}`);
process.exit(0);