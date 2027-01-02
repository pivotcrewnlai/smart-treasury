# Smart Treasury — Personal Financial Intelligence & Bill Pay System

**Version:** 2.0 (NL + NO Multi-Currency Edition)  
**Target Architecture:** Monorepo (`apps/web` React/Vite/TypeScript + `apps/api` Node/TypeScript + PostgreSQL)  
**Banking & Payment Rails:** Enable Banking (AIS — bunq, DNB, Revolut), bunq API (`DraftPayment`), SEPA EPC QR, Norwegian KID / AvtaleGiro / eFaktura

---

**1. Product Vision & Core Objectives**

Smart Treasury is a single-user personal finance command center designed for cross-border living between the **Netherlands (EUR)** and **Norway (NOK)**. It eliminates blind spots across multi-currency accounts, automates bill tracking, forecasts short-term liquidity, and streamlines bill execution without sacrificing human-in-the-loop financial safety.

**Priority Hierarchy**

1. **Honest Financial Visibility:** Reconciled cash balances, net worth separated from liquid cash, and transfer-adjusted spending analytics across EUR and NOK.
2. **Predictive Cash Flow & Bill Tracking:** Automated detection of recurring expenses split into `open` (manual), `paidAgain` (settled this cycle, due next cycle), and `automatic` (Direct Debit / AvtaleGiro), powering a 30-day cash runway projection.
3. **Streamlined Multi-Bank Bill Execution:** One-click payment workflows adapted to Dutch and Norwegian banking constraints without requiring a regulated PISP license.
4. **Proactive Alerts & Savings Guidance:** Early warnings for low balances, overdue automatic debits, subscription price hikes, expiring 90-day PSD2 consents, and idle cash optimization.

---

**2. System Architecture & Data Integrity Rules**

**2.1 Multi-Currency Engine (`EUR` & `NOK`)**

- **Native Storage:** All `accounts`, `transactions`, and `bills` persist their exact native `amount` and `currency` (`EUR` or `NOK`). Never overwrite native amounts with converted figures.
- **Reporting Currency Toggle:** The UI supports switching the global display currency (`EUR €` or `NOK kr`), converting foreign balances and flows using daily historical/spot FX rates cached in `fx_rates`.
- **Internal Transfer Exclusion:** Transfers between the user's own linked IBANs/accounts (including EUR ↔ NOK currency conversions via Revolut or Wise) are tagged as internal transfers and excluded from monthly income and spending totals.

**2.2 Enable Banking (AIS) & PSD2 Guardrails**

- **Read-Only Banking Ingestion:** Enable Banking is used strictly for Account Information Services (AIS) across **bunq (NL)**, **DNB (NO)**, and **Revolut (EUR/NOK)**.
- **Rate-Limit Protection:** Respect European PSD2 limits (max 4 background pulls per account/day) via scheduled syncs and manual refresh cooldowns.
- **90-Day Consent Lifecycle:** Track `valid_until` on every bank connection. Surface a warning banner and alert 7 days prior to expiry with a one-click re-authentication flow.
- **High-Volume Query Support:** Transaction queries and CSV exports support up to `10,000` rows per date range with explicit UI notification if the cap is reached, using the same signs in UI tables and CSV exports.
- **Sign Conventions:**
    - **Display (UI tables and CSV exports):** outflows are negative, inflows are positive.
    - **Storage (database and API):** the opposite, following Plaid: positive = money out, negative = money in. Enable Banking sends a credit/debit flag instead, and the sync sets the sign from it. The sign is flipped only when amounts are shown or exported; stored amounts are never changed for display.

---

**3. Feature Specifications**

**Feature 1: Financial Overview & Honest Metrics (`apps/web/src/metrics.ts`)**

- **Headline Metric — "Cash Now":** Displays total liquid cash across checking and instant-access savings accounts (matching the exact starting baseline of the 30-day cash flow forecast).
- **Secondary Metric — "Net Worth":** Displayed directly beneath Cash Now, factoring in credit card balances, loans, or illiquid investment accounts.
- **Period Switcher Race-Condition Guard:** Switching date ranges (`7D`, `30D`, `90D`, `1Y`) aborts or ignores in-flight responses from previously selected ranges so stale data never overwrites the active view.
- **Spending Comparison Rule:** Month-over-month or period-over-period percentage badges (`▲ / ▼`) appear only when sufficient prior-period history exists, suppressing misleading spikes (e.g., `▲ 1058%`).

**Feature 2: 30-Day Cash Flow & Safety Runway Chart**

- **Projection Formula:**`Projected Cash(t) = Cash Now + Expected Recurring Inflows(t) - [Open Bills(t) + Paid-Again Bills(t) + Automatic Bills(t)] - Discretionary Run-Rate(t)`
- **Visual Encoding:**
    - Solid line for historical daily balance; dashed line for the 30-day projection.
    - Horizontal **€100 (or 1,000 kr) Safety Threshold Line** clearly rendered on the chart.
    - **Shortfall band:** the area between the safety line and the everyday-spending projection is shaded on the days the projection is below the line.
    - **What if:** bills or income can be left out and daily spending changed, on this chart only. It is clearly labelled, can be reset, is never saved, and does not change the headline metrics, warnings or alerts.
    - Semantic color discipline: Red is reserved strictly for projected dips below the safety threshold or overdue bills—never used for routine spending bars.
    - Interactive hover tooltips displaying exact date, projected cash, and scheduled bills impacting that day.

**Feature 3: Smart Bill Engine (`apps/api/src/services/bills.ts`)**

Every detected or manually added recurring bill is categorized into one of three mutually exclusive buckets that sum cleanly to `Total Bills (Next 30 Days)`:

| **Bucket** | **Definition** | **System Behavior & UI** |
| --- | --- | --- |
| **`open`** | Unpaid manual bills due within the next 30 days (e.g., Dutch IBAN invoices, iDEAL links, Norwegian **eFaktura**). | Displays **"Pay"** action button; subtracts from 30-day forecast. |
| **`paidAgain`** | Bills already paid in the current cycle that will recur again before the 30-day window closes. | Marked as settled for current cycle; future occurrence included in 30-day forecast. |
| **`automatic`** | Direct debits (`SEPA Incasso` in NL, **`AvtaleGiro`** in NO, recurring card subscriptions). | No manual "Pay" button. Subtracts from forecast. Flags **"Not seen yet"** if past expected due date without settling. |

- **Price-Increase Detection:** Compare each settled `automatic` or recurring payment against its previous 3-cycle median. If the amount increases by `> 3%` (e.g., streaming, telecom, or utility rate hike), generate a **Price Increase Alert** showing old vs. new cost and annualized impact.

**Feature 4: Multi-Bank Bill Pay & Quick-Fill Drawer (`e2e:billpay` / `e2e:pay`)**

Because retail personal accounts do not hold commercial PISP licenses, bill execution uses bank-native rails tailored to each institution:

1. **bunq (Netherlands — EUR):**
    - **Automated DraftPayment (`POST /api/payments/bunq-draft`):** Pushes a pre-filled `DraftPayment` directly to the user's bunq checking account via the official bunq API (`BUNQ_API_KEY`). The user approves with one tap/FaceID in the bunq mobile app.
    - **SEPA EPC QR Fallback:** Generates a scannable `EPC069-12` GiroCode QR string (`BCD\n002...`).
2. **Revolut (EUR & NOK):**
    - **EUR Bills:** Renders a scannable `EPC069-12` SEPA QR code for instant scan-and-pay in the Revolut app.
    - **NOK / Cross-Border Bills:** Provides 1-click copy fields for IBAN/Account, BIC, Amount, and Reference.
3. **DNB (Norway — NOK Domestic):**
    - **eFaktura & KID Validation:** Validates 2–25 digit Norwegian **KID (Kundeidentifikasjon)** numbers in real time using **MOD10** and **MOD11** checksum algorithms, and formats 11-digit Norwegian accounts as `XXXX.XX.XXXXX`.
    - **One-Click Pay Drawer:** Provides individual 1-click copy buttons (with visual confirmation) for **Account Number**, **KID**, and **NOK Amount** for instant paste into DNB Mobilbank.
4. **Universal Invoice & Payment Link Quick-Fill:**
    - A paste box in the Pay Bill modal automatically extracts fields from:
        - Raw **SEPA EPC QR (`BCD...`)** payloads.
        - Pasted Dutch invoice text containing **NL IBANs (`NL\d{2}[A-Z]{4}\d{10}`)**, **EUR amounts**, and **`Betalingskenmerk`**.
        - **Payment URLs (`bunq.me`, `ideal.nl`, `tikkie.me`)**, storing the link on the bill and marking status `AWAITING_APPROVAL` on click.
5. **Auto-Reconciliation:** Every initiated payment is saved to `payment_orders` with an `idempotency_key` and automatically flips to `PAID` when Enable Banking ingests the settled transaction within ±5 days.

**Feature 5: Proactive Alerts & Savings Guidance**

- **Active Alert Rules (Surfaced in Dashboard & Email Digest):**
    1. **Low Balance Warning:** Projected 30-day cash drops below €100 / 1,000 kr (or custom buffer).
    2. **Overdue Automatic Debit (not yet built):** An `AvtaleGiro` or `SEPA Incasso` bill is >2 days past expected date (`not seen yet`).
    3. **Subscription / Bill Price Hike:** Recurring charge increased above baseline.
    4. **Unusual Spending Spike:** Category spend exceeds 3-month rolling average by >25%.
    5. **Bank Consent Expiring:** Enable Banking session has `< 7 days` remaining on its 90-day PSD2 window.
- **Savings Guidance Card (not yet built):** Identifies idle checking cash above the 30-day bill + safety buffer and estimates annual yield gained by sweeping excess EUR/NOK into high-yield savings pockets (e.g., bunq Easy Savings / DNB Sparekonto).

---

**4. Engineering & Quality Standards (CI / GitHub Workflow)**

- **Automated Verification (`ci.yml`):** Every pull request runs `npm run typecheck`, web production build, offline unit suites (`test:metrics`, `test:bills`, KID/QR parser tests), and isolated database E2E tests. Currently CI runs `e2e:transactions`, `e2e:billpay` and `e2e:eb`; `e2e:transfers`, `e2e:pay`, `e2e:bunq`, `test:payments` and `test:bunq` are target additions and are run locally for now.
- **Graceful Failure Modes:** Expired sessions (`401`) render a single clear re-login prompt; API/database errors display localized section error states without crashing unrelated dashboard widgets.
- **PR Safety Protocol:** Feature branches open as **Draft PRs** first so manual review precedes automated CI checks and auto-merge.