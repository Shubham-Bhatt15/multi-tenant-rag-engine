import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import { Queue, Worker } from "bullmq";
import { app } from "../../app.js";
import { withTenant } from "../../db/withTenant.js";
import { baseConnection, type IngestionJobData } from "../../queue/ingestion.queue.js";
import { processIngestion } from "./ingestion.processor.js";
import { handleJobFailure } from "./ingestion.failure.js";
import { reconcilePending } from "./reconciler.js";
import { embedBatch, type EmbedFn } from "./embedder.js";

const uid = Date.now();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
let n = 0;
let A: { token: string; orgId: string };

beforeAll(async () => {
  const r = await request(app).post("/auth/register-org")
    .send({ orgName: "FailOrg", email: `fail-${uid}@test.com`, password: "password123" }).expect(201);
  A = { token: r.body.token, orgId: r.body.orgId };
});

async function upload(content: string, type = "text/plain") {
  const r = await request(app).post("/documents").set(bearer(A.token))
    .attach("file", Buffer.from(content), { filename: "a.txt", contentType: type })
    .field("min_role", "viewer").expect(201);
  return { documentId: r.body.id as string, orgId: A.orgId, jobRowId: r.body.ingestion_job_id as string };
}

async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timed out");
}

// Runs one job through a real BullMQ queue and worker, then returns the final DB state.
async function runJob(data: IngestionJobData, embed: EmbedFn, attempts = 3) {
  const name = `ing-fail-${uid}-${n++}`;
  const queue = new Queue<IngestionJobData>(name, {
    connection: baseConnection,
    defaultJobOptions: { attempts, backoff: { type: "exponential", delay: 50 } },
  });
  const worker = new Worker<IngestionJobData>(name, (job) => processIngestion(job.data, { embed }),
    { connection: { ...baseConnection, maxRetriesPerRequest: null }, concurrency: 1 });
  worker.on("failed", (job, err) => { handleJobFailure(job, err).catch(console.error); });
  try {
    await queue.add("ingest", data, { jobId: data.documentId });
    return await waitFor(async () => {
      const { rows } = await withTenant(data.orgId, (c) =>
        c.query("SELECT status, error FROM documents WHERE id = $1", [data.documentId]));
      return ["ready", "failed"].includes(rows[0].status) ? rows[0] : undefined;
    });
  } finally {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
  }
}

const jobRow = (data: IngestionJobData) =>
  withTenant(data.orgId, async (c) =>
    (await c.query("SELECT status, attempts, last_error FROM ingestion_jobs WHERE id = $1", [data.jobRowId])).rows[0]);
const dlqRows = (data: IngestionJobData) =>
  withTenant(data.orgId, async (c) =>
    (await c.query("SELECT attempts, error FROM ingestion_dlq WHERE document_id = $1", [data.documentId])).rows);

describe("ingestion failures", () => {
  it("retries a transient failure and then succeeds", { timeout: 30000 }, async () => {
    const data = await upload(`retry ${uid} `.repeat(200));
    let calls = 0;
    const flaky: EmbedFn = async (t) => {
      if (++calls <= 2) throw new Error("boom: transient");
      return embedBatch(t);
    };
    const doc = await runJob(data, flaky);
    expect(doc.status).toBe("ready");
    expect((await jobRow(data)).attempts).toBe(3);
    expect(await dlqRows(data)).toHaveLength(0);
  });

  it("moves a job to the DLQ after the last attempt", { timeout: 30000 }, async () => {
    const data = await upload(`dead ${uid} `.repeat(200));
    const doc = await runJob(data, async () => { throw new Error("boom: always"); });
    expect(doc.status).toBe("failed");
    const dlq = await waitFor(async () => { const r = await dlqRows(data); return r.length ? r : undefined; });
    expect(dlq).toHaveLength(1);
    expect(dlq[0].attempts).toBe(3);
    expect(dlq[0].error).toContain("boom: always");
    expect((await jobRow(data)).status).toBe("dead");
  });

  it("does not retry a permanent failure", { timeout: 30000 }, async () => {
    const data = await upload("%PDF-1.4", "application/pdf");
    const doc = await runJob(data, embedBatch);
    expect(doc.status).toBe("failed");
    expect(doc.error).toMatch(/Unsupported type/);
    const dlq = await waitFor(async () => { const r = await dlqRows(data); return r.length ? r : undefined; });
    expect(dlq[0].attempts).toBe(1);
  });
});

describe("reconciler", () => {
  it("re-enqueues documents stuck in pending", async () => {
    const data = await upload(`stuck ${uid}`);
    const seen: string[] = [];
    await reconcilePending({
      olderThanSec: 0, orgIds: [A.orgId],
      enqueue: async (d) => { seen.push(d.documentId); },
    });
    expect(seen).toContain(data.documentId);
  });
  it("ignores documents newer than the threshold", async () => {
    const data = await upload(`fresh ${uid}`);
    const seen: string[] = [];
    await reconcilePending({
      olderThanSec: 3600, orgIds: [A.orgId],
      enqueue: async (d) => { seen.push(d.documentId); },
    });
    expect(seen).not.toContain(data.documentId);
  });
});
