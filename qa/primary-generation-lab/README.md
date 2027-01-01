# #574 — Distributed primary-data generation experiment (not product code)

**This is a lab, not a migration or deployment.** The rules here are deliberately
not the application's firestore.rules. Nothing imports them in the browser.
They must not be copied to production: the account-controlled state machine
is a feasibility proof, not a production authorization or complete schema.

## Problem and approach

After a device replaces cloud data, another device may still have edits,
cached snapshots or deletes associated with the previous dataset. A browser
lock cannot coordinate separate browsers, devices or older app versions.
If a large replacement deletes records in place before writing new ones, a
reader may also observe an incomplete dataset. An account-level generation
pointer with an immutable staging generation avoids that intermediate view:

1. Freeze the old primary paths atomically at explicit opt-in. Legacy reads
   still have an unchanged old copy; legacy writes/deletes are denied. Before
   opt-in, existing clients keep their normal behavior.
2. Reserve a never-reused generation ID together with the operation control
   document. An ordinary write must belong to the correct active generation;
   staged writes must belong to the same operation and retain their original stage intent, so delayed staging requests cannot become live edits after publication. Each modifying request must carry a new token of its original intent type, including partial updates; otherwise Firestore's merged-document evaluation would inherit the current live marker. While staging, no ordinary
   primary writes to the active generation are allowed; clients must retain
   their queued changes, not throw them away.
3. Seal the staging generation, disallow writes even in the same batch as
   publication, then read *every* staged document and verify digest and count against the **independently intended frozen payload**, never a digest computed from the received subset itself.
   Publish the pointer with an exact control-document revision/precondition.
4. A failed rebuild leaves the active generation unchanged. An erase publishes
   a verified empty generation, retains old generations, and disallows writes
   to the empty generation until a verified explicit rebuild. There is no
   automatic garbage collection, lease expiry, or deletion of previous data.

## Reproduce in the emulator only

With Java 21 and Firebase CLI installed, from this directory:

    firebase emulators:exec --config firebase.lab.json --project demo-sa-primary-generation --only firestore 'node exercise.cjs'

Uses a localhost Firestore emulator on port 9187 and synthetic JWTs, not any
real Firebase account or user credentials. The test fails closed if the host
is not the expected loopback endpoint. It checks the rules with real REST
requests (not a mock of allow/deny). It intentionally tests denial for a
different account. The initial version allowed changing sealed data in the
same commit that published the pointer; the test reproduced that bug before
the before/after phase and revision checks were added. A delayed stage request was also initially accepted after publication; it is now denied using distinct stage/live intent and a fresh token on every modifying update, including partial updates.

## Acceptance gates before any production implementation/activation

| Concern | What this proves | What is still required |
| --- | --- | --- |
| Old clients | Old primary paths remain readable and cannot be written/deleted after opt-in | All clients must surface blocked sync and preserve their local queue; verify continued read of old frozen data doesn't create dangerous local financial assumptions |
| Interrupted operations | Existing generation remains intact; pointer can only move after seal, and exact compare-and-set guards duplicate completion | Durable operation receipts, signed-in owner, retry/abort UI, full source capture and exact remote acknowledgement in application code; never silently release a partial operation |
| Completeness | Fixture derives expected digest/count from the intended synthetic payload, checks all paged target data after seal, and rejects a missing intended employee; real rules prevent modifications while sealed and in the publishing batch | Production canonical codec for nested/complex values, list boundaries and server time, full legacy + granular representation, project catalog/registry/aliases and ownership dependencies, all writes and reads, and reviewer verification; rules do **not** independently calculate the hash or prove the owner ran the verifier. Evaluate trusted server verification if needed |
| Incoming observers | Legacy source is unchanged; pointer is a single atomic update | Updated app must attach original generation to every incoming listener/range request and recheck before local persistence. On an erase it must protect local copies, not apply the empty list. No re-stamping old queued edits to the new generation |
| Financial/cash/history | Separate lab collections retain their independent behavior | Old clients can still write a closure independently although employee writes are blocked. This can split financial operations; production activation is prohibited until this compatibility and the existing loan-packing protections are verified. Other pending scope-specific issues are not solved here |
| Cost and migration | Paged 207-document read-back and batched 100-record writes work on emulator | Measure actual Firebase reads/writes/storage and migration of a realistic, fictional dataset; no mass production migration or new recurring cost by default |
| Security rules | Account ownership, legacy opt-in and phase transitions are enforced in the isolated rules | Integrate with every existing production allow, preserve old account defaults and packing/deletion/closure protections, validate real emulator full suite; explicit approval needed for actual rule deployment and account activation |

The prototype deliberately denies direct deletion in versioned collections.
Production ordinary deletion requires a separate generation-aware durable
tombstone or permit compatible with the existing employee packing rules.
It is **not** safe to activate this prototype against an existing account.
An initial aborted migration freezes the old legacy source; the updated
app needs an explicit recovery/retry path before release, not an automatic
rollback that reopens legacy writes.

The token is not a general same-generation conflict solver. Production must keep the original durable token, verify exact acknowledgement after retries, and use the existing per-record concurrency and financial safeguards rather than re-stamping old work. The app must classify a generation mismatch as a recoverable review state, not silently dead-letter a pending change as a permanent permission error.

No production settings, data, database schema, Firestore rules or application
runtime are modified.
