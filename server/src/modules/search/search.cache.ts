import { createHash } from "node:crypto";
import { Redis } from "ioredis";
import { env } from "../../config/env.js";
import type { Caller, SearchHit } from "./search.service.js";

const TTL_SECONDS = 60;

// Fail fast: a slow or dead Redis must not hang a search.
const cacheRedis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, commandTimeout: 500 });
cacheRedis.on("error", (e) => console.error("[search-cache redis]", e.message));

const versionKey = (orgId: string): string => `searchver:${orgId}`;

export interface CacheLookup {
  key: string | null; // null means Redis is unavailable, so do not store
  hits: SearchHit[] | null;
}

export async function lookupSearch(caller: Caller, q: string, limit: number): Promise<CacheLookup> {
  try {
    const version = (await cacheRedis.get(versionKey(caller.orgId))) ?? "0";
    const queryHash = createHash("sha256").update(q.trim()).digest("hex");
    const key = `search:${caller.orgId}:${version}:${caller.role}:${limit}:${queryHash}`;
    const raw = await cacheRedis.get(key);
    return { key, hits: raw === null ? null : (JSON.parse(raw) as SearchHit[]) };
  } catch (err) {
    console.error("search cache read failed, failing open:", err);
    return { key: null, hits: null };
  }
}

export async function storeSearch(key: string, hits: SearchHit[]): Promise<void> {
  try {
    await cacheRedis.set(key, JSON.stringify(hits), "EX", TTL_SECONDS);
  } catch (err) {
    console.error("search cache write failed:", err);
  }
}

export async function invalidateOrgSearch(orgId: string): Promise<void> {
  try {
    await cacheRedis.incr(versionKey(orgId));
  } catch (err) {
    // Stale entries can survive until their TTL expires.
    console.error("search cache invalidation failed:", err);
  }
}