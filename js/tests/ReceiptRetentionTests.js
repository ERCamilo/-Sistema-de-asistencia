/**
 * 🧪 ReceiptRetentionTests (Auditoría 2026-06-09, hallazgo M4)
 *
 * Política vigente: el original local sólo se poda después de confirmar el
 * movimiento, subirlo y recuperar una URL firmada. La miniatura vive en un
 * campo separado y nunca reemplaza el único original sin verificación remota.
 *
 * Contratos / comportamiento:
 *   - receiptThumbnailScale capa imágenes grandes a maxDim y deja las pequeñas
 *     en escala 1 (función pura, testeable sin canvas).
 *   - uploadPendingReceipts verifica la recuperación antes de podar.
 *   - las capturas nuevas usan saveReceiptOriginal y quedan local-only.
 *   - eliminar un movimiento borra su comprobante (cascade) en los 3 sitios.
 */

import fs from 'fs';
import path from 'path';

const PHOTO = jest.requireActual('../modules/features/pettycash/PettyCashPhoto.js');
const UI_SRC = fs.readFileSync(
    path.resolve(__dirname, '../modules/features/pettycash/PettyCashUI.js'), 'utf8'
);

testRunner.addSuite("Comprobantes — escala de miniatura (M4)", {

    "una imagen grande se reduce a maxDim (escala < 1)"() {
        const scale = PHOTO.receiptThumbnailScale(2000, 1000, 480);
        testRunner.assert(scale > 0 && scale < 1, 'debe reducir una imagen de 2000px');
        // 2000 * scale ≈ 480
        testRunner.assert(Math.round(2000 * scale) <= 480,
            'el lado mayor reducido no debe exceder maxDim');
    },

    "una imagen pequeña no se agranda (escala 1)"() {
        const scale = PHOTO.receiptThumbnailScale(300, 200, 480);
        testRunner.assertEquals(scale, 1, 'una imagen menor a maxDim conserva su tamaño');
    },

    "usa el lado MAYOR para decidir la escala (vertical)"() {
        const scale = PHOTO.receiptThumbnailScale(1000, 3000, 480);
        testRunner.assert(Math.round(3000 * scale) <= 480,
            'debe escalar por el alto cuando es el lado mayor');
    },

    "tolera dimensiones inválidas devolviendo escala 1"() {
        testRunner.assertEquals(PHOTO.receiptThumbnailScale(0, 0, 480), 1, '0x0 → escala 1 (no NaN/Infinity)');
        testRunner.assertEquals(PHOTO.receiptThumbnailScale(undefined, undefined, 480), 1, 'undefined → escala 1');
    }

});

testRunner.addSuite("Comprobantes — conservación del original + cascada al borrar", {

    "downscaleDataUrl está disponible para podar la copia local"() {
        testRunner.assert(typeof PHOTO.downscaleDataUrl === 'function',
            'debe existir downscaleDataUrl(dataUrl, maxDim, quality) para generar la miniatura');
    },

    "uploadPendingReceipts verifica la recuperación antes de liberar el original"() {
        testRunner.assert(/export async function uploadPendingReceipts[\s\S]{0,450}uploadConfirmedReceipts/.test(UI_SRC),
            'el punto de entrada debe delegar en la subida verificada');
        const block = UI_SRC.match(/async function uploadConfirmedReceipts[\s\S]{0,7000}?\n\}/);
        testRunner.assert(!!block, 'uploadPendingReceipts debe existir');
        const uploadAt = block[0].indexOf('uploadReceiptBackup');
        const lookupAt = block[0].indexOf('lookupReceiptBackup', uploadAt);
        const finalizeAt = block[0].indexOf('finalizeReceiptBackup', lookupAt);
        testRunner.assert(uploadAt >= 0 && lookupAt > uploadAt && finalizeAt > lookupAt,
            'el orden debe ser subir, verificar recuperación y recién entonces podar');
        testRunner.assert(/isReceiptBackupVerified/.test(block[0]),
            'la respuesta de recuperación debe validarse antes de podar');
    },

    "las capturas nuevas persisten original y miniatura como recursos separados"() {
        testRunner.assert(/saveReceiptOriginal/.test(UI_SRC),
            'la UI debe usar saveReceiptOriginal para las capturas nuevas');
        testRunner.assert(/receiptStorage\s*=\s*['"]local-only['"]|receiptStorage:\s*['"]local-only['"]/.test(UI_SRC),
            'el movimiento debe declarar que la imagen sólo está local');
        testRunner.assert(/originalBlob/.test(UI_SRC) && /previewDataUrl/.test(UI_SRC),
            'la preparación debe separar original y miniatura');
    },

    "eliminar un movimiento borra su comprobante (cascade, 3 sitios)"() {
        // M3: los tres sitios pasan por discardMovementReceipt, que borra el
        // local y encola el borrado lógico remoto (conducta probada en
        // PettyCashReceiptRemoteDeleteM3.test.js).
        const cascades = UI_SRC.match(/if\s*\(\s*m?o?v?\.?receiptStatus\s*\)\s*(?:await\s+)?discardMovementReceipt\(/g) || [];
        testRunner.assert(cascades.length >= 3,
            'los handlers de borrado deben hacer cascade discardMovementReceipt (esperados 3)');
        const helper = UI_SRC.match(/async function discardMovementReceipt\([\s\S]*?\n}/);
        testRunner.assert(!!helper && /enqueueReceiptRemoteDelete/.test(helper[0])
            && /indexedDBService\.deleteReceipt\(txId\)/.test(helper[0]),
            'discardMovementReceipt debe encolar el borrado remoto y borrar el local');
    },

    "ver comprobante prefiere el original remoto antes que la miniatura local"() {
        const block = UI_SRC.match(/window\.pcViewReceipt\s*=\s*async[\s\S]{0,5200}?\n    \};/);
        testRunner.assert(!!block, 'pcViewReceipt debe existir');
        testRunner.assert(block[0].includes('resolveViewerReceipt(movId, owner)'), 'el visor debe resolver el original con el helper');
        const resolver = UI_SRC.match(/async function resolveViewerReceipt\([\s\S]*?\n}/);
        testRunner.assert(!!resolver, 'debe existir la resolución del comprobante');
        const lookupAt = resolver[0].indexOf('lookupReceiptBackup');
        const previewAt = resolver[0].indexOf('rec?.dataUrl || rec?.previewDataUrl');
        testRunner.assert(lookupAt >= 0 && previewAt > lookupAt,
            'debe intentar la copia remota y usar la miniatura sólo como fallback offline');
    }

});
