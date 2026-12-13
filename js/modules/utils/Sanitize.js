/**
 * 🛡️ Sanitize.js - Helpers de sanitización de HTML
 *
 * Evita inyección de HTML/XSS cuando interpolas datos de usuario
 * (nombres, notas, descripciones) dentro de template literals.
 *
 * Uso:
 *   import { escapeHTML, escapeAttr } from '../utils/Sanitize.js';
 *
 *   // Contenido de texto:
 *   return `<div>${escapeHTML(emp.name)}</div>`;
 *
 *   // Dentro de atributos HTML:
 *   return `<input value="${escapeAttr(emp.notes)}">`;
 *
 *   // Atajo: convierte cualquier valor a string seguro (texto)
 *   safeText(undefined) → ''
 *   safeText(null) → ''
 *   safeText('<script>') → '&lt;script&gt;'
 */

import {
    escapeHTML,
    html,
    unsafeHtml,
    safeUrl,
    isSafeHtml,
    safeJoin,
    toSafeHtmlString
} from './SafeHtml.js';

export {
    escapeHTML,
    html,
    unsafeHtml,
    safeUrl,
    isSafeHtml,
    safeJoin,
    toSafeHtmlString
};

/**
 * Alias específico para atributos (mismo comportamiento, intención semántica).
 * Útil para hacer explícito el destino en el código.
 */
export const escapeAttr = escapeHTML;

/**
 * Atajo: como escapeHTML pero más conveniente para textos opcionales.
 * Devuelve '' para null/undefined sin lanzar errores.
 */
export function safeText(input) {
    return escapeHTML(input);
}

// Exponer en window para uso desde código legacy (templates inline)
if (typeof window !== 'undefined') {
    window.escapeHTML = escapeHTML;
    window.escapeAttr = escapeAttr;
    window.safeText = safeText;
}
