-- Multi-currency normalization. Purely additive: nothing is dropped or rewritten destructively.
-- `amount` / `iso_currency` keep meaning "amount in the reporting currency" so every existing query stays correct;
-- the bank's original figures and the conversion used are kept alongside.
ALTER TABLE transactions
  ADD COLUMN original_amount   numeric(18,4),   -- exactly what the bank reported (signed like `amount`)
  ADD COLUMN original_currency text,
  ADD COLUMN fx_rate           numeric(18,8),   -- reporting currency per 1 unit of original_currency
  ADD COLUMN fx_source         text CHECK (fx_source IN ('native','bank_provided','ecb_historical','pending'));

-- Existing rows are left untouched (no UPDATE here): the app fills original_*/fx_* for them at the next sync,
-- using the configured base currency (see normalizeBacklog).

-- Historical reference rates, keyed by the requested date (like "2026-12-28:USD:EUR").
CREATE TABLE fx_rates (
  rate_date   date NOT NULL,
  base        text NOT NULL,
  target      text NOT NULL,
  rate        numeric(18,8) NOT NULL,
  source_date date NOT NULL,          -- the business day the ECB actually published (differs on weekends/holidays)
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rate_date, base, target)
);
