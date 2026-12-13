// REQ-R4C-02: legacy data migration is independent of the loans screen.
import { state } from '../../core/AppState.js';
import { saveApplicationData } from '../../services/PersistenceService.js';
import { assertTandaBBlockedWhenScoped } from '../../config/TandaBGate.js';
import { migrateAdvancesToLoans } from './LoansService.js';

// ─── One-time migration on app boot ──────────────────────────────────────────

/**
 * Migrate the legacy emp.advances[] arrays to emp.loans[] for every employee.
 * Idempotent — safe to run on every boot. Called from app.js after data load.
 */
export function migrateAllAdvances() {
    assertTandaBBlockedWhenScoped('LoansController.migrateAllAdvances');
    if (!state.employees) return 0;
    let total = 0;
    for (const emp of state.employees) {
        total += migrateAdvancesToLoans(emp);
    }
    if (total > 0) {
        if (window.debug) window.debug.log(`💵 Migrated ${total} legacy advances to loans across all employees`);
        saveApplicationData({ immediate: true });
    }
    return total;
}
