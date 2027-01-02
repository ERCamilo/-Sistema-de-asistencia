# S.3E.5 — Trusted fixture transaction for one attendance day

**Local emulator only, not a deployed trusted backend.** This isolated
exercise connects the already-reviewed canonical evidence and consolidation
plan to a real Firestore read-write transaction. A synthetic fixture account
is supplied outside the payload; production authentication and service
identity are deliberately not implemented.

- Validate canonical content and its SHA-256 before issuing any transaction.
- Read the exact account/generation paths for control, reservation, registry,
  project, employees, positions, current day and global receipt using the same
  transaction token. No fallback write when a read or plan fails.
- Commit the full merged day and immutable receipt together, using the
  transaction and explicit previous-day/receipt preconditions. Verify the
  receipt after successful commit using the server transform timestamp and
  document version, not a guessed local time; uncertain outcomes are not
  reported as confirmed. An absent day is explicitly created with its own
  nonexistence precondition. Existing days must use the exact known header
  (minimal migration seed or versioned fixture marker); otherwise the full
  replacement is held to protect unknown metadata. A lost acknowledgement is recovered by the
  existing receipt, without another mutation.
- Exact retry reads the receipt instead of reapplying. A different payload for
  the same intent, stale generation, wrong membership or account mismatch is
  held. A concurrent control change must serialize before/after the old
  transaction or cause the stale attempt to fail.

The fixture uses the emulator-only administrative identity to simulate
authoritative catalogue access and transactional checks in a future trusted
service. **This bypasses emulator rules**; owner-rule enforcement is separately
verified by S.3E.1 and S.3E.2. The evidence here is the actual transaction
behavior and trusted planning, not proof of production authentication or
deployment permissions. There is no live server, app caller, real credential
or production data.

Reproduce with Java 21, Firebase CLI and a fresh temporary directory:

    mkdir -p /tmp/sa-trusted-attendance-fixture
    node qa/primary-generation-attendance-receipt/build-proposed-rules.cjs /tmp/sa-trusted-attendance-fixture/firestore.proposed.rules
    cp qa/primary-generation-attendance-receipt/firebase.lab.json /tmp/sa-trusted-attendance-fixture/
    firebase emulators:exec --config /tmp/sa-trusted-attendance-fixture/firebase.lab.json --project demo-sa-primary-generation --only firestore "node $(pwd)/qa/primary-generation-trusted-attendance/exercise.cjs"

Future production requirements include verified server authentication,
account isolation and data access, versioned catalogue/source transition,
all record types, retry/uncertainty UX, request and transaction limits,
monitoring and explicit deployment/activation approval.
