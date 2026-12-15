import fs from 'fs';
import path from 'path';

const read = name => fs.readFileSync(path.resolve(__dirname, '../modules/features/pettycash', name), 'utf8');

describe('REQ-R7A-03: estilos de Caja Chica', () => {
    test.each(['PettyCashUI.js', 'PettyCashScreen.js', 'PettyCashProjectFiscal.js', 'PettyCashReceiptEditor.js'])('%s no genera atributos style', name => {
        expect(read(name).match(/\bstyle\s*=\s*"/g) || []).toHaveLength(0);
    });
});
