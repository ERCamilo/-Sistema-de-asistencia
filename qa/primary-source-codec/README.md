# Primary source document codec — independent read-only foundation

This product-shaped but inactive module is independent of the experimental
client lab. It accepts **raw Firestore REST v1 Document/Value JSON** for a
specified account root and the listed primary/catalog collections. It
preserves the wire representation (including int64 strings, typed
fractional values, timestamps, packed/raw fields, nested maps, ordered
arrays, record paths and document metadata) without merging or projecting
the data into SA state. Code-unit sorting makes the encoding independent
of map insertion order and locale; the inverse accepts only its exact
canonical envelope. Unknown data types or paths fail closed.

Contract reference: https://docs.cloud.google.com/firestore/docs/reference/rest/Shared.Types/ArrayValue
(Document Value JSON format). The supported subset is the normal stored
document values; expression/pipeline values are deliberately rejected.

The existing application does **not** import it. It cannot read a remote
document, prove that a list is complete or current, validate account
permissions, derive a valid local projection, publish a generation,
replace local data or write to the cloud. The caller must obtain a
verified authoritative complete list; a failed/partial read must never be
presented as an empty source. Existing app SDK values must not be
coerced via ordinary JSON serialization and passed off as wire values;
an actual adapter needs separate fidelity verification.

Tests use synthetic shapes inspired by the real inventory: legacy mirror,
granular packed/tombstoned employee, nested daily attendance,
settings and project catalog/aliases/registry, exact fractional and 64-bit
numbers. Payroll closures, claims, cash, receipts, backups, permit/guard
documents and other unrelated paths are intentionally outside this codec's
primary scope; their preservation/compatibility requires separate review.
This does not represent a complete product migration or authorization.

Next: use an isolated real emulator to verify the raw returned document
representation and authoritative paged source capture against an independently
prepared fixture; compare raw snapshot vs logical projection separately.

## Wire round-trip in the isolated emulator

`wire-exercise.cjs` uses the immutable #577 lab rules and loopback emulator
only. It creates eight fictional primary raw documents, queries each
allowed primary collection page and both mirror/settings documents,
and compares the decoded canonical envelope against the exact returned
REST objects (including server document metadata). Large signed integers,
nested fractional attendance/loan values and protobuf omitted defaults
round-trip. A zero geographic point is returned as an empty object by
this emulator; its absent coordinates are distinguished from explicit
zero and invalid null rather than coerced. The original lab rules do
not include the catalog/alias paths; those shapes are covered by unit
tests only. This is wire fidelity, not a proof of authoritative complete
source capture under concurrent changes.

Run with Java 21 and the original isolated demo configuration:
`firebase emulators:exec --config firebase.lab.json --project demo-sa-primary-generation --only firestore 'node /absolute/path/to/wire-exercise.cjs'`.

## Paged source capture coordinator — read-only, provider not connected

The new coordinator enumerates the six declared primary/catalog collections
and three singleton paths at one explicitly supplied server read timestamp.
It requires every page and singleton response to match the original
request/scope, checks existing document timestamps, refuses duplicate paths
or looping cursors, keeps explicit verified absence separate from errors,
and returns no partial result. It snapshots each raw document before the
next asynchronously returned page. The canonical payload and coverage
counts are not proof of correctness of the injected provider.

The provider must issue unmasked, server-only reads at the fixed server
timestamp, with the correct authenticated account; a successful echo of
the request parameters alone is not independent verification. Firestore
REST documents these consistency selectors:
- https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/listDocuments
- https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/get

Unit tests exercise the full declared inventory and defensive failure
cases. Initial loopback attempts with `listDocuments`' GET `readTime`
returned `400 Only timestamps past epoch are supported`; a historical
read-only transaction timed out. The alternative below uses documented
POST query/batchGet bodies with the same supplied read time. It verifies
the timestamp in the actual response, not merely an echoed request.
There is never a fallback to inconsistent independent reads.

## Verified query reader in the real loopback emulator

`PrimarySourceQueryReader.js` is an inactive, pure request/response adapter.
It builds unmasked `runQuery` bodies ordered by document name with an
exclusive cursor, and `batchGet` for singleton documents. Every response
row must contain the same server read timestamp, and absence is accepted
only for a matching explicit missing result. Actual transport, sign-in
and authoritative server-time acquisition are still separate.

`capture-exercise.cjs` runs against the existing immutable main rules
copied to a loopback-only emulator config, with synthetic identities.
It creates an independently expected eleven-document primary/catalog
fixture, records the server commit timestamp, changes an employee and
inserts later documents (including previously missing settings), then
captures the earlier state through the exact query reader and coordinator.
It checks all document names, original employee value, explicit missing
settings and empty leaders, and timestamp across eight collection pages. It also exercises document IDs
with BMP and supplementary Unicode characters across page boundaries.
The reader rejects non-increasing IDs using Unicode scalar order for the
identical collection path, consistent with Firestore UTF-8 text/reference
ordering: https://firebase.google.com/docs/firestore/manage-data/data-types .
The test passed. This does not prove the real deployment can use the
transport, that every possible source scope has been inventoried, or
that a later write/replace is safe.

Protocol references:
- https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/runQuery
- https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/batchGet

To reproduce, use a separate disposable emulator configuration (port
9187, demo project) referencing an exact copy of main `firestore.rules`.
Never deploy this configuration or run the fixture on a real account.
`firebase emulators:exec --config firebase.lab.json --project demo-sa-primary-generation --only firestore 'node /absolute/path/to/capture-exercise.cjs'`.

### Read-only server entry point
PrimarySourceServerCapture obtains a server readTime with a current limit-1
read, then captures all declared primary paths at that fixed time. It is not
imported by the application. The caller supplies the original authenticated
user and a monotonic session/context guard, including account transitions
that return to the same UID. The fixed official HTTPS endpoint is used only
by the unactivated entry point; the executable QA harness deliberately
routes its synthetic fixture reads exclusively to 127.0.0.1:9187.
Each request checks identity before and after token acquisition, HTTP and JSON
parsing; a bounded deadline covers all three. Failure returns no capture.
There are no cloud writes, no automatic fallback to current reads, and no
token or provider error text in results. Only ordinary ASCII account/project
identifiers are supported by this inactive candidate; unsupported identifiers
fail before network. A real client lifecycle guard and actual authentication
binding still require later integration and validation.
The isolated emulator exercise obtains the timestamp through the exact
entry point, commits a synthetic change afterward, and verifies old data,
new-document exclusion, empty collection and missing singleton at that time.
