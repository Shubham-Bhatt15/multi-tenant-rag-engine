import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { createUserSchema } from "./users.schemas.js";
import * as users from "./users.service.js";

export const usersRouter = Router();

usersRouter.post("/", authenticate, requireRole("admin"), async (req, res, next) => {
  try {
    const input = createUserSchema.parse(req.body);
    res.status(201).json(await users.createUser(req.user!, input, req.ip));
  } catch (e) { next(e); }
});