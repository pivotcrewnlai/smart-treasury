-- smart-treasury initial schema (PostgreSQL 15+)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);

-- Explicit, versioned consent records (what the user agreed to, when).
CREATE TABLE consents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope         text NOT NULL,            -- 'bank_link','ai_analysis','notifications','iot_readonly'
  policy_version text NOT NULL,
  granted_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz
);

-- One row per Plaid Item (a login at an institution).
CREATE TABLE plaid_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plaid_item_id   text NOT NULL UNIQUE,
  institution_id  text,
  institution_name text,
  access_token_enc text NOT NULL,         -- AES-256-GCM envelope, never plaintext
  tx_cursor       text,                   -- /transactions/sync cursor
  status          text NOT NULL DEFAULT 'healthy'
                  CHECK (status IN ('healthy','needs_reauth','pending_expiration','error','revoked')),
  last_error_code text,
  consent_expires_at timestamptz,
  last_synced_at  timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON plaid_items(user_id);

CREATE TABLE accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id         uuid NOT NULL REFERENCES plaid_items(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plaid_account_id text NOT NULL UNIQUE,
  name            text NOT NULL,
  mask            text,
  type            text NOT NULL,          -- depository, credit, loan, investment
  subtype         text,
  iso_currency    text DEFAULT 'USD',
  current_balance numeric(16,2),
  available_balance numeric(16,2),
  credit_limit    numeric(16,2),
  hidden          boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON accounts(user_id);

-- Daily balance history for net-worth and cash-flow charts.
CREATE TABLE balance_snapshots (
  account_id      uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  as_of           date NOT NULL,
  current_balance numeric(16,2),
  available_balance numeric(16,2),
  PRIMARY KEY (account_id, as_of)
);

CREATE TABLE transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id      uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plaid_transaction_id text NOT NULL UNIQUE,
  amount          numeric(16,2) NOT NULL, -- Plaid sign: positive = money out
  iso_currency    text DEFAULT 'USD',
  posted_date     date NOT NULL,
  authorized_date date,
  merchant_name   text,
  name            text NOT NULL,
  category_primary text,                  -- Plaid personal_finance_category
  category_detailed text,
  user_category   text,                   -- user override
  pending         boolean NOT NULL DEFAULT false,
  is_transfer     boolean NOT NULL DEFAULT false,
  removed_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON transactions(user_id, posted_date DESC);
CREATE INDEX ON transactions(account_id, posted_date DESC);

-- Recurring bills, subscriptions, income (from /transactions/recurring/get).
CREATE TABLE recurring_streams (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id      uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plaid_stream_id text NOT NULL UNIQUE,
  kind            text NOT NULL CHECK (kind IN ('inflow','outflow')),
  description     text NOT NULL,
  merchant_name   text,
  frequency       text NOT NULL,          -- WEEKLY, BIWEEKLY, SEMI_MONTHLY, MONTHLY, ANNUALLY
  average_amount  numeric(16,2) NOT NULL,
  last_amount     numeric(16,2),
  last_date       date,
  predicted_next_date date,
  is_active       boolean NOT NULL DEFAULT true,
  is_subscription boolean NOT NULL DEFAULT false,
  user_confirmed  boolean,                -- null = unreviewed
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON recurring_streams(user_id, predicted_next_date);

CREATE TABLE budgets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category        text NOT NULL,
  monthly_limit   numeric(16,2) NOT NULL,
  UNIQUE (user_id, category)
);

CREATE TABLE goals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('emergency_fund','savings','debt_payoff','bill_buffer','investing_readiness')),
  name            text NOT NULL,
  target_amount   numeric(16,2) NOT NULL,
  current_amount  numeric(16,2) NOT NULL DEFAULT 0,
  linked_account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
  target_date     date,
  priority        int NOT NULL DEFAULT 100, -- lower = higher priority (reserve -> debt -> invest)
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alerts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type            text NOT NULL,          -- low_balance, unusual_txn, bill_due, reauth_needed, budget_exceeded
  severity        text NOT NULL DEFAULT 'info',
  title           text NOT NULL,
  body            text,
  dedupe_key      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  read_at         timestamptz,
  UNIQUE (user_id, dedupe_key)
);

-- Raw webhook log: idempotency + replay + debugging.
CREATE TABLE webhook_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plaid_item_id   text,
  webhook_type    text NOT NULL,
  webhook_code    text NOT NULL,
  body_sha256     text NOT NULL UNIQUE,   -- duplicate deliveries are ignored
  payload         jsonb NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,
  error           text
);

-- Append-only audit trail. App role gets INSERT/SELECT only.
CREATE TABLE audit_log (
  id              bigserial PRIMARY KEY,
  user_id         uuid,
  actor           text NOT NULL,          -- 'user','system','webhook'
  action          text NOT NULL,          -- 'item.linked','item.unlinked','data.exported','token.decrypted', ...
  target          text,
  meta            jsonb NOT NULL DEFAULT '{}',
  ip              inet,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_log(user_id, at DESC);

CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
