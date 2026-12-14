import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { forbidden } from "../../lib/errors.js";
import { checkToolCall } from "./tools.js";
import { requestDelete, reviewAction, listPending } from "./actions.service.js";

const requestSchema = z.object({ tool: z.string(), args: z.unknown() });
const reviewSchema = z.object({ decision: z.enum(["approve", "reject"]) });

export const actionsRouter = Router();
actionsRouter.use(authenticate);

actionsRouter.get("/", requireRole("admin"), async (req, res, next) => {
  try {
    res.json({ actions: await listPending(req.user!) });
  } catch (e) { next(e); }
});

actionsRouter.post("/", async (req, res, next) => {
  try {
    const { tool, args } = requestSchema.parse(req.body);
    const d = checkToolCall(req.user!.role, tool, args);
    if (!d.ok && d.reason === "forbidden") throw forbidden("Your role cannot use this tool");
    if (!d.ok || d.tool !== "delete_document") {
      res.status(400).json({ error: d.ok ? "tool_needs_no_approval" : d.reason });
      return;
    }
    res.status(202).json(await requestDelete(req.user!, d.args.documentId!, req.ip));
  } catch (e) { next(e); }
});

actionsRouter.post("/:id/review", requireRole("admin"), async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const { decision } = reviewSchema.parse(req.body);
    const out = await reviewAction(req.user!, id, decision, req.ip);
    if (!out) { res.status(409).json({ error: "already_reviewed" }); return; }
    res.json(out);
  } catch (e) { next(e); }
});