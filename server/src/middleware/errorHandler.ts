import type { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import { HttpError } from "../lib/errors.js";

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "VALIDATION_ERROR", details: err.flatten().fieldErrors });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.code ?? "ERROR", message: err.message });
  }
  const e = err as { type?: string; status?: number };
    if (e?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "BAD_JSON", message: "Malformed JSON body" });
    }
  console.error(err);
  res.status(500).json({ error: "INTERNAL", message: "Something went wrong" });
}