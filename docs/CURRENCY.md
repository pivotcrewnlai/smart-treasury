# Multi-currency: everything reported in one currency

Totals, budgets and forecasts are in one reporting currency (`BASE_CURRENCY`, default `EUR`). A transaction in another
currency (for example a USD pocket in Revolut) is converted when it is synced. Nothing is thrown away. Rows stored before this feature are filled in by the next sync (up to 2000 per sync).

## What is stored per transaction

| Column | Meaning |
| --- | --- |
| `amount`, `iso_currency` | The amount in the reporting currency. All existing dashboards and forecasts read these, so they needed no change. |
| `original_amount`, `original_currency` | Exactly what the bank reported (same sign convention as `amount`). |
| `fx_rate` | Reporting currency per 1 unit of the original currency. |
| `fx_source` | `native` (already in the reporting currency), `bank_provided`, `ecb_historical`, or `pending` (no rate yet). |

Amounts are handled as exact decimals (scaled integers), never floats, and rounded half away from zero to 2 decimals.

## How a rate is chosen

1. Already in the reporting currency: used as is. (An EUR entry that also carries a foreign "instructed amount" is still just EUR.)
2. The bank's own rate, if Enable Banking supplies one (field `exchange_rate`, with `unit_currency`) **and** it agrees with the ECB rate within 5%.
   A rate that is far off is probably about another currency pair, so it is ignored.
3. The ECB reference rate for the **booking date** (value date if there is no booking date), through [Frankfurter](https://frankfurter.dev).
   On weekends and bank holidays the service answers with the last business day's rate. No API key is needed.

Rates for past dates are cached in the `fx_rates` table (key: date, base, target), so syncing hundreds of transactions makes
one request per currency per day, once. Rates for today are not final and are only kept in memory for 10 minutes.

If no rate can be had (rate service down), the transaction is saved as `pending` with its original figures and is converted
automatically at the next sync. Until then it shows in its original currency amount, so totals can be slightly off for a few hours.

## Settings (.env, both optional)

- `BASE_CURRENCY` reporting currency, default `EUR`. Changing it converts all stored transactions from their original amounts at the next sync.
- `FX_API_URL` default `https://api.frankfurter.dev/v1`.

## Not covered

- Account *balances* are stored in the account's own currency. For display and alerts they are converted at today's ECB rate on the fly (`current_balance_base` in `/accounts`, the net-worth line from `/networth`, and the low-balance alert). If no rate is available the conversion is skipped, never guessed.
- Plaid transactions are converted by the same catch-up step after an Enable Banking sync, not at Plaid sync time.
- Currencies that are not 2-decimal (JPY, KWD) are rounded to 2 decimals.
