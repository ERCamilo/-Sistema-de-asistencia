/**
 * PettyCashProjectFiscal.js — Datos fiscales de cada proyecto de caja chica.
 *
 *   companyRnc       RNC de la empresa que factura en este proyecto. Con él,
 *                    las facturas de crédito fiscal (B01/E31) deben estar a
 *                    su nombre (PettyCashReceiptChecks: 'client-rnc').
 *   consumerNoteMin  Desde qué total se anuncian las facturas de consumo
 *                    (B02/E32, no dan crédito fiscal). 0 = en todas.
 *
 * Se editan desde Caja chica (botón "Datos fiscales" del proyecto) y viajan
 * con el proyecto como cualquier otro dato suyo.
 *
 * Probado en js/tests/PettyCashProjectFiscal.test.js.
 */
import { isValidRnc } from './PettyCashReceiptChecks.js';

const digits = (value) => String(value ?? '').replace(/\D/g, '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Lo que usan las revisiones de la factura. */
export function projectFiscal(project) {
    const min = Number(project?.consumerNoteMin);
    return {
        companyRnc: digits(project?.companyRnc),
        consumerNoteMin: Number.isFinite(min) && min > 0 ? min : 0
    };
}

export function projectFiscalFormHTML(project = {}) {
    const { companyRnc, consumerNoteMin } = projectFiscal(project);
    const above = consumerNoteMin > 0;

    const option = (value, checked, label) => `<label class="pcn-fiscal-option">
                <input type="radio" name="consumerNote" value="${value}" ${checked ? 'checked' : ''}> ${label}</label>`;
    return `
        <div class="pcn-fiscal">
            <div>
                <label for="pc-fiscal-rnc" class="pcn-fiscal-label">RNC de la empresa</label>
                <input id="pc-fiscal-rnc" data-fiscal-rnc inputmode="numeric" autocomplete="off" placeholder="RNC o cédula" value="${esc(companyRnc)}" class="pcn-fiscal-input">
                <small class="pcn-fiscal-help">Las facturas de crédito fiscal (B01 o E31) de este proyecto deben estar a nombre de este RNC. Déjalo vacío para no revisarlo.</small>
            </div>
            <fieldset class="pcn-fiscal-fieldset">
                <legend class="pcn-fiscal-label">Anunciar facturas de consumo (B02 o E32)</legend>
                <small class="pcn-fiscal-help">No dan crédito fiscal. La nota recuerda pedir factura con el RNC de la empresa.</small>
                ${option('all', !above, 'En todas')}
                ${option('above', above, 'Solo en facturas mayores a')}
                <input data-fiscal-min aria-label="Monto mínimo para anunciar" inputmode="decimal" placeholder="RD$ 0.00" value="${above ? esc(consumerNoteMin) : ''}" class="pcn-fiscal-input">
            </fieldset>
            <p data-fiscal-error role="alert" class="pcn-fiscal-error" hidden></p>
        </div>`;
}

/** Valida el formulario y devuelve el cambio para el proyecto. */
export function readProjectFiscalForm(root) {
    const rnc = digits(root.querySelector('[data-fiscal-rnc]')?.value);
    if (rnc && !isValidRnc(rnc)) return { ok: false, field: 'rnc', error: 'El RNC no es válido: revisa los dígitos.' };
    const above = root.querySelector('input[name="consumerNote"]:checked')?.value === 'above';
    let consumerNoteMin = 0;
    if (above) {
        consumerNoteMin = Number(String(root.querySelector('[data-fiscal-min]')?.value ?? '').replace(/[^\d.]/g, ''));
        if (!Number.isFinite(consumerNoteMin) || consumerNoteMin <= 0) return { ok: false, field: 'min', error: 'Escribe un monto mayor que cero.' };
    }
    return { ok: true, patch: { companyRnc: rnc, consumerNoteMin } };
}
