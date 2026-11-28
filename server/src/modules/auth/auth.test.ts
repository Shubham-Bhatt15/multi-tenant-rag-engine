import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../../app.js";
 import jwt from "jsonwebtoken";
 

const email = `t${Date.now()}@test.com`;

describe("auth + rbac", () => {
  it("rejects missing token with 401", async () => {
    await request(app).get("/me").expect(401);
  });

  it("registers, then blocks duplicate email with 409", async () => {
    await request(app).post("/auth/register-org")
      .send({ orgName: "Test Org", email, password: "password123" }).expect(201);
    await request(app).post("/auth/register-org")
      .send({ orgName: "Test Org 2", email, password: "password123" }).expect(409);
  });

  it("rejects wrong password with 401", async () => {
    await request(app).post("/auth/login").send({ email, password: "wrongpass1" }).expect(401);
  });

  it("admin can reach admin-only route", async () => {
    const { body } = await request(app).post("/auth/login").send({ email, password: "password123" });
    await request(app).get("/admin-only").set("Authorization", `Bearer ${body.token}`).expect(200);
  });

    it("returns 400 for malformed JSON", async () => {
    await request(app)
        .post("/auth/login")
        .set("Content-Type", "application/json")
        .send("{bad json")
        .expect(400);
    });

    it("viewer gets 403 on admin-only", async () => {
    const token = jwt.sign(
        { sub: "00000000-0000-0000-0000-000000000000", orgId: "00000000-0000-0000-0000-000000000000", role: "viewer" },
        process.env.JWT_SECRET!
    );
    await request(app).get("/admin-only").set("Authorization", `Bearer ${token}`).expect(403);
    });
});