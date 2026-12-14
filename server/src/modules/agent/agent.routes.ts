import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../../middleware/authenticate.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { env } from "../../config/env.js";
import { withTenant } from "../../db/withTenant.js";
import { auditLog } from "../audit/audit.service.js";
import { searchChunks } from "../search/search.service.js";
import { rerank, applyConfidence } from "../search/reranker.js";
import { proposeToolCall } from "./planner.js";
import { checkToolCall } from "./tools.js";
import { requestDelete } from "./actions.service.js";

const bodySchema = z.object({ message: z.string().trim().min(1).max(500) });
const limiter = rateLimit({ name: "agent", limit: env.RATE_LIMIT_API_MAX, windowSec: 60 });

export const agentRouter = Router();
agentRouter.use(authenticate, limiter);

agentRouter.post("/", async (req, res, next) => {
  try {
    const user = req.user!;
    const { message } = bodySchema.parse(req.body);
    const proposal = await proposeToolCall(message);
    if (!proposal) { res.json({ outcome: "no_tool" }); return; }

    const d = checkToolCall(user.role, proposal.name, proposal.args);
    if (!d.ok) {
      await withTenant(user.orgId, (c) => auditLog(c, {
        orgId: user.orgId, actorId: user.id, action: "agent.refused",
        metadata: { tool: proposal.name, reason: d.reason }, ip: req.ip,
      }));
      res.status(d.reason === "forbidden" ? 403 : 422).json({ error: d.reason });
      return;
    }

    if (d.tool === "delete_document") {
      const action = await requestDelete(user, d.args.documentId!, req.ip);
      res.status(202).json({ outcome: "pending_approval", action });
      return;
    }

    const query = d.args.query!;
    const hits = applyConfidence(await rerank(query, await searchChunks(user, query, 20), 5));
    res.json({ outcome: "searched", hits });
  } catch (e) { next(e); }
});