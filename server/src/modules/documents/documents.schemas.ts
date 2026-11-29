import { z } from "zod";

export const uploadBodySchema = z.object({
  title: z.string().min(1).max(200).optional(),
  min_role: z.enum(["viewer", "editor", "admin"]).default("viewer"),
});

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const idParamSchema = z.object({ id: z.string().uuid() });