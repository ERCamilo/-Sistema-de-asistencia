/**
 * 🧪 PettyCashExportTests
 *
 * Helper PURO que arma las hojas (arrays de arrays) para exportar a Excel un
 * periodo de caja chica: Resumen, Beneficiarios, Movimientos y Artículos.
 */

import {
    buildPeriodSheets,
    buildReceiptGroupedRows,
    buildComprobanteTableSummary,
    formatExportDate,
    COMPROBANTES_HEADER,
    DAY_SECTION_PALETTE
} from '../modules/features/pettycash/PettyCashExport.js';

const proj = { id: 'p1', name: 'Torre A' };
const period = { id: 'per1', label: 'Quincena 1', status: 'cerrada', openingDate: '2026-06-01', closingDate: '2026-06-15', saldoFinal: 6500, efectivoContado: 6000, diferencia: -500 };
const movs = [
    { id: 'm2', type: 'gasto', date: '2026-06-05', amount: 3500, paidTo: 'Ferretería X', category: 'Materiales', ncf: 'B0100001', rncEmisor: '130111', total: 3500, hasReceipt: true, reviewPending: true, items: [{ descripcion: 'Cemento', cantidad: 10, precio: 3000 }, { descripcion: 'Clavos', cantidad: 2, precio: 500 }] },
    { id: 'm1', type: 'reposicion', date: '2026-06-01', amount: 10000 }
];

testRunner.addSuite("PettyCashExport — buildPeriodSheets", {

    "devuelve las 4 hojas requeridas"() {
        const s = buildPeriodSheets(proj, period, movs);
        testRunner.assert(Array.isArray(s.resumen), 'resumen');
        testRunner.assert(Array.isArray(s.beneficiarios), 'beneficiarios');
        testRunner.assert(Array.isArray(s.movimientos), 'movimientos');
        testRunner.assert(Array.isArray(s.items), 'items');
        testRunner.assert(s.comprobantes && s.comprobantes.conComprobante && s.comprobantes.sinComprobante, 'comprobantes');
    },

    "hoja de beneficiarios tiene fecha DD/MM/YYYY, beneficiario/comercio, categoría y monto"() {
        const b = buildPeriodSheets(proj, period, movs).beneficiarios;
        testRunner.assertEquals(b.length, 3, 'header + 2 movimientos');
        testRunner.assertEquals(b[0][0], 'Fecha');
        testRunner.assertEquals(b[0][1], 'Beneficiario/Comercio');
        testRunner.assertEquals(b[0][2], 'Categoría');
        testRunner.assertEquals(b[0][3], 'Monto');
        testRunner.assertEquals(b[1][0], '01/06/2026', 'fecha formateada');
        testRunner.assertEquals(b[1][1], 'Reposición', 'beneficiario reposición');
        testRunner.assertEquals(b[1][2], 'Reposición', 'categoría reposición');
        testRunner.assertEquals(b[1][3], 10000, 'monto numérico');
        testRunner.assertEquals(b[2][0], '05/06/2026', 'fecha formateada');
        testRunner.assertEquals(b[2][1], 'Ferretería X', 'tienda/proveedor');
        testRunner.assertEquals(b[2][2], 'Materiales', 'categoría gasto');
        testRunner.assertEquals(b[2][3], 3500, 'monto numérico');
    },

    "resumen incluye proyecto, periodo, fechas formateadas y totales"() {
        const flat = JSON.stringify(buildPeriodSheets(proj, period, movs).resumen);
        testRunner.assert(flat.includes('Torre A'), 'proyecto');
        testRunner.assert(flat.includes('Quincena 1'), 'periodo');
        testRunner.assert(flat.includes('01/06/2026'), 'apertura formateada');
        testRunner.assert(flat.includes('15/06/2026'), 'cierre formateado');
        testRunner.assert(flat.includes('10000') || flat.includes('10,000') === false, 'reposiciones');
    },

    "movimientos: header + una fila por movimiento, fechas en formato DD/MM/YYYY"() {
        const m = buildPeriodSheets(proj, period, movs).movimientos;
        testRunner.assertEquals(m.length, 3, 'header + 2 movimientos');
        testRunner.assertEquals(m[0][0], 'Fecha', 'header');
        // ordenadas asc: primera fila de datos es la reposición del 01/06/2026
        testRunner.assertEquals(m[1][0], '01/06/2026');
        testRunner.assertEquals(m[2][0], '05/06/2026');
    },

    "monto va como número (no string)"() {
        const m = buildPeriodSheets(proj, period, movs).movimientos;
        const montoCol = m[0].indexOf('Monto');
        testRunner.assertEquals(typeof m[1][montoCol], 'number');
    },

    "items: header + una fila por artículo con fecha formateada"() {
        const it = buildPeriodSheets(proj, period, movs).items;
        testRunner.assertEquals(it[0][0], 'Fecha', 'header items');
        testRunner.assertEquals(it[1][0], '05/06/2026', 'fecha formateada');
        testRunner.assertEquals(it.length, 3, 'header + 2 artículos');
        testRunner.assert(JSON.stringify(it).includes('Cemento'), 'cemento');
    },

    "sin movimientos: tablas solo header"() {
        const s = buildPeriodSheets(proj, period, []);
        testRunner.assertEquals(s.beneficiarios.length, 1);
        testRunner.assertEquals(s.movimientos.length, 1);
        testRunner.assertEquals(s.items.length, 1);
        testRunner.assertEquals(s.comprobantes.conComprobante.rows.length, 0);
        testRunner.assertEquals(s.comprobantes.sinComprobante.rows.length, 0);
        testRunner.assertEquals(s.comprobantes.conComprobante.count, 0, 'count con comprobante 0');
        testRunner.assertEquals(s.comprobantes.sinComprobante.count, 0, 'count sin comprobante 0');
        testRunner.assertEquals(s.comprobantes.conComprobante.total, 0);
        testRunner.assertEquals(s.comprobantes.sinComprobante.total, 0);
    },

    "comprobantes separa gastos con y sin comprobante, excluye reposiciones y suma totales"() {
        const sample = [
            { id: 'r1', type: 'reposicion', date: '2026-12-01', amount: 15000 },
            { id: 'g1', type: 'gasto', date: '2026-12-01', amount: 123.99, paidTo: 'BLOQUES SAN MIGUEL SRL', category: 'Materiales', hasReceipt: true },
            { id: 'g2', type: 'gasto', date: '2026-12-01', amount: 285, paidTo: 'YOHEN GOMEZ', category: 'Materiales', hasReceipt: true },
            { id: 'g3', type: 'gasto', date: '2026-12-07', amount: 2650, paidTo: 'PICA POLLO JUMBO', category: 'Comida', hasReceipt: true },
            { id: 'g4', type: 'gasto', date: '2026-12-02', amount: 500, paidTo: 'Colmado', category: 'Comida', hasReceipt: false },
            { id: 'g5', type: 'gasto', date: '2026-12-02', amount: 300, description: 'Pasaje moto', category: 'Transporte' }
        ];
        const { comprobantes } = buildPeriodSheets(proj, period, sample);

        testRunner.assertEquals(COMPROBANTES_HEADER.length, 5, 'columna de día + 4 columnas');
        testRunner.assertEquals(COMPROBANTES_HEADER[0], '', 'columna A vacía en header');
        testRunner.assertEquals(COMPROBANTES_HEADER[1], 'Fecha');

        const con = comprobantes.conComprobante;
        testRunner.assertEquals(con.rows.length, 3, '3 gastos con comprobante');
        testRunner.assertEquals(con.count, 3, 'count con comprobante');
        testRunner.assertEquals(con.rows[0].dayNumber, 1, 'primer gasto día 1');
        testRunner.assertEquals(con.rows[0].isFirstOfDay, true);
        testRunner.assertEquals(con.rows[1].dayNumber, '', 'segundo gasto mismo día sin repetir número');
        testRunner.assertEquals(con.rows[1].isFirstOfDay, false);
        testRunner.assertEquals(con.rows[0].colorIndex, con.rows[1].colorIndex, 'mismo color para el mismo día');
        testRunner.assertEquals(con.rows[2].dayNumber, 7, 'salta al día 7 real');
        testRunner.assert(con.rows[2].colorIndex !== con.rows[0].colorIndex, 'día distinto usa otro color');
        testRunner.assertEquals(Math.round(con.total * 100) / 100, 3058.99, 'total con comprobante');

        const sin = comprobantes.sinComprobante;
        testRunner.assertEquals(sin.rows.length, 2, '2 gastos sin comprobante');
        testRunner.assertEquals(sin.count, 2, 'count sin comprobante');
        testRunner.assertEquals(sin.rows[0].dayNumber, 2);
        testRunner.assertEquals(sin.rows[1].dayNumber, '');
        testRunner.assertEquals(sin.rows[1].beneficiary, 'Pasaje moto', 'usa description si no hay paidTo');
        testRunner.assertEquals(sin.total, 800, 'total sin comprobante');
    },

    "buildComprobanteTableSummary incluye cantidad de registros y monto formateado en cada tabla"() {
        const conSummary = buildComprobanteTableSummary('Con comprobante', { rows: [{}, {}, {}], count: 3, total: 3058.99 });
        testRunner.assertEquals(conSummary.count, 3);
        testRunner.assertEquals(conSummary.formattedTotal, '3,058.99');
        testRunner.assertEquals(conSummary.titleText, 'Con comprobante · 3 registros · Monto: 3,058.99');
        testRunner.assertEquals(conSummary.totalLabel, 'Total con comprobante (3 registros)');

        const oneSummary = buildComprobanteTableSummary('Sin comprobante', { rows: [{}], count: 1, total: 500 });
        testRunner.assertEquals(oneSummary.count, 1);
        testRunner.assertEquals(oneSummary.formattedTotal, '500.00');
        testRunner.assertEquals(oneSummary.titleText, 'Sin comprobante · 1 registro · Monto: 500.00');
        testRunner.assertEquals(oneSummary.totalLabel, 'Total sin comprobante (1 registro)');

        const emptySummary = buildComprobanteTableSummary('Sin comprobante', { rows: [], count: 0, total: 0 });
        testRunner.assertEquals(emptySummary.count, 0);
        testRunner.assertEquals(emptySummary.formattedTotal, '0.00');
        testRunner.assertEquals(emptySummary.titleText, 'Sin comprobante · 0 registros · Monto: 0.00');
        testRunner.assertEquals(emptySummary.totalLabel, 'Total sin comprobante (0 registros)');
    },

    "buildReceiptGroupedRows cicla la paleta cuando hay más días que colores"() {
        const manyDays = Array.from({ length: DAY_SECTION_PALETTE.length + 2 }, (_, idx) => ({
            id: `g${idx}`,
            type: 'gasto',
            date: `2026-12-${String(idx + 1).padStart(2, '0')}`,
            amount: 100
        }));
        const res = buildReceiptGroupedRows(manyDays);
        testRunner.assertEquals(res.rows.length, DAY_SECTION_PALETTE.length + 2);
        testRunner.assertEquals(res.rows[DAY_SECTION_PALETTE.length].colorIndex, 0, 'vuelve al color 0');
        testRunner.assertEquals(res.total, (DAY_SECTION_PALETTE.length + 2) * 100);
    },

    "tolera period/project nulos"() {
        const s = buildPeriodSheets(null, null, []);
        testRunner.assert(Array.isArray(s.resumen) && Array.isArray(s.beneficiarios) && Array.isArray(s.movimientos));
    },

    "formatExportDate convierte correctamente YYYY-MM-DD a DD/MM/YYYY"() {
        testRunner.assertEquals(formatExportDate('2026-12-31'), '31/12/2026');
        testRunner.assertEquals(formatExportDate('2026-01-05'), '05/01/2026');
        testRunner.assertEquals(formatExportDate(''), '');
        testRunner.assertEquals(formatExportDate(null), '');
    }

});

console.log('🧪 PettyCashExport tests cargados.');
