QA-only diagnostic bridge from actual local protected queue to the local
receipt service, never a production sender or retirement path. The native
test uses real Chromium IndexedDB and only a loopback proxy to a synthetic
Firebase Auth/Functions/Firestore callable. Token is held in test process,
not placed in browser or persisted. Requires the approved portable service
lab configuration and matching local demo project. No real network/project,
data, credentials or deployment. Run through demo emulators with native.cjs.
