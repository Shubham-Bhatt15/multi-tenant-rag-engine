import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { rateLimit } from "./rateLimit.js";
import { errorHandler } from "./errorHandler.js";

const uid = Date.now();
const app = express();
app.get(
  "/ping",
  rateLimit({ name: `t-${uid}`, limit: 3, windowSec: 60, key: (req) => String(req.headers["x-test-key"]) }),
  (_req, res) => res.json({ ok: true })
);
app.use(errorHandler);

describe("rate limiter", () => {
  it("allows up to the limit, then returns 429 with Retry-After", async () => {
    for (let i = 0; i < 3; i++) await request(app).get("/ping").set("x-test-key", "a").expect(200);
    const r = await request(app).get("/ping").set("x-test-key", "a").expect(429);
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    expect(Number(r.headers["retry-after"])).toBeLessThanOrEqual(60);
  });
  it("counts each key separately", async () => {
    await request(app).get("/ping").set("x-test-key", "b").expect(200);
  });
  it("reports remaining requests", async () => {
    const r = await request(app).get("/ping").set("x-test-key", "c").expect(200);
    expect(r.headers["x-ratelimit-remaining"]).toBe("2");
  });
});