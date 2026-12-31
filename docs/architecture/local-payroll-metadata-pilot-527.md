# #527 B.2b — pilot metadata read costs (not a product activation)
The synthetic-only V24 pilot avoids reconstructing unrelated payroll bundles on
coalescing mirror, daily, entities, settings, historical closure and deletion
operations: the kind index selects only that kind and the selected rows still
receive canonical validation. An unrelated corrupt row stays durable; the
global summary and full flush still reject it. Missing index falls back to a
full validated scan, not a false empty result. V23 retains the original paths.
The daily deletion-proof scanner similarly reads daily rows only in V24.

Global count, summary and closure history states still validate every row
before returning metadata. A short-lived in-memory exact physical JSON
cache stores only previously verified packed rows (not decoded financial
payloads), scoped to a known owner/revision/dataset replacement token.
A change in any character causes a fresh full validation; cache never
substitutes for actual flush, mutation, requeue or deletion. Non-JSON/legacy
rows always decode. Cap at 4,194,304 UTF-16 characters (up to 8 MiB) and 64
entries, FIFO eviction; clear on owner/dataset context, DB reopen/version change,
or queue clear. This pilot does not cache a raw row or assert an invalid queue
is synced. History fails closed on local errors in V24 only.

A2 Chromium native persistent six-period fixture, 88 employees, 12 closures,
13 queue records; raw vs packed same canonical fixture digest. One run:
| Measurement | Raw | Packed |
|---|---:|---:|
| Actual file bytes | 2,903,318 | 1,537,865 |
| Full read (all three stores) | 46.9 ms | 522.1 ms |
| Global queue metadata first read | 36.4 ms | 548.8 ms |
| Same metadata second read | 29.1 ms | 20.3 ms |
| Targeted daily index (0 daily entries) | 8.8 ms | 0.6 ms |
| Cache entries/physical string chars | 0 | 13 / 1,109,830 |

This is not a universal performance claim. Cold metadata still reconstructs
each packet, and write overhead remains. Indexed selection has no extra cache
depending on payload size and is preferable where the requested kind is known.
The bounded cache benefits repeated unchanged global status queries but
retains data in RAM; its cost-benefit needs low-power device measurement.
No change in activation threshold or production behavior.
