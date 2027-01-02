# Paying a bill by hand

The app cannot send money. The **Pay** button on a bill opens a drawer with what you need in your own bank app, and notes the bill as paid when your bank shows the payment.

- **EUR bills:** a SEPA (EPC) QR code, plus copy buttons for payee, IBAN, amount and reference. The QR needs the payee's IBAN on the bill (Edit the bill to add it). Whether the bunq or Revolut app reads this QR is **not confirmed**: try it, and use the copy buttons if it does not work.
- **NOK bills (DNB, Revolut NOK):** copy buttons for the account number (shown as XXXX.XX.XXXXX, copied without dots), the KID and the amount. The account number is taken from the payee's Norwegian IBAN on the bill. The KID is the bill's reference when it is all digits. It is checked with MOD10 and MOD11; if neither fits you get a warning, never a block. No QR code: the EPC QR is EUR only.
- **Log:** the first copy or "I'm paying this now" writes a row to the payment log (status `shown`). Using the same bill and amount again within 14 days reuses it. After each bank sync, a `shown` row turns `paid` when an outgoing payment has the same amount (the original NOK amount for converted payments), was booked from the day before to 14 days after, and has the same IBAN, reference or payee name. Rows nobody paid expire after 14 days. "I paid it" closes one by hand.
- Works without `PAYMENTS_ENABLED`, because nothing is sent. Sending from the app (bunq drafts) is a separate feature.

Tests: `npm -w apps/api run test:payhelpers` (pure), `npm -w apps/api run e2e:billpay` (needs a migrated database).
