import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { app } from "../../app.js";
import { env } from "../../config/env.js";
import { withTenant } from "../../db/withTenant.js";
import { registerOrg } from "../auth/auth.service.js";
import { createUser } from "../users/users.service.js";
import { embedBatch, toPgVector } from "../ingestion/embedder.js";

type Org = { orgId: string; adminToken: string; viewerToken: string };
type Hit = {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  vec_rank: number | null;
  fts_rank: number | null;
  rrf: number;
  rerank_score: number;
};

let A: Org;
let B: Org;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

// SQL as app_user inside a tenant (RLS applies, same as production)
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
  await createUser(
    { id: subOf(reg.token), orgId: reg.orgId },
    { email: viewerEmail, password, role: "viewer" }
  );
  const login = await request(app).post("/auth/login").send({ email: viewerEmail, password });
  return { orgId: reg.orgId, adminToken: reg.token, viewerToken: login.body.token };
}

const hash64 = () => randomUUID().replace(/-/g, "").repeat(2); // 64 hex chars

// one document with 3 chunks of the given role, all containing "zebrafish"
async function seedChunks(org: Org, role: "viewer" | "admin") {
  const docId = randomUUID();
  await q(
    org.orgId,
    `INSERT INTO documents
       (id, org_id, uploaded_by, title, filename, mime_type, content_hash, min_role, storage_path)
     VALUES ($1,$2,$3,'seed','seed.txt','text/plain',$4,$5::user_role,'x.txt')`,
    [docId, org.orgId, subOf(org.adminToken), hash64(), role]
  );
  for (let i = 0; i < 3; i++) {
    const content = `zebrafish ${role} chunk ${i}`;
    const [vec] = await embedBatch([content]);
    await q(
      org.orgId,
      `INSERT INTO document_chunks
         (org_id, document_id, chunk_index, content, content_hash, min_role, embedding, embedding_model)
       VALUES ($1,$2,$3,$4,$5,$6::user_role,$7::vector,'test')`,
      [org.orgId, docId, i, content, hash64(), role, toPgVector(vec!)]
    );
  }
}

async function rolesOf(orgId: string, ids: string[]): Promise<string[]> {
  const r = await q(
    orgId,
    "SELECT min_role FROM document_chunks WHERE id = ANY($1::uuid[])",
    [ids]
  );
  return r.rows.map((row: { min_role: string }) => row.min_role);
}

beforeAll(async () => {
  if (env.EMBEDDER !== "fake") throw new Error("Set EMBEDDER=fake for tests");
  A = await makeOrg("A");
  B = await makeOrg("B");
  await seedChunks(A, "viewer");
  await seedChunks(A, "admin");
});

const search = (token: string, term = "zebrafish") =>
  request(app).get("/search").query({ q: term }).set(auth(token));

describe("GET /search", () => {
  it("rejects a request with no token", async () => {
    await request(app).get("/search").query({ q: "zebrafish" }).expect(401);
  });

  it("rejects a missing query with 400", async () => {
    await request(app).get("/search").set(auth(A.viewerToken)).expect(400);
  });

  it("viewer gets only viewer chunks", async () => {
    const r = await search(A.viewerToken).expect(200);
    const hits = r.body.hits as Hit[];

    expect(hits.length).toBe(3);
    expect(hits.every((h) => h.content.includes("viewer"))).toBe(true);

    const roles = await rolesOf(A.orgId, hits.map((h) => h.id));
    expect(roles.length).toBe(3);
    expect(roles.every((role) => role === "viewer")).toBe(true);
  });

   it("admin sees both roles", async () => {
    const r = await search(A.adminToken).expect(200);
    const hits = r.body.hits as Hit[];

    expect(r.body.answerable).toBe(true);
    expect(hits.length).toBe(6);
    expect(hits.every((h) => h.fts_rank !== null)).toBe(true);

    const roles = await rolesOf(A.orgId, hits.map((h) => h.id));
    expect(roles.filter((role) => role === "viewer").length).toBe(3);
    expect(roles.filter((role) => role === "admin").length).toBe(3);
  });

   it("another org gets nothing", async () => {
    const r = await search(B.adminToken).expect(200);
    expect(r.body.hits).toEqual([]);
    expect(r.body.answerable).toBe(false);
  });
  
  it("returns results in rerank score order", async () => {
    const r = await search(A.adminToken, "zebrafish admin").expect(200);
    const scores = (r.body.hits as Hit[]).map((h) => h.rerank_score);

    expect(scores.length).toBe(6);
    expect(scores.every((s) => typeof s === "number")).toBe(true);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });
});