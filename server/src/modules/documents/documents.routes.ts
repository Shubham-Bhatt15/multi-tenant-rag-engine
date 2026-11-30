import { Router } from "express";
import multer from "multer";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { unsupportedMedia } from "../../lib/errors.js";
import { uploadBodySchema, listQuerySchema, idParamSchema } from "./documents.schemas.js";
import * as docs from "./documents.service.js";
import { rateLimit } from "../../middleware/rateLimit.js"
import { env } from "../../config/env.js";
import { idempotency } from "../../middleware/idempotency.js";

const ALLOWED = new Set(["text/plain", "text/markdown", "application/pdf"]);

const apiLimiter = rateLimit({ name: "api",limit: env.RATE_LIMIT_API_MAX, windowSec:60});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) =>
    ALLOWED.has(file.mimetype)
      ? cb(null, true)
      : cb(unsupportedMedia("Only .txt, .md and .pdf files are allowed")),
});

export const documentsRouter = Router();

documentsRouter.use(authenticate,apiLimiter);

documentsRouter.post("/", requireRole("editor"), upload.single("file"),idempotency(), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: "NO_FILE", message: "Attach a file in field 'file'" });
    const body = uploadBodySchema.parse(req.body);
    const doc = await docs.createDocument(
      req.user!, req.file, { title: body.title, minRole: body.min_role }, req.ip
    );
    res.status(201).json(doc);
  } catch (e) { next(e); }
});

documentsRouter.get("/", async (req, res, next) => {
  try {
    const { limit, offset } = listQuerySchema.parse(req.query);
    res.json(await docs.listDocuments(req.user!, limit, offset));
  } catch (e) { next(e); }
});

documentsRouter.get("/:id", async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    res.json(await docs.getDocument(req.user!, id));
  } catch (e) { next(e); }
});