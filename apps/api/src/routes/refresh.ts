import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { config, enableBankingEnabled } from "../config.js";
import { pool } from "../db.js";
import { requireUser } from "../lib/auth.js";
import type { PsuHeaders } from "../lib/enablebanking.js";
import { syncItem } from "../services/sync.js";

const MIN_GAP_SECONDS = 60; // don't hammer a bank if the button is pressed repeatedly

/** The headers that tell a bank "a person is using the app right now" (which lifts its unattended-fetch limit). Values are never logged. */
function psuHeaders(req: FastifyRequest): PsuHeaders {
  const h: PsuHeaders = { "Psu-Ip-Address": config.EB_PSU_IP || req.ip };
  const map: [string, string][] = [["user-agent", "Psu-User-Agent"], ["accept", "Psu-Accept"], ["accept-language", "Psu-Accept-Language"],
    ["accept-encoding", "Psu-Accept-Encoding"], ["accept-charset", "Psu-Accept-Charset"], ["referer", "Psu-Referer"]];
  for (const [from, to] of map) { const v = req.headers[from]; if (typeof v === "string" && v) h[to] = v; }
  return h;
}

export async function refreshRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);

  // Fetch fresh data now. Only called when the person pressed Refresh or opened the dashboard, so PSU headers are sent.
  app.post("/refresh", async (req, reply) => {
    if (!enableBankingEnabled) return reply.code(501).send({ error: "enable_banking_not_configured" });
    const { itemId } = z.object({ itemId: z.string().uuid().optional() }).parse(req.body ?? {});
    const items = (await pool.query(
      `SELECT id, institution_name, status, rate_limited_until,
              (last_online_at IS NOT NULL AND last_online_at > now() - make_interval(secs => $3)) AS too_soon
       FROM plaid_items WHERE user_id=$1 AND provider='enable_banking' AND status IN ('healthy','error') AND ($2::uuid IS NULL OR id=$2)`,
      [req.userId, itemId ?? null, MIN_GAP_SECONDS])).rows;
    const results: { item_id: string; bank: string; result: string; until?: string; code?: string }[] = [];
    for (const it of items) {
      const base = { item_id: it.id, bank: it.institution_name };
      if (it.rate_limited_until && new Date(it.rate_limited_until) > new Date()) { results.push({ ...base, result: "rate_limited", until: new Date(it.rate_limited_until).toISOString() }); continue; }
      if (it.too_soon) { results.push({ ...base, result: "just_updated" }); continue; }
      await pool.query("UPDATE plaid_items SET last_online_at=now() WHERE id=$1", [it.id]);
      try { await syncItem(it.id, { psu: psuHeaders(req) }); results.push({ ...base, result: "updated" }); }
      catch (e) {
        const x = e as { code?: string; status?: number };
        req.log.error({ eb_code: x.code, eb_status: x.status }, "refresh failed");
        results.push({ ...base, result: x.code === "ASPSP_RATE_LIMIT_EXCEEDED" ? "rate_limited" : "failed", code: x.code });
      }
    }
    return { results };
  });
}
