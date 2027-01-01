# S.3E.2 — Versioned attendance and atomic receipt (emulator only)

A deliberately narrow proposal built on the exact S.3E.1 freeze. No active
`firestore.rules`, `firebase.json`, client sender or real account is changed,
and no production control or generation is created. Only a fictional trusted
emulator fixture can create the required committed control and reservation.

- A versioned attendance document is writable only when the generation,
  operation and revision match the current committed control before and after
  the transaction, and its immutable reservation.
- The day and a new account-wide intent receipt must be created/updated in
  the same atomic commit. The receipt records the original generation,
  operation, revision, day, intent ID and payload digest. A matching receipt is
  immutable and cannot be reused in another generation; retries must inspect
  the existing receipt rather than reapply.
- The digest in the rules links the two records, not independent server
  hashing of the payload. A future trusted writer must compute/verify exact
  payloads and maintain the existing same-generation conflict semantics.
- No direct deletion, staging edits, browser control mutation, new employees,
  financial records or other generation-owned paths are allowed. The current
  proposal is insufficient for any real account activation.

Run from an isolated directory (requires Java 21 and Firebase CLI):

    mkdir -p /tmp/sa-receipt-fixture
    node qa/primary-generation-attendance-receipt/build-proposed-rules.cjs /tmp/sa-receipt-fixture/firestore.proposed.rules
    cp qa/primary-generation-attendance-receipt/firebase.lab.json /tmp/sa-receipt-fixture/
    firebase emulators:exec --config /tmp/sa-receipt-fixture/firebase.lab.json --project demo-sa-primary-generation --only firestore "node $(pwd)/qa/primary-generation-attendance-receipt/exercise.cjs"

The builder refuses drift in the reviewed source, freeze proposal or attendance fragment. Update a pinned digest only after independent review and repeating the emulator acceptance tests. The exercise
checks loopback exactly; all users, tokens, days and receipts are fictitious.
Before activation, the trusted server transition, full source coverage,
versioned employee/financial integrity, actual sender and receiver,
transaction and rule budgets, receipt conflict/recovery, and controlled
account migration still require independent review.
