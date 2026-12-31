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
entries, FIFO eviction; clear on observed owner/dataset context change at read, DB reopen/version change, or queue clear. Cache only a valid physical row belonging to the currently recorded owner; a different owner's row is validated but not retained. Separate a snapshot of observed owner/revision/replacement from cache eligibility: unready/missing markers disable memoization, detectable changes still reject in-flight reads; explicitly fenced replacement blocks even the indexed-kind view. If revision is unknowable, invisible owner ABA cannot be proved. Before a real feature add immediate auth/owner/replacement-event invalidation without leaking listeners, not just read-time invalidation. This pilot does not cache a raw row or assert an invalid queue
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

## Combined lifecycle + metadata + selective laboratory threshold
Integrated validation re-ran native closure/correction/undo/reclose with
3 compacted packages versus 0 raw, identical canonical fixture digest and
exact per-profile reload. Eight live payments total 480, no duplicate. 7/7
lifecycle tests include original/successor linkage, legacy rebuild, historical
recovery and repair; recovery kinds remain raw, not silently converted.

Persistent six-period benchmark on the combined candidate (same logical
fixture digest, both profiles exact reload):
| Laboratory mode | Packed rows | Actual file bytes | Full read | Metadata cold → warm | Targeted kind | Cached physical chars |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw | 0 | 2,903,318 | 47.1 ms | 38.2 → 30.4 ms | 7.1 ms | 0 |
| Pack all eligible bundles | 13 | 1,537,871 | 526.4 ms | 552.2 → 20.8 ms | 0.6 ms | 1,109,830 |
| Lab minimum payload 1 MiB | 5 | 1,597,948 | 179.9 ms | 185.5 → 19.6 ms | 9.5 ms | 464,162 |

These are single-run numbers with environment variability; the targeted kind
is empty in this fixture. Selective packing kept ~45% disk savings compared
with all-eligible packing (~47%) while decoding fewer rows, but writes
528→1765 ms in the selective run remain a large overhead. The small one-period
case with this lab threshold compacted 0 rows. Do not set 1 MiB as a default;
test on target devices and different workloads before activation. For persistent
benchmark the warm cache test expects hits equal to **actual packed rows**, not
total queue length; raw rows always go through the decoder. Additional controls
warm the cache, inject corruption in Error.cause, Map, Set, metadata, or routing,
and prove it rejects without altering the row or falsely marking a closure synced.
