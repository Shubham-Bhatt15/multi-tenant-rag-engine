import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app } from "../../app.js";
import { ingestionQueue } from "../../queue/ingestion.queue.js";
import { processIngestion } from "./ingestion.processor.js";

const uid = Date.now();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

afterAll(async () => {
  await ingestionQueue.close();
});

describe("ingestion invalidates the search cache", () => {
  it("returns a newly ingested document instead of the cached result", async () => {
    const reg = await request(app).post("/auth/register-org")
      .send({ orgName: "IngCache", email: `ing-cache-${uid}@test.com`, password: "password123" })
      .expect(201);
    const token = reg.body.token as string;
    const orgId = reg.body.orgId as string;

    const search = () =>
      request(app).get("/search").query({ q: "pangolin" }).set(bearer(token)).expect(200);

    // Cache an empty result for this new org
    const before = await search();
    const cached = await search();
    expect(before.body.hits).toEqual([]);
    expect(cached.headers["x-cache"]).toBe("HIT");

    const up = await request(app).post("/documents").set(bearer(token))
      .attach("file", Buffer.from(`The pangolin report ${uid}.`), {
        filename: "p.txt", contentType: "text/plain",
      })
      .field("min_role", "viewer").expect(201);
    const documentId = up.body.id as string;

    await processIngestion({ documentId, orgId, jobRowId: up.body.ingestion_job_id as string });

    const after = await search();
    expect(after.headers["x-cache"]).toBe("MISS");
    expect(after.body.hits.map((h: { document_id: string }) => h.document_id)).toContain(documentId);
  });
});