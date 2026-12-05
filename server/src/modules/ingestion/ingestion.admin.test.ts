import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { app } from "../../app.js";
import { withTenant } from "../../db/withTenant.js";
import { registerOrg } from "../auth/auth.service.js";
import { createUser } from "../users/users.service.js";
import { ingestionQueue } from "../../queue/ingestion.queue.js";
import { handleJobFailure } from "./ingestion.failure.js";

type Org = { orgId: string; adminToken: string; viewerToken: string };
let A: Org, B: Org;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

// run SQL as app_user inside a tenant (RLS applies, same as production)
const q = (orgId: string, sql: string, params: unknown[] = []) =>
  withTenant(orgId, (c) => c.query(sql, params));

function subOf(token: string): string {
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).sub;
}

async function makeOrg(label: string): Promise<Org> {
  const s = randomUUID().slice(0, 8);
  const password = "Passw0rd!123";
  const l = label.toLowerCase();

  const reg = await registerOrg(`Org ${label} ${s}`, `admin-${l}-${s}@test.dev`, password);

  const viewerEmail = `viewer-${l}-${s}@test.dev`;
  await createUser({ id: subOf(reg.token), orgId: reg.orgId },
    { email: viewerEmail, password, role: "viewer" });

  const login = await request(app).post("/auth/login").send({ email: viewerEmail, password });

  return { orgId: reg.orgId, adminToken: reg.token, viewerToken: login.body.token };
} 

async function seedFailedDoc(orgId: string, uploadedBy: string) {
  const docId = randomUUID(), jobId = randomUUID(), dlqId = randomUUID();
  await q(orgId,
  `INSERT INTO documents
     (id, org_id, uploaded_by, title, filename, mime_type, content_hash, status, min_role, storage_path)
   VALUES ($1,$2,$3,'seed','seed.txt','text/plain',$4,'failed','viewer','x.txt')`,
  [docId, orgId, uploadedBy, "a".repeat(64)]);
  await q(orgId,
    `INSERT INTO ingestion_jobs (id, org_id, document_id, status, attempts, last_error)
     VALUES ($1,$2,$3,'dead',4,'boom')`, [jobId, orgId, docId]);
  await q(orgId,
    `INSERT INTO ingestion_dlq (id, org_id, document_id, job_id, payload, error, attempts)
     VALUES ($1,$2,$3,$4,$5::jsonb,'boom',4)`,
    [dlqId, orgId, docId, jobId, JSON.stringify({ documentId: docId, orgId, jobRowId: jobId })]);
  return { docId, jobId, dlqId };
}

beforeAll(async () => { A = await makeOrg("A"); B = await makeOrg("B"); });
afterAll(async () => { await ingestionQueue.obliterate({ force: true }).catch(() => {}); });

describe("ingestion status + DLQ", () => {
  it("status shows pending/waiting before the worker runs", async () => {
    const up = await request(app).post("/documents").set(auth(A.adminToken))
      .attach("file", Buffer.from("hello world"), "a.txt");
    const res = await request(app).get(`/documents/${up.body.id}/ingestion`).set(auth(A.adminToken));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("pending");
    expect(res.body.queue.state).toBe("waiting");
  });

  it("org B gets 404 on org A document status", async () => {
    const { docId } = await seedFailedDoc(A.orgId, subOf(A.adminToken));
    const res = await request(app).get(`/documents/${docId}/ingestion`).set(auth(B.adminToken));
    expect(res.status).toBe(404);
  });

  it("viewer gets 403 on DLQ list; admin gets 200", async () => {
    expect((await request(app).get("/admin/ingestion-dlq").set(auth(A.viewerToken))).status).toBe(403);
    expect((await request(app).get("/admin/ingestion-dlq").set(auth(A.adminToken))).status).toBe(200);
  });

  it("admin of org B never sees org A DLQ rows", async () => {
    const { dlqId } = await seedFailedDoc(A.orgId,subOf(A.adminToken));
    const res = await request(app).get("/admin/ingestion-dlq?limit=100").set(auth(B.adminToken));
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: any) => i.id)).not.toContain(dlqId);
  });

  it("bad cursor gives 400", async () => {
    const res = await request(app).get("/admin/ingestion-dlq?cursor=garbage").set(auth(A.adminToken));
    expect(res.status).toBe(400);
  });

  it("retry: 202, doc pending, job queued, retried_by set, second retry 409, audit row", async () => {
    const { docId, jobId, dlqId } = await seedFailedDoc(A.orgId, subOf(A.adminToken));
    const url = `/admin/ingestion-dlq/${dlqId}/retry`;

    const r1 = await request(app).post(url).set(auth(A.adminToken));
    expect(r1.status).toBe(202);

    const doc = await q(A.orgId, `SELECT status FROM documents WHERE id=$1`, [docId]);
    expect(doc.rows[0].status).toBe("pending");

    const jobRow = await q(A.orgId, `SELECT status FROM ingestion_jobs WHERE id=$1`, [jobId]);
    expect(jobRow.rows[0].status).toBe("queued");

    const dlqRow = await q(A.orgId, `SELECT retried_by FROM ingestion_dlq WHERE id=$1`, [dlqId]);
    expect(dlqRow.rows[0].retried_by).toBe(subOf(A.adminToken));

    expect((await request(app).post(url).set(auth(A.adminToken))).status).toBe(409);

    const audit = await q(A.orgId,
      `SELECT count(*)::int AS n FROM audit_logs WHERE action='ingestion.retry' AND resource_id=$1`, [docId]);
    expect(audit.rows[0].n).toBe(1);
  });

    it("concurrent retries: exactly one 202", async () => {
      const { dlqId } = await seedFailedDoc(A.orgId, subOf(A.adminToken));
      const url = `/admin/ingestion-dlq/${dlqId}/retry`;
      const server = app.listen(0);
      try {
        const rs = await Promise.all(
          Array.from({ length: 10 }, () => request(server).post(url).set(auth(A.adminToken))),
        );
        const statuses = rs.map((r) => r.status);
        expect(statuses.filter((s) => s === 202)).toHaveLength(1);
        expect(statuses.filter((s) => s === 409)).toHaveLength(9);
      } finally {
        server.close();
      }
    });
  it("retry replaces the existing job (old.remove() works)", async () => {
    const up = await request(app).post("/documents").set(auth(A.adminToken))
      .attach("file", Buffer.from("retry me"), "r.txt");
    const docId: string = up.body.id;

    const before = await ingestionQueue.getJob(docId);
    expect(before).toBeTruthy();
    const beforeTs = before!.timestamp;

    const j = await q(A.orgId, `SELECT id FROM ingestion_jobs WHERE document_id = $1`, [docId]);
    const jobId: string = j.rows[0].id;
    const dlqId = randomUUID();
    await q(A.orgId,
      `INSERT INTO ingestion_dlq (id, org_id, document_id, job_id, payload, error, attempts)
       VALUES ($1,$2,$3,$4,$5::jsonb,'boom',4)`,
      [dlqId, A.orgId, docId, jobId, JSON.stringify({ documentId: docId, orgId: A.orgId, jobRowId: jobId })]);

    await new Promise((r) => setTimeout(r, 20));

    const r = await request(app).post(`/admin/ingestion-dlq/${dlqId}/retry`).set(auth(A.adminToken));
    expect(r.status).toBe(202);

    const after = await ingestionQueue.getJob(docId);
    expect(after).toBeTruthy();
    expect(after!.timestamp).toBeGreaterThan(beforeTs); // replaced, not silently ignored
    expect(await after!.getState()).toBe("waiting");
  });

  it("a job that fails again after a retry creates a new DLQ row", async () => {
    const { docId, jobId, dlqId } = await seedFailedDoc(A.orgId, subOf(A.adminToken));
    const r = await request(app).post(`/admin/ingestion-dlq/${dlqId}/retry`).set(auth(A.adminToken));
    expect(r.status).toBe(202);

    const fakeJob = {
      data: { documentId: docId, orgId: A.orgId, jobRowId: jobId },
      attemptsMade: 4,
      opts: { attempts: 4 },
    } as any;
    await handleJobFailure(fakeJob, new Error("failed again"));

    const rows = await q(A.orgId,
      `SELECT count(*)::int AS n FROM ingestion_dlq WHERE document_id = $1`, [docId]);
    expect(rows.rows[0].n).toBe(2); // old NOT EXISTS guard gives 1
  });

  it("retry returns 409 when the DLQ row has no job row", async () => {
    const { dlqId, jobId } = await seedFailedDoc(A.orgId, subOf(A.adminToken));
    await q(A.orgId, `DELETE FROM ingestion_jobs WHERE id = $1`, [jobId]); // job_id becomes NULL
    const r = await request(app).post(`/admin/ingestion-dlq/${dlqId}/retry`).set(auth(A.adminToken));
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("no_job_row");
  });

    it("non-final failure resets document to pending without throwing", async () => {
    const up = await request(app).post("/documents").set(auth(A.adminToken))
      .attach("file", Buffer.from("transient"), "t.txt");
    const docId: string = up.body.id;
    const j = await q(A.orgId, `SELECT id FROM ingestion_jobs WHERE document_id = $1`, [docId]);

    const fakeJob = {
      data: { documentId: docId, orgId: A.orgId, jobRowId: j.rows[0].id },
      attemptsMade: 1,
      opts: { attempts: 4 },
    } as any;
    await handleJobFailure(fakeJob, new Error("transient boom"));

    const d = await q(A.orgId, `SELECT status, error FROM documents WHERE id=$1`, [docId]);
    expect(d.rows[0].status).toBe("pending");
    expect(d.rows[0].error).toBe("transient boom");
  });
});