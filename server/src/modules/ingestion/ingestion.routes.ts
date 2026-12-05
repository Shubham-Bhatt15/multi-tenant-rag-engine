import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { requeueDocument } from "../../queue/ingestion.queue.js";
import { dlqListQuery, idParam } from "./ingestion.schemas.js";
import { getIngestionStatus, listDlq, retryDlq } from "./ingestion.service.js";

export const ingestionRouter = Router();

ingestionRouter.get("/documents/:id/ingestion", authenticate, async (req, res, next) => {
  try {
    const { id } = idParam.parse(req.params);
    const out = await getIngestionStatus(req.user!, id);
    if (!out) {
      res.status(404).json({ error: "not_found" }); // 404, never 403
      return;
    }
    res.json(out);
  } catch (e) { next(e); }
});

ingestionRouter.get("/admin/ingestion-dlq", authenticate, requireRole("admin"), async (req, res, next) => {
  try {
    const q = dlqListQuery.parse(req.query);
    const out = await listDlq(req.user!, q.limit, q.cursor);
    if (out.badCursor) {
      res.status(400).json({ error: "bad_cursor" });
      return;
    }
    res.json({ items: out.items, nextCursor: out.nextCursor });
  } catch (e) { next(e); }
});

ingestionRouter.post("/admin/ingestion-dlq/:id/retry", authenticate, requireRole("admin"), async (req, res, next) => {
  try {
    const { id } = idParam.parse(req.params);
    const result = await retryDlq(req.user!, id);
    if (result.kind === "not_found") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (result.kind === "already_retried") {
      res.status(409).json({ error: "already_retried" });
      return;
    }
    if (result.kind === "no_job") {
      res.status(409).json({ error: "no_job_row" });
      return;
    }

    try {
      await requeueDocument({
        documentId: result.documentId,
        orgId: result.orgId,
        jobRowId: result.jobRowId, // TODO: see below, not in RetryResult yet
      });
    } catch (e) {
      // DB is already 'pending'; the reconciler will re-enqueue it.
      console.warn("requeue failed, reconciler will recover", e);
    }
    res.status(202).json({ documentId: result.documentId, status: "pending" });
  } catch (e) { next(e); }
});