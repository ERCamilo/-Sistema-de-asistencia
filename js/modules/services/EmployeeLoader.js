/**
 * 👥 EmployeeLoader.js (Fase 4.1 paso 4)
 *
 * Combina migración + carga de empleados en un único flujo. Es la pieza
 * que invocará el callback de subscribeToChanges para reemplazar el
 * acceso directo a remoteData.employees por la nueva lógica.
 *
 * Diseño con inyección de dependencias:
 *   migrate(remoteData, opts) → { migrated, count? }
 *   loadEmployees(remoteData) → Array
 *
 * Esto permite testear el orquestador sin tocar FirebaseService ni
 * el moduleNameMapper.
 *
 * Garantías:
 *   1. Si migrate o loadEmployees fallan, NO romper la app: devolver
 *      empleados legacy sólo si ese modelo sigue siendo la fuente.
 *      En modo granular, null conserva el estado local: el mirror inline
 *      puede contener copias antiguas y no es un fallback válido.
 *   2. El llamador puede inspeccionar `result.error` si quiere reportar.
 *   3. Después de una migración exitosa, loadEmployees recibe un
 *      remoteData con schemaVersion>=2 para que tome el camino nuevo.
 */

import { TARGET_SCHEMA_VERSION } from './SchemaMigration.js';

export async function loadAndMigrateEmployees({
    remoteData,
    isDemo,
    migrate,
    loadEmployees,
    loadPositions,
    loadLeaders
} = {}) {
    const result = {
        migrated: false,
        count: 0,
        employees: [],
        positions: [],
        leaders: [],
        error: null
    };

    if (!remoteData || typeof remoteData !== 'object') {
        return result;
    }

    const legacyArr = (key, source=remoteData) => {
        const threshold = key === 'employees' ? 2 : 3;
        if (typeof source.schemaVersion === 'number' && source.schemaVersion >= threshold) return null;
        return Array.isArray(remoteData[key]) ? remoteData[key] : [];
    };

    // 1. Intentar migrar (si aplica).
    try {
        const migrateResult = await migrate(remoteData, { isDemo: !!isDemo });
        result.migrated = !!migrateResult?.migrated;
        result.count = migrateResult?.count || 0;
    } catch (e) {
        console.error('❌ EmployeeLoader: migrate falló, usando legacy como fallback:', e);
        result.error = e;
        result.employees = legacyArr('employees');
        result.positions = legacyArr('positions');
        result.leaders = legacyArr('leaders');
        return result;
    }

    // 2. Cargar desde la fuente correcta. Si acabamos de migrar, "forzamos"
    //    schemaVersion al objetivo vigente en el payload pasado a los loaders para
    //    que decidan usar las subcolecciones sin esperar al próximo fire del
    //    listener. El target vigente también satisface a empleados (>=2).
    const payloadForLoad = result.migrated
        ? { ...remoteData, schemaVersion: TARGET_SCHEMA_VERSION }
        : remoteData;

    // M1: un loader puede devolver `null` para señalar un FALLO de lectura
    // (distinto de [] = "vacío"). En ese caso NO blanqueamos: dejamos `null`
    // para que el caller conserve su estado vía `result.x || state.x`, y
    // marcamos result.error para que pueda reportar.
    const readFailed = (v) => v === null;

    // 2a. Empleados (loader requerido).
    try {
        const emps = await loadEmployees(payloadForLoad);
        if (readFailed(emps)) {
            result.error = result.error || new Error('loadEmployees devolvió null (fallo de lectura)');
            result.employees = null;
        } else {
            result.employees = Array.isArray(emps) ? emps : [];
        }
    } catch (e) {
        console.error('❌ EmployeeLoader: loadEmployees falló, conservando fuente válida:', e);
        result.error = e;
        result.employees = legacyArr('employees', payloadForLoad);
    }

    // 2b. Cargos (loader opcional — sin él, fallback al arreglo legacy).
    if (typeof loadPositions === 'function') {
        try {
            const pos = await loadPositions(payloadForLoad);
            if (readFailed(pos)) {
                result.error = result.error || new Error('loadPositions devolvió null (fallo de lectura)');
                result.positions = null;
            } else {
                result.positions = Array.isArray(pos) ? pos : [];
            }
        } catch (e) {
            console.error('❌ EmployeeLoader: loadPositions falló, conservando fuente válida:', e);
            result.error = result.error || e;
            result.positions = legacyArr('positions', payloadForLoad);
        }
    } else {
        result.positions = legacyArr('positions', payloadForLoad);
    }

    // 2c. Líderes (loader opcional — sin él, fallback al arreglo legacy).
    if (typeof loadLeaders === 'function') {
        try {
            const leads = await loadLeaders(payloadForLoad);
            if (readFailed(leads)) {
                result.error = result.error || new Error('loadLeaders devolvió null (fallo de lectura)');
                result.leaders = null;
            } else {
                result.leaders = Array.isArray(leads) ? leads : [];
            }
        } catch (e) {
            console.error('❌ EmployeeLoader: loadLeaders falló, conservando fuente válida:', e);
            result.error = result.error || e;
            result.leaders = legacyArr('leaders', payloadForLoad);
        }
    } else {
        result.leaders = legacyArr('leaders', payloadForLoad);
    }

    return result;
}
