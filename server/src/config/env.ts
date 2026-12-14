import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  APP_DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(16),
  JWT_EXPIRES_IN: z.string().default("1h"),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().default(10),
  RATE_LIMIT_API_MAX: z.coerce.number().default(100),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  EMBEDDER: z.enum(["local", "fake"]).default("local"),
  EMBED_MODEL: z.string().default("Xenova/all-MiniLM-L6-v2"),
  RERANKER: z.enum(["local", "fake"]).default("local"),
  RERANK_MODEL: z.string().default("Xenova/ms-marco-MiniLM-L-6-v2"),
  LLM_PROVIDER: z.enum(["gemini", "fake"]).default("gemini"),
  LLM_MODEL: z.string().default("gemini-3.5-flash-lite"),
  GEMINI_API_KEY: z.string().optional(),
  INGEST_QUEUE: z.string().default("ingestion"),
  INGEST_CONCURRENCY: z.coerce.number().int().min(1).default(2),
  INGEST_ATTEMPTS: z.coerce.number().int().min(1).default(4),
  INGEST_BACKOFF_MS: z.coerce.number().int().min(1).default(2000),
});

export const env = schema.parse(process.env);