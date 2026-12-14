import { DOCS } from "./dataset.js";

const BASE = "http://localhost:3000";
const run = Date.now();
let token = "";

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${await res.text()}`);
  return res;
}

async function setup() {
  const reg = await api("/auth/register-org", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orgName: `bench-load-${run}`, email: `load-${run}@test.dev`, password: "Passw0rd!123" }),
  });
  token = ((await reg.json()) as { token: string }).token;

  const ids: string[] = [];
  for (const [key, text] of Object.entries(DOCS)) {
    const form = new FormData();
    form.append("min_role", "viewer");
    form.append("file", new Blob([text], { type: "text/plain" }), `${key}.txt`);
    const r = await api("/documents", { method: "POST", body: form });
    ids.push(((await r.json()) as { id: string }).id);
  }
  for (const id of ids) {
    for (let tries = 0; ; tries++) {
      const d = (await (await api(`/documents/${id}`)).json()) as { status: string };
      if (d.status === "ready") break;
      if (tries > 120) throw new Error("Ingestion did not finish. Is the worker running?");
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

async function phase(label: string, total: number, concurrency: number, query: (i: number) => string, expected: "HIT" | "MISS") {
  const times: number[] = [];
  let next = 0, wrongCache = 0;
  const started = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < total) {
      const q = query(next++);
      const t = performance.now();
      const res = await api(`/search?q=${encodeURIComponent(q)}&limit=5`);
      await res.text();
      times.push(performance.now() - t);
      if (res.headers.get("x-cache") !== expected) wrongCache++;
    }
  }));
  const seconds = (performance.now() - started) / 1000;
  times.sort((a, b) => a - b);
  const pct = (p: number) => Math.round(times[Math.ceil((p / 100) * times.length) - 1]!);
  return { phase: label, concurrency, requests: total, "p50 ms": pct(50), "p95 ms": pct(95), "req/s": Math.round(total / seconds), wrongCache };
}

await setup();
await api("/search?q=warm+up");

const rows = [];
for (const c of [1, 10, 25]) {
  // A unique suffix per request forces a cache miss.
  rows.push(await phase("miss", 100, c, (i) => `how many vacation days do I get ${run}-${c}-${i}`, "MISS"));
  const cached = (i: number) => `how do I get my money back ${run}-${c}-hit-${i % 10}`;
  for (let i = 0; i < 10; i++) await api(`/search?q=${encodeURIComponent(cached(i))}&limit=5`);
  rows.push(await phase("hit", 100, c, cached, "HIT"));
}
console.table(rows);