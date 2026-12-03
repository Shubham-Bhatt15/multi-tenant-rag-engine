import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { withTenant } from "../../db/withTenant.js";
import { forbidden, notFound } from "../../lib/errors.js";
import { hasRole, type Role } from "../../lib/roles.js";
import { auditLog } from "../audit/audit.service.js";
import { enqueueIngestion } from "../../queue/ingestion.queue.js";
import type { AuthUser } from "../../lib/types.js";


const STORAGE_ROOT = path.resolve(process.env.STORAGE_DIR??"storage");
const COLUMNS = "id, title, filename, mime_type, min_role, status, error, content_hash, created_at";

export async function createDocument(
  user: AuthUser,
  file: Express.Multer.File,
  input: { title?: string | undefined; minRole: Role },
  ip?: string | undefined
) {
  // You can't create a document you couldn't read yourself
  if (!hasRole(user.role, input.minRole)) throw forbidden("Cannot set min_role above your own role");

  const id = randomUUID();
  const contentHash = createHash("sha256").update(file.buffer).digest("hex");
  const dir = path.join(STORAGE_ROOT, user.orgId);
  const storagePath = path.join(dir, id);          // named by UUID: the user's filename is never used in a path

  const { doc, jobRowId } = await withTenant(user.orgId, async (c) => {
    const { rows } = await c.query(
      `INSERT INTO documents
         (id, org_id, uploaded_by, title, filename, mime_type, content_hash, min_role, storage_path)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING ${COLUMNS}`,
      [id, user.orgId, user.id, input.title ?? file.originalname, file.originalname,
       file.mimetype, contentHash, input.minRole, storagePath]
    );
    await mkdir(dir, { recursive: true });
    await writeFile(storagePath, file.buffer);      // if this throws, the DB insert rolls back

    const job = await c.query(
      "INSERT INTO ingestion_jobs (org_id, document_id) VALUES ($1, $2) RETURNING id",
      [user.orgId, id]
    );
    await auditLog(c, {
      orgId: user.orgId, actorId: user.id, action: "document.upload",
      resourceType: "document", resourceId: id,
      metadata: { filename: file.originalname, bytes: file.size, minRole: input.minRole }, ip,
    });
    return { doc: rows[0], jobRowId: job.rows[0].id as string };
  });

  // Enqueue only AFTER the commit, so the worker can never see a document that doesn't exist yet.
  try {
    await enqueueIngestion({ documentId: id, orgId: user.orgId, jobRowId });
  } catch (err) {
    // Dual-write gap: committed but not queued. Stays 'pending'; Day 7's reconciler fixes it.
    console.error("enqueue failed, document left pending", err);
  }
  return { ...doc, ingestion_job_id: jobRowId };
}

export async function listDocuments(user: AuthUser, limit: number, offset: number) {
  return withTenant(user.orgId, async (c) => {
    const { rows } = await c.query(
      `SELECT ${COLUMNS} FROM documents
       WHERE org_id = $1
         AND min_role <= $2::user_role              -- enum order: viewer < editor < admin
       ORDER BY created_at DESC
       LIMIT $3 OFFSET $4`,
      [user.orgId, user.role, limit, offset]
    );
    return rows;
  });
}

export async function getDocument(user: AuthUser, id: string) {
  return withTenant(user.orgId, async (c) => {
    const { rows } = await c.query(
      `SELECT ${COLUMNS} FROM documents
       WHERE id = $1 AND org_id = $2 AND min_role <= $3::user_role`,
      [id, user.orgId, user.role]
    );
    // 404, not 403: a 403 would confirm the document exists
    if (!rows[0]) throw notFound("Document not found");
    return rows[0];
  });
}