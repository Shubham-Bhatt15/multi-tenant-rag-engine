import { UnrecoverableError, type Job } from "bullmq";
import { withTenant } from "../../db/withTenant.js";
import type { IngestionJobData } from "../../queue/ingestion.queue.js";
import { auditLog } from "../audit/audit.service.js";

export function isFinalFailure(job: Job,err: Error){
    return err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
}

export async function handleJobFailure(job: Job<IngestionJobData> | undefined, err: Error) {
    if(!job) return ;
    const { orgId, documentId, jobRowId }= job.data;
    const final = isFinalFailure(job,err);
    const message = err.message.slice(0,1000);
    
    await withTenant(orgId, async(c) => {
        if(!final) {
            await c.query(
                "UPDATE ingestion_jobs SET status='queued', last_error=$2,updated_at=now() WHERE id=$1 AND status <> 'completed'",
                [jobRowId,message]
            );
            await c.query(
                "UPDATE documents SET status= 'pending', error=$2, updated_at=now() WHERE id=$1 AND status <> 'ready'",
                [documentId, message]
            );
             return;
        }
 
        await c.query(
            "UPDATE ingestion_jobs SET status='dead', last_error=$2, updated_at=now() WHERE id=$1",
            [jobRowId,message]
        );
        await c.query(
            "UPDATE documents SET status='failed', error=$2, updated_at=now() WHERE id=$1",
            [documentId, message]
        );
        await c.query(
            `INSERT INTO ingestion_dlq (org_id, document_id, job_id, payload, error, attempts)
             SELECT $1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5, $6
             WHERE NOT EXISTS (SELECT 1 FROM ingestion_dlq WHERE job_id = $3::uuid AND retried_at IS NULL)`,
              [orgId, documentId, jobRowId, JSON.stringify(job.data), message, job.attemptsMade]
        );
        await auditLog(c,{
            orgId, actorId:null, action: "document.ingest_failed",
            resourceType: "document", resourceId: documentId,
            metadata: { error:message, attempts:job.attemptsMade },
        });
    });
}
        