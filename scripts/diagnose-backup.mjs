#!/usr/bin/env node
/**
 * 🔍 scripts/diagnose-backup.mjs
 *
 * Script de diagnóstico SOLO-LECTURA para respaldos `.json` y `.json.gz` de SA.
 * No modifica el archivo, no se conecta a Firebase y no sube datos.
 *
 * Uso:
 *   node scripts/diagnose-backup.mjs /ruta/al/backup.json
 *   node scripts/diagnose-backup.mjs /ruta/al/backup.json.gz --json
 *
 * Qué reporta:
 * 1. Tamaños (raw, compacto, gzip nivel 6) y porcentaje de ahorro.
 * 2. Conteos por sección y metadatos de `backupManifest` / `pettyCashCoverage`.
 * 3. Inconsistencias de obra según regla #526 (1 empleado = 1 sola obra):
 *    asistencias, cierres y préstamos/abonos con `projectId` distinto al del empleado,
 *    más referencias a obras inexistentes en `projects[]`.
 * 4. Cierres ausentes referenciados por pagos de préstamos.
 * 5. Posibles registros del seed de demo (`DemoSeed.js`).
 * 6. Duplicación de `payrollPreviewFingerprint` (#527 Parte B): copias, valores únicos y bytes.
 */

import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const DEMO_EMPLOYEE_IDS = new Set(['emp-001', 'emp-002', 'emp-003', 'emp-004', 'emp-005']);
const DEMO_POSITION_IDS = new Set(['pos-albanil', 'pos-carpintero', 'pos-ayudante', 'pos-gerente']);
const DEMO_LEADER_IDS = new Set(['lead-001']);

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const fileArg = args.find((a) => !a.startsWith('--'));

if (!fileArg) {
    console.error('Uso: node scripts/diagnose-backup.mjs <ruta-backup.json|backup.json.gz> [--json]');
    process.exit(1);
}

const absPath = path.resolve(fileArg);
if (!fs.existsSync(absPath)) {
    console.error(`Archivo no encontrado: ${absPath}`);
    process.exit(1);
}

function isGzipBuffer(buf) {
    return buf && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function formatMiB(bytes) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function normalizePid(value) {
    if (typeof value !== 'string') return null;
    const t = value.trim();
    return t || null;
}

function collectFingerprints(root) {
    let copies = 0;
    let totalBytes = 0;
    const distinct = new Set();

    function walk(node) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
            for (const item of node) walk(item);
            return;
        }
        for (const [key, value] of Object.entries(node)) {
            if (key === 'payrollPreviewFingerprint' && typeof value === 'string') {
                copies += 1;
                totalBytes += Buffer.byteLength(JSON.stringify(value), 'utf8');
                distinct.add(value);
            } else if (value && typeof value === 'object') {
                walk(value);
            }
        }
    }

    walk(root);
    return {
        copies,
        distinctCount: distinct.size,
        totalBytes
    };
}

function analyzeBackup(parsed, rawBuf, plainText) {
    const data = parsed && typeof parsed.data === 'object' && parsed.data ? parsed.data : parsed;
    const compactText = JSON.stringify(parsed);
    const compactBytes = Buffer.byteLength(compactText, 'utf8');
    const plainBytes = Buffer.byteLength(plainText, 'utf8');
    const gzippedBytes = zlib.gzipSync(plainText, { level: 6 }).length;

    const employees = Array.isArray(data.employees) ? data.employees : [];
    const positions = Array.isArray(data.positions) ? data.positions : [];
    const leaders = Array.isArray(data.leaders) ? data.leaders : [];
    const attendanceObj = data.attendance && typeof data.attendance === 'object' && !Array.isArray(data.attendance)
        ? data.attendance
        : {};
    const attendanceEntries = Object.entries(attendanceObj);
    const payrollClosures = Array.isArray(data.payrollClosures) ? data.payrollClosures : [];
    const closureIdSet = new Set(payrollClosures.map((c) => c?.id).filter(Boolean).map(String));
    const projects = Array.isArray(data.projects) ? data.projects : [];
    const projectIdSet = new Set(projects.map((p) => p?.id).filter(Boolean).map(String));
    const pettyCash = data.pettyCash && typeof data.pettyCash === 'object' ? data.pettyCash : null;

    // Mapa canónico: 1 empleado = 1 sola obra (#526)
    const employeeProjectById = new Map();
    const employeesWithoutProject = [];
    for (const emp of employees) {
        if (!emp || emp.id == null) continue;
        const empId = String(emp.id);
        const pid = normalizePid(emp.projectId);
        if (!pid) {
            employeesWithoutProject.push(empId);
        } else {
            employeeProjectById.set(empId, pid);
        }
    }

    const attendanceMismatches = [];
    const attendanceOrphanEmployees = [];
    const unknownProjectCounts = new Map();
    const recordUnknownProject = (pid) => {
        if (projectIdSet.size > 0 && pid && !projectIdSet.has(pid)) {
            unknownProjectCounts.set(pid, (unknownProjectCounts.get(pid) || 0) + 1);
        }
    };

    for (const [key, rec] of attendanceEntries) {
        if (!rec || typeof rec !== 'object') continue;
        const empId = rec.employeeId != null ? String(rec.employeeId) : null;
        const recPid = normalizePid(rec.projectId);
        recordUnknownProject(recPid);
        if (!empId) continue;
        if (!employeeProjectById.has(empId)) {
            if (!employeesWithoutProject.includes(empId)) {
                attendanceOrphanEmployees.push({ key, employeeId: empId, date: rec.date || null, recordProjectId: recPid });
            }
            continue;
        }
        const empPid = employeeProjectById.get(empId);
        if (recPid && recPid !== empPid) {
            attendanceMismatches.push({
                key,
                employeeId: empId,
                date: rec.date || null,
                employeeProjectId: empPid,
                recordProjectId: recPid
            });
        }
    }

    const closureMismatches = [];
    for (const closure of payrollClosures) {
        if (!closure || typeof closure !== 'object') continue;
        const closurePid = normalizePid(closure.projectId);
        recordUnknownProject(closurePid);
        if (!closurePid || !Array.isArray(closure.rows)) continue;
        for (const row of closure.rows) {
            if (!row || row.employeeId == null) continue;
            const empId = String(row.employeeId);
            const empPid = employeeProjectById.get(empId);
            if (empPid && empPid !== closurePid) {
                closureMismatches.push({
                    closureId: closure.id || null,
                    status: closure.status || null,
                    periodStart: closure.periodStart || null,
                    periodEnd: closure.periodEnd || null,
                    employeeId: empId,
                    employeeProjectId: empPid,
                    closureProjectId: closurePid
                });
            }
        }
    }

    const loanPaymentMismatches = [];
    const missingClosureRefs = new Map();
    for (const emp of employees) {
        if (!emp || emp.id == null) continue;
        const empId = String(emp.id);
        const empPid = employeeProjectById.get(empId);
        recordUnknownProject(empPid);
        if (!Array.isArray(emp.loans)) continue;
        for (const loan of emp.loans) {
            if (!loan || !Array.isArray(loan.payments)) continue;
            for (const pay of loan.payments) {
                const payPid = normalizePid(pay?.payrollProjectId || pay?.projectId);
                recordUnknownProject(payPid);
                if (empPid && payPid && payPid !== empPid) {
                    loanPaymentMismatches.push({
                        employeeId: empId,
                        loanId: loan.id || null,
                        paymentId: pay.id || null,
                        employeeProjectId: empPid,
                        paymentProjectId: payPid
                    });
                }
                const cid = normalizePid(pay?.payrollClosureId);
                if (cid && !closureIdSet.has(cid)) {
                    missingClosureRefs.set(cid, (missingClosureRefs.get(cid) || 0) + 1);
                }
            }
        }
    }

    const demoEmployees = employees.filter((e) => e && DEMO_EMPLOYEE_IDS.has(String(e.id))).map((e) => String(e.id));
    const demoPositions = positions.filter((p) => p && DEMO_POSITION_IDS.has(String(p.id))).map((p) => String(p.id));
    const demoLeaders = leaders.filter((l) => l && DEMO_LEADER_IDS.has(String(l.id))).map((l) => String(l.id));

    const fingerprints = collectFingerprints(parsed);

    return {
        file: {
            path: absPath,
            inputCompressed: isGzipBuffer(rawBuf),
            inputBytes: rawBuf.length,
            plainBytes,
            compactBytes,
            gzipLevel6Bytes: gzippedBytes,
            gzipSavingsPct: plainBytes > 0 ? Number((((plainBytes - gzippedBytes) / plainBytes) * 100).toFixed(1)) : 0
        },
        counts: {
            projects: projects.length,
            employees: employees.length,
            employeesWithoutProject: employeesWithoutProject.length,
            positions: positions.length,
            leaders: leaders.length,
            attendance: attendanceEntries.length,
            payrollClosures: payrollClosures.length,
            pettyCashProjects: Array.isArray(pettyCash?.projects) ? pettyCash.projects.length : 0,
            pettyCashPeriods: Array.isArray(pettyCash?.periods) ? pettyCash.periods.length : 0,
            pettyCashMovements: Array.isArray(pettyCash?.movements) ? pettyCash.movements.length : 0
        },
        coverage: {
            hasBackupManifest: Boolean(parsed?.backupManifest),
            manifestMode: parsed?.backupManifest?.mode || null,
            hasProjectBackup: Boolean(data.projectBackup),
            pettyCashCoverageMode: data.pettyCashCoverage?.mode || null
        },
        rule526: {
            attendanceMismatchesCount: attendanceMismatches.length,
            attendanceOrphanEmployeesCount: attendanceOrphanEmployees.length,
            closureMismatchesCount: closureMismatches.length,
            loanPaymentMismatchesCount: loanPaymentMismatches.length,
            unknownProjects: [...unknownProjectCounts.entries()].map(([projectId, count]) => ({ projectId, count })),
            sampleAttendanceMismatches: attendanceMismatches.slice(0, 10),
            sampleClosureMismatches: closureMismatches.slice(0, 10),
            sampleLoanPaymentMismatches: loanPaymentMismatches.slice(0, 10)
        },
        missingClosures: {
            distinctCount: missingClosureRefs.size,
            totalPaymentsAffected: [...missingClosureRefs.values()].reduce((a, b) => a + b, 0),
            items: [...missingClosureRefs.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([closureId, paymentCount]) => ({ closureId, paymentCount }))
        },
        demoSeed: {
            employees: demoEmployees,
            positions: demoPositions,
            leaders: demoLeaders
        },
        issue527: {
            payrollPreviewFingerprintCopies: fingerprints.copies,
            payrollPreviewFingerprintDistinct: fingerprints.distinctCount,
            payrollPreviewFingerprintBytes: fingerprints.totalBytes,
            payrollPreviewFingerprintPct: plainBytes > 0
                ? Number(((fingerprints.totalBytes / plainBytes) * 100).toFixed(1))
                : 0
        }
    };
}

const rawBuf = fs.readFileSync(absPath);
const plainText = isGzipBuffer(rawBuf)
    ? zlib.gunzipSync(rawBuf).toString('utf8')
    : rawBuf.toString('utf8');

let parsed;
try {
    parsed = JSON.parse(plainText);
} catch (error) {
    console.error(`El archivo no contiene JSON válido: ${error.message}`);
    process.exit(1);
}

const report = analyzeBackup(parsed, rawBuf, plainText);

if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
}

console.log('=== Diagnóstico solo-lectura de respaldo SA ===');
console.log(`Archivo:        ${report.file.path} (${report.file.inputCompressed ? 'GZIP' : 'JSON'})`);
console.log(`Tamaño JSON:    ${report.file.plainBytes.toLocaleString('es-DO')} bytes (${formatMiB(report.file.plainBytes)})`);
console.log(`JSON compacto:  ${report.file.compactBytes.toLocaleString('es-DO')} bytes`);
console.log(`GZIP nivel 6:   ${report.file.gzipLevel6Bytes.toLocaleString('es-DO')} bytes (−${report.file.gzipSavingsPct}%)`);
console.log('');
console.log('--- Conteos y cobertura (#348 / #514) ---');
console.log(`Obras: ${report.counts.projects} | Empleados: ${report.counts.employees} (sin projectId: ${report.counts.employeesWithoutProject}) | Puestos: ${report.counts.positions} | Líderes: ${report.counts.leaders}`);
console.log(`Asistencias: ${report.counts.attendance} | Cierres: ${report.counts.payrollClosures}`);
console.log(`Caja Chica: ${report.counts.pettyCashProjects} proyectos, ${report.counts.pettyCashPeriods} periodos, ${report.counts.pettyCashMovements} movimientos`);
console.log(`backupManifest: ${report.coverage.hasBackupManifest ? report.coverage.manifestMode : 'ausente'} | projectBackup: ${report.coverage.hasProjectBackup ? 'sí' : 'no'} | pettyCashCoverage: ${report.coverage.pettyCashCoverageMode || 'ausente'}`);
console.log('');
console.log('--- Regla #526 (1 empleado = 1 sola obra) ---');
console.log(`Asistencias con obra distinta al empleado: ${report.rule526.attendanceMismatchesCount}`);
console.log(`Asistencias de empleados no presentes:     ${report.rule526.attendanceOrphanEmployeesCount}`);
console.log(`Filas de cierres en obra distinta:         ${report.rule526.closureMismatchesCount}`);
console.log(`Abonos/pagos con obra distinta:            ${report.rule526.loanPaymentMismatchesCount}`);
if (report.rule526.unknownProjects.length > 0) {
    console.log('Obras referenciadas que NO existen en projects[]:');
    for (const u of report.rule526.unknownProjects) {
        console.log(`  - ${u.projectId}: ${u.count} referencia(s)`);
    }
}
console.log('');
console.log('--- Cierres ausentes referenciados por pagos ---');
console.log(`Cierres distintos faltantes: ${report.missingClosures.distinctCount} | Pagos afectados: ${report.missingClosures.totalPaymentsAffected}`);
for (const item of report.missingClosures.items.slice(0, 10)) {
    console.log(`  - ${item.closureId}: ${item.paymentCount} pago(s)`);
}
console.log('');
console.log('--- Posibles datos de demo (DemoSeed.js) ---');
console.log(`Empleados: ${report.demoSeed.employees.length} | Puestos: ${report.demoSeed.positions.length} | Líderes: ${report.demoSeed.leaders.length}`);
console.log('');
console.log('--- Huellas de nómina (#527 Parte B) ---');
console.log(`Copias de payrollPreviewFingerprint: ${report.issue527.payrollPreviewFingerprintCopies} (distintas: ${report.issue527.payrollPreviewFingerprintDistinct})`);
console.log(`Tamaño serializado:                  ${report.issue527.payrollPreviewFingerprintBytes.toLocaleString('es-DO')} bytes (${report.issue527.payrollPreviewFingerprintPct}% del JSON)`);
