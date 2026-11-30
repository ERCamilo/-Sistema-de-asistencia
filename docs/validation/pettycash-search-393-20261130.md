# Hotfix #393 — Caja chica search

Base main 4334f408cba9845b116a4977a0877b4f10fc1e69 (1.7.160). Candidate 1.7.161.

- Real Chromium red: 320px, old Caja chica screen, the search input is not touchable/visible. The global mobile employee-search CSS hides all employee-search-input elements, but Caja chica has no expanding wrapper. The center menu always searched employees.
- Fix: exclude the Caja chica input from the mobile collapsing selector; provide a 44px input and clear target. The center menu becomes contextual in Caja chica and focuses the input synchronously, preserving the tab; no period gives an explanatory notice. Other tabs keep employee search. Render focus restoration identifies the correct input, avoids stale cursor updates and does not overwrite a newly typed Caja chica value.
- Real Chromium green: 6/6 (320, 390, 1280px x old/new Caja chica screen). Actual CSS, UI, render manager and navigation, synthetic 60 movements, Firebase stub. Search by supplier finds a movement beyond the first page; clear restores list; movements unchanged. An intermediate run exposed a delayed cursor race; after guarding the cursor, all six pass.
- 132/132 focal tests (BottomNav, movement search, screen, pagination, sort). Two additional navigation cases cover contextual focus and missing period. New Chromium script wired into CI. Build and lint pass.
- Search remains scoped to the selected period and currently loaded movements; it does not download other periods or alter financial calculations. No production writes or physical phone test. Preview and final CI still need verification. Do not mix with #381 or #359.

## Additional request: missing receipt label and quick filter
- Reuses the existing receipt-review state (expense without hasReceipt and receiptStatus); no new persistent field. Local/pending uploads and reposiciones are excluded. Legacy hasReceipt declarations are respected; this is not an audit of physical file availability.
- Both layouts expose the filter next to search, with matching count and per-record label. Classic includes review-pending expenses when filtering; modern uses its existing state chip. Re-click clears the filter; scope change resets it. Filtering resets pagination, not financial totals.
- Red: 0/2 new layout acceptance tests before change. Green: 144/144 across new missing-receipt suite, receipt review, screen, search and navigation. Real Chromium 6/6 (320/390/1280, both layouts), including filter toggling, target beyond first page, count, label and unchanged synthetic movements.
- No production account or real phone tested. CI must rerun on final commit.
