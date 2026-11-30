import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import { app } from "../../app.js";

const uid = Date.now();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function registerOrg(name: string) {
  const r = await request(app).post("/auth/register-org")
    .send({ orgName: name, email: `audit-${name}-${uid}@test.com`, password: "password123" })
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

let A: { token: string; orgId: string };
let B: { token: string; orgId: string };
let viewerA: string;

beforeAll(async () => {
  A = await registerOrg("AuditA");
  B = await registerOrg("AuditB");
  viewerA = await createUser(A.token, "viewer");
  const editor = await createUser(A.token, "editor");
  for (let i = 0; i < 3; i++) {
    await request(app).post("/documents").set(bearer(editor))
      .attach("file", Buffer.from(`doc ${i}`), { filename: "a.txt", contentType: "text/plain" })
      .expect(201);
  }
});

describe("GET /audit-logs", () => {
  it("lets an admin see audit entries", async () => {
    const r = await request(app).get("/audit-logs").set(bearer(A.token)).expect(200);
    const actions = r.body.items.map((i: any) => i.action);
    expect(actions).toContain("document.upload");
    expect(actions).toContain("user.create");
  });

  it("forbids viewers with 403", async () => {
    await request(app).get("/audit-logs").set(bearer(viewerA)).expect(403);
  });

  it("requires authentication", async () => {
    await request(app).get("/audit-logs").expect(401);
  });

  it("never shows another org's entries", async () => {
    const a = await request(app).get("/audit-logs").set(bearer(A.token)).expect(200);
    const b = await request(app).get("/audit-logs").set(bearer(B.token)).expect(200);
    const aIds = new Set(a.body.items.map((i: any) => i.id));
    expect(b.body.items.some((i: any) => aIds.has(i.id))).toBe(false);
  });

  it("filters by action", async () => {
    const r = await request(app).get("/audit-logs?action=document.upload").set(bearer(A.token)).expect(200);
    expect(r.body.items.length).toBeGreaterThan(0);
    expect(r.body.items.every((i: any) => i.action === "document.upload")).toBe(true);
  });

  it("paginates with a cursor and pages do not overlap", async () => {
    const p1 = await request(app).get("/audit-logs?limit=2").set(bearer(A.token)).expect(200);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).toBeTruthy();

    const p2 = await request(app).get(`/audit-logs?limit=2&before=${p1.body.nextCursor}`)
      .set(bearer(A.token)).expect(200);
    const ids1 = p1.body.items.map((i: any) => i.id);
    const ids2 = p2.body.items.map((i: any) => i.id);
    expect(ids2.some((id: string) => ids1.includes(id))).toBe(false);
    expect(BigInt(ids2[0])).toBeLessThan(BigInt(ids1[ids1.length - 1]));
  });

  it("rejects a bad cursor with 400", async () => {
    await request(app).get("/audit-logs?before=abc").set(bearer(A.token)).expect(400);
  });
});