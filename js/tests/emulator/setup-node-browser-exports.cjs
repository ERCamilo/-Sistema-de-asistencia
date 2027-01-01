// Initialize the test-only IndexedDB implementation on the Node global before
// exposing a window namespace (fake-indexeddb/auto prefers window when present).
require('fake-indexeddb/auto');
// Legacy SA modules attach exports and browser event listeners at import time.
// Keep the real Node SDK, native event target, fetch and emulator transactions.
if (typeof globalThis.window === 'undefined') {
    globalThis.window = new EventTarget();
    globalThis.window.indexedDB = globalThis.indexedDB;
    globalThis.window.IDBKeyRange = globalThis.IDBKeyRange;
}
