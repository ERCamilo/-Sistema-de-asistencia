# Acceptance matrix: explicit deletion and durable evidence (#381 / #360)

Date: 2026-11-28. Audited application SHA: 93615affe1dc985a6871f97252470f1b5058715e (candidate 1.7.158); main 0aa0b5a36f01c789d288864e42807a7aa8906c11 (1.7.157). All examples use synthetic records. No production data or rules were changed.

## Results

The acceptance cases are intentionally stricter than legacy regression expectations. They are not substitutes for the independent 45-case policy audit. The original 45 cases remain 23 PASS / 22 FAIL (zero infrastructure errors). Nine selected existing Jest suites: 86/86 PASS. Latest ordinary CI on the audited SHA: success (run 46183156765).

| Criterion | New checks | Evidence and limitations |
| --- | --- | --- |
| C1 Explicit deletion versus absence | 1/3 PASS | Employee merge distinguishes a newer tombstone from omission; position/leader merge still returns the marker as an ordinary catalog entry. No claim that recipient confirmation is implemented. |
| C2 Disconnected/stale client | 0/2 PASS | Replaying a cached employee after an accepted marker revives it; protected transactional write with a fast-clock ordinary edit clears the existing marker. |
| C3 Restart durability | 1/2 PASS | An explicitly stored marker survives a real IndexedDBService close/reopen over fake-indexeddb. After the active-list merge filters the marker and persists the resulting list, a replay is accepted after reopening. This is not an end-to-end browser restart. |
| C4 Old backup | 0/1 PASS | prepareRestoredState restamps an old employee, and ordinary merge then accepts the record over a tombstone. The existing explicit snapshot-replacement flow is intentionally authoritative; this test evaluates the proposed requirement for separately authorized recovery, not an unobserved automatic production restore. The full UI, account adoption and replacement flows still require their own tests. |
| C5 Retention beyond 300 | 0/5 PASS | Four nested types (loans, advances, bonuses, deductions) lose the first mark at the 301st deletion; merging two 200-ID histories retains only 300 of 400. Requires durable retention/compaction design with document size limits, not just unlimited inline arrays. |
| C6 Financial history | 2/2 PASS (limited) | Partial employee merge retains loan/payment/installment identities and amounts; existing closure persists unchanged after synthetic empty-catalog backup save. Existing atomic backup and attendance regression suites also pass. This does NOT certify all financial paths: the original strict audit still fails cash storage and position-hour integrity. |
| C7 Explicit recovery authorization | 0/1 PASS | Ordinary newer payload can revive a tombstoned employee. An authorized recovery workflow is not yet available to test end-to-end. |
| C8 Legacy clients / server enforcement | 0/6 PASS | With real SDK, two clients and repository rules loaded in loopback emulator: each of employees, positions, leaders permits an old-style direct replacement removing deletedAt and a physical delete removing the evidence. Rules deployed in production have not been queried or changed. |

Totals for new acceptance checks: local 4 PASS / 12 FAIL; real SDK emulator 0 PASS / 6 FAIL; combined 4/22 PASS, 18 FAIL. All new cases executed; no skipped cases or runtime infrastructure failures in recorded runs. The 45-case audit overlaps some semantics; do not sum its counts with this suite.

## Reproduce

From repo root, with installed dependencies:

    node node_modules/jest/bin/jest.js --runInBand --runTestsByPath audit-tests/deletion-acceptance/DeletionAcceptance.audit.test.js --testMatch '**/audit-tests/deletion-acceptance/*.audit.test.js' --testPathIgnorePatterns /node_modules/ /dist/

For C8, launch a dedicated loopback Firestore emulator (project demo-sa-deletion-acceptance, no production connections) with the Java/JAR configured for the environment, then:

    FIRESTORE_EMULATOR_HOST=127.0.0.1:PORT SA_EMULATOR_NODE_MODULES=/path/to/sdk/node_modules node node_modules/jest/bin/jest.js -c qa/multiobra360/jest.emulator.config.cjs --testMatch '**/audit-tests/deletion-acceptance/*.emulator.audit.test.js' --testPathIgnorePatterns /node_modules/ /dist/ --runInBand

Replace PORT and SDK path with real values. Do not execute against any non-loopback host. C8 tests clear only the dedicated synthetic emulator project and install repo rules there. Both commands are expected to return nonzero on the audited application. The files are outside the standard Jest suite; normal CI success is not an acceptance pass. The previous audit pack can be reproduced from #359 SHA 08e4aad5df8a7786bc965262cc295c0ff90e8fc3 without changing its assertions.

Local a2 logs: /tmp/sa381-acceptance-new.json, /tmp/sa381-acceptance-emu.json, /tmp/sa381-acceptance-focal-20261128.log, /tmp/sa381-acceptance-policy-final/report.json. The test source and summary are versioned; these local paths are not public attachments.

## Repair order

1. Define explicit deletion and recovery operation identities, revisions and durable evidence (#362/#364), including server-side rules and rollout for legacy clients. Avoid denying existing recovery workflows before a safe replacement exists.
2. Separate receiving a deletion from accepting it: retain protected copies/review state durably, block automatic re-publication, preserve history and allow explicit resolution (#363).
3. Remove unsafe timestamp-only resurrection; handle replay, offline queues, restart, and backup authorization in same protocol.
4. Replace lossy capped nested markers with a durable scheme and safe compaction/retention; test large histories, payments and adjustment cancellations.
5. Extend to remaining attendance, financial and integrity checks; verify old clients and actual deployment only after authorization.

No application source, production data, or deployed rules modified in this audit. Keep PR #381 draft and the strict audit red until the required safety guarantees pass.
