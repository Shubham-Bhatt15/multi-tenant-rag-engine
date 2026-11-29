import { z } from "zod";

export const createUserSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(72),
  role: z.enum(["viewer", "editor", "admin"]).default("viewer"),
});