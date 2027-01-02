-- Additive. Stores the bunq installation (RSA key + installation token), encrypted with TOKEN_ENC_KEYS like the other bank tokens,
-- so the app does not register a new device with bunq at every restart. The bunq API key itself is never stored here; it stays in .env.
CREATE TABLE IF NOT EXISTS bunq_link (
  env        text PRIMARY KEY CHECK (env IN ('sandbox','production')),
  enc_blob   text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
