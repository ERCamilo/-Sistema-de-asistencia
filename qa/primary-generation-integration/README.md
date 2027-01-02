# R44 — Historical closure synchronization, native browser check
QA-only test. Two tabs, isolated loopback origin, actual Chromium/IndexedDB,
and fictional employee, closure and worksite. Firebase is stubbed and all
non-loopback requests are blocked. A queued historical recovery must fail
when another tab publishes a genuine local replacement-preparing marker.
The original closure and amounts remain intact; no queued copy is created.
No actual recovery or deployment outside the fixture.

Run with the matching repo dependencies and a local Chromium installation:
node qa/primary-generation-integration/closure-two-tab-native.cjs
