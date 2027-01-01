import type { FastifyInstance, FastifyRequest } from "fastify";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";
import { config, enableBankingEnabled, plaidEnabled } from "../config.js";
import { pool, tx } from "../db.js";
import { requireUser } from "../lib/auth.js";
import { encrypt, decrypt } from "../lib/crypto.js";
import { audit } from "../lib/audit.js";
import * as eb from "../lib/enablebanking.js";
import { syncItem } from "../services/sync.js";

const stateKey = new TextEncoder().encode(config.JWT_SECRET);
const inflight = new Map<string, Promise<{ status: number; body: unknown }>>(); // a code is single-use: a double submit returns the first result
const CONSENT_DAYS = 180; // PSD2 maximum at most banks; the bank may shorten it

export async function ebRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);

  // Which connection methods this deployment supports (drives the Connect buttons).
  app.get("/providers", async () => ({ plaid: plaidEnabled, enable_banking: enableBankingEnabled }));

  const need = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }) =>
    enableBankingEnabled ? null : reply.code(501).send({ error: "enable_banking_not_configured" });

  // Banks available in a country (bunq, Revolut, ING, ...).
  app.get("/eb/banks", async (req, reply) => {
    if (need(reply)) return;
    const { country } = z.object({ country: z.string().length(2).toUpperCase() }).parse(req.query);
    const banks = await eb.listAspsps(country);
    return banks.map((b) => ({ name: b.name, country: b.country, logo: b.logo ?? null })).sort((a, b) => a.name.localeCompare(b.name));
  });

  // Step 1: start authorisation. `state` is a signed, 30 minute token binding the round trip to this user.
  app.post("/eb/auth", async (req, reply) => {
    if (need(reply)) return;
    const b = z.object({ name: z.string().min(1), country: z.string().length(2).toUpperCase(), itemId: z.string().uuid().optional() }).parse(req.body);
    const consent = await pool.query("SELECT 1 FROM consents WHERE user_id=$1 AND scope='bank_link' AND revoked_at IS NULL", [req.userId]);
    if (!consent.rowCount) return reply.code(403).send({ error: "consent_required" });
    const state = await new SignJWT({ n: b.name, c: b.country, r: b.itemId })
      .setProtectedHeader({ alg: "HS256" }).setSubject(req.userId).setAudience("eb-auth").setExpirationTime("30m").sign(stateKey);
    const validUntil = new Date(Date.now() + CONSENT_DAYS * 864e5 - 864e5);
    const r = await eb.startAuth({ name: b.name, country: b.country, state, validUntil });
    return { url: r.url };
  });

  // Step 2: the bank sent the user back to the web app with ?code&state; the web app posts them here.
  app.post("/eb/callback", async (req, reply) => {
    if (need(reply)) return;
    const b = z.object({ code: z.string().min(1), state: z.string().min(1) }).parse(req.body);
    let claims: { n: string; c: string; r?: string };
    try {
      const { payload } = await jwtVerify(b.state, stateKey, { algorithms: ["HS256"], audience: "eb-auth" });
      if (payload.sub !== req.userId) throw new Error("state belongs to another user");
      claims = payload as unknown as typeof claims;
    } catch {
      return reply.code(400).send({ error: "invalid_state" });
    }
    const run = inflight.get(b.code) ?? (() => {
      const p = finishConnection(req, claims, b.code).finally(() => setTimeout(() => inflight.delete(b.code), 60_000));
      inflight.set(b.code, p);
      return p;
    })();
    const r = await run;
    return reply.code(r.status).send(r.body);
  });

  async function finishConnection(req: FastifyRequest, claims: { n: string; c: string; r?: string }, code: string) {
    const session = await eb.createSession(code);
    const itemKey = `eb:${session.session_id}`;
    const expires = session.access?.valid_until ?? new Date(Date.now() + CONSENT_DAYS * 864e5).toISOString();
    const id = await tx(async (c) => {
      const r = await c.query(
        `INSERT INTO plaid_items(user_id,plaid_item_id,institution_name,access_token_enc,provider,aspsp_country,consent_expires_at)
         VALUES ($1,$2,$3,'pending','enable_banking',$4,$5) RETURNING id`, [req.userId, itemKey, session.aspsp.name, session.aspsp.country, expires]);
      await c.query("UPDATE plaid_items SET access_token_enc=$2 WHERE id=$1", [r.rows[0].id, encrypt(session.session_id, itemKey)]);
      await audit({ userId: req.userId, actor: "user", action: "item.linked", target: r.rows[0].id, meta: { provider: "enable_banking" }, ip: req.ip }, c);
      return r.rows[0].id as string;
    });
    // First sync moves the accounts (matched by stable account hash) onto the new item; then retire the replaced connection.
    let synced = true;
    await syncItem(id).catch((e) => { synced = false; req.log.error({ eb_code: e?.code, eb_status: e?.status, msg: String(e?.message ?? e).slice(0, 200) }, "initial eb sync failed"); });
    if (claims.r) {
      const old = await pool.query("SELECT plaid_item_id, access_token_enc FROM plaid_items WHERE id=$1 AND user_id=$2 AND provider='enable_banking'", [claims.r, req.userId]);
      if (old.rows[0]) {
        await eb.deleteSession(decrypt(old.rows[0].access_token_enc, old.rows[0].plaid_item_id)).catch(() => {});
        await pool.query("DELETE FROM plaid_items WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM accounts WHERE item_id=$1)", [claims.r]);
      }
    }
    return { status: 201, body: { item_id: id, accounts: session.accounts.length, synced } };
  }
}
