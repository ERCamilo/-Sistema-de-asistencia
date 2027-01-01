# #574 S.3E.1 — Proposed server fence, isolated emulator only

This is a **non-deployable proposal and executable acceptance test**, not an
activation. The current `firebase.json` and `firestore.rules` remain unchanged.
The builder applies a reviewed, fail-closed transformation to the exact current
rules, pinned to the independently reviewed SHA-256
`6290d3df363d0e972b6b76b4b84313fe7c3b28865eaa7792fc74eb9f25a93875`.
Any source drift, including helper logic or grant conditions (even if collection
names and grant counts remain unchanged), stops generation. Update the digest
only after reviewing the exact new source, repeating the emulator contract and
obtaining a new independent verdict.

## What this stage proves

- Current owner and schema/financial rules remain in place. On accounts
  without the generation control document, ordinary clients retain the
  same permission behavior.
- A trusted control's existence before **or after** a commit freezes writes
  to legacy primary paths, including the project catalog and related payroll
  closures, claims and employee packing deletion permits.
- A prior server read that observed absence is not authority. Old clients
  attempting a delayed primary write after the control appears are rejected by
  the server, and a mixed atomic commit cannot leave its other writes applied.
- Browser clients can read their own control but cannot create, update,
  delete or list it. The emulator fixture seeds exactly one fictional
  control to exercise the proposed enforcement.
- Independent cash/snapshot rules remain unchanged; their own recovery and
  retention review is separate.

## Reproduce safely

Use a fresh temporary directory, with Java 21 and Firebase CLI installed:

    mkdir -p /tmp/sa-barrier-fixture
    node qa/primary-generation-server-barrier/build-proposed-rules.cjs /tmp/sa-barrier-fixture/firestore.proposed.rules
    cp qa/primary-generation-server-barrier/firebase.lab.json /tmp/sa-barrier-fixture/
    firebase emulators:exec --config /tmp/sa-barrier-fixture/firebase.lab.json --project demo-sa-primary-generation --only firestore "node $(pwd)/qa/primary-generation-server-barrier/exercise.cjs"

Create the directory first. The exercise checks the loopback emulator host
exactly and uses fictional accounts and synthetic tokens only.

## Not safe to activate

No browser-writable generation control, new-generation writer or new
generation data path is permitted by this proposal. The trusted production
control transition, atomic generation-aware write/receipt protocol, modern
client adoption, interruption handling, old-client feedback, closure/packing
compatibility on versioned paths, and independent cash/history policy remain
required before deployment or account activation. The proposal retains the
legacy records rather than deleting them. No production credential, data,
rules, or application behavior is changed.
