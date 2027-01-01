-- Your edits to the bills list. Purely additive. Detection (recurring_streams) is never modified by edits,
-- so a re-sync cannot undo a hide, a corrected amount/date, or a bill added by hand.
CREATE TABLE bill_overrides (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stream_key      text,                       -- recurring_streams.plaid_stream_id; NULL for a bill added by hand
  hidden          boolean NOT NULL DEFAULT false,
  amount          numeric(16,2),              -- override (detected) or the amount (manual), in `currency`
  next_date       date,
  name            text,
  currency        text,
  frequency       text,
  is_subscription boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (stream_key IS NOT NULL OR (name IS NOT NULL AND amount IS NOT NULL AND frequency IS NOT NULL AND next_date IS NOT NULL))
);
CREATE UNIQUE INDEX bill_overrides_stream ON bill_overrides(user_id, stream_key) WHERE stream_key IS NOT NULL;
CREATE INDEX ON bill_overrides(user_id);
