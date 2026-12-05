import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import { app } from "../../app.js";
import { pool } from "../../db/pool.js";
import { withTenant } from "../../db/withTenant.js";

const uid = Date.now();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function registerOrg(name: string) {
  const r = await request(app).post("/auth/register-org")
    .send({ orgName: name, email: `admin-${name}-${uid}@test.com`, password: "password123" })
    .expect(201);
  return { token: r.body.token as string, orgId: r.body.orgId as string };
}

async function createUser(adminToken: string, role: "viewer" | "editor") {
  const email = `${role}-${Math.random().toString(36).slice(2, 8)}-${uid}@test.com`;
  await request(app).post("/users").set(bearer(adminToken))
    .send({ email, password: "password123", role }).expect(201);
  const r = await request(app).post("/auth/login").send({ email, password: "password123" }).expect(200);
  return r.body.token as string;
}

const upload = (token: string, minRole: string) =>
  request(app).post("/documents").set(bearer(token))
    .attach("file", Buffer.from("secret roadmap"), { filename: "a.txt", contentType: "text/plain" })
    .field("min_role", minRole);

let A: { token: string; orgId: string };
let B: { token: string; orgId: string };
let editorA: string;
let viewerA: string;
let docId: string;

beforeAll(async () => {
  A = await registerOrg("OrgA");
  B = await registerOrg("OrgB");
  editorA = await createUser(A.token, "editor");
  viewerA = await createUser(A.token, "viewer");
  const res = await upload(editorA, "editor").expect(201);
  docId = res.body.id;
});

describe("role-based visibility (inside one org)", () => {
  it("viewer cannot upload", async () => {
    await upload(viewerA, "viewer").expect(403);
  });
  it("editor cannot set min_role above own role", async () => {
    await upload(editorA, "admin").expect(403);
  });
  it("editor sees the editor-level document", async () => {
    const r = await request(app).get("/documents").set(bearer(editorA)).expect(200);
    expect(r.body.map((d: any) => d.id)).toContain(docId);
  });
  it("viewer does not see it in the list", async () => {
    const r = await request(app).get("/documents").set(bearer(viewerA)).expect(200);
    expect(r.body.map((d: any) => d.id)).not.toContain(docId);
  });
  it("viewer gets 404 (not 403) when fetching it directly", async () => {
    await request(app).get(`/documents/${docId}`).set(bearer(viewerA)).expect(404);
  });
  it("rejects disallowed file types with 415", async () => {
    await request(app).post("/documents").set(bearer(editorA))
      .attach("file", Buffer.from("x"), { filename: "a.png", contentType: "image/png" })
      .expect(415);
  });
});

describe("tenant isolation", () => {
  it("Org B admin cannot fetch Org A's document by id", async () => {
    await request(app).get(`/documents/${docId}`).set(bearer(B.token)).expect(404);
  });
  it("Org B admin's list does not include Org A's document", async () => {
    const r = await request(app).get("/documents").set(bearer(B.token)).expect(200);
    expect(r.body.map((d: any) => d.id)).not.toContain(docId);
  });
});

describe("Row-Level Security (the database itself enforces isolation)", () => {
  it("sanity: tenant A's context CAN see the document", async () => {
    const rows = await withTenant(A.orgId, async (c) => (await c.query("SELECT id FROM documents")).rows);
    expect(rows.map((r: any) => r.id)).toContain(docId);
  });
  it("a query with NO org filter, run as tenant B, still cannot see tenant A's rows", async () => {
    const rows = await withTenant(B.orgId, async (c) => (await c.query("SELECT id FROM documents")).rows);
    expect(rows.map((r: any) => r.id)).not.toContain(docId);
  });
  it("a query with no tenant context at all returns nothing (fails closed)", async () => {
    const { rows } = await pool.query("SELECT id FROM documents");
    expect(rows).toHaveLength(0);
  });
  it("tenant B cannot insert a row that belongs to tenant A", async () => {
  const { rows } = await pool.query("SELECT id FROM users WHERE org_id = $1 LIMIT 1", [B.orgId]);
  const realUser = rows[0].id;
  await expect(
    withTenant(B.orgId, (c) =>
      c.query(
        `INSERT INTO documents (org_id, uploaded_by, title, filename, mime_type, content_hash)
         VALUES ($1, $2, 'x', 'x', 'text/plain', repeat('a', 64))`, 
        [A.orgId, realUser]
      )
    )
  ).rejects.toThrow(/row-level security/);
});
});

describe("audit log", () => {
  it("records the upload", async () => {
    const rows = await withTenant(A.orgId, async (c) =>
      (await c.query("SELECT action FROM audit_logs WHERE resource_id = $1", [docId])).rows);
    expect(rows.map((r: any) => r.action)).toContain("document.upload");
  });
  it("cannot be modified by the application user", async () => {
    await expect(
      withTenant(A.orgId, (c) => c.query("UPDATE audit_logs SET action = 'tampered'"))
    ).rejects.toThrow(/permission denied/);
  });
});