import type { PoolClient } from "pg";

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