import express from "express";
import helmet from "helmet";
import cors from "cors";
import { authRouter } from "./modules/auth/auth.routes.js";
import { authenticate } from "./middleware/authenticate.js";
import { requireRole } from "./middleware/requireRole.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { usersRouter } from "./modules/users/users.routes.js";
import { documentsRouter } from "./modules/documents/documents.routes.js";


export const app = express();
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => res.json({ ok: true }));
app.use("/auth", authRouter);

// Temporary routes to prove RBAC works
app.get("/me", authenticate, (req, res) => res.json(req.user));
app.get("/admin-only", authenticate, requireRole("admin"), (_req, res) => res.json({ secret: true }));

app.use("/users", usersRouter);
app.use("/documents", documentsRouter);

app.use(errorHandler); // must be last