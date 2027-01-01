-- Multi-currency normalization. Purely additive: nothing is dropped or rewritten destructively.
-- `amount` / `iso_currency` keep meaning "amount in the reporting currency" so every existing query stays correct;
-- the bank's original figures and the conversion used are kept alongside.
ALTER TABLE transactions
  ADD COLUMN original_amount   numeric(18,4),   -- exactly what the bank reported (signed like `amount`)
  ADD COLUMN original_currency text,
  ADD COLUMN fx_rate           numeric(18,8),   -- reporting currency per 1 unit of original_currency
  ADD COLUMN fx_source         text CHECK (fx_source IN ('native','bank_provided','ecb_historical','pending'));

-- Existing EUR rows are already in the reporting currency. Anything else stays NULL and is converted by the
-- app's backfill at the next sync (it needs the configured base currency and the rate service).
UPDATE transactions SET original_amount = amount, original_currency = iso_currency, fx_rate = 1, fx_source = 'native'
 WHERE iso_currency IS NULL OR iso_currency = 'EUR';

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
