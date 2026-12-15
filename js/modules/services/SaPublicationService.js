/**
 * ☁️ SaPublicationService.js
 *
 * Construye y publica el respaldo de SA (`sa-publicacion/v1`) hacia la Edge
 * Function `sa-publicacion-api` en Supabase (`asistencia.sa_publicar_respaldo_origen`).
 *
 * Un solo envío actualiza:
 * - `asistencia.employees` (alimenta Revisiones, Mini y NFC; sin sueldos)
 * - `asistencia.settings` (jornada base, feriados, periodo y `jornadas_sa`)
 * - `asistencia.period_closures` (protege cierres en Revisiones y Mini)
 * - `asistencia.sa_backup_sync` (actualiza `rosterVersion` para Mini)
 */

import { APP_CONFIG } from '../config/Config.js';
import { SaApiClient } from './SaApiClient.js';
import { buildSaMiniRosterPayload } from '../features/export/SaMiniRosterExport.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value) {
    if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
    const d = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function roundHours(value, { min = 0, fallback = null } = {}) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < min || num > 24) return fallback;
    return Number(num.toFixed(2));
}

function normalizeIsoInstant(value) {
    if (value == null) return null;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    return null;
}

function buildCalendarBlock(settings = {}, dayHoursConfig = {}) {
    const jornadaHoras = roundHours(settings?.regularHoursPerDay, { min: 0.01, fallback: 8 });
    const rawHolidays = Array.isArray(settings?.holidays) ? settings.holidays : [];
    const feriados = [...new Set(rawHolidays.filter(isValidIsoDate))].sort().slice(0, 366);

    const calendario = {
        jornada_horas: jornadaHoras,
        feriados
    };

    const pp = settings?.payPeriod;
    if (pp && isValidIsoDate(pp.periodStart) && isValidIsoDate(pp.payDay)) {
        const periodLength = Number(pp.periodLength);
        if (Number.isSafeInteger(periodLength) && periodLength >= 1 && periodLength <= 366) {
            calendario.periodo = {
                periodStart: pp.periodStart,
                periodLength,
                payDay: pp.payDay
            };
        }
    }

    if (dayHoursConfig && typeof dayHoursConfig === 'object' && !Array.isArray(dayHoursConfig)) {
        const entries = Object.entries(dayHoursConfig)
            .filter(([day, amount]) => isValidIsoDate(day) && roundHours(amount, { min: 0, fallback: null }) !== null)
            .slice(0, 1500)
            .map(([day, amount]) => [day, roundHours(amount, { min: 0, fallback: 0 })]);
        if (entries.length > 0) {
            calendario.jornadas_sa = Object.fromEntries(entries);
        }
    }

    return calendario;
}

function buildClosuresBlock(payrollClosures = [], sourceProjectId = null) {
    if (!Array.isArray(payrollClosures) || payrollClosures.length === 0) return null;
    const seen = new Set();
    const out = [];

    for (const row of payrollClosures) {
        if (!row || typeof row !== 'object') continue;
        if (sourceProjectId && row.projectId && row.projectId !== sourceProjectId) continue;
        const periodStart = String(row.periodStart || '').slice(0, 10);
        const periodEnd = String(row.periodEnd || '').slice(0, 10);
        if (!isValidIsoDate(periodStart) || !isValidIsoDate(periodEnd) || periodStart > periodEnd) continue;
        const periodKey = `${periodStart}:${periodEnd}`;
        if (row.periodKey && row.periodKey !== periodKey) continue;
        if (seen.has(periodKey)) continue;
        const status = row.status === 'closed' || row.status === 'voided' ? row.status : null;
        const closedAt = normalizeIsoInstant(row.closedAt);
        if (!status || !closedAt) continue;

        seen.add(periodKey);
        out.push({ periodKey, periodStart, periodEnd, status, closedAt });
        if (out.length >= 500) break;
    }

    return out.length > 0 ? out : null;
}

function buildPersonalBlock({ employees = [], positions = [], scope = null, sourceProjectId, exportedAt }) {
    if (!Array.isArray(employees) || employees.length === 0) return null;

    let rawRoster;
    if (scope && scope.enabled === true) {
        rawRoster = buildSaMiniRosterPayload({
            employees,
            positions,
            scope,
            generatedAt: exportedAt
        });
    } else {
        const posById = new Map((positions || []).map(p => [String(p?.id), p?.name || null]));
        const mapped = employees
            .filter(emp => emp && emp.id && emp.name && emp.number != null && String(emp.number).trim() !== '')
            .map(emp => {
                const firstPos = Array.isArray(emp.positions) ? emp.positions[0] : null;
                const posId = typeof firstPos === 'string' ? firstPos : firstPos?.id;
                return {
                    saEmployeeId: String(emp.id).trim(),
                    number: String(emp.number).trim(),
                    name: String(emp.name).trim(),
                    position: posId ? (posById.get(String(posId)) || null) : null,
                    paused: emp.active === false
                };
            });
        rawRoster = {
            schema: 'sa-roster/v1',
            version: '1',
            saProjectId: sourceProjectId,
            generatedAt: exportedAt,
            employees: mapped
        };
    }

    if (!Array.isArray(rawRoster?.employees) || rawRoster.employees.length === 0) return null;

    // Lista cerrada sin sueldos y con `version` como texto (contrato `sa-publicacion-api`).
    return {
        schema: 'sa-roster/v1',
        version: String(rawRoster.version ?? '1'),
        saProjectId: sourceProjectId,
        generatedAt: exportedAt,
        employees: rawRoster.employees.map(row => ({
            saEmployeeId: String(row.saEmployeeId).trim(),
            number: String(row.number).trim(),
            name: String(row.name).trim(),
            position: row.position == null ? null : String(row.position).trim() || null,
            paused: row.paused === true
        }))
    };
}

/**
 * Construye el sobre exacto `sa-publicacion/v1` + resumen para vista previa.
 */
export function buildSaPublicationPayload({
    saProjectId,
    origenSaId = null,
    employees = [],
    positions = [],
    settings = {},
    dayHoursConfig = {},
    payrollClosures = [],
    scope = null,
    exportedAt = new Date().toISOString(),
    includePersonal = true,
    includeCalendar = true,
    includeClosures = true
} = {}) {
    const targetProject = String(saProjectId || '').trim();
    const sourceProject = String(origenSaId || targetProject).trim();
    if (!targetProject || targetProject === '*') {
        throw new Error('Se requiere una obra destino válida en Supabase.');
    }

    const personal = includePersonal
        ? buildPersonalBlock({ employees, positions, scope, sourceProjectId: sourceProject, exportedAt })
        : null;
    const calendario = includeCalendar ? buildCalendarBlock(settings, dayHoursConfig) : null;
    const cierres = includeClosures ? buildClosuresBlock(payrollClosures, sourceProject) : null;

    if (!personal && !calendario && !cierres) {
        throw new Error('Selecciona al menos un bloque con datos para publicar.');
    }

    const payload = {
        schema: 'sa-publicacion/v1',
        sa_project_id: targetProject,
        origen_sa_id: sourceProject,
        exportado_en: exportedAt,
        personal,
        calendario,
        cierres
    };

    return {
        payload,
        summary: {
            employeeCount: personal ? personal.employees.length : 0,
            holidayCount: calendario ? calendario.feriados.length : 0,
            dayHoursCount: calendario?.jornadas_sa ? Object.keys(calendario.jornadas_sa).length : 0,
            hasPeriod: Boolean(calendario?.periodo),
            closureCount: cierres ? cierres.length : 0
        }
    };
}

export class SaPublicationClient {
    constructor({
        endpoint = APP_CONFIG.SA_PUBLICATION_URL,
        getIdToken,
        fetchImpl
    } = {}) {
        this.api = new SaApiClient({
            endpoint,
            ...(getIdToken ? { getIdToken } : {}),
            ...(fetchImpl ? { fetchImpl } : {})
        });
    }

    async listSources({ saProjectId, signal } = {}) {
        return await this.api.request('sources', { sa_project_id: saProjectId }, { signal });
    }

    async publish(payload, { signal } = {}) {
        return await this.api.request('publish', payload, { signal });
    }
}

export const saPublicationClient = new SaPublicationClient();
export default SaPublicationClient;
