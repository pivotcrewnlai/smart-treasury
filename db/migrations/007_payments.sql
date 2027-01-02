-- Groundwork for paying bills with an explicit confirmation. Purely additive: three new tables, nothing existing is touched.
-- Payments are OFF by default (PAYMENTS_ENABLED=false and payment_settings.enabled=false).
CREATE TABLE payees (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         text NOT NULL,
  iban         text NOT NULL,
  usable_after timestamptz NOT NULL,          -- a new payee can only be paid after a cooling-off period
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, iban)
);
CREATE TABLE payment_settings (
  user_id         uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled         boolean NOT NULL DEFAULT false,
  max_per_payment numeric(16,2) NOT NULL DEFAULT 250,
  max_per_day     numeric(16,2) NOT NULL DEFAULT 500,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
-- Every attempt that passes the rules is logged here (prepared, confirmed, cancelled, expired, failed). Attempts refused by the rules are not stored.
CREATE TABLE payment_drafts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payee_id     uuid NOT NULL REFERENCES payees(id),
  amount       numeric(16,2) NOT NULL CHECK (amount > 0),
  currency     text NOT NULL,
  reference    text,
  status       text NOT NULL CHECK (status IN ('prepared','cancelled','expired','confirmed','sent','failed')),
  provider     text,
  provider_ref text,
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  confirmed_at timestamptz
);
CREATE INDEX ON payment_drafts(user_id, created_at DESC);
