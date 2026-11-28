import { Router } from "express";
import { registerOrgSchema, loginSchema } from "./auth.schemas.js";
import * as auth from "./auth.service.js";

export const authRouter = Router();

authRouter.post("/register-org", async (req, res, next) => {
  try {
    const { orgName, email, password } = registerOrgSchema.parse(req.body);
    res.status(201).json(await auth.registerOrg(orgName, email, password));
  } catch (e) { next(e); }
});

authRouter.post("/login", async (req, res, next) => {
  try {
    const { email, password } = loginSchema.parse(req.body);
    res.json(await auth.login(email, password));
  } catch (e) { next(e); }
});