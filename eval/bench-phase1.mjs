import autocannon from "autocannon";

const BASE = "http://localhost:3000";
const j = (path, body, token) =>
  fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  }).then((r) => r.json());

const stamp = Date.now();
const org = await j("/auth/register-org", {
  orgName: `Bench ${stamp}`, email: `bench-${stamp}@test.com`, password: "password123",
});
const token = org.token;

// Seed 50 documents so the list endpoint has data
for (let i = 0; i < 50; i++) {
  const fd = new FormData();
  fd.append("file", new Blob([`benchmark document ${i}`], { type: "text/plain" }), "b.txt");
  fd.append("min_role", "viewer");
  await fetch(BASE + "/documents", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
}

const run = (title, opts) =>
  new Promise((resolve) => {
    const inst = autocannon({ url: BASE, duration: 15, connections: 20, ...opts, title }, (_e, r) => {
      console.log(`\n${title}`);
      console.log(`  req/s avg: ${r.requests.average}`);
      console.log(`  latency p50/p97.5/p99: ${r.latency.p50} / ${r.latency.p97_5} / ${r.latency.p99} ms`);
      console.log(`  2xx: ${r["2xx"]}  non-2xx: ${r.non2xx}  errors: ${r.errors}`);
      resolve(r);
    });
    autocannon.track(inst, { renderProgressBar: false });
  });

await run("GET /health", { requests: [{ method: "GET", path: "/health" }] });
await run("GET /documents (RLS + auth)", {
  requests: [{ method: "GET", path: "/documents?limit=20", headers: { Authorization: `Bearer ${token}` } }],
});
await run("GET /audit-logs", {
  requests: [{ method: "GET", path: "/audit-logs?limit=20", headers: { Authorization: `Bearer ${token}` } }],
});