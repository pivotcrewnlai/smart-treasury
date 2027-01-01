import type { FastifyInstance } from "fastify";
import { CountryCode, Products } from "plaid";
import { z } from "zod";
import { config, plaidEnabled } from "../config.js";
import { pool, tx } from "../db.js";
import { requireUser } from "../lib/auth.js";
import { encrypt } from "../lib/crypto.js";
import { plaid } from "../lib/plaid.js";
import * as eb from "../lib/enablebanking.js";
import { audit } from "../lib/audit.js";
import { syncItem } from "../services/sync.js";

export async function linkRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);

  // 1) Create a link_token. Requires recorded bank_link consent. Pass itemId to open Link in update mode (re-auth).
  app.post("/link/token", async (req, reply) => {
    if (!plaidEnabled) return reply.code(501).send({ error: "plaid_not_configured" });
    const { itemId } = z.object({ itemId: z.string().uuid().optional() }).parse(req.body ?? {});
    const consent = await pool.query(
      "SELECT 1 FROM consents WHERE user_id=$1 AND scope='bank_link' AND revoked_at IS NULL", [req.userId]);
    if (!consent.rowCount) return reply.code(403).send({ error: "consent_required" });

    let access_token: string | undefined;
    if (itemId) {
      // Update mode needs the item's access token (decrypted only here, never returned to the client).
      const { decrypt } = await import("../lib/crypto.js");
      const r = await pool.query("SELECT plaid_item_id, access_token_enc FROM plaid_items WHERE id=$1 AND user_id=$2", [itemId, req.userId]);
      if (!r.rows[0]) return reply.code(404).send({ error: "not_found" });
      access_token = decrypt(r.rows[0].access_token_enc, r.rows[0].plaid_item_id);
    }
    const { data } = await plaid.linkTokenCreate({
      user: { client_user_id: req.userId },
      client_name: "Smart Treasury",
      language: "en",
      country_codes: [CountryCode.Us],
      webhook: config.PLAID_WEBHOOK_URL,
      redirect_uri: config.PLAID_REDIRECT_URI || undefined,
      ...(access_token ? { access_token } : { products: [Products.Transactions] }),
      transactions: { days_requested: 730 },
    });
    return { link_token: data.link_token };
  });

  // 2) Exchange public_token -> access_token server-side; encrypt before storing; kick off first sync.
  app.post("/link/exchange", async (req, reply) => {
    if (!plaidEnabled) return reply.code(501).send({ error: "plaid_not_configured" });
    const body = z.object({
      public_token: z.string().min(1),
      institution: z.object({ institution_id: z.string().nullable(), name: z.string().nullable() }).optional(),
    }).parse(req.body);
    const { data } = await plaid.itemPublicTokenExchange({ public_token: body.public_token });
    const id = await tx(async (c) => {
      const r = await c.query(
        `INSERT INTO plaid_items(user_id,plaid_item_id,institution_id,institution_name,access_token_enc)
         VALUES ($1,$2,$3,$4,'pending') ON CONFLICT (plaid_item_id) DO UPDATE SET status='healthy' RETURNING id`,
        [req.userId, data.item_id, body.institution?.institution_id, body.institution?.name]);
      // AAD = plaid_item_id binds the ciphertext to this item.
      await c.query("UPDATE plaid_items SET access_token_enc=$2 WHERE id=$1", [r.rows[0].id, encrypt(data.access_token, data.item_id)]);
      await audit({ userId: req.userId, actor: "user", action: "item.linked", target: r.rows[0].id, ip: req.ip }, c);
      return r.rows[0].id as string;
    });
    void syncItem(id).catch((e) => req.log.error({ err: e }, "initial sync failed")); // webhooks continue from here
    return reply.code(201).send({ item_id: id });
  });

  // Unlink: revoke at Plaid, then delete local data (user-initiated deletion).
  app.delete("/items/:id", async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const r = await pool.query("SELECT plaid_item_id, access_token_enc, provider FROM plaid_items WHERE id=$1 AND user_id=$2", [id, req.userId]);
    if (!r.rows[0]) return reply.code(404).send({ error: "not_found" });
    const { decrypt } = await import("../lib/crypto.js");
    const secret = decrypt(r.rows[0].access_token_enc, r.rows[0].plaid_item_id);
    if (r.rows[0].provider === "enable_banking") await eb.deleteSession(secret).catch(() => { /* already closed at the bank: still delete locally */ });
    else await plaid.itemRemove({ access_token: secret });
    await pool.query("DELETE FROM plaid_items WHERE id=$1", [id]); // cascades accounts/transactions
    await audit({ userId: req.userId, actor: "user", action: "item.unlinked", target: id, ip: req.ip });
    return reply.code(204).send();
  });
}
