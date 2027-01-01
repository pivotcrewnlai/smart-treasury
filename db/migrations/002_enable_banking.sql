-- Enable Banking (PSD2 open banking, EU) as a second data provider next to Plaid.
-- Connections reuse plaid_items so accounts, transactions, alerts and the dashboard work unchanged:
--   plaid_item_id    = 'eb:<session_id>'      access_token_enc = encrypted Enable Banking session id
--   consent_expires_at = PSD2 consent end (about 180 days); status 'needs_reauth' once it lapses
ALTER TABLE plaid_items ADD COLUMN provider text NOT NULL DEFAULT 'plaid' CHECK (provider IN ('plaid','enable_banking'));
ALTER TABLE plaid_items ADD COLUMN aspsp_country text;
