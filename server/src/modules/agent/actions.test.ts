import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { app } from "../../app.js";
import { withTenant } from "../../db/withTenant.js";
import { registerOrg } from "../auth/auth.service.js";
import { createUser } from "../users/users.service.js";

const subOf = (t: string): string =>
  JSON.parse(Buffer.from(t.split(".")[1]!, "base64url").toString()).sub;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

let orgId: string;
let admin: string;
let editor: string;
let viewer: string;

async function login(role: "editor" | "viewer", s: string) {
  const email = `${role}-act-${s}@test.dev`;
  const password = "Passw0rd!123";
  await createUser({ id: subOf(admin), orgId }, { email, password, role });
  const r = await request(app).post("/auth/login").send({ email, password });
  return r.body.token as string;
}

beforeAll(async () => {
  const s = randomUUID().slice(0, 8);
  const reg = await registerOrg(`Org Act ${s}`, `admin-act-${s}@test.dev`, "Passw0rd!123");
  orgId = reg.orgId;
  admin = reg.token;
  editor = await login("editor", s);
  viewer = await login("viewer", s);
});

async function seedDoc() {
  const id = randomUUID();
  await withTenant(orgId, (c) => c.query(
    `INSERT INTO documents (id, org_id, uploaded_by, title, filename, mime_type, content_hash)
     VALUES ($1,$2,$3,'seed','seed.txt','text/plain',$4)`,
    [id, orgId, subOf(admin), randomUUID().replace(/-/g, "").repeat(2)]
  ));
  return id;
}

const exists = async (id: string) =>
  (await withTenant(orgId, (c) => c.query("SELECT 1 FROM documents WHERE id = $1", [id]))).rowCount === 1;

const ask = (token: string, documentId: string) =>
  request(app).post("/actions").set(auth(token)).send({ tool: "delete_document", args: { documentId } });

const review = (token: string, id: string, decision: "approve" | "reject") =>
  request(app).post(`/actions/${id}/review`).set(auth(token)).send({ decision });

describe("approval workflow", () => {
  it("blocks a viewer from requesting and an editor from approving", async () => {
    const doc = await seedDoc();
    await ask(viewer, doc).expect(403);
    const a = await ask(editor, doc).expect(202);
    await review(editor, a.body.id, "approve").expect(403);
    expect(await exists(doc)).toBe(true);
  });

  it("deletes only after an admin approves", async () => {
    const doc = await seedDoc();
    const a = await ask(editor, doc).expect(202);
    expect(await exists(doc)).toBe(true);

    const r = await review(admin, a.body.id, "approve").expect(200);
    expect(r.body.status).toBe("EXECUTED");
    expect(await exists(doc)).toBe(false);
  });

  it("keeps the document when rejected", async () => {
    const doc = await seedDoc();
    const a = await ask(editor, doc).expect(202);
    await review(admin, a.body.id, "reject").expect(200);
    await review(admin, a.body.id, "approve").expect(409);
    expect(await exists(doc)).toBe(true);
  });

  it("lets only one of two simultaneous approvals through", async () => {
    const doc = await seedDoc();
    const a = await ask(editor, doc).expect(202);
    const both = await Promise.all([
      review(admin, a.body.id, "approve"),
      review(admin, a.body.id, "approve"),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });
  
    const tell = (token: string, message: string) =>
    request(app).post("/agent").set(auth(token)).send({ message });

    it("agent refuses a viewer's delete", async () => {
        const doc = await seedDoc();
        await tell(viewer, `delete ${doc}`).expect(403);
        expect(await exists(doc)).toBe(true);
    });

    it("agent only queues an editor's delete", async () => {
        const doc = await seedDoc();
        const r = await tell(editor, `delete ${doc}`).expect(202);
        expect(r.body.action.status).toBe("PENDING_APPROVAL");
        expect(await exists(doc)).toBe(true);
    });
    it("shows pending actions to admins only, until reviewed", async () => {
        const doc = await seedDoc();
        const a = await ask(editor, doc).expect(202);
        const list = () => request(app).get("/actions").set(auth(admin)).expect(200);
        const ids = (r: { body: { actions: { id: string }[] } }) => r.body.actions.map((x) => x.id);

        await request(app).get("/actions").set(auth(editor)).expect(403);
        expect(ids(await list())).toContain(a.body.id);

        await review(admin, a.body.id, "reject").expect(200);
        expect(ids(await list())).not.toContain(a.body.id);
    });
});