import { rm } from "node:fs/promises";
import { withTenant } from "../../db/withTenant.js";
import { notFound } from "../../lib/errors.js";
import type { AuthUser } from "../../lib/types.js";
import { auditLog } from "../audit/audit.service.js";
import { invalidateOrgSearch } from "../search/search.cache.js";

export async function requestDelete(user: AuthUser, documentId: string, ip?: string | undefined) {
  return withTenant(user.orgId, async (c) => {
    // You can only ask to delete what you can see.
    const doc = await c.query(
      "SELECT id FROM documents WHERE id = $1 AND min_role <= $2::user_role",
      [documentId, user.role]
    );
    if (!doc.rows[0]) throw notFound("Document not found");

    const { rows } = await c.query(
      `INSERT INTO workflow_actions (org_id, requested_by, action_type, payload)
       VALUES ($1, $2, 'delete_document', $3) RETURNING id, status`,
      [user.orgId, user.id, JSON.stringify({ documentId })]
    );
    await auditLog(c, {
      orgId: user.orgId, actorId: user.id, action: "action.requested",
      resourceType: "workflow_action", resourceId: rows[0].id, metadata: { documentId }, ip,
    });
    return rows[0] as { id: string; status: string };
  });
}

// Returns null if the action was already reviewed.
export async function reviewAction(
  user: AuthUser, actionId: string, decision: "approve" | "reject", ip?: string | undefined
) {
  let storagePath: string | null = null;

  const outcome = await withTenant(user.orgId, async (c) => {
    // The row lock makes a second reviewer wait, then see the new status.
    const { rows } = await c.query(
      "SELECT status, payload FROM workflow_actions WHERE id = $1 FOR UPDATE",
      [actionId]
    );
    if (!rows[0]) throw notFound("Action not found");
    if (rows[0].status !== "PENDING_APPROVAL") return null;

    let status = "REJECTED";
    if (decision === "approve") {
      const del = await c.query(
        "DELETE FROM documents WHERE id = $1 RETURNING storage_path",
        [rows[0].payload.documentId]
      );
      status = del.rowCount ? "EXECUTED" : "FAILED";
      storagePath = del.rows[0]?.storage_path ?? null;
    }

    await c.query(
      `UPDATE workflow_actions SET status = $2::action_status, reviewed_by = $3, reviewed_at = now()
       WHERE id = $1`,
      [actionId, status, user.id]
    );
    await auditLog(c, {
      orgId: user.orgId, actorId: user.id, action: `action.${status.toLowerCase()}`,
      resourceType: "workflow_action", resourceId: actionId, metadata: rows[0].payload, ip,
    });
    return { id: actionId, status };
  });

  // Only after COMMIT: clear cached search results, then remove the file.
  if (outcome?.status === "EXECUTED") {
    await invalidateOrgSearch(user.orgId);
    if (storagePath) {
      await rm(storagePath, { force: true }).catch((e) => console.error("file cleanup failed:", e));
    }
  }
  return outcome;
}

export async function listPending(user: AuthUser) {
  return withTenant(user.orgId, async (c) => {
    const { rows } = await c.query(
      `SELECT id, requested_by, action_type, payload, created_at
        FROM workflow_actions
        WHERE status = 'PENDING_APPROVAL'
        ORDER BY created_at, id
        LIMIT 50`
    );
    return rows;
  });
}