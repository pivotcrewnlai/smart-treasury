import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { config } from "../config.js";

// Envelope format: v1.<keyId>.<iv>.<tag>.<ciphertext>  (base64url parts)
// Keys come from TOKEN_ENC_KEYS ("id:base64,id2:base64"); first key encrypts, all decrypt (rotation).
// PRODUCTION: replace key source with a KMS data key (AWS KMS / GCP KMS) and keep this AEAD format.
const keys = new Map<string, Buffer>();
let activeId = "";
for (const [i, entry] of config.TOKEN_ENC_KEYS.split(",").entries()) {
  const [id, b64] = entry.split(":");
  if (!id || !b64) throw new Error("Bad TOKEN_ENC_KEYS entry");
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) throw new Error(`Key ${id} must be 32 bytes`);
  keys.set(id, key);
  if (i === 0) activeId = id;
}

export function encrypt(plaintext: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keys.get(activeId)!, iv);
  c.setAAD(Buffer.from(aad)); // binds ciphertext to its row (e.g. plaid_item_id)
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ["v1", activeId, iv, c.getAuthTag(), ct].map((p, i) => (i < 2 ? p : (p as Buffer).toString("base64url"))).join(".");
}

export function decrypt(envelope: string, aad: string): string {
  const [v, id, iv, tag, ct] = envelope.split(".");
  const key = id ? keys.get(id) : undefined;
  if (v !== "v1" || !key || !iv || !tag || !ct) throw new Error("Invalid token envelope");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}
