import { pool } from "../../db/pool.js";
import { withTenant } from "../../db/withTenant.js";
import { enqueueIngestion, type IngestionJobData } from "../../queue/ingestion.queue.js";

export async function reconcilePending(opts: {
    olderThanSec: number;
    orgIds?: string[];
    enqueue?: (d:IngestionJobData) => Promise<unknown>;
}){
    const enqueue= opts.enqueue ?? enqueueIngestion;

    const orgIds = opts.orgIds ?? (await pool.query("SELECT id FROM organizations")).rows.map((r) => r.id as string);
    let count = 0;
    for(const orgId of orgIds){
        const { rows } = await withTenant( orgId, (c)=>
        c.query(
            `SELECT d.id AS document_id, j.id AS job_row_id
            FROM documents d JOIN ingestion_jobs j ON j.document_id = d.id
            WHERE d.status = 'pending'
                AND d.updated_at < now() - make_interval(secs => $1::double precision)`,
                [opts.olderThanSec]
        )
    );
    for( const r of rows){
        try{
            await enqueue({ documentId: r.document_id, orgId, jobRowId: r.job_row_id});
            count++;
        } catch(e) {
            console.error("[reconcile] enqueue failed", r.document_id, e);
        }
    }
  }
  return count;
}
