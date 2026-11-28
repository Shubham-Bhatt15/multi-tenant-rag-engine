import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { unauthorized } from "../lib/errors.js";
import type { JwtPayload } from "../modules/auth/auth.service.js";

declare global {
  namespace Express {
    interface Request { user?: { id: string; orgId: string; role: JwtPayload["role"] } }
  }
}

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return next(unauthorized("Missing token"));
  try {
    const p = jwt.verify(header.slice(7), env.JWT_SECRET) as JwtPayload;
    req.user = { id: p.sub, orgId: p.orgId, role: p.role };
    next();
  } catch {
    next(unauthorized("Invalid or expired token"));
  }
}