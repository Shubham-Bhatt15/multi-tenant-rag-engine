import { describe, it, expect, beforeAll } from "vitest";
import { pool } from "../../db/pool.js";
import { withTenant } from "../../db/withTenant.js";
import { vectorLeg, type Role,searchChunks } from "./search.service.js";

let orgId = "";

beforeAll(async () => {
  const r = await pool.query("SELECT id FROM organizations WHERE slug = 'bench-retrieval'");
  if (!r.rows[0]) throw new Error("Seed missing: run eval/seed-retrieval.sql first");
  orgId = r.rows[0].id as string;
});

// Probe = a real vector from inside the org, fetched under RLS.
async function run(role: Role, limit: number) {
  return withTenant(orgId, async (c) => {
    const p = await c.query(
      "SELECT embedding::text AS e FROM document_chunks WHERE chunk_index = 0 LIMIT 1"
    );
    const hits = await vectorLeg(c, p.rows[0].e as string, role, limit);
    const roles = await c.query(
      "SELECT min_role FROM document_chunks WHERE id = ANY($1::uuid[])",
      [hits.map((h) => h.id)]
    );
    return { hits, roles: roles.rows.map((r: { min_role: string }) => r.min_role) };
  });
}

describe("vector leg under a permission filter", () => {
  it("viewer gets the full 50 although 95% of chunks are admin-only", async () => {
    const { hits } = await run("viewer", 50);
    expect(hits.length).toBe(50);
  });

  it("viewer never receives an admin-only chunk", async () => {
    const { hits, roles } = await run("viewer", 50);
    expect(roles.length).toBe(hits.length);
    expect(roles.every((role) => role === "viewer")).toBe(true);
  });

  it("control: admin does receive admin-only chunks", async () => {
    const { roles } = await run("admin", 50);
    expect(roles.some((role) => role === "admin")).toBe(true);
  });
  
  it("hybrid search: viewer gets 50 vector-ranked hits from the seeded org", async () => {
  const hits = await searchChunks(
    { id: "00000000-0000-0000-0000-000000000000", orgId, role: "viewer" },
    "quokka",
    50
  );
  // Full-text can take up to 5 of the 50 places (one "quokka" chunk per viewer document).
  expect(hits.length).toBe(50);
  expect(hits.filter((h) => h.vec_rank !== null).length).toBeGreaterThanOrEqual(45);
});
  
});