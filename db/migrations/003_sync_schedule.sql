-- Scheduling and rate-limit bookkeeping for Enable Banking connections.
ALTER TABLE plaid_items ADD COLUMN next_background_at timestamptz;   -- earliest next unattended sync
ALTER TABLE plaid_items ADD COLUMN rate_limited_until timestamptz;   -- bank said 429: no fetches before this
ALTER TABLE plaid_items ADD COLUMN last_online_at timestamptz;       -- last user-triggered refresh
