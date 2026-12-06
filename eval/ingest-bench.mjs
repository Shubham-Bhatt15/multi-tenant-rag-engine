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
const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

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

// ---- http helpers ----------------------------------------------------------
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

// ---- run ---------------------------------------------------------------
const suffix = randomUUID().slice(0, 8);
const reg = await http("/auth/register-org", {
  method: "POST",
  json: { orgName: `bench-${suffix}`, email: `bench-${suffix}@test.dev`, password: "Passw0rd!123" },
});
if (reg.status >= 300 || !reg.body.token) {
  console.error("register-org failed:", reg.status, reg.body, "\nFix the field names at the top of the script.");
  process.exit(1);
}
const { token, orgId } = reg.body;

// build the corpus
const texts = [];
for (let i = 0; i < N; i++) {
  const isDup = texts.length > 0 && rnd() < DUP;
  texts.push(isDup ? variantOf(texts[Math.floor(rnd() * texts.length)], i) : uniqueText(`u${i}`));
}

// upload (sequential, so rate limits and idempotency behave like a real client)
const start = Date.now();
const docs = [];
for (let i = 0; i < N; i++) {
  const form = new FormData();
  form.append("file", new Blob([texts[i]], { type: "text/plain" }), `bench-${i}.txt`);
  form.append("title", `bench ${i}`);
  const t0 = Date.now();
  const r = await http("/documents", { method: "POST", token, form });
  if (r.status >= 300) { console.error("upload failed", i, r.status, r.body); process.exit(1); }
  docs.push({ id: r.body.id, t0, done: null, status: "pending" });
}
const uploadedAt = Date.now();

// wait until every document is ready or failed
const deadline = Date.now() + 10 * 60 * 1000;
while (docs.some((d) => d.done === null) && Date.now() < deadline) {
  await Promise.all(docs.filter((d) => d.done === null).map(async (d) => {
    const r = await http(`/documents/${d.id}/ingestion`, { token });
    if (r.status === 200 && (r.body.status === "ready" || r.body.status === "failed")) {
      d.done = Date.now(); d.status = r.body.status;
    }
  }));
  await sleep(300);
}
const end = Date.now();

// ---- report ---------------------------------------------------------------
const finished = docs.filter((d) => d.done !== null);
const lat = finished.map((d) => d.done - d.t0);
const totalSec = (end - start) / 1000;
console.log("\n=== Ingestion benchmark ===");
console.log(`docs: ${N}  dup ratio: ${DUP}  doc size: ~${TARGET_BYTES} bytes`);
console.log(`ready: ${finished.filter((d) => d.status === "ready").length}  failed: ${finished.filter((d) => d.status === "failed").length}  timed out: ${docs.length - finished.length}`);
console.log(`upload phase: ${((uploadedAt - start) / 1000).toFixed(2)} s`);
console.log(`total (upload -> all ready): ${totalSec.toFixed(2)} s`);
console.log(`throughput: ${(finished.length / totalSec).toFixed(2)} docs/s`);
console.log(`latency upload->ready  p50: ${pct(lat, 50)} ms   p95: ${pct(lat, 95)} ms   max: ${Math.max(...lat)} ms`);
console.log(`\norgId: ${orgId}`);
console.log("Dedup numbers: run this from the repo root:");
console.log(`docker compose exec postgres psql -U postgres -d knowledge -c "SELECT count(*) AS jobs, sum(chunks_total) AS chunks, sum(chunks_reused) AS reused, round(100.0*sum(chunks_reused)/nullif(sum(chunks_total),0),1) AS reused_pct FROM ingestion_jobs WHERE org_id='${orgId}';"`);