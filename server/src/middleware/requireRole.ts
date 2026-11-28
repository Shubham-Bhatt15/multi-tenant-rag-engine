import type { Request, Response, NextFunction } from "express";
import { forbidden, unauthorized } from "../lib/errors.js";
import { hasRole, type Role } from "../lib/roles.js";

export const requireRole = (min: Role) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user) return next(unauthorized());
  if (!hasRole(req.user.role, min)) return next(forbidden(`Requires ${min} role`));
  next();
};