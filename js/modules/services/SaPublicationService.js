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
import { buildSaMiniRosterPayload, selectSaMiniRosterEmployees } from '../features/export/SaMiniRosterExport.js';
import { entityInScope } from '../features/projects/EntityProjectScope.js';
import { getEmployeePositionAssignment } from '../features/employees/EmployeePositionAssignments.js';
import { hourlyToDaily } from '../features/payroll/SalaryConversion.js';
import { LOAN_STATUS, round2, getActiveLoanTerms } from '../features/loans/LoansService.js';
import { replayLoan } from '../features/loans/LoanTimeline.js';
import { readLoanEmployee } from '../features/loans/LoanChronology.js';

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
    const feriados = [...new Set(rawHolidays.filter(isValidIsoDate))].sort();
    if (feriados.length > 366) throw new Error('El calendario supera el límite de 366 feriados.');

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
            .map(([day, amount]) => [day, roundHours(amount, { min: 0, fallback: 0 })]);
        if (entries.length > 1500) throw new Error('El calendario supera las 1.500 jornadas especiales.');
        if (entries.length > 0) {
            calendario.jornadas_sa = Object.fromEntries(entries);
        }
    }

    return calendario;
}

function buildClosuresBlock(payrollClosures = [], sourceProjectId = null) {
    if (!Array.isArray(payrollClosures) || payrollClosures.length === 0) return null;
    // El almacén conserva las anulaciones y los cierres posteriores del mismo período.
    // Su orden físico no identifica la versión vigente.
    const latest = new Map();
    for (const row of payrollClosures) {
        if (!row || typeof row !== 'object') continue;
        if (sourceProjectId && row.projectId && row.projectId !== sourceProjectId) continue;
        const periodStart = String(row.periodStart || '').slice(0, 10);
        const periodEnd = String(row.periodEnd || '').slice(0, 10);
        if (!isValidIsoDate(periodStart) || !isValidIsoDate(periodEnd) || periodStart > periodEnd) continue;
        const periodKey = `${periodStart}:${periodEnd}`;
        if (row.periodKey && row.periodKey !== periodKey) continue;
        const status = row.status === 'closed' || row.status === 'voided' ? row.status : null;
        const closedAt = normalizeIsoInstant(row.closedAt);
        if (!status || !closedAt) continue;

        const prior = latest.get(periodKey);
        if (prior && (prior.closedAt > closedAt || (prior.closedAt === closedAt && prior.status === 'voided'))) continue;
        latest.set(periodKey, { periodKey, periodStart, periodEnd, status, closedAt });
        if (latest.size > 500) throw new Error('Hay más de 500 cierres. Desmarca los cierres para enviar otros datos.');
    }

    return latest.size ? Array.from(latest.values()).sort((a, b) => a.periodKey.localeCompare(b.periodKey)) : null;
}

function inProject(rows, scope) {
    return (rows || []).filter(row => row && row.deletedAt == null && entityInScope(row, scope));
}

function employeePositions(employee, posById) {
    const ids = (employee.positions || []).map(row => String(row?.id ?? row));
    if (ids.length > 3) throw new Error(`${employee.name} tiene más de tres puestos. Revisa sus asignaciones antes de publicar.`);
    if (ids.length !== new Set(ids).size) throw new Error(`${employee.name} tiene puestos repetidos.`);
    return ids.map(id => {
        const pos = posById.get(id);
        if (!pos?.name?.trim()) throw new Error(`Revisa los puestos de ${employee.name}. Falta uno en la obra activa.`);
        return pos;
    });
}

function buildPersonalBlock({ employees = [], positions = [], scope = null, sourceProjectId, exportedAt }) {
    const people = scope?.enabled ? selectSaMiniRosterEmployees(employees, scope) : inProject(employees, scope);
    if (!people.length) return null;
    if (scope?.enabled && scope.projectId !== sourceProjectId) throw new Error('Cambió la obra activa.');
    const byId = new Map(inProject(positions, scope).map(p => [String(p.id), p]));
    const normalized = people.map(e => ({
        ...e, positions: employeePositions(e, byId).map(p => String(p.id))
    }));
    const roster = buildSaMiniRosterPayload({
        saProjectId: sourceProjectId, employees: normalized, positions, scope, generatedAt: exportedAt
    });
    return {
        schema: 'sa-roster/v1', version: String(roster.version),
        saProjectId: sourceProjectId, generatedAt: exportedAt,
        employees: roster.employees.map((row, i) => {
            const assigned = normalized[i].positions.map(id => ({ id, name: byId.get(id).name.trim() }));
            return {
                saEmployeeId: row.saEmployeeId, number: row.number, name: row.name,
                position: assigned[0]?.name || null, ...(assigned.length ? { positions: assigned } : {}),
                paused: row.paused === true
            };
        })
    };
}

const week = values => Array.isArray(values) ? [...new Set(values.map(Number))] : [1, 2, 3, 4, 5];
const leaderId = value => value == null || value === '' ? null : String(value);

/** Lista cerrada. La configuración de tarifas y el historial de cada persona quedan fuera del padrón. */
export function buildSaStructure({ employees, positions, leaders, scope }) {
    const lideres = inProject(leaders, scope).map(row => ({ id: String(row.id), name: String(row.name || '').trim() }));
    const available = new Set(lideres.map(row => row.id));
    const checkedLeader = value => {
        const id = leaderId(value);
        if (id && !available.has(id)) throw new Error('Un puesto tiene un líder que no pertenece a la obra activa.');
        return id;
    };
    const positionsHere = inProject(positions, scope);
    const byId = new Map(positionsHere.map(p => [String(p.id), p]));
    const puestos = positionsHere.map(p => ({
        id: String(p.id), name: String(p.name || '').trim(), leaderId: checkedLeader(p.leaderId), workingDays: week(p.workingDays)
    }));
    const asignaciones = inProject(employees, scope).flatMap(emp => employeePositions(emp, byId).map(pos => {
        const { isLoanPosition, workLeaderId, payerLeaderId } = getEmployeePositionAssignment(emp, pos);
        const work = checkedLeader(workLeaderId);
        const payer = isLoanPosition ? checkedLeader(payerLeaderId) : work;
        if (isLoanPosition && (!work || !payer)) throw new Error(`Revisa los líderes de trabajo y pago de ${emp.name}.`);
        return {
            saEmployeeId: String(emp.id).trim(), positionId: String(pos.id), isLoanPosition,
            workLeaderId: work, payerLeaderId: payer, workingDays: week(emp.customWorkingDays?.[pos.id] ?? pos.workingDays)
        };
    }));
    return { lideres, puestos, asignaciones };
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

function round4(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Number(num.toFixed(4));
}

function resolveEmployeeHourlyRate(employee, position, horasJornada) {
    const posId = position?.id ? String(position.id) : null;
    if (posId && employee?.positionSalaries?.[posId] != null && Number.isFinite(Number(employee.positionSalaries[posId]))) {
        return Math.max(0, Number(employee.positionSalaries[posId]));
    }
    if (employee?.customSalary != null && Number.isFinite(Number(employee.customSalary))) {
        return Math.max(0, Number(employee.customSalary));
    }
    if (position?.hourlyRate != null && Number.isFinite(Number(position.hourlyRate))) {
        return Math.max(0, Number(position.hourlyRate));
    }
    if (position?.salaryConfig?.amount != null && Number.isFinite(Number(position.salaryConfig.amount))) {
        return Math.max(0, Number(position.salaryConfig.amount) / 30 / horasJornada);
    }
    if (position?.salary != null && Number.isFinite(Number(position.salary))) {
        return Math.max(0, Number(position.salary));
    }
    return 0;
}

function mapLoanStatus(loan, replay) {
    if (loan?.status === LOAN_STATUS.WRITTEN_OFF || loan?.status === 'voided' || loan?.voided || loan?.deletedAt != null) return 'anulado';
    const balance = round2((replay?.capital ?? 0) + (replay?.interest ?? 0));
    if (loan?.status === LOAN_STATUS.PAID || balance <= 0.004) return 'saldado';
    return 'abierto';
}

/**
 * Construye el sobre privado de finanzas (`publish_finances` en `sa-api`):
 * sueldos (tarifa por hora y por día, por puesto) y préstamos (capital + interés).
 * Nunca se mezcla con `sa-publicacion-api` / `employees`.
 */
export function buildSaFinancesPayload({
    saProjectId,
    origenSaId = null,
    employees = [],
    positions = [],
    settings = {},
    scope = null,
    moneda = 'DOP',
    exportedAt = new Date().toISOString(),
    includeSalaries = true,
    includeLoans = true
} = {}) {
    const targetProject = String(saProjectId || '').trim();
    const sourceProject = String(origenSaId || targetProject).trim();
    if (!targetProject || targetProject === '*') {
        throw new Error('Se requiere una obra destino válida en Supabase.');
    }

    const scopedEmployees = scope && scope.enabled === true
        ? selectSaMiniRosterEmployees(employees, scope)
        : inProject(employees, scope).filter(emp => emp.id);
    if (scope?.enabled && scope.projectId !== sourceProject) throw new Error('Cambió la obra activa.');

    const horasJornada = roundHours(settings?.regularHoursPerDay, { min: 0.01, fallback: 8 });
    const posById = new Map(inProject(positions, scope).map(p => [String(p.id), p]));

    let sueldos = null;
    if (includeSalaries) {
        const list = [];
        for (const emp of scopedEmployees) {
            const empId = String(emp.id).trim();
            if (!empId) continue;
            const tarifasPuestos = employeePositions(emp, posById).map(pos => {
                const pid = pos.id;
                const tarifaHora = round4(resolveEmployeeHourlyRate(emp, pos, horasJornada));
                const tarifaDiaria = round2(hourlyToDaily(tarifaHora, horasJornada));
                return {
                    puestoId: String(pid),
                    puesto: String(pos.name || pid).trim(),
                    tarifaHora,
                    tarifaDiaria
                };
            });
            const primaryHora = tarifasPuestos.length > 0
                ? tarifasPuestos[0].tarifaHora
                : round4(resolveEmployeeHourlyRate(emp, null, horasJornada));
            const primaryDiaria = tarifasPuestos.length > 0
                ? tarifasPuestos[0].tarifaDiaria
                : round2(hourlyToDaily(primaryHora, horasJornada));

            list.push({
                saEmployeeId: empId,
                horasJornada,
                tarifaHora: primaryHora,
                tarifaDiaria: primaryDiaria,
                tarifasPuestos
            });
        }
        sueldos = list;
    }

    let prestamos = null;
    if (includeLoans) {
        const list = [];
        for (const rawEmp of scopedEmployees) {
            const emp = readLoanEmployee(rawEmp);
            const empId = String(emp?.id || '').trim();
            if (!empId || !Array.isArray(emp.loans)) continue;

            for (const loan of emp.loans) {
                if (!loan || !loan.id || loan.consolidationUndone) continue;
                const terms = getActiveLoanTerms(loan);
                const replay = replayLoan(loan);
                const estado = mapLoanStatus(loan, replay);
                const nota = [loan.notes, loan.concept].find(value => typeof value === 'string' && value.trim());

                const fechaRaw = String(loan.startDate || loan.date || loan.createdAt || '').slice(0, 10);
                list.push({
                    saEmployeeId: empId,
                    loanId: String(loan.id).trim(),
                    fechaOtorgado: isValidIsoDate(fechaRaw) ? fechaRaw : null,
                    capitalOriginal: round2(loan.principal ?? loan.amount ?? terms?.principal ?? 0),
                    saldoCapital: estado === 'anulado' ? 0 : round2(replay?.capital ?? 0),
                    saldoInteres: estado === 'anulado' ? 0 : round2(replay?.interest ?? 0),
                    capitalPagado: round2(replay?.collected?.capital ?? 0),
                    interesPagado: round2(replay?.collected?.interest ?? 0),
                    tasaInteres: Number.isFinite(Number(terms?.interestRate)) ? round2(terms.interestRate) : null,
                    estado,
                    nota: nota ? nota.trim().slice(0, 500) : null
                });
            }
        }
        prestamos = list;
    }

    if (!sueldos && !prestamos) {
        throw new Error('Selecciona sueldos o préstamos para publicar.');
    }

    return {
        payload: {
            sa_project_id: targetProject,
            origen_sa_id: sourceProject,
            exportado_en: exportedAt,
            moneda: String(moneda || 'DOP').trim().toUpperCase(),
            sueldos,
            prestamos
        },
        summary: {
            salaryCount: sueldos ? sueldos.length : 0,
            loanCount: prestamos ? prestamos.length : 0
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
