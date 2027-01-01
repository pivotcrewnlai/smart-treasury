# Bills view Implementation Plan

> For agentic workers: use superpowers:executing-plans. Steps use checkboxes.

**Goal:** Dashboard section of upcoming bills in EUR with hide / fix / add-by-hand that survives syncs; forecast starts from EUR cash.
**Architecture:** Detection is untouched. `bill_overrides` (additive migration 005) holds edits and manual bills; a pure `mergeBills` applies them over detected streams; `/bills` routes serve and edit; forecast reuses the merged list.
**Tech Stack:** Fastify, Postgres, React/Vite, tsx script tests (repo pattern, no test framework).
**Spec:** docs/superpowers/specs/2027-01-01-bills-view-design.md

## Global Constraints
- Migration is additive only; no UPDATE/DROP on existing tables. Never touch tokens, keys or `.env`.
- All queries scoped by `req.userId`. Money shown in BASE_CURRENCY (EUR); original currency shown small.
- Read-only toward banks.

## Review Focus
- Weekly bill inside 30 days counts every occurrence in totals, listed once.
- Month-end dates (31st) roll to the last day of shorter months.
- Manual bill in NOK with no rate: listed in NOK, excluded from EUR totals.
- Hidden bill absent from totals and forecast; restore brings it back.
- Re-running detection does not alter or duplicate an edited bill.

### Task 1: Pure merge logic
Files: create `apps/api/src/services/billsMerge.ts`, `apps/api/scripts/bills-unit.ts`; modify `apps/api/package.json` (`test:bills`), `.github/workflows/ci.yml`.
Produces: `nextOccurrence(date, frequency, today): string`, `occurrences(nextDate, frequency, from, to): string[]`, `mergeBills(streams, overrides, today): Bill[]`.
- [ ] Write unit script: month-end roll, weekly occurrences in 30 days, hidden, amount/date override, manual bill, overdue (<=7 days late) vs rolled.
- [ ] Run it, see it fail; implement; see it pass; commit.

### Task 2: Migration and API
Files: create `db/migrations/005_bill_overrides.sql`, `apps/api/src/services/bills.ts`; modify `routes/data.ts`, `services/forecast.ts`.
Produces: `loadBills(userId)`; routes `GET /bills`, `POST /bills`, `PATCH /bills/:id`, `DELETE /bills/:id`; forecast uses EUR cash and merged bills.
- [ ] Migration, service, routes, forecast; typecheck; extend `eb-mock-e2e` with a bills round trip if cheap.

### Task 3: Dashboard section
Files: create `apps/web/src/Bills.tsx`; modify `App.tsx`, `styles.css`.
- [ ] List, totals, 30/90 toggle, edit, hide/restore, add form; typecheck and build; screenshot check.
