/**
 * 🧪 MaintenanceUICloudTests (Tarea #20 — migrado a DuplicatesScreenBoot / DuplicatesScreen / CloudReconcileModal en Slice 1D)
 * Trazabilidad SDD: REQ-R1D-01, REQ-R1D-02.
 */

import fs from 'fs';
import path from 'path';

const BOOT_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/DuplicatesScreenBoot.js'), 'utf8');
const SCREEN_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/DuplicatesScreen.js'), 'utf8');
const RECON_SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/CloudReconcileModal.js'), 'utf8');

testRunner.addSuite("DuplicatesScreenBoot + CloudReconcileModal — cableado cloud-aware (Tarea #20)", {

    "importa EmployeeRepository, applyDuplicateGroupPlan, persistDuplicateResolution y CloudReconcileModal"() {
        testRunner.assert(/from\s+['"]\.\.\/services\/EmployeeRepository\.js['"]/.test(BOOT_SRC),
            'DuplicatesScreenBoot debe importar EmployeeRepository');
        testRunner.assert(/from\s+['"]\.\.\/features\/employees\/EmployeeDuplicateService\.js['"]/.test(BOOT_SRC),
            'DuplicatesScreenBoot debe importar EmployeeDuplicateService');
        testRunner.assert(/from\s+['"]\.\/CloudReconcileModal\.js['"]/.test(BOOT_SRC),
            'DuplicatesScreenBoot debe importar CloudReconcileModal');
    },

    "openDuplicatesScreen es async y consulta schemaVersion >= 2 + sesión antes de leer nube"() {
        testRunner.assert(/export\s+async\s+function\s+openDuplicatesScreen\s*\(/.test(BOOT_SRC),
            'openDuplicatesScreen debe ser async');
        testRunner.assert(/schemaVersion\s*>=\s*2/.test(BOOT_SRC) && /schemaVersion\s*>=\s*2/.test(RECON_SRC),
            'debe verificar schemaVersion >= 2 en DuplicatesScreenBoot y CloudReconcileModal');
        testRunner.assert(/EmployeeRepository\.loadAll\s*\(/.test(BOOT_SRC) && /EmployeeRepository\.loadAll\s*\(/.test(RECON_SRC),
            'debe invocar EmployeeRepository.loadAll en la pantalla de duplicados y la reconciliación');
    },

    "crea snapshot de seguridad antes de aplicar cambios o reconciliar nube"() {
        testRunner.assert(/pre-duplicados/.test(BOOT_SRC) && /ensureSnapshot/.test(SCREEN_SRC),
            'DuplicatesScreen debe crear snapshot pre-duplicados antes de aplicar');
        testRunner.assert(/pre-cloud-reconcile/.test(RECON_SRC) && /reconcileCloudFromLocal/.test(RECON_SRC),
            'CloudReconcileModal debe crear snapshot pre-cloud-reconcile y delegar en reconcileCloudFromLocal');
    },

    "DuplicatesScreen expone cloud-reconcile delegando en cloudReconcile() y persistiendo con persistDuplicateResolution"() {
        testRunner.assert(/data-dup-action=["']cloud-reconcile["']/.test(SCREEN_SRC)
            && /action\s*===\s*['"]cloud-reconcile['"][\s\S]{0,80}cloudReconcile/.test(SCREEN_SRC),
            'DuplicatesScreen debe despachar cloud-reconcile hacia deps.cloudReconcile');
        testRunner.assert(/applyDuplicateGroupPlan/.test(BOOT_SRC) && /persistDuplicateResolution/.test(BOOT_SRC),
            'DuplicatesScreenBoot debe conectar applyDuplicateGroupPlan y persistDuplicateResolution');
    }

});

console.log('🧪 MaintenanceUI cloud-aware tests (migrados a DuplicatesScreenBoot/CloudReconcileModal) cargados.');
