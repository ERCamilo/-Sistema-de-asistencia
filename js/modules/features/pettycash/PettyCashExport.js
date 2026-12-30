/**
 * PettyCashExport.js — arma las hojas (arrays de arrays) para exportar a Excel
 * un periodo de caja chica. Puro: NO toca XLSX ni el DOM (eso va en la UI).
 */

import { resumenPeriodo } from './PettyCashCalc.js';
import { receiptDate } from './PettyCashDates.js';

const BENEFICIARIOS_HEADER = ['Fecha', 'Beneficiario/Comercio', 'Categoría', 'Monto'];
export const COMPROBANTES_HEADER = ['', 'Fecha', 'Beneficiario/Comercio', 'Categoría', 'Monto'];
const MOV_HEADER = ['Fecha', 'Tipo', 'Tienda/Proveedor', 'Categoría', 'Descripción', 'NCF', 'RNC emisor', 'Cliente', 'RNC cliente', 'Subtotal', 'ITBIS', 'Total', 'Monto', 'Comprobante', 'Por revisar'];
const ITEMS_HEADER = ['Fecha', 'Tienda', 'Artículo', 'Cantidad', 'Precio'];

/**
 * Paleta de colores por día para las tablas de "Por comprobante" (inspirada en
 * la vista de referencia con días seccionados por color).
 * Cada entrada incluye el color de relleno y un color de texto legible.
 */
export const DAY_SECTION_PALETTE = [
    { fill: 'FFFCD5B4', font: 'FF0F172A' }, // Durazno suave
    { fill: 'FF808080', font: 'FFFFFFFF' }, // Gris medio
    { fill: 'FFDDD9C4', font: 'FF0F172A' }, // Arena
    { fill: 'FFE6B8B7', font: 'FF0F172A' }, // Rosa suave
    { fill: 'FFC5D9F1', font: 'FF0F172A' }, // Azul cielo
    { fill: 'FFC4BD97', font: 'FF0F172A' }, // Oliva claro
    { fill: 'FFDCE6F1', font: 'FF0F172A' }, // Azul hielo
    { fill: 'FFD9D9D9', font: 'FF0F172A' }, // Gris claro
    { fill: 'FF948A54', font: 'FFFFFFFF' }, // Oliva oscuro
    { fill: 'FFE4DFEC', font: 'FF0F172A' }, // Lavanda suave
    { fill: 'FFD8E4BC', font: 'FF0F172A' }, // Verde salvia
    { fill: 'FFFDE9D9', font: 'FF0F172A' }  // Albaricoque claro
];

const numOrBlank = (v) => (v === null || v === undefined || v === '' ? '' : Number(v));

/**
 * Extrae el número de día (1..31) de una fecha ISO (YYYY-MM-DD).
 * @param {string} isoDate
 * @returns {number|string}
 */
function extractDayNumber(isoDate) {
    const match = String(isoDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
    return match ? Number(match[3]) : '';
}

/**
 * Formatea una fecha ISO (YYYY-MM-DD) a formato día/mes/año (DD/MM/YYYY)
 * @param {string} value 
 * @returns {string}
 */
export function formatExportDate(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
    if (!match) return text;
    return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Agrupa gastos ordenados por fecha y asigna a cada día un índice de color y
 * el número de día únicamente en la primera fila de cada bloque.
 * @param {Array} expenses  gastos (ya filtrados, p.ej. con o sin comprobante)
 * @returns {{ rows: Array<{dayNumber: number|string, dateKey: string, formattedDate: string, beneficiary: string, category: string, amount: number, isFirstOfDay: boolean, colorIndex: number}>, total: number }}
 */
export function buildReceiptGroupedRows(expenses) {
    const sorted = (Array.isArray(expenses) ? expenses.filter(Boolean).slice() : [])
        .sort((a, b) => receiptDate(a).localeCompare(receiptDate(b)));

    const rows = [];
    let lastDateKey = null;
    let colorIndex = -1;
    let total = 0;

    for (const m of sorted) {
        const dateKey = receiptDate(m);
        const isFirstOfDay = dateKey !== lastDateKey;
        if (isFirstOfDay) {
            colorIndex += 1;
            lastDateKey = dateKey;
        }
        const amount = Number(m.amount) || 0;
        total += amount;

        rows.push({
            dayNumber: isFirstOfDay ? extractDayNumber(dateKey) : '',
            dateKey,
            formattedDate: formatExportDate(dateKey),
            beneficiary: m.paidTo || m.description || '',
            category: m.category || '',
            amount,
            isFirstOfDay,
            colorIndex: colorIndex % DAY_SECTION_PALETTE.length
        });
    }

    return { rows, count: rows.length, total };
}

/**
 * Construye el resumen visible (título y etiqueta de total) con la cantidad
 * de registros y el monto total formateado para cada tabla de comprobantes.
 * @param {string} title
 * @param {{ rows?: Array, count?: number, total?: number }} group
 * @returns {{ count: number, total: number, formattedTotal: string, titleText: string, totalLabel: string }}
 */
export function buildComprobanteTableSummary(title, group) {
    const rows = Array.isArray(group?.rows) ? group.rows : [];
    const count = Number.isFinite(group?.count) ? group.count : rows.length;
    const total = Number(group?.total) || 0;
    const formattedTotal = total.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
    const recordWord = count === 1 ? 'registro' : 'registros';
    return {
        count,
        total,
        formattedTotal,
        titleText: `${title} · ${count} ${recordWord} · Monto: ${formattedTotal}`,
        totalLabel: `Total ${title.toLowerCase()} (${count} ${recordWord})`
    };
}

/**
 * @param {object} project
 * @param {object} period
 * @param {Array} periodMovements  movimientos YA filtrados del periodo
 * @returns {{ resumen: any[][], beneficiarios: any[][], movimientos: any[][], items: any[][], comprobantes: { conComprobante: { rows: Array, count: number, total: number }, sinComprobante: { rows: Array, count: number, total: number } } }}
 */
export function buildPeriodSheets(project, period, periodMovements) {
    const movs = (Array.isArray(periodMovements) ? periodMovements.slice() : [])
        .sort((a, b) => receiptDate(a).localeCompare(receiptDate(b)));
    const r = resumenPeriodo(movs);

    const resumen = [
        ['Caja Chica — Resumen del periodo'],
        [],
        ['Proyecto', (project && project.name) || ''],
        ['Periodo', (period && period.label) || ''],
        ['Apertura', formatExportDate(period && period.openingDate)],
        ['Cierre', formatExportDate(period && period.closingDate)],
        ['Estado', (period && period.status) || ''],
        [],
        ['Reposiciones', r.reposiciones],
        ['Gastos', r.gastos],
        ['Saldo', r.saldo]
    ];
    if (r.reembolso > 0) resumen.push(['Por reembolsar', r.reembolso]);
    if (period && period.status === 'cerrada' && period.efectivoContado !== undefined && period.efectivoContado !== null) {
        resumen.push([], ['Efectivo contado', Number(period.efectivoContado)], ['Diferencia', Number(period.diferencia || 0)]);
    }

    const beneficiarios = [BENEFICIARIOS_HEADER.slice()];
    const movimientos = [MOV_HEADER.slice()];
    const items = [ITEMS_HEADER.slice()];
    const gastosConComprobante = [];
    const gastosSinComprobante = [];

    for (const m of movs) {
        if (!m) continue;
        const isGasto = m.type === 'gasto';
        const formattedDate = formatExportDate(receiptDate(m));
        const beneficiary = isGasto ? (m.paidTo || '') : (m.paidTo || m.description || 'Reposición');
        const category = isGasto ? (m.category || '') : 'Reposición';

        if (isGasto) {
            if (m.hasReceipt) gastosConComprobante.push(m);
            else gastosSinComprobante.push(m);
        }

        // Hoja 2: Fecha, Beneficiario/Comercio, Categoría, Monto
        beneficiarios.push([
            formattedDate,
            beneficiary,
            category,
            Number(m.amount) || 0
        ]);

        // Hoja 3: Movimientos detallados
        movimientos.push([
            formattedDate,
            isGasto ? 'Gasto' : 'Reposición',
            m.paidTo || '',
            isGasto ? (m.category || '') : '',
            m.description || '',
            m.ncf || '',
            m.rncEmisor || '',
            m.cliente || '',
            m.rncCliente || '',
            numOrBlank(m.subtotal),
            numOrBlank(m.itbis),
            numOrBlank(m.total),
            Number(m.amount) || 0,
            isGasto ? (m.hasReceipt ? 'Sí' : 'No') : '',
            m.reviewPending ? 'Sí' : 'No'
        ]);

        // Hoja 4: Desglose de ítems/artículos
        if (Array.isArray(m.items)) {
            for (const it of m.items) {
                if (!it) continue;
                items.push([formattedDate, m.paidTo || '', it.descripcion || '', numOrBlank(it.cantidad), numOrBlank(it.precio)]);
            }
        }
    }

    const comprobantes = {
        conComprobante: buildReceiptGroupedRows(gastosConComprobante),
        sinComprobante: buildReceiptGroupedRows(gastosSinComprobante)
    };

    return { resumen, beneficiarios, movimientos, items, comprobantes };
}

export default { buildPeriodSheets, buildReceiptGroupedRows, buildComprobanteTableSummary, formatExportDate, COMPROBANTES_HEADER, DAY_SECTION_PALETTE };
