/**
 * 🧪 NameEscapingXssTests (Judgment Day Fase 2A + migración Slice 1D a DuplicatesScreen/CloudReconcileModal)
 *
 * XSS almacenado: los nombres de empleado/puesto/líder son texto libre que se
 * sincroniza entre dispositivos y se renderiza por innerHTML (Modal.confirm,
 * Notification, tarjetas de duplicados y CloudReconcileModal). Un nombre con
 * `<img src=x onerror=...>` no debe interpolarse crudo.
 * Trazabilidad SDD: REQ-R1D-02.
 */

import fs from 'fs';
import path from 'path';

const read = (rel) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
const EMP_LIST = read('../modules/features/employees/EmployeesList.js');
const POS_LIST = read('../modules/features/employees/PositionsList.js');
const LDR_LIST = read('../modules/features/employees/LeadersList.js');
const DUP_SCREEN = read('../modules/ui/DuplicatesScreen.js');
const CLOUD_RECON = read('../modules/ui/CloudReconcileModal.js');

testRunner.addSuite("XSS — nombres escapados en confirmaciones, Duplicados y CloudReconcileModal (Ronda 2)", {

    "EmployeesList: el Modal.confirm de activar/pausar no interpola emp.name crudo"() {
        const raw = EMP_LIST.match(/message:\s*`[^`]*\$\{emp\.name\}[^`]*`/g) || [];
        testRunner.assertEquals(raw.length, 0,
            `los mensajes de Modal.confirm deben escapar emp.name: ${raw.join(' | ')}`);
    },

    "PositionsList: ningún Modal.confirm interpola pos.name crudo"() {
        const raw = POS_LIST.match(/message:\s*`[^`]*\$\{pos\.name\}[^`]*`/g) || [];
        testRunner.assertEquals(raw.length, 0,
            `los mensajes de Modal deben escapar pos.name: ${raw.join(' | ')}`);
    },

    "LeadersList: ni el Modal.confirm ni el toast interpolan ldr.name crudo"() {
        const rawMsg = LDR_LIST.match(/message:\s*`[^`]*\$\{ldr\.name\}[^`]*`/g) || [];
        const rawToast = LDR_LIST.match(/showAlert\(`[^`]*\$\{ldr\.name\}[^`]*`/g) || [];
        testRunner.assertEquals(rawMsg.length + rawToast.length, 0,
            `ldr.name debe escaparse en mensajes/toasts: ${[...rawMsg, ...rawToast].join(' | ')}`);
    },

    "DuplicatesScreen: renderMemberCard y renderGroupRow escapan nombres, iniciales y kickers"() {
        testRunner.assert(/<strong>\$\{escapeHTML\(member\.name \|\| '\(sin nombre\)'\)\}<\/strong>/.test(DUP_SCREEN),
            'member.name debe escaparse en renderMemberCard');
        testRunner.assert(/initials\s*=\s*name\s*=>\s*escapeHTML\(/.test(DUP_SCREEN),
            'initials debe envolver el resultado en escapeHTML');
        testRunner.assert(/\$\{names\.map\(escapeHTML\)\.join\(' \/ '\)\}/.test(DUP_SCREEN),
            'renderGroupRow debe escapar todos los nombres');
        testRunner.assert(/<span class="dup-kicker">\$\{escapeHTML\(kicker\)\}<\/span>/.test(DUP_SCREEN),
            'el kicker debe pasar por escapeHTML');
    },

    "DuplicatesScreen: los atributos con id/número/nombre están escapados"() {
        const attrs = [
            /data-id="\$\{escapeHTML\(group\.id\)\}"/,
            /data-dup-number="\$\{escapeHTML\(member\.id\)\}"/,
            /value="\$\{escapeHTML\(decision\.number\)\}"/,
            /data-member="\$\{escapeHTML\(member\.id\)\}"/,
            /aria-label="Qué hacer con \$\{escapeHTML\(member\.name\)\}"/,
            /data-id="\$\{escapeHTML\(member\.id\)\}"/
        ];
        for (const re of attrs) {
            testRunner.assert(re.test(DUP_SCREEN), `falta escapeHTML en atributo ${re.source}`);
        }
    },

    "CloudReconcileModal: los huérfanos en Modal.confirm usan SafeHtml (html`...`)"() {
        testRunner.assert(/from\s+['"]\.\.\/utils\/SafeHtml\.js['"]/.test(CLOUD_RECON),
            'CloudReconcileModal debe importar SafeHtml');
        testRunner.assert(/html`<li><code>\$\{o\.id\}<\/code>\s*·\s*\$\{o\.name \|\| '\?'\}<\/li>`/.test(CLOUD_RECON),
            'la lista de huérfanos debe componerse con html`` (escape automático de id y name)');
    }

});

console.log('🧪 NameEscapingXss tests cargados.');
