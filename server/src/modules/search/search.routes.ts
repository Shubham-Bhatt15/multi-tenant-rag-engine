import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { env } from "../../config/env.js";
import { searchQuerySchema } from "./search.schemas.js";
import { searchChunks } from "./search.service.js";
import { lookupSearch, storeSearch } from "./search.cache.js";

const searchLimiter = rateLimit({ name: "search", limit: env.RATE_LIMIT_API_MAX, windowSec: 60 });

export const searchRouter = Router();
searchRouter.use(authenticate, searchLimiter);

searchRouter.get("/", async (req, res, next) => {
  try {
    const { q, limit } = searchQuerySchema.parse(req.query);
    const cached = await lookupSearch(req.user!, q, limit);
    if (cached.hits) {
      res.setHeader("X-Cache", "HIT");
      res.json({ hits: cached.hits });
      return;
    }
    const hits = await searchChunks(req.user!, q, limit);
    if (cached.key) await storeSearch(cached.key, hits);
    res.setHeader("X-Cache", "MISS");
    res.json({ hits });
  } catch (e) { next(e); }
});