import { Worker } from "bullmq";
import { env } from "../config/env.js";
import { pool } from "../db/pool.js";
import { baseConnection, type IngestionJobData } from "../queue/ingestion.queue.js";
import { processIngestion } from "../modules/ingestion/ingestion.processor.js";
import { handleJobFailure } from "../modules/ingestion/ingestion.failure.js";
import { reconcilePending } from "../modules/ingestion/reconciler.js";


const worker = new Worker<IngestionJobData>(
    env.INGEST_QUEUE,
    (job) => processIngestion(job.data),
    { connection: { ...baseConnection, maxRetriesPerRequest: null}, concurrency : env.INGEST_CONCURRENCY }
);

worker.on("completed", (job,stats)=> console.log(`[ingest] done ${job.data.documentId}`,stats));

worker.on("failed", (job, err) => {
  console.error(`[ingest] failed ${job?.data.documentId} attempt ${job?.attemptsMade}:`, err.message);
  handleJobFailure(job, err).catch((e) => console.error("[ingest] failure handler crashed", e));
});
const reconciler = setInterval(() => {
  reconcilePending({ olderThanSec: 120 })
    .then((n) => n > 0 && console.log(`[reconcile] re-enqueued ${n}`))
    .catch((e) => console.error("[reconcile] failed", e));
}, 60_000);

worker.on("error", (err)=> console.error("[ingest] worker error",err.message))

console.log(`[ingest] worker started on queue "${env.INGEST_QUEUE}" (concurrency ${env.INGEST_CONCURRENCY})`);

async function shutdown(){
    await worker.close();
    await pool.end();
    process.exit(0);

}
process.on("SIGINT",shutdown);
process.on("SIGTERM",shutdown);