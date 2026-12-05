
import type { AuthUser } from "../../lib/types.js";
import { withTenant } from "../../db/withTenant.js";
import { ingestionQueue } from "../../queue/ingestion.queue.js";
import { getDocument } from "../documents/documents.service.js";
import { auditLog } from "../audit/audit.service.js";
import { decodeCursor, encodeCursor } from "./ingestion.schemas.js";

export type Auth = AuthUser; // { id, orgId, role }

export async function getIngestionStatus(auth: Auth, id: string) {
  let doc: { status: string } | null = null;
  try {
    // same visibility logic as GET /documents/:id (RLS + min_role)
    doc = (await getDocument(auth, id)) as { status: string } | null;
  } catch (e) {
    const s = (e as { status?: number; statusCode?: number });
    if ((s.status ?? s.statusCode) === 404) return null;
    throw e;
  }
  if (!doc) return null;

  const job = await ingestionQueue.getJob(id);
  const isAdmin = auth.role === "admin";
  const queue = job
    ? {
        state: await job.getState(),
        attemptsMade: job.attemptsMade,
        maxAttempts: job.opts.attempts ?? null,
        failedReason: isAdmin ? (job.failedReason ?? null) : null,
      }
    : null;

  return { documentId: id, status: doc.status, queue };
}

export async function listDlq(auth: Auth, limit: number, cursor?: string) {
  const c = cursor ? decodeCursor(cursor) : null;
  if (cursor && !c) return { badCursor: true as const };

  return withTenant(auth.orgId, async (client) => {
    // no org_id filter on purpose: RLS does it
    const params: unknown[] = [];
    let where = "";
    if (c) {
      params.push(c.createdAt, c.id);
      where = `WHERE (created_at, id) < ($1::timestamptz, $2::uuid)`;
    }
    params.push(limit + 1);
    const r = await client.query(
      `SELECT id, document_id, job_id, error, attempts, created_at, retried_at
         FROM ingestion_dlq ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length}`,
      params,
    );
    const hasNext = r.rows.length > limit;
    const items = hasNext ? r.rows.slice(0, limit) : r.rows;
    const last = items[items.length - 1];
    const nextCursor = hasNext
      ? encodeCursor({ createdAt: new Date(last.created_at).toISOString(), id: last.id })
      : null;
    return { badCursor: false as const, items, nextCursor };
  });
}

export type RetryResult =
  | { kind: "not_found" }
  | { kind: "already_retried" }
  | { kind: "no_job" }
  | { kind: "ok"; documentId: string; orgId: string; jobRowId: string };

export async function retryDlq(auth: Auth, dlqId: string): Promise<RetryResult> {
  return withTenant(auth.orgId, async (client) => {
    // FOR UPDATE serializes concurrent retries on this row
    const r = await client.query(
      `SELECT id, document_id, job_id, retried_at FROM ingestion_dlq WHERE id = $1 FOR UPDATE`,
      [dlqId],
    );
    if (r.rowCount === 0) return { kind: "not_found" as const };
    if (r.rows[0].retried_at !== null) return { kind: "already_retried" as const };

    const documentId: string = r.rows[0].document_id;
    let jobRowId: string | null = r.rows[0].job_id;
    if (!jobRowId) {
      // job_id is ON DELETE SET NULL, so fall back to the newest job row
      const j = await client.query(
        `SELECT id FROM ingestion_jobs WHERE document_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [documentId],
      );
      jobRowId = j.rows[0]?.id ?? null;
    }
    // Without a jobs row the worker has nothing to update, so refuse (route returns 409)
    // and leave the DLQ row unretried so nothing is lost.
    if (!jobRowId) return { kind: "no_job" as const };

        await client.query(
      `UPDATE ingestion_dlq SET retried_at = now(), retried_by = $2 WHERE id = $1`,
      [dlqId, auth.id],
    );
    await client.query(
      `UPDATE ingestion_jobs SET status = 'queued', last_error = NULL, updated_at = now() WHERE id = $1`,
      [jobRowId],
    );
    await client.query(
      `UPDATE documents SET status = 'pending', error = NULL, updated_at = now() WHERE id = $1`,
      [documentId],
    );
    await auditLog(client, {
      orgId: auth.orgId,
      actorId: auth.id,
      action: "ingestion.retry",
      resourceType: "document",
      resourceId: documentId,
      metadata: { dlqId },
    });

    return { kind: "ok" as const, documentId, orgId: auth.orgId, jobRowId };
  });
}