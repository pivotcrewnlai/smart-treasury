import type { Pool, PoolClient } from "pg";
import { pool } from "../db.js";

export async function audit(
  a: { userId?: string | null; actor: "user" | "system" | "webhook"; action: string; target?: string; meta?: object; ip?: string },
  db: Pool | PoolClient = pool,
) {
  // Never put tokens, account numbers or transaction contents in meta.
  await db.query("INSERT INTO audit_log(user_id,actor,action,target,meta,ip) VALUES ($1,$2,$3,$4,$5,$6)", [
    a.userId ?? null, a.actor, a.action, a.target ?? null, JSON.stringify(a.meta ?? {}), a.ip ?? null,
  ]);
}
