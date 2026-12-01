import { Worker } from "bullmq";
import { env } from "../config/env.js";
import { pool } from "../db/pool.js";
import { baseConnection, type IngestionJobData } from "../queue/ingestion.queue.js";
import { processIngestion } from "../modules/ingestion/ingestion.processor.js";

const worker = new Worker<IngestionJobData>(
    env.INGEST_QUEUE,
    (job) => processIngestion(job.data),
    { connection: { ...baseConnection, maxRetriesPerRequest: null}, concurrency : env.INGEST_CONCURRENCY }
);

worker.on("completed", (job,stats)=> console.log(`[ingest] done ${job.data.documentId}`,stats));

worker.on ("failed",(job,err)=> 
    console.log(`[ingest] failed ${job?.data.documentId} attempt ${job?.attemptsMade}`,err.message)
);

worker.on("error", (err)=> console.error("[ingest] worker error",err.message))

console.log(`[ingest] worker started on queue "${env.INGEST_QUEUE}" (concurrency ${env.INGEST_CONCURRENCY})`);

async function shutdown(){
    await worker.close();
    await pool.end();
    process.exit(0);

}
process.on("SIGINT",shutdown);
process.on("SIGTERM",shutdown);