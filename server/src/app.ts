import express from "express";
import helmet from "helmet";
import cors from "cors";
import { authRouter } from "./modules/auth/auth.routes.js";
import { authenticate } from "./middleware/authenticate.js";
import { requireRole } from "./middleware/requireRole.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { usersRouter } from "./modules/users/users.routes.js";
import { documentsRouter } from "./modules/documents/documents.routes.js";
import { rateLimit } from "./middleware/rateLimit.js";
import { env } from "./config/env.js";

import { auditRouter } from "./modules/audit/audit.routes.js";
import { searchRouter } from "./modules/search/search.routes.js";
import { ingestionRouter } from "./modules/ingestion/ingestion.routes.js";

import { chatRouter } from "./modules/chat/chat.routes.js";
import { actionsRouter } from "./modules/agent/actions.routes.js";
import { agentRouter } from "./modules/agent/agent.routes.js";

export const app = express();
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(cors({ origin: env.CORS_ORIGIN }));

app.get("/health", (_req, res) => res.json({ ok: true }));
app.use("/auth",rateLimit({ name: "auth", limit: env.RATE_LIMIT_AUTH_MAX, windowSec:60, key:(req)=> req.ip ?? "unknown"}) ,authRouter);

// test-only
app.get("/me", authenticate, (req, res) => res.json(req.user));
app.get("/admin-only", authenticate, requireRole("admin"), (_req, res) => res.json({ secret: true }));

app.use("/users", usersRouter);
app.use("/documents", documentsRouter);

app.use("/audit-logs", auditRouter);
app.use("/search", searchRouter);
app.use("/chat", chatRouter);
app.use("/actions", actionsRouter);
app.use("/agent", agentRouter);

app.use(ingestionRouter);

app.use(errorHandler); // must be last


