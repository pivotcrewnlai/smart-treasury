-- Mark a bill whose amount varies with use (energy, water), so a higher payment is not reported as a price increase. Additive: one nullable column.
ALTER TABLE bill_overrides ADD COLUMN IF NOT EXISTS variable_amount boolean;
