import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import { pool } from "../db.js";
import { plaid } from "../lib/plaid.js";
import { audit } from "../lib/audit.js";
import { syncItem } from "../services/sync.js";

const keyCache = new Map<string, JWK>();

/** Verify Plaid's signed webhook: ES256 JWT in `Plaid-Verification`, body hash claim, max age 5 min. */
async function verify(raw: Buffer, jwt: string | undefined): Promise<boolean> {
  if (!jwt) return false;
  try {
    const { alg, kid } = decodeProtectedHeader(jwt);
    if (alg !== "ES256" || !kid) return false;
    let jwk = keyCache.get(kid);
    if (!jwk) {
      const { data } = await plaid.webhookVerificationKeyGet({ key_id: kid });
      jwk = data.key as unknown as JWK;
      keyCache.set(kid, jwk);
    }
    const { payload } = await jwtVerify(jwt, await importJWK(jwk, "ES256"), { algorithms: ["ES256"], maxTokenAge: "5 min" });
    const expected = Buffer.from(String(payload.request_body_sha256), "hex");
    const actual = createHash("sha256").update(raw).digest();
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export async function webhookRoutes(app: FastifyInstance) {
  // Keep the exact bytes: the signature covers the raw body, not re-serialized JSON.
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  app.post("/webhooks/plaid", async (req, reply) => {
    const raw = req.body as Buffer;
    if (!(await verify(raw, req.headers["plaid-verification"] as string | undefined))) {
      await audit({ actor: "webhook", action: "webhook.rejected", meta: { reason: "bad_signature" }, ip: req.ip });
      return reply.code(401).send();
    }
    const body = JSON.parse(raw.toString("utf8")) as { webhook_type: string; webhook_code: string; item_id?: string; error?: { error_code?: string } };
    const sha = createHash("sha256").update(raw).digest("hex");
    const ins = await pool.query(
      `INSERT INTO webhook_events(plaid_item_id,webhook_type,webhook_code,body_sha256,payload) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (body_sha256) DO NOTHING RETURNING id`, [body.item_id, body.webhook_type, body.webhook_code, sha, body]);
    if (!ins.rowCount) return reply.code(200).send(); // duplicate delivery

    reply.code(200).send(); // ack fast (Plaid expects a response within 10s); process after
    void handle(body, ins.rows[0].id).catch((e) => req.log.error({ err: e }, "webhook processing failed"));
  });
}

async function handle(b: { webhook_type: string; webhook_code: string; item_id?: string; error?: { error_code?: string } }, eventId: string) {
  try {
    const item = b.item_id ? (await pool.query("SELECT id,user_id FROM plaid_items WHERE plaid_item_id=$1", [b.item_id])).rows[0] : undefined;
    if (!item) return;
    const key = `${b.webhook_type}:${b.webhook_code}`;
    switch (key) {
      case "TRANSACTIONS:SYNC_UPDATES_AVAILABLE":
      case "TRANSACTIONS:RECURRING_TRANSACTIONS_UPDATE":
        await syncItem(item.id); break;
      case "ITEM:ERROR":
        if (b.error?.error_code === "ITEM_LOGIN_REQUIRED") await pool.query("UPDATE plaid_items SET status='needs_reauth' WHERE id=$1", [item.id]);
        break;
      case "ITEM:PENDING_EXPIRATION": // consent about to lapse: prompt re-auth via update mode
      case "ITEM:PENDING_DISCONNECT":
        await pool.query("UPDATE plaid_items SET status='pending_expiration' WHERE id=$1", [item.id]);
        await pool.query(
          `INSERT INTO alerts(user_id,type,severity,title,body,dedupe_key) VALUES ($1,'reauth_needed','warning','Bank connection expiring','Reconnect soon to keep data flowing.',$2)
           ON CONFLICT (user_id,dedupe_key) DO NOTHING`, [item.user_id, `expire:${item.id}`]);
        break;
      case "ITEM:USER_PERMISSION_REVOKED":
      case "ITEM:USER_ACCOUNT_REVOKED":
        await pool.query("UPDATE plaid_items SET status='revoked' WHERE id=$1", [item.id]);
        await audit({ userId: item.user_id, actor: "webhook", action: "item.revoked", target: item.id });
        break;
      case "ITEM:LOGIN_REPAIRED":
        await pool.query("UPDATE plaid_items SET status='healthy', last_error_code=NULL WHERE id=$1", [item.id]);
        await syncItem(item.id); break;
      default: break; // ignore INITIAL_UPDATE/HISTORICAL_UPDATE (covered by SYNC_UPDATES_AVAILABLE) and others
    }
    await pool.query("UPDATE webhook_events SET processed_at=now() WHERE id=$1", [eventId]);
  } catch (e) {
    await pool.query("UPDATE webhook_events SET error=$2 WHERE id=$1", [eventId, String(e).slice(0, 500)]);
    throw e;
  }
}
