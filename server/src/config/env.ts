import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  APP_DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(16),
  JWT_EXPIRES_IN: z.string().default("1h"),
});

export const env = schema.parse(process.env);