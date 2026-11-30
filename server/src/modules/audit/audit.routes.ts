import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { env } from "../../config/env.js";
import { auditQuerySchema } from "./audit.schemas.js";
import { listAuditLogs } from "./audit.service.js";

export const auditRouter = Router();
auditRouter.use(
  authenticate,
  requireRole("admin"),
  rateLimit({ name: "api", limit: env.RATE_LIMIT_API_MAX, windowSec: 60 })
);

auditRouter.get("/", async (req, res, next) => {
  try {
    res.json(await listAuditLogs(req.user!, auditQuerySchema.parse(req.query)));
  } catch (e) { next(e); }
});