import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { env } from "../../config/env.js";
import { searchQuerySchema } from "./search.schemas.js";
import { searchChunks } from "./search.service.js";

const searchLimiter = rateLimit({ name: "search", limit: env.RATE_LIMIT_API_MAX, windowSec: 60 });

export const searchRouter = Router();
searchRouter.use(authenticate, searchLimiter);

searchRouter.get("/", async (req, res, next) => {
  try {
    const { q, limit } = searchQuerySchema.parse(req.query);
    res.json({ hits: await searchChunks(req.user!, q, limit) });
  } catch (e) { next(e); }
});
