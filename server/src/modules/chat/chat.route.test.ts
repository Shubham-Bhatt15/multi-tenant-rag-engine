import { describe, it, expect } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { app } from "../../app.js";
import { withTenant } from "../../db/withTenant.js";
import { registerOrg } from "../auth/auth.service.js";
import { createUser } from "../users/users.service.js";
import { embedBatch, toPgVector } from "../ingestion/embedder.js";

const hash64 = () => randomUUID().replace(/-/g, "").repeat(2);
const subOf = (t: string): string =>
  JSON.parse(Buffer.from(t.split(".")[1]!, "base64url").toString()).sub;

async function makeOrg() {
  const s = randomUUID().slice(0, 8);
  const password = "Passw0rd!123";
  const reg = await registerOrg(`Org Chat ${s}`, `admin-chat-${s}@test.dev`, password);
  const email = `viewer-chat-${s}@test.dev`;
  await createUser({ id: subOf(reg.token), orgId: reg.orgId }, { email, password, role: "viewer" });
  const login = await request(app).post("/auth/login").send({ email, password });
  return { orgId: reg.orgId, adminToken: reg.token, viewerToken: login.body.token as string };
}

async function seed(orgId: string, userId: string, role: "viewer" | "admin") {
  const docId = randomUUID();
  const content = `zebrafish ${role} note`;
  const [vec] = await embedBatch([content]);
  await withTenant(orgId, async (c) => {
    await c.query(
      `INSERT INTO documents
         (id, org_id, uploaded_by, title, filename, mime_type, content_hash, min_role, storage_path)
       VALUES ($1,$2,$3,'seed','seed.txt','text/plain',$4,$5::user_role,'x.txt')`,
      [docId, orgId, userId, hash64(), role]
    );
    await c.query(
      `INSERT INTO document_chunks
         (org_id, document_id, chunk_index, content, content_hash, min_role, embedding, embedding_model)
       VALUES ($1,$2,0,$3,$4,$5::user_role,$6::vector,'test')`,
      [orgId, docId, content, hash64(), role, toPgVector(vec!)]
    );
  });
  return docId;
}

const ask = (token: string) =>
  request(app).post("/chat").set({ Authorization: `Bearer ${token}` }).send({ question: "zebrafish" });

describe("POST /chat", () => {
  it("rejects a request with no token", async () => {
    await request(app).post("/chat").send({ question: "zebrafish" }).expect(401);
  });

  it("never lists an admin document as a viewer's source", async () => {
    const org = await makeOrg();
    const open = await seed(org.orgId, subOf(org.adminToken), "viewer");
    const secret = await seed(org.orgId, subOf(org.adminToken), "admin");

    const admin = await ask(org.adminToken).expect(200);
    const viewer = await ask(org.viewerToken).expect(200);

    expect(admin.text).toContain(secret); // control: the admin does get it
    expect(viewer.text).toContain(open);
    expect(viewer.text).not.toContain(secret);
    expect(viewer.text).toContain("fake answer");
  });

  it("refuses without calling the model when there are no sources", async () => {
    const org = await makeOrg();
    const r = await ask(org.viewerToken).expect(200);

    expect(r.text).toContain("do not have enough information");
    expect(r.text).not.toContain("fake answer");
  });
});