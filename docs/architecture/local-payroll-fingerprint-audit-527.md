# #527 B.2a — baseline local, before enabling packing

Baseline: main 1.7.257, 50086912a4881db67554c44b64f79a64e4ef4ef9.
This PR is diagnostic only; no app assets, build version, schema, production
Firebase, data migration or cloud writes change. The synthetic test opens a
fresh v23 DB via the real IndexedDBService and invokes the actual
PayrollClosureStore.saveWithEmployees path. The test uses fake-indexeddb; a second independent execution uses native Chromium IndexedDB in a fresh profile. Numbers below are UTF-8 serialized JSON estimates, not disk blocks or actual Firestore transfer bytes.

## Reproduce

`npm test -- --runInBand js/tests/PayrollStorageAudit527.test.js`

`CHROMIUM_PATH=/snap/bin/chromium node scripts/check-payroll-storage-audit.cjs`

Native Chromium reports identical aggregate counts and UTF-8 estimates; exact SHA-256 of the fictional records before and after reload matches and the audit leaves records unchanged. The browser's origin usage estimate was 33,060 → 1,377,267 bytes after GENERATING fixture data. This is coarse and browser-specific, not a measurement of the effect of a local codec. The harness uses an isolated profile and blocks non-loopback requests.

The fixture is synthetic: 88 fictional employees, two worksites and closures,
44 legacy full fingerprints in A, 44 current #539-style payments in B (one
header and 43 null+batch refs). Both enqueue closure bundles atomically, and a
third dead bundle duplicates the A payload to exercise retained queue data.
No actual user backup is needed. The partial fields of synthetic payment
records intentionally model storage shapes, not a complete payroll calculation.
The test compares every stored object before and after the readonly audit. Additional adversarial tests abort after the first successful store read, race a later write with the readonly snapshot, reject non-JSON durable BigInt, and verify that same strings from different explicitly identified worksites are counted only as gross candidates, not authorized for reuse.

| Store | Records | Serialized JSON bytes | Candidate occurrences | Gross repeated value bytes within store |
| --- | ---: | ---: | ---: | ---: |
| employees | 88 | 611,640 | 47 | 563,715 |
| payrollClosures | 2 | 48,027 | 2 | 0 |
| mainSyncOutbox | 3 | 1,258,566 | 95 | 1,165,011 |
| Total | 93 | 1,918,233 | 144 | 1,778,834 (global) |

The total includes cross-store repetition so the last column isn't additive.
Two distinct long exact strings; 1,803,888 bytes in candidate values.
Gross repeated value bytes (92.73% of sum) is an **unscoped ceiling**, not the
projected achievable reduction: it excludes refs/pool overhead and does not
certify that two copies can share ownership or lifetime. The diagnostic only
counts long strings in four named candidate fields, even if a field has a
nonfinancial meaning. It does not infer payment/closure validity. It never
outputs the source strings, account IDs or employee IDs.

As a control, existing portable backup codec reconstructs the exact same
serialized fixture: 1,918,389 bytes before, 143,035 after (92.54% transport
JSON reduction). It is NOT the local codec. No physical IDB reduction claimed.
The outbox holds 65.61% of the baseline and cannot be deleted or treated as a
cache. Even after #539's domain-level header refs, the closure, payment header
and durable copies in the queue still repeat.

## Access and ownership inventory (why not turn packing on yet)

| Surface | Current entry points / direct paths | Future gate |
| --- | --- | --- |
| Core storage | IndexedDBService get/getAll/query/getPageByIndex/exportDB/loadFullState | All readers must return canonical data, including indexed cursor requests; no refs outside durable storage. |
| Ordinary writes | update/batchUpdate/batchDelete/atomicUpdate/atomicMutate/atomicMutateWithBatches | Include shared pool in same transaction and decode existing before mutator; no async crypto after opening tx. |
| Full and granular saves | saveState, _replaceOwnedStateAtomically, importDB, clearAll | Include shared pool or keep immutable until safe GC; identity and replacement fences retained; no half-written ref. clearAll currently clears stores separately; never remove pool in a separate transaction while refs survive an aborted/stale-epoch clear. Also cover PersistenceService.clear('employees'), MainSyncStore.clearAll, LocalWipeService and DataOps. Test abort and identity ABA. |
| Closure writer | PayrollClosureStore.saveWithEmployees (employees + closure + payrollClosureBundle) | Atomic; do not change financial merge/identity logic or remove any queue item. |
| Direct access | MiniEmployeeIntakeStore (employees getAll/put), PayrollClosureStamper (closure openCursor; service getAll fallback), ProjectHistoricalClosureRecovery (closure+outbox put); review indirect storeName usages in PersistenceService, ExportService, ProjectReconciliationUI too | Migrate through typed read/write layer or explicitly prove correctness. |
| Ownership repair | ProjectOwnershipRepairService.js runReadWriteTransaction/txPut employees and financial recovery raw reads/writes employees, closures, outbox | Include pool in same transaction, decode before decisions, validate historical vs destination scope; no rescoping a historical fingerprint automatically. |
| Project usage / deletion | ProjectUsage.js usageStoreNames/readProjectUsageData/deleteEmptyProject dynamically scans stores, including raw rows in the deletion transaction | Future pool entries must not be misinterpreted as business records blocking deletion; verify live refs and pending/dead rows before excluding physical pool rows. |
| Device diagnostics | DeviceDiagnostics.js opens DB without explicit version; counts employees and queue statuses | Preserve these direct metadata/index operations, including IndexedDBService.queueMetadata raw cursor (ownerUid/status/kind/entity/operationId/id/retryAt), and correct quota reporting after pool introduction; no canonical financial string leak. |
| Queue | MainSyncStore kinds mirror/entities/loanLedger/payrollClosure/payrollRecoveredClosure/payrollClosureBundle; pending, dead and owner-unknown | All supported payloads hydrated before flush/retry; unresolved refs block and remain recoverable, never marked synced. Preserve causal stamps and owner. |
| Cloud/backup | EmployeeFingerprintCodec, PortableBackupCodec, #556/#557 restore fences | Do not expose new local format to network or export. Keep legacy and both backups round-trippable. |

This inventory is a starting point, not proof that no other route exists. The fixture-only getAll audit is not a production diagnostic: a future on-device diagnostic needs bounded cursor batches and memory limits.
Scan dynamic names and raw transactions again before enabling a format.

## Local optimization sequence

1. B.2b pilot: first evaluate a lossless, versioned pool contained in EACH payrollClosureBundle outbox record (same atomic record, never shared across rows). The diagnostic observed this store as the largest target. Preserve row indexes and routing/ownership metadata as-is, preserve the record structure for ProjectUsage, and verify every raw serialization route. This may achieve significant savings before introducing shared cross-row lifetime dependencies. Only then move to B.2c shared, typed, exact storage-boundary encode/decode, versioned immutable
   pool, test on isolated DB first; no changes to finance-domain #539 refs. Neither pilot nor shared storage is implemented by this diagnostic.
   Keep original string values; equality checks are byte-exact. A hash
   may select a candidate but a collision cannot authorize reuse. Scope by
   actual dataset ownership and canonical worksite, not names or assumed
   default. Unknown/conflicting scope remains raw. New refs only for known
   durable routes. Do not infer scope simply from a fingerprint or current
   worksite; copied historical rows may reference a different one.
2. Add version/upgrade fence, raw legacy dual reads, pool access inside same
   IndexedDB transaction; old connections close and old code cannot open a
   new schema. All FILE/FULL/clear/adopt/queue paths covered before writing
   references. Rollback by lossless verification and expansion with an
   updated client, or restoring a verified ordinary portable backup. Do not
   downgrade a database containing refs.
3. First version opt-in, no destructive historical migration and no GC.
   Append-only until every live, dead, and partial restore owner can be
   enumerated transactionally. Guard outbox and cross-tab/identity ABA.
   Prefer leaving ambiguous or unprofitable rows raw. Failure leaves prior
   durable records intact and user can retry. Separate later migration/GC.
4. Verify independently with real Chromium IndexedDB: cold/offline restore,
   real payroll close/void/reclose and loan recovery, queued and dead
   operations, same/different scope, malformed/missing refs, mixed formats,
   concurrent writes and owner change, abort/quota, reset and new database,
   old client, no plain refs in backup/cloud. Compare exact records and
   balance/reference totals, real browser storage estimate as well as
   serialized bytes, latency and memory. Endgame before publishing each
   runtime PR; absence of repro is not proof against untested paths.
5. Cloud optimization a separate project. Exclude #548/#549/#513 financial
   changes and #550 UI from this baseline. Update with current main and
   repeat overlap tests before final review. Never merge/deploy automatically.
