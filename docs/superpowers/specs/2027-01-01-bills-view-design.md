# Upcoming bills view (design, for approval)

## Why
ob wants to see, first, which bills are coming and how much. Cash-flow line and email alerts come later on the same list.

## Goals
- A "Bills" section on the dashboard: upcoming bills by date, amount in EUR (NOK converted), subscriptions marked, totals for the next 7 and 30 days.
- ob can hide a wrong guess, fix its amount or date, and add bills the bank history can't show (rent, yearly fees).
- Edits survive every sync and app update.

## Non-goals (later)
Cash-flow line, email/push alerts, budgets, paying bills. Read-only toward banks.

## Approach (chosen)
Separate edits layer. Detection (recurringEb.ts) is untouched. Table `bill_overrides` (additive migration): hide flag, amount override, next-date override, or a full manual bill (name, amount, currency, frequency, next date, account optional). The API merges overrides over detected streams when serving the list. A re-sync cannot undo an edit. Rejected: editing detected rows in place (re-detection can duplicate), copying into an own list (drifts, bigger).

## Behaviour
- Roll dates forward: a monthly bill's next date advances by its frequency, so manual bills never go stale.
- Show a bill as "overdue?" if its date passed and no matching payment was seen; never count it twice.
- Amounts converted to EUR with the existing fx helper; original currency shown small.
- If no rate is available, show the bill in its own currency and leave it out of the EUR totals.
- Hidden bills are listed under "Hidden" with a one-tap restore.

## My calls (ob can change)
- Placed as a section on the main dashboard, above spending.
- Horizon is 30 days by default, with a 90-day toggle.
- Also fixes the forecast starting cash so NOK balances convert to EUR.
- Tested with the mock-bank e2e plus unit tests for the merge.

## Left to the builder
Exact layout, edit-form UI, endpoint names.
