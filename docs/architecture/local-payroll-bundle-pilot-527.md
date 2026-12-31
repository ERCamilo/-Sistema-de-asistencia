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
closure id, schema version, key, revision, timestamp and status in the validation input; changes to these without a new encoding are rejected. Legacy rows lacking an explicit revision remain raw. Reject malformed non-object/array-shaped queue rows. The reference scanner traverses own data descriptors, including non-enumerable Error.cause, Map keys/values, Set members and extra metadata, avoiding getters. Native typed-array numeric indices are primitives, not refs. Structured clone limitations and untested corruption patterns remain outside a claimed universal safety proof. CRC32 is an accidental-corruption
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
No physical space savings claim from the original incognito run, no production data involved. A separate persistent-profile benchmark below measures actual file sizes.

Run:
- npm test -- --runInBand js/tests/LocalPayrollBundleCodec527.test.js js/tests/LocalPayrollBundleStorage527.test.js
- CHROMIUM_PATH=/snap/bin/chromium node scripts/check-payroll-bundle-pilot.cjs

## Persistent-profile benchmark: measure real IndexedDB files, not just JSON
Run with an explicit writable parent for NEW profiles (for Snap on A2: `SA527_PROFILE_PARENT="$HOME/snap/chromium/common" SA527_PERIODS=6 CHROMIUM_PATH=/snap/bin/chromium node scripts/benchmark-payroll-bundle-pilot.cjs`; repeat with SA527_PERIODS=1). No existing profile is opened. The script leaves its new synthetic profiles on disk for inspection; after browser close it sums the IndexedDB file lengths, without subsequent writes that would skew the comparison. Actual writer and exact logical equality are verified, with independently generated revisions normalized only across profiles. Single-run figures, no OS allocation-block or long-term LevelDB compaction guarantee:

| Synthetic workload | Queue JSON raw → packed | IndexedDB file lengths raw → packed | Total write / queue read time raw → packed |
| --- | ---: | ---: | ---: |
| 1 period × 2 worksites, 88 employees, 3 bundles (one dead) | 724,977 → 112,844 B (−84.43%) | 1,314,527 → 1,361,851 B (+3.60%) | 75.9→180.9 ms / 12.0→42.8 ms |
| 6 periods × 2 worksites, cumulative loans, 88 employees, 13 bundles | 13,131,716 → 1,119,216 B (−91.48%) | 2,903,318 → 1,537,865 B (−47.03%) | 542.9→2146.5 ms / 29.1→510.6 ms |

The small benchmark can worsen actual disk usage despite serialized savings. The large case demonstrates substantial physical file reduction but slower reads/encoding. These are measurements on A2 Chromium, not a guarantee for real devices. **Do not activate automatically.** Before productization, bound pack activation by measured benefit/queue size, prefer metadata-only reads for count/status, measure cold and warm reads on lower-power hardware, and investigate avoiding repeated reconstruction. No threshold or automatic migration is authorized by this pilot.

Remaining gates before enabling in actual SA: verify all raw DB consumers and
owner/epoch/migration/restore, do a real same-origin cross-tab upgrade with
old cached app, verify app startup handling of version errors and close,
document a reversible export/expansion flow, add device/account opt-in and
explicit activation after every client upgrades, prove cloud guards using
isolated emulator and exact source identity. This pilot does not handle the
shared global pool, historical migration/GC, other outbox kinds, Firebase
dedup or physical disk quotas; no automatic merge/deploy.
