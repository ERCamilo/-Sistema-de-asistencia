# S.3 — session/device admission and original intent preservation
Base: S.2 #581 (draft), SA candidate 1.7.265. No activation, no real account
or cloud reads/writes. S.1/S.2 remain inactive.

Observed in current main:
- FirebaseService.captureOperationIdentity/isOperationIdentityCurrent compare
  authenticated UID + process-local auth generation; listener and setter
  track account changes. This is not by itself a durable selected-dataset
  binding. Same UID replacement also matters to an asynchronous capture.
- OutboxOwner.captureBackupDatasetGeneration validates the already-loaded
  dataset against account, owner revision, durable replacement marker and
  page generation. MainSyncStore.captureSession verifies current admission
  and purge generation; detached restores and cloud-recovery fences must
  prevent admission without reassigning ownership. A reader must never
  claim a dataset or create missing metadata.
- CloudOperationRecovery explicitly stores an account-bound device-local
  epoch and recovery receipt; it is not a distributed server lease.
- OutboxOwner.ownerStamp/belongsToDataset currently identify main pending
  intents by UID, not a verified cloud generation or exact durable local
  revision. MainSyncStore coalesces and flushes with existing owner, pause,
  epoch and cross-tab checks. These protect the current device but cannot
  establish freshness against another independent device after a restore.
- Current direct legacy writers are outside MainSyncStore (mirror sync,
  employees, positions, leaders, settings, project catalog, history,
  attendance and loan/closure paths). A read-only admission alone is not an
  atomic server-side boundary. The #577 isolated laboratory is a reference,
  not a deployed or approved server protocol.

Plan:
1. Bridge existing actual local identity/session/loaded-dataset gates into
   one read-only process-lifetime admission for the exact capture context.
   Validate account A→B→A, same-UID reauthentication, local wipe/replace,
   fences, detached owner and metadata absence in existing SA modules.
2. Attach original generation and dataset identity to each proposed main
   intent at creation with durable equality; existing legacy rows without
   verified stamps remain intact and require review. Coalescing/retry must
   not relabel or silently retire distinct generations.
3. Verify exact remote control and durable local adoption receipt together
   before actual ingress/egress. Old/unknown generation: preserve pending
   payload, no automatic send/delete/dead-letter as permanent, explicit
   review. A changed/unavailable receipt is not legacy absence.
4. Complete actual server-side atomic generation check for all actual write
   families and validate old-client compatibility in isolated emulator
   before requesting separate permission for a rule deployment/activation.
   Existing loan/closure/cash interactions remain separately protected.

Endgame R2: a detached-restore marker must be *verifiably absent* from local
storage. Every present value, including false, numeric, null, blank,
malformed JSON and valid pending marker, blocks this new admission. Storage
errors fail closed; the raw marker is never edited by the reader. The
existing application getter is not changed as part of this inactive bridge.

## Original intent stamp fixture (not wired)
The fixture captures a new operation's immutable original owner, local owner
revision and loaded dataset marker using the opaque local admission. It takes
only an injected, previously verified *synthetic* generation binding. If that
binding is missing, malformed, or belongs to another local dataset, the new
intent is preserved with an explicitly unverified state, not inferred legacy.
A bound stamp includes generation, active kind, local receipt digest, and
exact observed sealed manifest hash/revision/count. Legacy binding requires
explicit verified absence. Session revision remains a process-local guard, not
a durable cross-session identity.

The synthetic append is limited to explicitly named v23 fixture databases;
it invokes actual IndexedDBService.coalesceMainQueue and intentionally removes
no rows, including unassigned legacy operations and distinct same-day or
same-generation operations. The original input and binding are copied before
any await, stale local context cannot enqueue into a replacement dataset, and
a later server observation cannot relabel an intent. The non-authorizing
classification requires the exact durable original binding and verified
server-only committed control; cached, unknown, erased, in-progress, aborted,
foreign, generation/manifest mismatch remain review. The current fixture
conservatively blocks aborted control even if a future real policy can prove
continuity. A positive classification is not a writer permission or a
distributed fence.

No actual binding provider exists here: the next step is an authenticated
server-only control read tied to exact account + local receipt, and a durable
real writer admission that revalidates each intent, handles offline/local
editing without dropping work, and fences older clients atomically on the
server. Do not route these rows through the existing legacy flush. Existing
MainSyncStore behavior remains completely unchanged.

## Verified control observation fixture
PrimaryControlFixtureReader accepts only the demo project
demo-sa-primary-generation and the exact #577 primaryLabControl/control
document for its explicit fixture UID. It takes an injected server-only
transport (no built-in live network), verifies raw response identity and
timestamps/types, and distinguishes explicit server NOT_FOUND from malformed
responses, permission errors or cached data. An unresolved transport is
bounded and cannot produce a later successful observation. The original
intent and local binding are copied before asynchronous reads; a second
binding read must match and the original context must still be current.
A successful comparison is only a fresh observation; no cached permit,
automatic rebind or synchronization follows.

control-exercise.cjs uses loopback restricted to 127.0.0.1:9187 and the exact
isolated experimental rules from #577 commit
f2956a871705b22f67d1db215d80b3fcb7c297f6. It reads the actual control in the
emulator and exercises explicit absent, staging, committed pointer, old
original held, new separately simulated binding matching, and erase held.
The original old intent remains unchanged. The isolated legacy write test
checks the lab rules deny an old-format write once a control exists, keeping
previous hours intact. This is not a release or proof that production's
independent old financial writers are protected.

The rules and control path are explicitly experimental. Actual server-side
enforcement and a real durable binding observer for S.2 plus all writing
families, especially independent financial/closure domains, require their
own review and deployment approval. Never convert a server pointer into a
local binding without a verified complete local adoption.
