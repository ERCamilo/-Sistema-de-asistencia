# SA #574/#577 — Real-source inventory (read-only)
Base: bf77dd54d80393c0dbd536a80a08aed50b066f66, SA 1.7.263.
This records observed source entry points, not a complete verification or
production change. No real account was read or modified.

## Primary data paths, by ownership and representation
- FirebaseService.saveFullState (150), saveEntities (306), saveSettings (382),
  replaceCloudFull (525), migrateIfNeeded (763), getFullState (1046).
  The mirror data/current includes legacy inline data and settings with
  server timestamps; migrated accounts use granular employee/position/leader
  docs as well. A complete source cannot rely on only the mirror or only the
  granular lists; existing mixed-legacy reconciliation must remain valid.
- FirebaseService.getSettings (445), subscribeToSettings (476),
  subscribeToChanges (942), subscribeToAttendanceZonal (973),
  getAttendanceRange (1294) and getAllAttendance (1326).
  Attendance cloud docs are by date with nested records keyed by employee,
  not the flat row-per-document shape in the fixture. A strict history read
  currently validates employee/date/key and does not accept conflicting keys.
- FirebaseService.saveDailyAttendance (1072), saveDailyAttendanceBatch (1173),
  syncHistory (1227) use nested records, both transaction and batch paths.
  Daily writes are scoped and merge against current records; preserve this
  behavior across generation transitions, not blindly replace a date.
- EmployeeRepository: loadAll (168) returns null on failure (not empty),
  ordinarily filters tombstones, and unpacks fingerprint data; saveOne (206),
  saveMany (258), tombstoneOne (279), deleteOne (312), subscribe (361).
  Existing packed employee protection must be preserved, including original
  internal fields, tombstones, loan ledger, packing guards and delete permits.
- PositionRepository and LeaderRepository load/save/delete/subscribe directly.
  EmployeeRepository.savePhotoSignal (131) writes directly, not through the
  main queue. LegacyAttendanceSession uses separate transaction/list/finish.
- ProjectCatalogSync uses projectsV1 independent from primary mirror,
  syncProjectCatalog (528), applyRemoteCatalog (391), publishCatalogPatch (294),
  live subscription (572). ProjectRegistry uses projectRegistryV1/default,
  projectAliasesV1, projectsV1; alias cache fallback is not authoritative input
  for a replacement. ProjectHistoricalClosureRecovery reads these separately.
  The new generation must retain exact project references, aliases and
  historical associations; flat mapper's empty projects are not valid evidence.
- PayrollClosureRepository uses payrollClosures and payrollClosureClaims.
  These plus direct loan ledger, petty cash, receipts and snapshots are
  independent protection gates. Preserve existing history; do not include
  those in a primary-only deletion or automatic copy rewrite.

## User flows and queue
- app.js: manual full fetch/sync (697–769, 4147–4204); direct save fallback
  (1955, 2004); conflict/load at (8482, 8894); mirror callback (8930);
  migration readers (9080); settings listener (9318); zonal daily (9368).
- DataOps: strict download and restore full source (240–244, 442–443);
  primary replacement steps (538–540); primary erase (672).
- PersistenceService: range read (220); actual queue writer adapter
  saveMirror/saveDaily/saveDailyBatch/saveEntities/saveSettings/saveLoanLedger
  (640–650). Deletes may be repo tombstones (674).
- MainSyncStore: mirror, daily, loanLedger, repair, entities, settings,
  payroll closure, delete enqueue; flush, durable summary and retry. Queue
  preserving the original intent cannot be replaced by server observation.
- Source search found 13 direct SDK-call candidate files including
  FirebaseService, EmployeeRepository, PositionRepository, LeaderRepository,
  LegacyAttendanceSession, SchemaMigrationRunner, ProjectCatalogSync,
  ProjectRegistry, ProjectHistoricalClosureRecovery, PayrollClosureRepository,
  PettyCashRepository, PettyCashUI and TrackedFirestore. This is an inventory
  starting point, not proof every alias/wrapper/path is covered.

## Next recommended bounded development
1. Build a read-only, synthetic production-shape capture/codec PR rather than
   add more isolated generic layers. Start with exact raw document identities,
   nested map/array types, finite fractional numbers, timestamp representation,
   deterministic ordering by code units, no omissions/unsafe coercion.
   Test independently intended vs actual read-back across full paged source,
   mixed mirror/granular, packed records and tombstones, attendance per date,
   multiworksite catalog/aliases and explicit empty vs failed/unloaded source.
   Preserve raw snapshot separately from logical application projection.
2. Implement exact local adoption transaction only after data/source codec
   and source completeness are verified. Integrate existing replacement
   fences, durable receipt, post-commit recovery and marker publication;
   keep app changes under inactive feature gate until end-to-end verification.
3. Integrate actual ingress paths first without changing legacy accounts,
   then the queue original-generation stamp and real remote writer paths.
   Separate direct writers and protected financial/cash/history work. Do not
   deploy new rules or enable generation until all old-device effects and
   financial consistency are reviewed with full end-to-end validation.
