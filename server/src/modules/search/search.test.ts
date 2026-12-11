import { describe, it, expect, beforeAll } from "vitest";
import { pool } from "../../db/pool.js";
import { withTenant } from "../../db/withTenant.js";
import { vectorLeg } from "./search.service.js";

let orgId = "";
const probe = "[" + Array.from({ length: 384 }, () => (Math.random() - 0.5).toFixed(4)).join(",") + "]";

beforeAll(async () => {
  const r = await pool.query("SELECT id FROM organizations WHERE slug = 'bench-retrieval'");
  if (!r.rows[0]) throw new Error("Seed missing: run eval/seed-retrieval.sql first");
  orgId = r.rows[0].id;
});

describe("vector leg under a permission filter", () => {
  it("viewer gets the full 50 although 95% of chunks are admin-only", async () => {
  const rows = await withTenant(orgId, async (c) => {
    const p = await c.query(
      "SELECT embedding::text AS e FROM document_chunks WHERE chunk_index = 0 LIMIT 1");
    return vectorLeg(c, p.rows[0].e, "viewer", 50);
  });
  expect(rows.length).toBe(50);
});
  it("viewer never receives an admin-only chunk", async () => {
    // assertion 2: you write it. Hint: select min_role for the returned ids with the same client.
  });
});