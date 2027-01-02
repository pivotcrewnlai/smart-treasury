-- Moves between the user's own accounts (e.g. DNB -> Revolut, Revolut -> bunq) must not count as spending or income.
-- Purely additive: new nullable columns, no UPDATE of existing rows. The app fills them in after each sync.
ALTER TABLE accounts     ADD COLUMN IF NOT EXISTS iban text;              -- '' = looked up, bank gave none
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS debtor_iban text,       -- who paid us (incoming rows)
                         ADD COLUMN IF NOT EXISTS transfer_source text CHECK (transfer_source IN ('iban','match')),
                         ADD COLUMN IF NOT EXISTS transfer_pair_id uuid;   -- the two rows of one matched move share this id
