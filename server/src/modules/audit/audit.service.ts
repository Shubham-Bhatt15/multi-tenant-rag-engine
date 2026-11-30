import type { PoolClient } from "pg";

import { withTenant } from "../../db/withTenant.js";
import type { AuthUser } from "../documents/documents.service.js";


export interface AuditEntry {
  orgId: string;
  actorId: string | null;
  action: string;                                   // e.g. 'document.upload'
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  ip?: string | undefined;
}

// Takes the caller's transaction client so the audit row commits or rolls back
// together with the change it describes.
export async function auditLog(c: PoolClient, e: AuditEntry) {
  await c.query(
    `INSERT INTO audit_logs (org_id, actor_id, action, resource_type, resource_id, metadata, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      e.orgId, e.actorId, e.action,
      e.resourceType ?? null, e.resourceId ?? null,
      JSON.stringify(e.metadata ?? {}), e.ip ?? null,
    ]
  );
}


export async function listAuditLogs(
  user: AuthUser,
  q: { limit: number; before?: string | undefined; action?: string | undefined }
) {
  return withTenant(user.orgId, async (c) => {
      const { rows } = await c.query(
      `SELECT id, actor_id, action, resource_type, resource_id, metadata, ip, created_at
       FROM audit_logs
       WHERE org_id = $1
         AND ($2::bigint IS NULL OR id < $2)
         AND ($3::text IS NULL OR action = $3)
       ORDER BY id DESC
       LIMIT $4`,
      [user.orgId, q.before ?? null, q.action ?? null, q.limit + 1]
    );
    const hasMore = rows.length > q.limit;
    const items = hasMore ? rows.slice(0, q.limit) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
  });
}