/**
 * 🧪 AttendanceCleanupWiringTests
 *
 * Contract tests del cableado del borrado de historial:
 *   - modal extra al eliminar un empleado (lista) que pregunta por el historial;
 *   - el wizard borra el historial de los eliminados;
 *   - acción de Ajustes/Datos para limpiar asistencia huérfana.
 * La lógica está en AttendanceCleanupTests.
 */

import fs from 'fs';
import path from 'path';

const LIST_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/features/employees/EmployeesList.js'), 'utf8');
const BOOT_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/DuplicatesScreenBoot.js'), 'utf8');
const APP_SRC = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
const UI_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/SettingsUI.js'), 'utf8');
const DATA_TAB_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/settings/SettingsDataTab.js'), 'utf8');
const RUNNER_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/services/AttendanceCleanupRunner.js'), 'utf8');

const DUP_SRC = require('fs').readFileSync(require('path').resolve(__dirname, '../modules/features/employees/EmployeeDuplicateService.js'), 'utf8');
testRunner.addSuite("AttendanceCleanupWiring — modal extra al eliminar (lista)", {

    "EmployeesList importa countLiveAttendance y purgeEmployeeAttendanceHistory"() {
        testRunner.assert(/countLiveAttendance/.test(LIST_SRC) && /AttendanceCleanup\.js/.test(LIST_SRC));
        testRunner.assert(/purgeEmployeeAttendanceHistory/.test(LIST_SRC) && /AttendanceCleanupRunner\.js/.test(LIST_SRC));
    },

    "tras eliminar el empleado, si tiene asistencia, abre un modal extra por el historial"() {
        const block = LIST_SRC.slice(LIST_SRC.indexOf('function offerEmployeeHistoryPurge('), LIST_SRC.indexOf('function employeeHistorySnapshot('));
        testRunner.assert(/offerEmployeeHistoryPurge\(emp, context\)/.test(LIST_SRC), 'debe ofrecer la purga separada');
        testRunner.assert(/countLiveAttendance\s*\(\s*state\.attendance\s*,\s*empId\s*\)/.test(block),
            'debe contar la asistencia viva del empleado');
        testRunner.assert(/if\s*\(attCount\s*>\s*0\)[\s\S]*?Modal\.confirm/.test(block),
            'el modal extra debe abrirse solo si hay asistencia');
        testRunner.assert(/eliminar historial|Eliminar historial|eliminar también su historial/i.test(block),
            'el modal debe preguntar por el historial');
    },

    "solo purga el historial si el usuario confirma y la verificación sigue vigente"() {
        const block = LIST_SRC.slice(LIST_SRC.indexOf('function offerEmployeeHistoryPurge('), LIST_SRC.indexOf('function employeeHistorySnapshot('));
        testRunner.assert(/const purge = once\(async \(\) => \{[\s\S]*?verifyDeletionHistory[\s\S]*?employeeHistorySnapshot\(empId\) !== snapshot[\s\S]*?purgeEmployeeAttendanceHistory\(empId\)/.test(block),
            'la purga exige verificación nueva y consentimiento vigente');
        testRunner.assert(/cancelText:\s*'No, conservar historial'[\s\S]*?onConfirm:\s*purge/.test(block),
            'solo el botón afirmativo llama la purga; cancelar conserva');
    }

});

testRunner.addSuite("AttendanceCleanupWiring — pantalla Duplicados borra el historial de los eliminados", {

    "DuplicatesScreenBoot y EmployeeDuplicateService purgan historial al eliminar duplicados"() {
        testRunner.assert(/applyPlan:\s*applyDuplicateGroupPlan/.test(BOOT_SRC)
            && /persistDuplicateResolution\(\{\s*skipValidation:\s*false,\s*clearAttendance:\s*true\s*\}\)/.test(BOOT_SRC),
            'DuplicatesScreenBoot debe delegar el plan en applyDuplicateGroupPlan y persistDuplicateResolution');
        testRunner.assert(/for\s*\(\s*const\s+id\s+of\s+plan\.deleteIds[\s\S]{0,120}deleteDuplicateEmployee\s*\(\s*id/.test(DUP_SRC),
            'cada eliminado del plan pasa por deleteDuplicateEmployee');
        testRunner.assert(/purgeEmployeeAttendanceHistory/.test(DUP_SRC) && /AttendanceCleanupRunner\.js/.test(DUP_SRC)
            && /purgeAttendance\s*=\s*true/.test(DUP_SRC) && /purgeEmployeeAttendanceHistory\s*\(\s*id\s*\)/.test(DUP_SRC),
            'deleteDuplicateEmployee purga el historial por defecto');
    }

});

testRunner.addSuite("AttendanceCleanupWiring — acción de Ajustes/Datos (huérfanos)", {

    "SettingsDataTab tiene el botón purge-orphan-attendance"() {
        testRunner.assert(/data-settings-action="purge-orphan-attendance"/.test(DATA_TAB_SRC));
        testRunner.assert(/empleados borrados|historial/i.test(DATA_TAB_SRC));
    },

    "SettingsUI mapea purge-orphan-attendance a window.purgeOrphanAttendanceHandler"() {
        testRunner.assert(
            /['"]purge-orphan-attendance['"]\s*:\s*\(\)\s*=>\s*window\.purgeOrphanAttendanceHandler\?\.\(\)/.test(UI_SRC)
        );
    },

    "app.js define window.purgeOrphanAttendanceHandler con confirmación y usa purgeOrphanAttendance"() {
        testRunner.assert(/window\.purgeOrphanAttendanceHandler\s*=\s*function/.test(APP_SRC));
        const idx = APP_SRC.indexOf('window.purgeOrphanAttendanceHandler');
        const block = APP_SRC.slice(idx, idx + 1800);
        testRunner.assert(/collectOrphanAttendanceKeys\s*\(/.test(block), 'debe contar los huérfanos antes de confirmar');
        testRunner.assert(/showConfirm/.test(block), 'debe pedir confirmación (destructivo)');
        testRunner.assert(/purgeOrphanAttendance\s*\(\s*\)/.test(block), 'debe ejecutar la limpieza');
    },

    "si no hay huérfanos, avisa sin abrir el diálogo destructivo"() {
        const idx = APP_SRC.indexOf('window.purgeOrphanAttendanceHandler');
        const block = APP_SRC.slice(idx, idx + 1800);
        testRunner.assert(/orphanCount\s*===\s*0/.test(block));
    },

    // 🐛 Judgment Day Fase 2A: si state.employees no cargó (o falló su carga),
    // liveIds queda vacío y collectOrphanAttendanceKeys marca TODA la asistencia
    // como huérfana → el usuario podría confirmar el borrado de todo el
    // historial. La guardia aborta ante lista de empleados vacía / datos no
    // cargados, ANTES de computar los huérfanos.
    "el handler aborta si los empleados no cargaron (guardia anti-borrado-masivo)"() {
        const idx = APP_SRC.indexOf('window.purgeOrphanAttendanceHandler');
        const block = APP_SRC.slice(idx, idx + 1600);
        testRunner.assert(
            /isDataLoaded[\s\S]{0,160}employees[\s\S]{0,400}collectOrphanAttendanceKeys/.test(block),
            'debe chequear isDataLoaded + employees vacío ANTES de computar orphanCount'
        );
        testRunner.assert(/length\s*===\s*0/.test(block),
            'debe abortar explícitamente cuando la lista de empleados está vacía');
    }

});

testRunner.addSuite("AttendanceCleanupRunner — la propagación multi-fecha no colapsa ni amplifica", {

    // 🐛 Judgment Day Fase 2A: _purgeKeys subía cada fecha con
    // saveApplicationData({dateKey}) SIN `immediate:true` → colapso del debounce
    // (sólo la última fecha sobrevivía). El fix con immediate:true POR fecha
    // (Ronda 1) resolvió el colapso pero disparaba N mirrors completos = write
    // amplification (Ronda 2). Ahora se sube TODO en un solo save con dateKeys:
    // un daily por fecha, un solo mirror/entities.
    "_purgeKeys sube TODAS las fechas en UN solo save con dateKeys + immediate"() {
        const idx = RUNNER_SRC.indexOf('function _purgeKeys');
        const block = RUNNER_SRC.slice(idx, idx + 1600);
        testRunner.assert(
            /saveApplicationData\(\s*\{[^}]*dateKeys:\s*touched[^}]*immediate:\s*true[^}]*\}\s*\)/.test(block),
            'debe subir todas las fechas en un solo save con dateKeys + immediate:true'
        );
        testRunner.assert(
            !/touched\.forEach\s*\([^)]*saveApplicationData/.test(block),
            'no debe hacer un saveApplicationData por fecha (eso amplifica los mirrors)'
        );
    }

});

console.log('🧪 AttendanceCleanupWiring contract tests cargados.');
