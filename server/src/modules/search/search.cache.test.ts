import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { app } from "../../app.js";
import { env } from "../../config/env.js";
import { withTenant } from "../../db/withTenant.js";
import { registerOrg } from "../auth/auth.service.js";
import { createUser } from "../users/users.service.js";
import { embedBatch, toPgVector } from "../ingestion/embedder.js";
import { invalidateOrgSearch } from "./search.cache.js";

type Org = { orgId: string; adminToken: string; viewerToken: string };

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const q = (orgId: string, sql: string, params: unknown[] = []) =>
  withTenant(orgId, (c) => c.query(sql, params));
const hash64 = () => randomUUID().replace(/-/g, "").repeat(2);

function subOf(token: string): string {
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).sub;
}

async function makeOrg(): Promise<Org> {
  const s = randomUUID().slice(0, 8);
  const password = "Passw0rd!123";
  const reg = await registerOrg(`Org C ${s}`, `admin-c-${s}@test.dev`, password);
  const email = `viewer-c-${s}@test.dev`;
  await createUser({ id: subOf(reg.token), orgId: reg.orgId }, { email, password, role: "viewer" });
  const login = await request(app).post("/auth/login").send({ email, password });
  return { orgId: reg.orgId, adminToken: reg.token, viewerToken: login.body.token };
}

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

const search = (token: string) =>
  request(app).get("/search").query({ q: "zebrafish" }).set(auth(token)).expect(200);

beforeAll(() => {
  if (env.EMBEDDER !== "fake") throw new Error("Set EMBEDDER=fake for tests");
});

describe("search cache", () => {
  it("serves the second identical search from cache", async () => {
    const org = await makeOrg();
    await seedChunks(org, "viewer");

    const first = await search(org.viewerToken);
    const second = await search(org.viewerToken);

    expect(first.headers["x-cache"]).toBe("MISS");
    expect(second.headers["x-cache"]).toBe("HIT");
    expect(second.body).toEqual(first.body);
  });

  it("never serves an admin's cached results to a viewer", async () => {
    const org = await makeOrg();
    await seedChunks(org, "viewer");
    await seedChunks(org, "admin");

    const admin = await search(org.adminToken);
    const viewer = await search(org.viewerToken);

    expect(admin.body.hits.length).toBe(6);
    expect(viewer.headers["x-cache"]).toBe("MISS");
    expect(viewer.body.hits.length).toBe(3);
  });

  it("never serves one org's cached results to another org", async () => {
    const a = await makeOrg();
    const b = await makeOrg();
    await seedChunks(a, "viewer");

    await search(a.viewerToken);
    const other = await search(b.viewerToken);

    expect(other.headers["x-cache"]).toBe("MISS");
    expect(other.body.hits).toEqual([]);
  });

  it("returns fresh results after the org is invalidated", async () => {
    const org = await makeOrg();
    await seedChunks(org, "viewer");
    await search(org.viewerToken);

    await seedChunks(org, "viewer");
    const stale = await search(org.viewerToken);
    expect(stale.headers["x-cache"]).toBe("HIT");
    expect(stale.body.hits.length).toBe(3);

    await invalidateOrgSearch(org.orgId);
    const fresh = await search(org.viewerToken);
    expect(fresh.headers["x-cache"]).toBe("MISS");
    expect(fresh.body.hits.length).toBe(6);
  });
});
