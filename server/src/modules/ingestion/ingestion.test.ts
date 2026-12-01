import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { app } from "../../app.js";
import { withTenant } from "../../db/withTenant.js";
import { ingestionQueue } from "../../queue/ingestion.queue.js";
import { processIngestion } from "./ingestion.processor.js";

const uid = Date.now();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const body = Array.from({ length: 80 }, (_, i) => `Sentence ${i} about topic ${uid}-${i}.`).join(" ");

async function setup(name: string) {
  const r = await request(app).post("/auth/register-org")
    .send({ orgName: name, email: `ing-${name}-${uid}@test.com`, password: "password123" }).expect(201);
  return { token: r.body.token as string, orgId: r.body.orgId as string };
}

async function uploadDoc(token: string, orgId: string, content: string) {
  const r = await request(app).post("/documents").set(bearer(token))
    .attach("file", Buffer.from(content), { filename: "a.txt", contentType: "text/plain" })
    .field("min_role", "viewer").expect(201);
  return { documentId: r.body.id as string, orgId, jobRowId: r.body.ingestion_job_id as string };
}

let A: { token: string; orgId: string };
let B: { token: string; orgId: string };

beforeAll(async () => {
  A = await setup("IngA");
  B = await setup("IngB");
});

afterAll(async () => {
  await ingestionQueue.close();
});

describe("ingestion processor", () => {
  it("chunks, embeds, and marks the document ready", async () => {
    const job = await uploadDoc(A.token, A.orgId, body);
    const stats = await processIngestion(job);
    expect(stats.chunksTotal).toBeGreaterThan(1);
    expect(stats.chunksReused).toBe(0);

    const { rows } = await withTenant(A.orgId, (c) =>
      c.query(
        "SELECT count(*)::int AS n, min(vector_dims(embedding)) AS d FROM document_chunks WHERE document_id = $1",
        [job.documentId]
      ));
    expect(rows[0].n).toBe(stats.chunksTotal);
    expect(rows[0].d).toBe(384);

    const doc = await request(app).get(`/documents/${job.documentId}`).set(bearer(A.token)).expect(200);
    expect(doc.body.status).toBe("ready");
  });

  it("reuses embeddings when the same content is uploaded again in the same org", async () => {
    const job = await uploadDoc(A.token, A.orgId, body);
    const stats = await processIngestion(job);
    expect(stats.embedded).toBe(0);
    expect(stats.chunksReused).toBe(stats.chunksTotal);
  });

  it("never reuses embeddings across tenants", async () => {
    const job = await uploadDoc(B.token, B.orgId, body);
    const stats = await processIngestion(job);
    expect(stats.chunksReused).toBe(0);
  });

  it("is idempotent: processing the same job twice leaves one set of chunks", async () => {
    const job = await uploadDoc(A.token, A.orgId, `${body} extra ${uid}`);
    const first = await processIngestion(job);
    await processIngestion(job);
    const { rows } = await withTenant(A.orgId, (c) =>
      c.query("SELECT count(*)::int AS n FROM document_chunks WHERE document_id = $1", [job.documentId]));
    expect(rows[0].n).toBe(first.chunksTotal);
  });

  it("fails permanently on an unsupported type", async () => {
    const r = await request(app).post("/documents").set(bearer(A.token))
      .attach("file", Buffer.from("%PDF-1.4"), { filename: "a.pdf", contentType: "application/pdf" })
      .field("min_role", "viewer").expect(201);
    await expect(
      processIngestion({ documentId: r.body.id, orgId: A.orgId, jobRowId: r.body.ingestion_job_id })
    ).rejects.toThrow(/Unsupported type/);
  });
});