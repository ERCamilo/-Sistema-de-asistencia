# #527 laboratory threshold follow-up

All experiments use fake personnel, isolated persistent Chromium profiles, a
V24 database whose name starts with synthetic-527-, and loopback only. No
product activation, no real-account file, no Firebase, no historical mutation.
The lab-only constructor argument pilotMinimumPayloadBytes (default zero)
tests whether excluding a small package **before encoding** makes sense.
Benchmark reads/writes the true IDB records and compares the complete logical
dataset after reload. The bytes threshold is the serialized canonical bundle
payload including identity metadata, not a measured disk allocation. A skipped
bundle remains raw exactly. The default behavior of #565 is unchanged.

## Whole-queue packing: all six periods

Reproduced in exact base 923a82bb, full profile file lengths after close, no
post-measurement write. Logical size and selected storage shape are exact in
the synthetic fixture; LevelDB file size and timings are contingent on
compression/accounting, profile compaction and timing. This is why a number
of periods is not a reliable physical storage threshold.

| Periods per worksite | Raw queue JSON (bytes) | Packed queue JSON (bytes) | IndexedDB file savings |
| ---: | ---: | ---: | ---: |
| 1 | 724,977 | 112,844 | **−3.60%** (increase) |
| 2 | 3,094,428 | 244,590 | 26.71% |
| 3 | 3,921,074 | 421,620 | 9.81% |
| 4 | 6,389,261 | 614,718 | 13.79% |
| 5 | 9,459,472 | 847,247 | 65.19% |
| 6 | 13,131,716 | 1,119,216 | 47.00% |

All six comparisons had equality at the logical level (across profiles
independently generated revision normalized, within-profile reload retains it).
Full read cost 3.65–9.19x raw in these runs (6 periods, 48→218.5ms); writes
2.39–3.90x. Other runs differed. Profile file size is the sum of file lengths,
not OS-allocated blocks, and no long-term LevelDB compaction guarantee.
Run log SHA256: a86f03763ce928983aec0481dd5e34be3b2ebe0a9c5c8e1a46de0a64d9faa16b.

## Size-selective lab comparison

Use the same fixture and command with SA527_MIN_BYTES=524288, 1048576 or
2097152. SA527_PERIODS accepts 1–6. E.g., with Snap Chromium:

    SA527_PROFILE_PARENT="$HOME/snap/chromium/common" SA527_PERIODS=6 SA527_MIN_BYTES=1048576 CHROMIUM_PATH=/snap/bin/chromium node scripts/benchmark-payroll-bundle-pilot.cjs

Before creating an experimental profile use an appropriate writable parent; only
new temporary subdirectories created, no existing user profile modified.
These are one pair of fresh profiles per setting, not controlled cross-device
statistical estimates.

| Periods | Minimum payload KiB | Packed rows | File size savings | Full write ms raw→selective | Full read ms raw→selective |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 512 | 1 | 2.26% | 77→170 | 12.0→35.9 |
| 1 | 1024 | 0 | ~0% | 78→97 | 12.7→13.4 |
| 1 | 2048 | 0 | ~0% | 76→92 | 12.4→13.8 |
| 3 | 512 | 3 | 10.48% | 252→754 | 24.4→149.5 |
| 3 | 1024 | 2 | 8.84% | 266→647 | 21.7→125.8 |
| 3 | 2048 | 0 | ~0% | 231→276 | 20.9→22.0 |
| 6 | 512 | 6 | 46.79% | 560→2088 | 41.3→474.5 |
| 6 | 1024 | 5 | 44.96% | 561→1755 | 41.1→183.9 |
| 6 | 2048 | 3 | 54.28% | 544→1706 | 48.5→351.8 |

The 2048 KiB six-period raw file baseline was 4,125,764 B rather than
~2,903,315 B from other runs. Internal compaction affects these results.
No fixed threshold is justified yet. 1 MiB is a useful *experimental* point:
skip the small sample and pack five larger rows while retaining much of the
large-case disk benefit. Full reconstruction remains expensive, and a skipped
row still pays some eligibility/serialized-size checks. Before a real feature,
measure safe metadata-only reads and repeated validation, use a cheap bounded
preflight, test on target browser/device and require opt-in/clear rollback. Do
not make any threshold default based on these samples. The codec remains
disabled for the production database.
