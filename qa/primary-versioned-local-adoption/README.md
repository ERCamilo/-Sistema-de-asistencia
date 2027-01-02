# #574 S.3G.5: integrated local adoption and recovery laboratory

This is an **inactive, integrated candidate** on the existing stack. No new PR, version bump, active app caller, production rule/configuration, real account data or deployment is part of this step.

## Verified design

| State | Expected result |
| --- | --- |
| Original source capture | Same-time versioned snapshot + exact receipt evidence, private immutable projected plan, actual scope and original user preserved. |
| Preparing | Explicit versioned marker identifies the selected source and exact prior ready token. The local baseline, marker, operation, owner and previous marker are bound before a destructive transaction. |
| Failed or interrupted before local commit | Old data and prior receipt stay intact. Only a fresh no-op proof can restore the exact previous ready marker; a generic legacy cancellation is refused. |
| Local commit | Main data and v3 receipt are one atomic IndexedDB transaction. The same worksite/entity/model/embedded-finance constraints as the earlier local restore apply; independent cash/closure/other settings and pending queues are not cleared. |
| Interrupted after local commit | Startup verifies the exact v3 receipt; lost preparatory marker is restored, but readiness remains blocked. |
| Seal + publication | Explicit versioned seal verifies stored local content, original source/cache, receipt and marker. The versioned ready marker still cannot open normal work until the separate durable confirmation commits. |
| Interrupted before durable publication | Startup restores the exact sealed fence; explicit re-seal and confirmation retry. A competing valid marker is not overwritten. |
| Completed + fresh startup | Exact published marker and v3 binding are rechecked; startup cannot infer absence of a versioned receipt. An independent local admission may then identify the original server generation. |
| Later operation / queue | A real durable protected original intent can be captured in the browser and compared with a fresh server observation. If the server generation differs, it is retained unchanged for review. Comparison always says no write authority. |

The native exercise uses an actual Chromium page with IndexedDB v23 and a strict loopback emulator proxy. It covers real transaction rollback, no-op cancellation, local commit, two kinds of restart, lost fence recovery, explicit v3 publication, a second interrupted preparation preserving the prior exact proof, fresh original-generation binding and a later remote rotation. The trusted synthetic fixture receives the actual durable browser row's canonical representation to exercise atomic day/receipt and idempotent retry; the browser has no sender or queue retirement installed. The embedded loan, independent cash, payroll closure and unrelated local settings remain intact.

## Still required before activation

- Real authenticated application/endpoint integration and trusted immutable receipts; actual versioned staging, verification and remote publication workflow, production rules and safe rollout/old-client behavior. The experiments do not create a production server endpoint.
- Domain policies for employee creation/changes, other catalog fields, settings, mirror snapshots, deletions, loan ledgers and payroll/closure operations; coordinate financial compatibility with Run 4 rather than infer authority from matching read-only evidence. No actual queue dispatch or validated retirement is enabled.
- User-facing recovery, pending operation statuses and adoption controls; realistic volume/memory/read-cost checks, compatibility across browsers, and actual multi-device lifecycle in controlled environments before production.
- Whole-candidate Endgame and explicit review of deferred findings before any proposed integration. Keep the separate #513 work and held #589 policy intact. No production data or permissions are altered by this laboratory.
