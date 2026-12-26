# #527 — First storage hotfix, experimental rollout
## Problem
Firestore rejects individual employee documents larger than 1 MiB. Payroll
payments currently contain the full canonical preview on every payment. A
snapshot backup being compressed/chunked does not help employee writes.

## Scope
The opt-in cloud codec deduplicates exact repeated canonical preview strings
within each oversized employee document. The complete string is retained once
per distinct preview in a pool and opaque reference IDs are used in payments
and the optional batch snapshot. The pool and its payments are stored atomically
in the existing employee document. There are no new Firestore paths/rules,
extra reads, changes to accounting fields, changes to the local data model, or
changes to the downloaded backup format. The full string is restored before
business logic, merge, or exposure to app state. Reused IDs identify exactly
equal strings within the previous pool. Dangling or contradictory references
reject the incoming collection/write, without applying incomplete history.

This targeted hotfix avoids introducing a cross-document dependency into loan
recovery. Deduplication globally across employees and IndexedDB/storage is
separate work. If a document still exceeds the conservative 850 KiB JSON
estimate after deduplication, it fails without dropping records; general
document chunking is a separate design.

## Activation and rollout
- Default OFF. The user must opt in under Ajustes → Pruebas, for the current
  signed-in account. Only use an isolated account and test data. The option
  is device/account-scoped, not synced.
- All upgraded clients can decode compacted employees, including those with the
  test switch OFF. Older clients cannot decode the format. Do not activate
  production until all clients have upgraded and older writes are explicitly
  prevented; a rollback to the old app without migrating first is unsafe.
- Turning the flag off merely stops new opt-ins. New clients continue to handle
  already compacted remote documents. No bulk migration and no data deletion.
- After an isolated-account test, confirm backup round trip, two-device edits,
  payroll closure/void/reclosure, loan recovery, outbox retries, old-client
  protection and real Firestore size/permission results before production.
- Keep full local backup of the affected account before any rollout.

## Tests
Run `node --test scripts/test-employee-fingerprint-packing.mjs` with Node 22
(latest patch) or 24. It reproduces the old rejected write with three synthetic
oversized samples and tests actual EmployeeRepository code against an in-memory
Firestore boundary, byte-exact canonical string recovery, missing/stale refs,
loan-ledger edits, account switches and size failure. These are not a real
Firestore service or production account verification.
