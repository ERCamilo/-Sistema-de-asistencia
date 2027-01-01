/**
 * 📦 UnifiedBackupBuilder.js (Issue #348)
 *
 * Única fuente de verdad para construir el snapshot JSON de respaldo manual
 * usado por TODOS los botones de exportación/descarga (`window.exportData`,
 * `window.downloadBackupNow`).
 *
 * Garantías:
 * - Cero lecturas globales implícitas: las dependencias de IO se inyectan.
 * - No silencia errores de lectura: si falla un store requerido (cierres,
 *   caja chica, proyectos o config de nómina por obra), lanza
 *   `BackupIncompleteError` salvo que el caller solicite explícitamente
 *   `allowPartial: true`.
 * - En modo parcial explícito, etiqueta el manifiesto como `mode: 'partial'`
 *   e incluye `failures` y `warnings` verificables; nunca se presenta como
 *   respaldo completo.
 * - Multiobra OFF: `attachProjectBackup` no agrega claves de superficie de
 *   proyecto (`projects`, `projectPayrollConfigs`, `projectBackup`).
 */

import { gzipBytes, supportsGzipCodec } from './SnapshotCodec.js';
import { captureEntityProjectScope, effectiveProjectId } from '../features/projects/EntityProjectScope.js';
import { mergeAttendanceRecords } from '../features/attendance/AttendanceMerge.js';
import { encodePortableBackup } from './PortableBackupCodec.js';

export const UNIFIED_BACKUP_VERSION = '1.0.0';
export const UNIFIED_BACKUP_MANIFEST_VERSION = 1;
export const UNCOMPRESSED_BACKUP_PREF_KEY = 'asistencia_backup_uncompressed_v1';
export const DEDUPLICATED_BACKUP_PREF_KEY = 'asistencia_backup_fingerprint_pool_v1';

/**
 * Preferencia local de este dispositivo:
 * - `false` (default): descarga respaldos comprimidos `.json.gz`.
 * - `true`: descarga `.json` sin comprimir (compatible con versiones antiguas de SA).
 */
export function prefersUncompressedBackup() {
    try {
        return typeof localStorage !== 'undefined' &&
            localStorage.getItem(UNCOMPRESSED_BACKUP_PREF_KEY) === 'true';
    } catch (_) {
        return false;
    }
}

export function setUncompressedBackupPreference(enabled) {
    const value = Boolean(enabled);
    try {
        if (typeof localStorage !== 'undefined') {
            if (value) {
                localStorage.setItem(UNCOMPRESSED_BACKUP_PREF_KEY, 'true');
                localStorage.removeItem(DEDUPLICATED_BACKUP_PREF_KEY);
            }
            else localStorage.removeItem(UNCOMPRESSED_BACKUP_PREF_KEY);
        }
    } catch (_) {
        /* ignore storage errors */
    }
    return value;
}

/** Opt-in, device-local, independent of Firebase/IndexedDB formats. */
export function prefersDeduplicatedBackup() {
    if (prefersUncompressedBackup()) return false;
    try {
        return typeof localStorage !== 'undefined' &&
            localStorage.getItem(DEDUPLICATED_BACKUP_PREF_KEY) === 'true';
    } catch (_) { return false; }
}

export function setDeduplicatedBackupPreference(enabled) {
    const value = Boolean(enabled) && !prefersUncompressedBackup();
    try {
        if (typeof localStorage !== 'undefined') {
            if (value) localStorage.setItem(DEDUPLICATED_BACKUP_PREF_KEY, 'true');
            else localStorage.removeItem(DEDUPLICATED_BACKUP_PREF_KEY);
        }
    } catch (_) { /* ignore storage errors */ }
    return value;
}

// Guard manual backup blobs across the delay between opening the menu and download/share.
const backupBlobGuards = new WeakMap();
export function registerBackupBlobGuard(blob, assertCurrent) {
    backupBlobGuards.set(blob, assertCurrent);
}
export function assertBackupBlobCurrent(blob) {
    backupBlobGuards.get(blob)?.();
}

export class BackupIncompleteError extends Error {
    /**
     * @param {Array<{store: string, message: string}>} failures
     * @param {string} [message]
     */
    constructor(failures = [], message = null) {
        const list = Array.isArray(failures) ? failures : [];
        const labels = list.map((f) => f.store).filter(Boolean).join(', ');
        super(
            message ||
            `No se pudo completar el respaldo porque falló la lectura de: ${labels || 'almacén local'}.`
        );
        this.name = 'BackupIncompleteError';
        this.code = 'BACKUP_INCOMPLETE';
        this.failures = list;
    }
}

function getErrorMessage(error) {
    if (!error) return 'Error desconocido';
    if (typeof error === 'string') return error;
    return error.message || String(error);
}

/** Match the restore's employee/date identity, including known legacy underscore keys.
 * Some UI-created and legacy rows lack redundant identity fields. Only fill
 * absent fields from the fixed date suffix; never replace an explicit value. */
function normalizeAttendanceIdentity(key, record) {
    const matched = typeof key === 'string' && /^(.+)[_-](\d{4}-\d{2}-\d{2})$/.exec(key);
    if (!matched || !record || typeof record !== 'object' || Array.isArray(record)) {
        throw new Error('Identidad inválida en la asistencia local.');
    }
    const employeeId = record.employeeId ?? matched[1];
    const date = record.date ?? matched[2];
    if ((typeof employeeId !== 'string' && !Number.isFinite(employeeId)) || !String(employeeId).trim()
        || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new Error('Identidad inválida en la asistencia local.');
    }
    const canonical = `${employeeId}-${date}`;
    if (key !== canonical && key !== `${employeeId}_${date}`) {
        throw new Error('Clave de asistencia incompatible con su empleado y fecha: ' + key);
    }
    return [canonical, record.employeeId == null || record.date == null
        ? { ...record, employeeId, date }
        : record];
}

function normalizeAttendanceEntries(entries) {
    const normalized = new Map();
    for (const [key, record] of entries) {
        const [canonical, data] = normalizeAttendanceIdentity(key, record);
        if (normalized.has(canonical)) {
            throw new Error('Identidad duplicada de asistencia local: ' + canonical);
        }
        normalized.set(canonical, data);
    }
    return normalized;
}

/** Combine durable history with current edits without reloading the UI.
 * Both stores use one employee/date identity. Conflicting effective project
 * owners cannot be represented safely in a single portable key.
 */
export function mergeBackupAttendance(memory, records, scope) {
    if (!Array.isArray(records)) throw new Error('Respuesta inválida al leer la asistencia local.');
    const local = normalizeAttendanceEntries(Object.entries(memory));
    const durable = normalizeAttendanceEntries(records.map(record => {
        const { key, recoveryProtected, lastAccessed, ...data } = record || {};
        return [key, data];
    }));
    for (const [canonical, incoming] of durable) {
        const current = local.get(canonical);
        if (current && effectiveProjectId(current, scope) !== effectiveProjectId(incoming, scope)) {
            throw new Error('Una jornada local tiene relaciones de obra contradictorias: ' + canonical);
        }
    }
    // Same merge as attendance sync: timestamps resolve edits/tombstones and
    // equal timestamps keep the memory record. Notes keep their own revision.
    return mergeAttendanceRecords(Object.fromEntries(local), Object.fromEntries(durable), scope);
}

/** A full portable file must not contain attendance referencing a worksite
 * absent from its own catalogue. Preserve the source exactly; do not invent
 * a worksite or silently reassign historical rows to the default. */
function assertAttendanceCatalogue(data) {
    if (!Array.isArray(data.projects)) return;
    const ids = new Set(data.projects.map(project => String(project?.id ?? '').trim()).filter(Boolean));
    for (const [key, record] of Object.entries(data.attendance || {})) {
        const id = String(record?.projectId ?? '').trim();
        // Legacy unscoped rows are reconciled by the restore preflight.
        if (id && !ids.has(id)) {
            throw new BackupIncompleteError(
                [{ store: 'attendance', message: 'Obra inexistente: ' + id + '; jornada: ' + key }],
                'La jornada ' + key + ' referencia una obra que no está en el catálogo (' + id
                    + '). Revisa su relación de obra en Multiobra antes de crear el respaldo.'
            );
        }
    }
}

function assertAttendanceScope(captured) {
    const current = captureEntityProjectScope();
    if (current.enabled !== captured.enabled || current.defaultProjectId !== captured.defaultProjectId) {
        throw new BackupIncompleteError(
            [{ store: 'attendance', message: 'Cambió la obra predeterminada durante el respaldo.' }],
            'La obra predeterminada cambió durante el respaldo. Vuelve a intentarlo.'
        );
    }
}

/** A financial change while reading independent stores forces a new backup.
 * Do not infer missing historic closures merely from an existing orphan payment:
 * this compares the data before/after, rather than rewriting or rejecting legacy.
 */
function financialBackupSignature(state) {
    const employees = Array.isArray(state?.employees) ? state.employees : [];
    const financial = employees.map(({ id, loans, advances, bonuses, deductions }) =>
        ({ id, loans, advances, bonuses, deductions }))
        .filter(record => [record.loans, record.advances, record.bonuses, record.deductions]
            .some(value => Array.isArray(value) ? value.length > 0 : value != null));
    return JSON.stringify(financial.sort((a, b) => String(a.id).localeCompare(String(b.id))));
}

function closureBackupSignature(closures) {
    if (!Array.isArray(closures)) throw new Error('Respuesta inválida al verificar los cierres.');
    return JSON.stringify([...closures].sort((a, b) => String(a?.id).localeCompare(String(b?.id))));
}

function financialBackupChanged() {
    return new BackupIncompleteError(
        [{ store: 'payrollClosures', message: 'Cambios financieros durante el respaldo.' }],
        'Los préstamos, abonos o cierres cambiaron durante el respaldo. Vuelve a intentarlo.'
    );
}

const sortedIds = values => [...new Set((values || []).map(String))].sort();

function pettyCoverageSignature(coverage) {
    if (!coverage) return null;
    const { mode, uid, catalogSynced, remoteSynced, offline, liveActive, missingPeriodCount, isLocalEmpty } = coverage;
    return JSON.stringify({
        mode, uid, catalogSynced, remoteSynced, offline, liveActive, missingPeriodCount, isLocalEmpty,
        covered: sortedIds(coverage.coveredPeriodIds), missing: sortedIds(coverage.missingPeriodIds)
    });
}

function pettyCoverageChanged() {
    return new BackupIncompleteError(
        [{ store: 'pettyCash', message: 'Cambió la cobertura de Caja Chica durante el respaldo.' }],
        'La cobertura de Caja Chica cambió durante el respaldo. Vuelve a intentarlo.'
    );
}

function capturePettyCoverage(readCoverage) {
    try {
        return JSON.parse(JSON.stringify(readCoverage() ?? null));
    } catch (_) { throw pettyCoverageChanged(); }
}

function assertPettyCoverage(readCoverage, captured, pettyCash) {
    if (pettyCoverageSignature(capturePettyCoverage(readCoverage)) !== pettyCoverageSignature(captured)) throw pettyCoverageChanged();
    if (captured?.mode === 'verified-complete') {
        const durableIds = sortedIds((pettyCash?.periods || []).map(period => period?.id));
        if (!Array.isArray(pettyCash?.periods) || JSON.stringify(durableIds) !== JSON.stringify(sortedIds(captured.coveredPeriodIds))
            || sortedIds(captured.missingPeriodIds).length) throw pettyCoverageChanged();
    }
}

function countAttendance(attendance) {
    if (!attendance || typeof attendance !== 'object' || Array.isArray(attendance)) return 0;
    return Object.keys(attendance).length;
}

function buildBackupCounts(data = {}) {
    const counts = {
        employees: Array.isArray(data.employees) ? data.employees.length : 0,
        positions: Array.isArray(data.positions) ? data.positions.length : 0,
        leaders: Array.isArray(data.leaders) ? data.leaders.length : 0,
        attendance: countAttendance(data.attendance),
        payrollClosures: Array.isArray(data.payrollClosures) ? data.payrollClosures.length : 0,
        tempAssignments: Array.isArray(data.tempAssignments) ? data.tempAssignments.length : 0,
        dayHoursConfig: data.dayHoursConfig && typeof data.dayHoursConfig === 'object'
            ? Object.keys(data.dayHoursConfig).length
            : 0
    };

    if (data.pettyCash && typeof data.pettyCash === 'object') {
        counts.pettyCashProjects = Array.isArray(data.pettyCash.projects) ? data.pettyCash.projects.length : 0;
        counts.pettyCashPeriods = Array.isArray(data.pettyCash.periods) ? data.pettyCash.periods.length : 0;
        counts.pettyCashMovements = Array.isArray(data.pettyCash.movements) ? data.pettyCash.movements.length : 0;
    }

    if (Array.isArray(data.projects)) {
        counts.projects = data.projects.length;
    }
    if (Array.isArray(data.projectPayrollConfigs)) {
        counts.projectPayrollConfigs = data.projectPayrollConfigs.length;
    }

    return counts;
}

/**
 * Construye el nombre de archivo de respaldo consistente con el modo y formato.
 *
 * @param {object} options
 * @param {string} [options.companyName]
 * @param {string} [options.exportedAt]
 * @param {'complete'|'partial'} [options.mode]
 * @param {string} [options.prefix]
 * @param {boolean} [options.compressed]
 * @returns {string}
 */
export function formatUnifiedBackupFilename({
    companyName = 'asistencia',
    exportedAt = new Date().toISOString(),
    mode = 'complete',
    prefix = 'backup',
    compressed = false,
    deduplicated = false
} = {}) {
    const safeName = String(companyName || 'asistencia').trim().replace(/\s+/g, '-') || 'asistencia';
    const dateStr = String(exportedAt).split('T')[0];
    const suffix = mode === 'partial' ? '-PARCIAL' : '';
    const ext = compressed ? '.json.gz' : '.json';
    return `${prefix}-${safeName}-${dateStr}${suffix}${deduplicated ? '-COMPACTO' : ''}${ext}`;
}

/**
 * Serializa un respaldo a Blob `.json` o `.json.gz` binario (sin Base64).
 * Si `compress: true` pero el navegador no soporta `CompressionStream`,
 * cae de forma segura a `.json` sin perder datos.
 */
export async function createBackupBlob(exportData, {
    compress = false,
    pretty = true,
    deduplicateFingerprints = false,
    codecSupportsGzip = supportsGzipCodec,
    compressBytes = gzipBytes
} = {}) {
    const json = pretty ? JSON.stringify(exportData, null, 2) : JSON.stringify(exportData);
    const rawBytes = new TextEncoder().encode(json).length;
    if (compress && codecSupportsGzip()) {
        const optimized = deduplicateFingerprints ? encodePortableBackup(json) : null;
        // GZIP alone already handles short repetitions. Only choose the new
        // format if the actual compressed file is smaller than the old one.
        const ordinary = await compressBytes(json);
        const compact = optimized === null ? null : await compressBytes(optimized);
        const deduplicated = compact !== null && compact.length < ordinary.length;
        const gz = deduplicated ? compact : ordinary;
        return {
            blob: new Blob([gz], { type: 'application/gzip' }),
            compressed: true,
            deduplicated,
            rawBytes,
            outputBytes: gz.length
        };
    }
    return {
        blob: new Blob([json], { type: 'application/json' }),
        compressed: false,
        deduplicated: false,
        rawBytes,
        outputBytes: rawBytes
    };
}

/**
 * Evalúa si la cobertura de Caja Chica requiere advertencia previa al usuario
 * antes de exportar (issue #514). No usa conteos globales del servidor.
 */
export function evaluatePettyCashExportWarning(pettyCashBackup, coverage, { hasSession = false } = {}) {
    if (!hasSession) return null;
    const movements = Array.isArray(pettyCashBackup?.movements) ? pettyCashBackup.movements.length : 0;
    const periods = Array.isArray(pettyCashBackup?.periods) ? pettyCashBackup.periods.length : 0;
    const projects = Array.isArray(pettyCashBackup?.projects) ? pettyCashBackup.projects.length : 0;
    const isLocalEmpty = movements === 0 && periods === 0 && projects === 0;

    if (coverage?.mode === 'partial-remote') {
        const count = Number(coverage.missingPeriodCount) || 0;
        return {
            code: 'partial-remote',
            title: 'Respaldo parcial de Caja Chica',
            message: `Faltan movimientos de ${count} periodo(s) que no se han abierto en este dispositivo. Puedes abrir Caja Chica para verificarlos o descargar una copia parcial identificada.`
        };
    }
    if (coverage?.mode === 'local-only' || isLocalEmpty) {
        return {
            code: 'local-only',
            title: 'Caja Chica no verificada con la nube',
            message: isLocalEmpty
                ? 'Caja Chica está vacía localmente y no se ha verificado con la nube. Este archivo no garantiza recuperar el historial remoto de Caja Chica.'
                : 'Esta copia solo contiene los datos locales de Caja Chica. Abre Caja Chica antes de exportar si necesitas verificar los periodos en la nube.'
        };
    }
    if (coverage?.mode && coverage.mode !== 'verified-complete') {
        return {
            code: coverage.mode,
            title: 'Cobertura parcial de Caja Chica',
            message: 'Abre Caja Chica para verificar que todos los periodos estén sincronizados antes de considerar este respaldo completo.'
        };
    }
    return null;
}

/**
 * Orquesta la decisión del usuario cuando Caja Chica no está completamente
 * verificada desde el servidor antes de descargar un respaldo.
 *
 * `promptChoice` debe devolver: `'sync' | 'partial' | 'cancel'`.
 */
function markPettyCashPartial(exportData) {
    return exportData?.backupManifest
        ? { ...exportData, backupManifest: { ...exportData.backupManifest, mode: 'partial' } }
        : exportData;
}

export async function resolvePettyCashBackupChoice({
    snapshot,
    hasSession = false,
    canSync = false,
    promptChoice,
    syncMissing,
    rebuildSnapshot
} = {}) {
    const warning = evaluatePettyCashExportWarning(
        snapshot?.exportData?.data?.pettyCash,
        snapshot?.exportData?.data?.pettyCashCoverage,
        { hasSession }
    );
    if (!warning || typeof promptChoice !== 'function') {
        return {
            action: 'export',
            exportData: snapshot.exportData,
            mode: snapshot.mode,
            isPartial: false,
            warning: null
        };
    }

    const choice = await promptChoice(warning, { canSync: Boolean(canSync && typeof syncMissing === 'function') });
    if (choice === 'cancel' || !choice) {
        return { action: 'cancel', warning };
    }
    if (choice === 'partial') {
        return {
            action: 'export',
            exportData: markPettyCashPartial(snapshot.exportData),
            mode: 'partial',
            isPartial: true,
            warning
        };
    }
    if (choice === 'sync' && typeof syncMissing === 'function') {
        const syncResult = await syncMissing();
        if (!syncResult?.ok) {
            return {
                action: 'sync-failed',
                warning,
                syncResult
            };
        }
        const rebuilt = typeof rebuildSnapshot === 'function' ? await rebuildSnapshot() : snapshot;
        const postWarning = evaluatePettyCashExportWarning(
            rebuilt?.exportData?.data?.pettyCash,
            rebuilt?.exportData?.data?.pettyCashCoverage,
            { hasSession }
        );
        return {
            action: 'export',
            exportData: postWarning ? markPettyCashPartial(rebuilt.exportData) : rebuilt.exportData,
            mode: postWarning ? 'partial' : rebuilt.mode,
            isPartial: Boolean(postWarning),
            warning: postWarning,
            syncResult
        };
    }

    return { action: 'cancel', warning };
}

/**
 * Función única para construir un respaldo completo y verificable.
 *
 * @param {object} options
 * @param {object} options.state - Estado en memoria (`settings`, `positions`, `employees`, `leaders`, `attendance`, `tempAssignments`, `dayHoursConfig`).
 * @param {() => Promise<Array>} [options.readAttendanceRecords] - Lector durable completo de attendance (sin filtro de fecha/obra).
 * @param {() => object} [options.readMemoryAttendance] - Asistencia viva (solo si no se inyecta readMemoryState).
 * @param {() => object} [options.readMemoryState] - Estado vivo completo tras las lecturas asíncronas.
 * @param {() => Promise<Array>} options.readPayrollClosures - Lector durable de cierres de nómina.
 * @param {() => Promise<object|null>} [options.readPettyCash] - Lector durable de caja chica.
 * @param {(snapshot: object) => object|null} [options.sanitizePettyCash] - Saneador opcional de caja chica.
 * @param {(exportData: object, pettyCashBackup: object|null) => void} [options.attachPettyCashCoverage] - Adjunta metadatos de cobertura de caja chica.
 * @param {(exportData: object) => Promise<void>} [options.attachProjectBackup] - Adjunta superficie Multiobra solo cuando está habilitada.
 * @param {boolean} [options.allowPartial=false] - Si es `false` (default), lanza `BackupIncompleteError` ante cualquier fallo de lectura.
 * @param {string} [options.source='manual'] - Origen del disparo (`exportData` | `downloadBackupNow` | `manual`).
 * @param {string} [options.exportedAt] - Timestamp ISO opcional (útil en tests).
 * @returns {Promise<{exportData: object, manifest: object, failures: Array<{store: string, message: string}>, warnings: string[], mode: 'complete'|'partial'}>}
 */
export async function buildUnifiedBackupSnapshot({
    state = {},
    readPayrollClosures,
    readAttendanceRecords = null,
    readMemoryAttendance = null,
    readMemoryState = null,
    assertCurrent = () => {},
    readPettyCash = null,
    readPettyCashCoverage = null,
    sanitizePettyCash = (v) => v,
    attachPettyCashCoverage = null,
    attachProjectBackup = null,
    allowPartial = false,
    source = 'manual',
    exportedAt = new Date().toISOString(),
    deviceId = null,
    appVersion = null,
    exportedBy = null
} = {}) {
    if (typeof readPayrollClosures !== 'function') {
        throw new Error('buildUnifiedBackupSnapshot requiere readPayrollClosures.');
    }

    const failures = [];
    const warnings = [];

    assertCurrent();
    const attendanceScope = captureEntityProjectScope();
    const verifyFinancial = typeof readMemoryState === 'function';
    const initialFinancial = verifyFinancial ? financialBackupSignature(readMemoryState()) : null;
    // 1. Cierres de nómina: siempre obligatorios; sin este store no se emite respaldo.
    const payrollClosures = await readPayrollClosures();
    assertCurrent();
    if (!Array.isArray(payrollClosures)) {
        throw new BackupIncompleteError(
            [{ store: 'payrollClosures', message: 'Respuesta inválida al leer los cierres de nómina.' }],
            'No se pudieron leer los cierres de nómina para el respaldo.'
        );
    }

    const initialClosures = verifyFinancial ? closureBackupSignature(payrollClosures) : null;

    // 2. Caja chica: se lee de la fuente durable; un fallo NUNCA se silencia.
    let pettyCashBackup = null;
    const verifyPettyCoverage = typeof readPettyCashCoverage === 'function';
    const capturedCoverage = verifyPettyCoverage ? capturePettyCoverage(readPettyCashCoverage) : null;
    if (typeof readPettyCash === 'function') {
        try {
            const rawPetty = await readPettyCash();
            pettyCashBackup = rawPetty ? sanitizePettyCash(rawPetty) : null;
        } catch (error) {
            failures.push({ store: 'pettyCash', message: getErrorMessage(error) });
            warnings.push('petty-cash-read-failed');
        }
    }

    if (verifyPettyCoverage) assertPettyCoverage(readPettyCashCoverage, capturedCoverage, pettyCashBackup);

    assertCurrent();
    let records, attendanceRead = false;
    if (typeof readAttendanceRecords === 'function') {
        try {
            records = await readAttendanceRecords();
            attendanceRead = true;
        } catch (error) {
            failures.push({ store: 'attendance', message: getErrorMessage(error) });
            warnings.push('attendance-read-failed');
        }
    }
    assertCurrent();

    // A normal edit may replace state arrays during a durable read without
    // changing dataset generation. Capture the entire live memory together,
    // not a roster from before the await and attendance from afterwards.
    const memory = readMemoryState?.() || state;
    if (verifyFinancial && financialBackupSignature(memory) !== initialFinancial) throw financialBackupChanged();
    let attendance = memory?.attendance && typeof memory.attendance === 'object' ? memory.attendance : {};
    if (attendanceRead) {
        assertAttendanceScope(attendanceScope);
        try {
            attendance = mergeBackupAttendance(
                typeof readMemoryState === 'function' ? attendance : (readMemoryAttendance?.() || attendance),
                records, attendanceScope
            );
        } catch (error) {
            failures.push({ store: 'attendance', message: getErrorMessage(error) });
            warnings.push('attendance-read-failed');
        }
    }

    assertCurrent();
    const settings = memory?.settings && typeof memory.settings === 'object' ? memory.settings : {};
    // Detach the JSON data before another await (project catalogue/coverage):
    // later in-place edits cannot alter records or the manifest's counts.
    const data = JSON.parse(JSON.stringify({
        payrollClosures,
        settings,
        positions: Array.isArray(memory?.positions) ? memory.positions : [],
        employees: Array.isArray(memory?.employees) ? memory.employees : [],
        leaders: Array.isArray(memory?.leaders) ? memory.leaders : [],
        attendance,
        tempAssignments: Array.isArray(memory?.tempAssignments) ? memory.tempAssignments : [],
        dayHoursConfig: memory?.dayHoursConfig && typeof memory.dayHoursConfig === 'object' ? memory.dayHoursConfig : {},
        ...(pettyCashBackup ? { pettyCash: pettyCashBackup } : {})
    }));
    const exportData = {
        version: UNIFIED_BACKUP_VERSION,
        exportDate: exportedAt,
        companyName: data.settings.companyName || '',
        data
    };

    if (verifyPettyCoverage) {
        assertPettyCoverage(readPettyCashCoverage, capturedCoverage, pettyCashBackup);
        if (capturedCoverage) exportData.data.pettyCashCoverage = capturedCoverage;
    }
    if (typeof attachPettyCashCoverage === 'function') {
        try {
            attachPettyCashCoverage(exportData, pettyCashBackup, capturedCoverage);
        } catch (error) {
            warnings.push('petty-cash-coverage-unavailable');
        }
    }

    const coverageMode = exportData.data?.pettyCashCoverage?.mode || null;
    if (coverageMode && coverageMode !== 'verified-complete') {
        warnings.push(`petty-cash-coverage:${coverageMode}`);
    }

    // 3. Superficie Multiobra (solo si el caller/feature flag la habilita).
    if (typeof attachProjectBackup === 'function') {
        try {
            await attachProjectBackup(exportData);
        } catch (error) {
            failures.push({ store: 'projectBackup', message: getErrorMessage(error) });
            warnings.push('project-backup-read-failed');
        }
    }

    // Closures and memory are captured across separate reads. If a concurrent
    // closure committed between them, never publish a mixed or partial backup.
    if (verifyFinancial) {
        let verifiedClosures;
        try {
            verifiedClosures = closureBackupSignature(await readPayrollClosures());
        } catch (_) {
            throw new BackupIncompleteError([{ store: 'payrollClosures', message: 'No se pudieron verificar los cierres de nómina.' }]);
        }
        assertCurrent();
        if (initialClosures !== verifiedClosures) throw financialBackupChanged();
    }

    assertCurrent();
    if (verifyPettyCoverage) assertPettyCoverage(readPettyCashCoverage, capturedCoverage, pettyCashBackup);
    if (attendanceRead) {
        assertAttendanceScope(attendanceScope);
        assertAttendanceCatalogue(exportData.data);
    }
    const remoteCashPartial = Boolean(capturedCoverage?.uid && capturedCoverage.mode !== 'verified-complete');
    const mode = failures.length > 0 || remoteCashPartial ? 'partial' : 'complete';
    if (failures.length > 0 && !allowPartial) {
        throw new BackupIncompleteError(failures);
    }

    const manifest = {
        version: UNIFIED_BACKUP_MANIFEST_VERSION,
        mode,
        source,
        exportedAt,
        ...(appVersion ? { appVersion } : {}),
        ...(deviceId ? { deviceId } : {}),
        ...(exportedBy ? { exportedBy } : {}),
        counts: buildBackupCounts(exportData.data),
        warnings,
        failures,
        externalAssetsNotice: 'Fotos y comprobantes referenciados por URL externa no se garantizan como archivos incrustados.'
    };
    exportData.backupManifest = manifest;

    return {
        exportData,
        manifest,
        failures,
        warnings,
        mode
    };
}

export default {
    UNIFIED_BACKUP_VERSION,
    UNIFIED_BACKUP_MANIFEST_VERSION,
    UNCOMPRESSED_BACKUP_PREF_KEY,
    DEDUPLICATED_BACKUP_PREF_KEY,
    prefersUncompressedBackup,
    setUncompressedBackupPreference,
    prefersDeduplicatedBackup,
    setDeduplicatedBackupPreference,
    BackupIncompleteError,
    formatUnifiedBackupFilename,
    createBackupBlob,
    evaluatePettyCashExportWarning,
    resolvePettyCashBackupChoice,
    buildUnifiedBackupSnapshot
};
