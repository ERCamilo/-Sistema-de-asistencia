/**
 * 🧪 ManualGroupExecutionTests (Tarea #24 — migrado a DuplicatesScreen.applyGroup / EmployeeDuplicateService en Slice 1D)
 * Trazabilidad SDD: REQ-R1D-02.
 */

import fs from 'fs';
import path from 'path';

const SCREEN_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/DuplicatesScreen.js'), 'utf8');
const DUP_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/features/employees/EmployeeDuplicateService.js'), 'utf8');

function applyGroupBody() {
    const m = SCREEN_SRC.match(/async\s+applyGroup\s*\([\s\S]*?\n\s{4}\}/);
    return m ? m[0] : '';
}

function applyPlanBody() {
    const m = DUP_SRC.match(/export\s+function\s+applyDuplicateGroupPlan\s*\([\s\S]*?\n\}/);
    return m ? m[0] : '';
}

testRunner.addSuite("DuplicatesScreen + EmployeeDuplicateService — applyGroup ejecución real (Tarea #24)", {

    "valida el grupo con planGroupDecisions y exige snapshot antes de aplicar"() {
        const body = applyGroupBody();
        testRunner.assert(/planGroupDecisions\s*\(/.test(body),
            'Debe validar y planear con planGroupDecisions antes de aplicar');
        testRunner.assert(/ensureSnapshot\s*\(/.test(body),
            'Debe asegurar snapshot previo');
    },

    "delega ejecución en deps.applyPlan y guarda con deps.persist"() {
        const body = applyGroupBody();
        testRunner.assert(/this\.deps\.applyPlan\s*\(/.test(body),
            'Debe invocar applyPlan');
        testRunner.assert(/await\s+this\.deps\.persist\s*\(/.test(body),
            'Debe persistir luego de aplicar el plan');
        testRunner.assert(/this\.view\.resolved\[group\.id\]\s*=\s*true/.test(body),
            'Debe marcar el grupo resuelto en view.resolved');
    },

    "applyDuplicateGroupPlan fusiona, reasigna números nuevos y purga eliminados en state.employees"() {
        const body = applyPlanBody();
        testRunner.assert(/mergeDuplicateEmployees\s*\(/.test(body),
            'Debe fusionar absorbidos con mergeDuplicateEmployees');
        testRunner.assert(/plan\.renumber/.test(body) && /changeEmployeeNumber\s*\(/.test(body),
            'Debe reasignar fichas nuevas para plan.renumber via changeEmployeeNumber');
        testRunner.assert(/deleteDuplicateEmployee\s*\(/.test(body),
            'Debe ejecutar borrados con deleteDuplicateEmployee');
        testRunner.assert(/state\.employees\.push/.test(body),
            'Debe materializar miembros cloud-only en state.employees');
    }

});

console.log('🧪 Manual group execution tests (migrados a DuplicatesScreen) cargados.');
