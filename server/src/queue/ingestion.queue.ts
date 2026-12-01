import { Queue } from "bullmq";
import { env } from "../config/env.js"

export interface IngestionJobData {
    documentId : string;
    orgId  : string;
    jobRowId : string;
}

const u = new URL(env.REDIS_URL);

export const baseConnection = {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.password ? {password: u.password }:{}),
};

export const ingestionQueue = new Queue<IngestionJobData>(env.INGEST_QUEUE,{
    connection : baseConnection,
    defaultJobOptions : {
        attempts : env.INGEST_ATTEMPTS,
        backoff: { type : "exponential",delay: env.INGEST_BACKOFF_MS},
        removeOnComplete: {age:3600, count: 1000},
        removeOnFail: { age: 7*24*3600},
    },
})

export const enqueueIngestion = (data: IngestionJobData)  =>
    ingestionQueue.add("ingest",data, {jobId : data.documentId });