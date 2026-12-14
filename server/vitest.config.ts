import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => ({
  test: {
    env:{
      ...loadEnv(mode,process.cwd(),""),
      RATE_LIMIT_AUTH_MAX: "100000",
      RATE_LIMIT_API_MAX: "100000",
      EMBEDDER: "fake",
      RERANKER: "fake",
      LLM_PROVIDER: "fake",
      INGEST_QUEUE: "ingestion-test",
      INGEST_BACKOFF_MS: "50",
    },
  },
}));