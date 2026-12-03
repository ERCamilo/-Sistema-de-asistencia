// Temporary compile-time containment for #409 / Firebase 360 #399.
// Do not disable compatibility with already persisted note revisions.
export const NOTES_CENTER_CARDS_ENABLED = false;
// Skip new card processing for ordinary attendance; existing card metadata
// must still be merged to avoid losing archive/trash/pin state.
export const NOTES_CARD_BACKGROUND_ENABLED = false;
// Retain expired attendance tombstones while investigating; never remove
// note-preservation guards to switch off the new notes workflow.
export const ATTENDANCE_TOMBSTONE_COMPACTION_ENABLED = false;
