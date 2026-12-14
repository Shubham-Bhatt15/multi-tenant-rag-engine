import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { env } from "../../config/env.js";
import { searchQuerySchema } from "./search.schemas.js";
import { searchChunks } from "./search.service.js";
import { lookupSearch, storeSearch } from "./search.cache.js";
import { rerank, applyConfidence } from "./reranker.js";

// Rerank at least this many candidates, so there is something to reorder.
const SHORTLIST = 20;

const searchLimiter = rateLimit({ name: "search", limit: env.RATE_LIMIT_API_MAX, windowSec: 60 });

export const searchRouter = Router();
searchRouter.use(authenticate, searchLimiter);

searchRouter.get("/", async (req, res, next) => {
  try {
    const { q, limit } = searchQuerySchema.parse(req.query);
    const cached = await lookupSearch(req.user!, q, limit);
    if (cached.hits) {
      res.setHeader("X-Cache", "HIT");
      res.json({ hits: cached.hits, answerable: cached.hits.length > 0 });
      return;
    }
    const shortlist = await searchChunks(req.user!, q, Math.max(limit, SHORTLIST));
    let hits = shortlist.slice(0, limit);
    let reranked = false;
    try {
      hits = applyConfidence(await rerank(q, shortlist, limit));
      reranked = true;
    } catch (err) {
      // Fail open: serve the hybrid order if the model is unavailable.
      console.error("rerank failed, using hybrid order:", err);
    }
    // Do not cache the degraded order.
    if (reranked && cached.key) await storeSearch(cached.key, hits);
    res.setHeader("X-Cache", "MISS");
    res.json({ hits, answerable: hits.length > 0 });
  } catch (e) { next(e); }
});