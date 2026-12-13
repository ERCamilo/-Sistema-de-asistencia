/**
 * 🧪 WizardDeleteWiringTests (Feature #2 — migrado a DuplicatesScreen / EmployeeDuplicateService en Slice 1D)
 *
 * Contract tests del cableado de "Eliminar" en la pantalla única de duplicados.
 * Trazabilidad SDD: REQ-R1D-02.
 */

import fs from 'fs';
import path from 'path';

const SCREEN_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/DuplicatesScreen.js'), 'utf8');
const BOOT_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/DuplicatesScreenBoot.js'), 'utf8');
const GROUPS_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/features/employees/DuplicateGroups.js'), 'utf8');
const DUP_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/features/employees/EmployeeDuplicateService.js'), 'utf8');

testRunner.addSuite("WizardDeleteWiring — botón, guard de saldo y tombstone en Duplicados", {

    "DuplicateGroups/EmployeeDuplicateService cablean el guard y el encolado de tombstone"() {
        testRunner.assert(/canDeleteDuplicateEmployee/.test(GROUPS_SRC) && /EmployeeDeletionGuard/.test(GROUPS_SRC),
            'DuplicateGroups debe consultar canDeleteDuplicateEmployee');
        testRunner.assert(/deleteDuplicateEmployee/.test(DUP_SRC) && /enqueueEmployeeTombstone/.test(DUP_SRC),
            'EmployeeDuplicateService debe encolar tombstone en lugar de hard-delete');
        testRunner.assert(/applyDuplicateGroupPlan/.test(BOOT_SRC),
            'DuplicatesScreenBoot debe usar applyDuplicateGroupPlan');
    },

    "DuplicatesScreen incluye el botón de rol 'Eliminar' y muestra avisos de saldo o pérdida de datos"() {
        testRunner.assert(/role:\s*DUPLICATE_ROLES\.DELETE,\s*label:\s*'Eliminar'/.test(SCREEN_SRC),
            'ROLE_BUTTONS debe ofrecer la acción Eliminar');
        testRunner.assert(/member\.hasOpenBalance/.test(SCREEN_SRC)
            && /Tiene préstamos con saldo/.test(SCREEN_SRC),
            'debe advertir explícitamente cuando tiene préstamos con saldo pendiente');
        testRunner.assert(/member\.attendanceCount[\s\S]{0,160}asistencia[\s\S]{0,80}préstamo/.test(SCREEN_SRC),
            'debe advertir sobre asistencia/préstamos que se pierden al eliminar');
    },

    "applyDuplicateGroupPlan ejecuta deleteIds con el mismo timestamp y saca de state vía batchSetState"() {
        testRunner.assert(
            /for\s*\(\s*const\s+id\s+of\s+plan\.deleteIds[\s\S]{0,120}deleteDuplicateEmployee\s*\(\s*id\s*,\s*\{\s*at\s*\}/.test(DUP_SRC),
            'debe eliminar cada duplicado de deleteIds con timestamp compartido'
        );
        testRunner.assert(
            /stateManager\.batchSetState[\s\S]{0,160}state\.employees\s*=\s*state\.employees\.filter/.test(DUP_SRC)
            && /enqueueEmployeeTombstone\s*\(\s*id\s*,\s*at\s*\)/.test(DUP_SRC),
            'deleteDuplicateEmployee debe sacar de state vía batchSetState y encolar tombstone'
        );
    }

});

console.log('🧪 WizardDeleteWiring contract tests cargados.');
