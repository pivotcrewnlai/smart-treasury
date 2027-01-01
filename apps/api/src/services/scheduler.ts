import { config, enableBankingEnabled } from "../config.js";
import { pool } from "../db.js";
import { syncItem } from "./sync.js";

/**
 * Unattended syncs for Enable Banking connections. Banks limit these (often ~4 a day per account), so:
 * - each item is synced at most once per EB_BACKGROUND_INTERVAL_HOURS (default 6 = at most 4 a day), tracked in the database so restarts cannot exceed it;
 * - no PSU headers are sent, because the person is not using the app;
 * - after a 429 (rate_limited_until) an item is left alone for 6 hours.
 * The app runs on your own computer: when it starts it catches up on whatever is due, then checks every 5 minutes.
 */
export async function runDueSyncs(): Promise<number> {
  if (!enableBankingEnabled) return 0;
  const due = await pool.query(
    `SELECT id FROM plaid_items
     WHERE provider='enable_banking' AND status IN ('healthy','error')
       AND COALESCE(next_background_at, now()) <= now() AND COALESCE(rate_limited_until, now()) <= now()
       AND (consent_expires_at IS NULL OR consent_expires_at > now())
     ORDER BY last_synced_at NULLS FIRST`);
  let n = 0;
  for (const { id } of due.rows) {
    // Reserve the slot first: a crash or failure must not turn into a retry storm against the bank.
    await pool.query("UPDATE plaid_items SET next_background_at = now() + $2::float8 * interval '1 hour' WHERE id=$1", [id, config.EB_BACKGROUND_INTERVAL_HOURS]);
    try { await syncItem(id); n++; } catch (e) {
      const x = e as { code?: string; status?: number; message?: string };
      console.error(JSON.stringify({ level: "error", msg: "background sync failed", item: id, eb_code: x.code, eb_status: x.status }));
    }
  }
  return n;
}

export function startScheduler(): void {
  if (config.ENABLE_SCHEDULER !== "true" || !enableBankingEnabled) return;
  const tick = () => void runDueSyncs().catch((e) => console.error(JSON.stringify({ level: "error", msg: "scheduler tick failed", err: String(e?.message ?? e).slice(0, 200) })));
  setTimeout(tick, 15_000); // catch up shortly after start
  setInterval(tick, 5 * 60_000).unref();
}
