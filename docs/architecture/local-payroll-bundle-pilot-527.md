# #527 B.2b — pilot of record-local outbox packing (lab only)

This candidate builds on diagnostic #564. It does NOT activate or upgrade
the production DB (default remains attendance-app-db V23), deploy Firebase,
change application settings, erase data or migrate historical records. A
deliberately artificial DB name synthetic-527-* and version 24 are required;
the writer additionally takes an explicit pilot owner. No developer-mode UI
or production call site supplies this option.

A first scoped, eligible payrollClosureBundle row keeps its exact canonical
closure and employee data, replaces repeated long candidate fingerprint
strings with references and stores their pool **in the same IndexedDB row**.
The existing lossless portable backup codec is reused for the payload checksum
and strict ref/count/expansion validation, but its envelope is not exported
by the app. Row indexes, key, owner, kind, status, revision, timestamps and
other metadata are retained. The encoded payload includes owner/project/
closure id and schema version in the validation input; changes to these
without a new encoding are rejected. CRC32 is an accidental-corruption
check, not authentication.

Explicit matching worksite and owner, closure id, schema >=2 are required;
mixed/unknown scopes and non-JSON payloads stay raw. No cross-row references,
foreign lifetimes, new pool store or garbage collector. Domain #539 batch
reference fields stay unchanged. Old V23 clients cannot open the synthetic
V24 DB. With pilot writing off, V24 readers decode existing compact rows
and subsequent eligible update writes canonical raw rows; no bulk rewrite.
Do not roll back the database version while compact records exist.

Read/write boundaries tested: get, getAll, query, cursor pagination, update,
batchUpdate, atomicUpdate, atomicMutate, atomicMutateWithBatches. The real
PayrollClosureStore.saveWithEmployees writes the employees, closure and
encoded queue bundle atomically. A malformed bundle is rejected before any
partial financial write; if already durable it cannot be falsely marked
synced by getSyncStates. Queued rows read by the MainSyncStore flush are
canonical, failure/dead/requeue preserves payload, and success removes only
the confirmed row. Cloud guards in tests are fakes, with no actual uploads.
Raw project-usage metadata traversal sees the same structure and projects.
Physical status/owner/kind indexes remain available to metadata-only readers.

## Measured in native Chromium
Fresh separate browser contexts, same two-worksite fixture as the B.2a test
(88 fictional employees, 2 closures, 2 pending + 1 dead queue bundle).
Raw queue JSON 1,258,860 bytes vs encoded 109,057 bytes, approximately
91.34% less serialized queue data. Exact logical data SHA equality after
page reload (including each profile's actual revision); cross-profile
comparison suppresses only separately generated revisions. This is measured
on records actually written in the real IndexedDB; it is NOT a disk/quota
promise. Browser origin estimates in this run were equal (73,728→233,472
for each fresh origin), potentially due to internal compression/accounting.
No claim of physical space savings, no production data involved.

Run:
- npm test -- --runInBand js/tests/LocalPayrollBundleCodec527.test.js js/tests/LocalPayrollBundleStorage527.test.js
- CHROMIUM_PATH=/snap/bin/chromium node scripts/check-payroll-bundle-pilot.cjs

Remaining gates before enabling in actual SA: verify all raw DB consumers and
owner/epoch/migration/restore, do a real same-origin cross-tab upgrade with
old cached app, verify app startup handling of version errors and close,
document a reversible export/expansion flow, add device/account opt-in and
explicit activation after every client upgrades, prove cloud guards using
isolated emulator and exact source identity. This pilot does not handle the
shared global pool, historical migration/GC, other outbox kinds, Firebase
dedup or physical disk quotas; no automatic merge/deploy.
