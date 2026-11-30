import { createHash } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { withTenant } from "../db/withTenant.js";
import { HttpError, conflict, unprocessable } from "../lib/errors.js";

const MAX_KEY_LENGTH  = 255 ;

const sha256 = (data: string|Buffer) => createHash("sha256").update(data).digest("hex");

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function fingerprint(req: Request): string{
    return sha256(
        stableStringify({
            method: req.method,
            url: req.originalUrl,
            body: req.body ?? {},
            file: req.file ? sha256(req.file.buffer) : null,
        })
    )
}

export function idempotency() {
  return async (req: Request, res: Response, next: NextFunction) => {
    const key = req.header("Idempotency-Key");
    if (!key) return next(); // optional for now

    // TODO 2: validate the key
    if (key.length > MAX_KEY_LENGTH) {
      return next(new HttpError(400, `Idempotency-Key must be 1-${MAX_KEY_LENGTH} characters`, "BAD_IDEMPOTENCY_KEY"));
    }

    const { orgId } = req.user!;
    const hash = fingerprint(req);

    try {
      // TODO 3: atomically claim the key. A returned row means we won.
      const claimed = await withTenant(orgId, async (c) => {
        const { rowCount } = await c.query(
          `INSERT INTO idempotency_keys (org_id, key, request_hash)
           VALUES ($1, $2, $3)
           ON CONFLICT (org_id, key) DO NOTHING
           RETURNING key`,
          [orgId, key, hash]
        );
        return rowCount === 1;
      });

      if (!claimed) {
        // TODO 4: someone already has this key
        const existing = await withTenant(orgId, async (c) => {
          const { rows } = await c.query(
            `SELECT request_hash, state, response_code, response_body
             FROM idempotency_keys WHERE org_id = $1 AND key = $2`,
            [orgId, key]
          );
          return rows[0];
        });

        // The owner's request failed and released the key between our two queries
        if (!existing) {
          res.set("Retry-After", "1");
          return next(conflict("Request is being retried, please try again"));
        }
        if (existing.request_hash !== hash) {
          return next(unprocessable("Idempotency-Key was already used with a different request"));
        }
        if (existing.state === "completed") {
          res.set("Idempotent-Replay", "true");
          return res.status(existing.response_code).json(existing.response_body);
        }
        res.set("Retry-After", "1");
        return next(conflict("A request with this Idempotency-Key is still in progress"));
      }

      // TODO 5: we own the key. Save the outcome BEFORE sending the response.
      const persist = (status: number, body: unknown) =>
        withTenant(orgId, async (c) => {
          if (status >= 200 && status < 300) {
            await c.query(
              `UPDATE idempotency_keys
               SET state = 'completed', response_code = $3, response_body = $4
               WHERE org_id = $1 AND key = $2`,
              [orgId, key, status, JSON.stringify(body ?? null)]
            );
          } else {
            // Failed request: release the key so the client can fix it and retry
            await c.query(`DELETE FROM idempotency_keys WHERE org_id = $1 AND key = $2`, [orgId, key]);
          }
        });

      const originalJson = res.json.bind(res);
      res.json = ((body: unknown) => {
        persist(res.statusCode, body)
          .catch((e) => console.error("idempotency persist failed", e))
          .then(() => originalJson(body));
        return res;
      }) as typeof res.json;

      next();
    } catch (e) {
      next(e);
    }
  };
}