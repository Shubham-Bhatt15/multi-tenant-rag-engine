import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import { app } from "../../app.js";
import { withTenant } from "../../db/withTenant.js";

const uid = Date.now();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function registerOrg(name: string) {
  const r = await request(app).post("/auth/register-org")
    .send({ orgName: name, email: `idem-${name}-${uid}@test.com`, password: "password123" })
    .expect(201);
  return { token: r.body.token as string, orgId: r.body.orgId as string };
}

async function createEditor(adminToken: string) {
  const email = `editor-${Math.random().toString(36).slice(2, 8)}-${uid}@test.com`;
  await request(app).post("/users").set(bearer(adminToken))
    .send({ email, password: "password123", role: "editor" }).expect(201);
  const r = await request(app).post("/auth/login").send({ email, password: "password123" }).expect(200);
  return r.body.token as string;
}

const upload = (token: string, key: string, content = "hello", minRole = "viewer", title?: string) => {
  const req = request(app).post("/documents").set(bearer(token)).set("Idempotency-Key", key)
    .attach("file", Buffer.from(content), { filename: "a.txt", contentType: "text/plain" })
    .field("min_role", minRole);
  return title ? req.field("title", title) : req;
};

let A: { token: string; orgId: string };
let B: { token: string; orgId: string };
let editorA: string;
let editorB: string;

beforeAll(async () => {
  A = await registerOrg("IdemA");
  B = await registerOrg("IdemB");
  editorA = await createEditor(A.token);
  editorB = await createEditor(B.token);
});

describe("idempotency keys", () => {
  it("replays the stored response for the same key and same body", async () => {
    const key = `${uid}-replay`;
    const first = await upload(editorA, key, "same content").expect(201);
    const second = await upload(editorA, key, "same content").expect(201);
    expect(second.body.id).toBe(first.body.id);
    expect(second.headers["idempotent-replay"]).toBe("true");
    expect(first.headers["idempotent-replay"]).toBeUndefined();
  });

  it("returns 422 when the same key is reused with a different body", async () => {
    const key = `${uid}-misuse`;
    await upload(editorA, key, "content one").expect(201);
    await upload(editorA, key, "content two").expect(422);
  });

  it("scopes keys per tenant (same key in two orgs both succeed)", async () => {
    const key = `${uid}-shared`;
    await upload(editorA, key, "x").expect(201);
    await upload(editorB, key, "x").expect(201);
  });

  it("handles concurrent identical requests without duplicates", async () => {
    const key = `${uid}-race`;
    const title = `race-${uid}`;
    const results = await Promise.all([
      upload(editorA, key, "race body", "viewer", title),
      upload(editorA, key, "race body", "viewer", title),
    ]);
    const statuses = results.map((r) => r.status);
    expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
    expect(statuses).toContain(201);

    const ids = results.filter((r) => r.status === 201).map((r) => r.body.id);
    expect(new Set(ids).size).toBe(1);

    const rows = await withTenant(A.orgId, async (c) =>
      (await c.query("SELECT id FROM documents WHERE title = $1", [title])).rows);
    expect(rows).toHaveLength(1);
  });

  it("releases the key after a failed request so the client can retry", async () => {
    const key = `${uid}-release`;
    await upload(editorA, key, "body", "admin").expect(403);     // editor can't set admin
    const retry = await upload(editorA, key, "body", "viewer").expect(201);
    expect(retry.body.id).toBeDefined();
  });

  it("creates only one document across replays", async () => {
    const key = `${uid}-once`;
    const title = `once-${uid}`;
    await upload(editorA, key, "once", "viewer", title).expect(201);
    await upload(editorA, key, "once", "viewer", title).expect(201);
    await upload(editorA, key, "once", "viewer", title).expect(201);
    const rows = await withTenant(A.orgId, async (c) =>
      (await c.query("SELECT id FROM documents WHERE title = $1", [title])).rows);
    expect(rows).toHaveLength(1);
  });

  it("rejects an over-long key with 400", async () => {
    await upload(editorA, "k".repeat(300)).expect(400);
  });

  
  it("works normally with no key", async () => {
    await request(app).post("/documents").set(bearer(editorA))
      .attach("file", Buffer.from("no key"), { filename: "a.txt", contentType: "text/plain" })
      .expect(201);
  });
});