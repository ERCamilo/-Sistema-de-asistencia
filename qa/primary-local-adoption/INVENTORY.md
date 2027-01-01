# S.2 — atomic local adoption (not activated)

Base: #580, commit d681539756efd24edc8e2206b9751c5b12a71b36.
This phase uses only fabricated databases and no live account.

## Existing path
DataOps.replaceLocalWithCloud reads the cloud before touching local data,
publishes and checks the recovery fence, then purges ordinary pending writes,
runs wipeMainLocalTraces (separate clear transactions), updates application
memory, and finally calls IndexedDBService.saveState(clearFirst). A failed
final save is fenced for explicit recovery; it is not an atomic adoption.
The existing _replaceOwnedStateAtomically uses one write transaction for
incoming stores but it happens after the previous purge/wipe, and the
underlying store replacement can deduplicate, clear all settings keys, or
exclude project data. Do not reuse it as proof that the earlier data survived.

## Exact local baseline
Use a single readonly transaction over v23 employees/positions/leaders/
attendance/settings/projects/projectPayrollConfigs/sync_queue/mainSyncOutbox.
Primary key and structured-clone value are read from each cursor, including
history not currently loaded in UI, settings protection metadata, original
queue keys/status/payloads, and local-only project payroll configurations.
A later writer cannot be partly observed. Reading fails on stale context,
schema mismatch, row cap or timeout; no partial baseline is returned.

## Transaction fixture
PrimaryLocalAdoptionFixture is deliberately restricted to synthetic database
names. It compares every baseline row again in a single readwrite transaction,
then writes the four primary entity stores, app settings, and a fixture-only
receipt together. It does not purge, rewrite, or resend either queue; it
does not change projects, project payroll config, other settings, closures,
petty cash, photos, audit, or Mini data. A concurrent difference, conflicting
receipt, unique constraint failure or stale context fails closed; the
transaction's completion is the only success signal.

## Next required before a real adoption
- Pure loss-aware projection of the S.1 typed wire capture, validated against
  actual SA employee packing, tombstones, mixed schemas, legacy attendance,
  source settings, catalog and aliases. Unsupported/contradictory data is
  blocked instead of coerced. The fixture is not a verified source mapping.
- Define durable recovery evidence tying the exact source capture, projected
  plan and account/dataset revision together. Confirm which local project
  surface can be adopted; projectPayrollConfigs is a local store with an independent cloud representation
  in projectsV1/{id}.payrollConfig (ProjectCatalogSync.planConfigMerge);
  it must not be cleared based on absence in Firestore. Preserve or explicitly
  resolve old attendance protection metadata. Queue keys alone are not a
  recovery authorization; actual queue payloads must remain recoverable.
- Replace the split purge/wipe path only when the durable fence and original
  pending intents are coordinated. Allow no application writes/flush before
  a verified committed receipt and actual session/owner/epoch checks.
- Test aborts, delayed/old tabs, crash/reopen, account transitions and real
  Chromium IndexedDB with synthetic databases. No production data reads,
  schema migration, activation, or independent cash/closure policy here.

## Loss-aware typed projection (inactive)
PrimarySourceProjection validates canonical source envelope, count, explicit
coverage, owner root and document metadata at the captured readTime. It uses
the existing schema migration boundaries (employees >=2, positions/leaders
>=3, standalone settings v4) and preserves stale mirror arrays in raw
evidence instead of mixing them. It rejects conflicting daily and inline
attendance, duplicate employee/date identity, mismatched IDs and unknown or
lossy logical wire values. Missing dates are supplied only by an exact
verified daily document; legacy inline attendance needs an explicit date.
Employee packed fingerprints are decoded using the existing pure codec;
tombstones stay in raw evidence (not active rows). Catalog identities,
payrollConfig, aliases and registry are separated rather than replacing local
worksites/configurations. The source includes all exact raw typed fields,
including metadata that is not part of logical rows. This projection is not
authorization to apply records; the local catalog and queue plan, binding and
receipt must be validated before real adoption. Legacy inconsistencies that
cannot be resolved without guessing block this candidate rather than mutate.

Reproducible local checks:
- Native Chromium, from repo: node qa/primary-local-adoption/native-exercise.cjs "$PWD"
  (isolated loopback origin and uniquely named fixture database).
- source-projection-exercise.cjs runs only through the separate Firestore
  emulator at 127.0.0.1:9187 using copied production rules. A first attempt to
  create packed employee fixture through ordinary authenticated client was
  denied by the deployed packing protections; no rule changes or privilege
  bypass were made. The wire exercise uses an ordinary employee with exact
  financial evidence; packed decoding is separately covered in unit tests.

Endgame R2: any nonempty legacy inline attendance alongside even one existing
verified granular day document is contradictory and requires reconciliation.
An empty granular records map is genuine source evidence, not permission to
revive older inline hours. An empty granular day with no inline history remains
a valid zero-record projection.

## Captured-source → atomic fixture bridge (inactive)
adoptCapturedPrimaryFixture takes the S.1 raw capture and the single local
baseline; it derives the proposed records itself instead of accepting a
caller-prepared alternative. It copies both before hashing; SHA-256 of the
exact canonical wire text and the derived logical records, plus root/time,
count and coverage, are part of the receipt committed with the primary rows.
This receipt is an observation for the synthetic fixture, not authorization
or proof an actual account was read. No source body or queue payload is copied
into the receipt; both original local queues themselves remain untouched.

The bridge stops on mirror entity shadows, changed/removal of local employee
financial fields, missing local employees/attendance, protected attendance
changes, explicit unresolved worksite references, differing remote catalog
or payroll configuration, and attendance referring to an absent employee.
These are conservative fixture boundaries, not the final policy for real
multiworksite/history reconciliation. Actual closure/financial dependency
checks, source ownership/session binding, recovery storage and old-device/
queue fencing are still required before enabling any real adoption.

For native end-to-end QA, pass a fresh output path to source-projection-exercise
when invoked in the isolated emulator; it writes only its synthetic capture
with exclusive creation. Then pass that captured fixture path as the third
argument to native-exercise.cjs (second argument: repository directory).
The browser uses the actual projection and receipt code, a separate synthetic
v23 database, proves a later queue row blocks the stale plan, then verifies
historical hours/employee, both old queues and binding after closing/reopening.
No external endpoints or real data are required.

Endgame bridge R2: block any existing local position/leader removal in the
restricted fixture. Explicit position IDs in employee assignments, salary
maps and attendance, and leader IDs in positions and current/historical
assignment terms must resolve in the proposed local plan. This deliberately
does not attempt a production repair of historical cross-worksite references.
