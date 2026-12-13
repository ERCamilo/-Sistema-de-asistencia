/**
 * 🧪 ManualWizardRenderTests (Tareas #22 + #23 — migrado a DuplicatesScreen.js en Slice 1D)
 * Trazabilidad SDD: REQ-R1D-02.
 */

import fs from 'fs';
import path from 'path';

const SRC = fs.readFileSync(path.resolve(__dirname, '../modules/ui/DuplicatesScreen.js'), 'utf8');

testRunner.addSuite("DuplicatesScreen — render de grupo con 4 roles e input inline (Tareas #22 + #23)", {

    "cada card emite data-dup-action='set-role' con roles keep/merge/other/delete"() {
        testRunner.assert(/data-dup-action=["']set-role["']/.test(SRC),
            "Debe emitir data-dup-action='set-role'");
        testRunner.assert(/DUPLICATE_ROLES\.KEEP/.test(SRC)
            && /DUPLICATE_ROLES\.MERGE/.test(SRC)
            && /DUPLICATE_ROLES\.OTHER/.test(SRC)
            && /DUPLICATE_ROLES\.DELETE/.test(SRC),
            'Debe incluir los cuatro roles en DuplicateGroups/DuplicatesScreen');
    },

    "tiene botón aplicar grupo con data-dup-action='apply-group' y valida con planGroupDecisions"() {
        testRunner.assert(/data-dup-action=["']apply-group["']/.test(SRC),
            'Debe haber botón con data-dup-action="apply-group"');
        testRunner.assert(/planGroupDecisions\s*\(/.test(SRC),
            'Debe validar decisiones con planGroupDecisions');
    },

    "muestra información completa de miembro sin truncar ID ni abrir window.prompt"() {
        testRunner.assert(!/window\.prompt\s*\(/.test(SRC) && !/promptReassignFicha/.test(SRC),
            'No debe abrir window.prompt nativo');
        testRunner.assert(/class="dup-number-input"/.test(SRC) && /data-dup-number=/.test(SRC),
            'Debe renderizar input inline para ficha nueva cuando el rol es OTHER');
        testRunner.assert(!/substring\s*\(\s*0\s*,\s*8\s*\)/.test(SRC),
            'No debe truncar identificadores a 8 caracteres');
    },

    "onClick y onInput despachan set-role, apply-group y dupNumber reactivamente"() {
        testRunner.assert(/action\s*===\s*['"]set-role['"]/.test(SRC)
            && /action\s*===\s*['"]apply-group['"]/.test(SRC)
            && /event\.target\?\.dataset\?\.dupNumber/.test(SRC),
            'onClick y onInput deben manejar set-role, apply-group y dupNumber');
    }

});

console.log('🧪 ManualWizard render tests (migrados a DuplicatesScreen) cargados.');
