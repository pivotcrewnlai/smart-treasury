-- Mark a bill as paid automatically (direct debit, card subscription, standing order). Purely additive: one nullable column.
-- NULL = not decided (the app may hint), true = automatic, false = "I pay this by hand" (stops the hint).
ALTER TABLE bill_overrides ADD COLUMN IF NOT EXISTS automatic boolean;
