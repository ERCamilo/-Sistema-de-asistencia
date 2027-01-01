# S.3G: read-only coherent capture of the versioned primary source

A device must know which copy of the data it is reading. In this inactive proposal the raw capture is scoped to a committed replacement generation, using the exact same independently observed server read time for the account control, immutable original generation reservation, every page and every singleton.

- The existing legacy codec and adapters remain their default. A versioned capture has a distinct canonical envelope version and exact account + generation document root, and cannot be decoded by the legacy projection. No silent fallback or rewriting of document paths.
- A missing control/reservation, uncommitted or erased generation, contradicted identity, older/newer server response, wrong path, duplicate, inconsistent page, or context change leaves no partial capture.
- Typed values, document identity, creation/update metadata and explicit missing singleton coverage survive the read. Only the declared primary collections and singletons are in scope; this does not certify all account collections, financial history or cash.
- The activation manifest hash/count are evidence of the initial published dataset, **not** the digest/count of current mutable documents. The captured count describes the actual current snapshot. No inferred completeness across unknown paths or data-loss decision.
- The real isolated loopback fixture captures a historical generation while later edits and a pointer rotation happen, then separately captures the new committed generation. It rejects missing/mismatched reservation, uncommitted control and a real different server timestamp.

This is not a real authenticated transport or data adoption. Logical versioned projection, durable receipt and origin binding, local transaction/recovery, financial compatibility, actual server access authorization, and activation remain pending. No normal app path imports the new entrypoint; production rules/configuration and data are unchanged.
