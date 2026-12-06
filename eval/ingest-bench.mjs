// eval/ingest-bench.mjs
// Usage (API and worker both running):
//   node eval/ingest-bench.mjs --docs 50 --dup 0      (all unique)
//   node eval/ingest-bench.mjs --docs 50 --dup 0.5    (half are near-duplicates)
import { randomUUID } from "node:crypto";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]]] : a), []),
);
const N = Number(args.docs ?? 50);
const DUP = Number(args.dup ?? 0);
const BASE = process.env.API_URL ?? "http://localhost:3000";
const TARGET_BYTES = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- synthetic text -------------------------------------------------------
const WORDS = ("alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa " +
  "quebec romeo sierra tango uniform victor whiskey xray yankee zulu").split(" ");
let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

function uniqueText(tag) {
  let out = `Document ${tag}. `;
  while (out.length < TARGET_BYTES) {
    const w = Array.from({ length: 12 }, () => WORDS[Math.floor(rnd() * WORDS.length)]).join(" ");
    out += `${w} ref-${Math.floor(rnd() * 1e9)}. `;
  }
  return out.slice(0, TARGET_BYTES);
}

// near-duplicate: same body, only the last ~300 chars differ, so most chunks hash the same
function variantOf(base, tag) {
  return base.slice(0, TARGET_BYTES - 300) + ` Variant ${tag} ` + uniqueText(`tail-${tag}`).slice(0, 280);
}

// ---- http helper -----------------------------------------------------------
async function http(path, { method = "GET", token, json, form } = {}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    let res;
    try {
      res = await fetch(BASE + path, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(json ? { "Content-Type": "application/json" } : {}),
          ...(form ? { "Idempotency-Key": randomUUID() } : {}),
        },
        body: json ? JSON.stringify(json) : form,
      });
    } catch {
      await sleep(300); // network blip: retry
      continue;
    }
    if (res.status === 429) { await sleep(500 * (attempt + 1)); continue; }
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }
  return { status: 0, body: {} };
}

// ---- register a throwaway org ----------------------------------------------
const suffix = randomUUID().slice(0, 8);
const reg = await http("/auth/register-org", {
  method: "POST",
  json: { orgName: `bench-${suffix}`, email: `bench-${suffix}@test.dev`, password: "Passw0rd!123" },
});
if (reg.status === 0) {
  console.error(`Cannot reach ${BASE}. Is the API running?`);
  process.exit(1);
}
if (reg.status >= 300 || !reg.body.token) {
  console.error("register-org failed:", reg.status, reg.body, "\nCheck the field names at the top of the script.");
  process.exit(1);
}
const { token, orgId } = reg.body;

// ---- build the corpus -------------------------------------------------------
const texts = [];
for (let i = 0; i < N; i++) {
  const isDup = texts.length > 0 && rnd() < DUP;
  texts.push(isDup ? variantOf(texts[Math.floor(rnd() * texts.length)], i) : uniqueText(`u${i}`));
}

// ---- upload (sequential, like a real client) ---------------------------------
const start = Date.now();
const ids = [];
for (let i = 0; i < N; i++) {
  const form = new FormData();
  form.append("file", new Blob([texts[i]], { type: "text/plain" }), `bench-${i}.txt`);
  form.append("title", `bench ${i}`);
  const r = await http("/documents", { method: "POST", token, form });
  if (r.status >= 300) { console.error("upload failed", i, r.status, r.body); process.exit(1); }
  ids.push(r.body.id);
}
const uploadedAt = Date.now();

// ---- wait for completion with LIGHT polling -----------------------------------
// One list request per second. The old per-document polling (up to N requests every
// 300 ms) competed with the worker and inflated the measured time by ~25 s.
const idSet = new Set(ids);
const states = new Map(); // id -> status
let mode = "list";
const deadline = Date.now() + 10 * 60 * 1000;

async function pollOnce() {
  if (mode === "list") {
    const r = await http(`/documents?limit=${Math.min(N, 100)}`, { token });
    const rows = Array.isArray(r.body) ? r.body : (r.body.items ?? r.body.documents ?? null);
    if (r.status === 200 && rows) {
      for (const d of rows) if (idSet.has(d.id)) states.set(d.id, d.status);
      return;
    }
    console.warn(`GET /documents did not return a usable list (status ${r.status}); falling back to per-document polling every 2 s`);
    mode = "single";
  }
  for (const id of ids) {
    const s = states.get(id);
    if (s === "ready" || s === "failed") continue;
    const r = await http(`/documents/${id}/ingestion`, { token });
    if (r.status === 200) states.set(id, r.body.status);
  }
}

const isDone = () => ids.every((id) => ["ready", "failed"].includes(states.get(id)));
while (!isDone() && Date.now() < deadline) {
  await pollOnce();
  if (isDone()) break;
  await sleep(mode === "list" ? 1000 : 2000);
}
const end = Date.now();

// ---- report ---------------------------------------------------------------
const count = (s) => ids.filter((id) => states.get(id) === s).length;
const ready = count("ready");
const failed = count("failed");
const timedOut = N - ready - failed;
const clientSec = (end - start) / 1000;

console.log("\n=== Ingestion benchmark ===");
console.log(`docs: ${N}  dup ratio: ${DUP}  doc size: ~${TARGET_BYTES} bytes`);
console.log(`ready: ${ready}  failed: ${failed}  timed out: ${timedOut}`);
console.log(`upload phase: ${((uploadedAt - start) / 1000).toFixed(2)} s`);
console.log(`client-observed total: ${clientSec.toFixed(2)} s  (upper bound, includes <= 1 s poll lag)`);
console.log(`\norgId: ${orgId}`);
console.log("\nGround truth from DB timestamps. Run BEFORE the next Clean, from the repo root:");
console.log(`docker compose exec postgres psql -U postgres -d knowledge -c "SELECT count(*) AS jobs, round(extract(epoch FROM (max(updated_at) - min(created_at)))::numeric,1) AS drain_s, round(${N}/nullif(extract(epoch FROM (max(updated_at) - min(created_at))),0)::numeric,2) AS docs_per_s, sum(chunks_total) AS chunks, sum(chunks_reused) AS reused, round(100.0*sum(chunks_reused)/nullif(sum(chunks_total),0),1) AS reused_pct FROM ingestion_jobs WHERE org_id='${orgId}';"`);