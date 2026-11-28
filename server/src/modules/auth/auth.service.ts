import bcrypt from "bcryptjs";
import jwt ,{type SignOptions} from "jsonwebtoken";
import { pool } from "../../db/pool.js";
import { env } from "../../config/env.js";
import { conflict, unauthorized } from "../../lib/errors.js";
import type { Role } from "../../lib/roles.js";

export interface JwtPayload { sub: string; orgId: string; role: Role }
type ExpiresIn = NonNullable<SignOptions["expiresIn"]>;


const sign = (p: JwtPayload) =>
  jwt.sign(p, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN as ExpiresIn });

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export async function registerOrg(orgName: string, email: string, password: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const slug = `${slugify(orgName)}-${Math.random().toString(36).slice(2, 6)}`;
    const org = await client.query(
      "INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id",
      [orgName, slug]
    );
    const hash = await bcrypt.hash(password, 10);
    const user = await client.query(
      "INSERT INTO users (org_id, email, password_hash, role) VALUES ($1, $2, $3, 'admin') RETURNING id",
      [org.rows[0].id, email, hash]
    );
    await client.query("COMMIT");
    const orgId = org.rows[0].id;
    return { token: sign({ sub: user.rows[0].id, orgId, role: "admin" }), orgId };
  } catch (err: any) {
    await client.query("ROLLBACK");
    if (err.code === "23505") throw conflict("Email already registered");
    throw err;
  } finally {
    client.release();
  }
}

export async function login(email: string, password: string) {
  const { rows } = await pool.query(
    "SELECT id, org_id, role, password_hash FROM users WHERE email = $1", [email]
  );
  const u = rows[0];
  // Same error for unknown email and wrong password: no user enumeration
  if (!u || !(await bcrypt.compare(password, u.password_hash))) {
    throw unauthorized("Invalid credentials");
  }
  return { token: sign({ sub: u.id, orgId: u.org_id, role: u.role }) };
}