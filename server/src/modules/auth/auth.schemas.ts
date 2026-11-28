import { z } from "zod";

export const registerOrgSchema = z.object({
  orgName: z.string().min(2).max(100),
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(72), // bcrypt truncates at 72 bytes
});

export const loginSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(1),
});