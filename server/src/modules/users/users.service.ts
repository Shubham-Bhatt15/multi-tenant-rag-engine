import bcrypt from "bcryptjs";
import { withTenant } from "../../db/withTenant.js";
import { conflict } from "../../lib/errors.js";
import type { Role } from "../../lib/roles.js";
import { auditLog } from "../audit/audit.service.js";

export async function createUser(
  actor: { id: string; orgId: string },
  input: { email: string; password: string; role: Role },
  ip?: string | undefined
) {
  const hash = await bcrypt.hash(input.password, 10);
  try {
    return await withTenant(actor.orgId, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO users (org_id, email, password_hash, role)
         VALUES ($1, $2, $3, $4) RETURNING id, email, role`,
        [actor.orgId, input.email, hash, input.role]       // org comes from the token, never the body
      );
      await auditLog(c, {
        orgId: actor.orgId, actorId: actor.id, action: "user.create",
        resourceType: "user", resourceId: rows[0].id,
        metadata: { email: input.email, role: input.role }, ip,
      });
      return rows[0];
    });
  } catch (err: any) {
    if (err.code === "23505") throw conflict("Email already registered");
    throw err;
  }
}