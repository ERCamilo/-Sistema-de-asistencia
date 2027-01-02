import fs from 'fs';
import path from 'path';
import { parse } from '@babel/parser';

// REQ-R7D-02: preserve the NASA P10 limit in changed Settings render helpers.
test('SettingsTestsTab and its extracted render helpers stay within 60 lines', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../modules/ui/settings/SettingsTestsTab.js'), 'utf8');
    const ast = parse(source, { sourceType: 'module' });
    const functions = ast.program.body.map(node => node.type === 'ExportNamedDeclaration' ? node.declaration : node)
        .filter(node => node?.type === 'FunctionDeclaration');
    const byName = new Map(functions.map(fn => [fn.id.name, fn.loc.end.line - fn.loc.start.line + 1]));
    expect(byName.get('SettingsTestsTab')).toBeLessThanOrEqual(60);
    for (const name of ['diagnosticsToolsHTML', 'splitxToolsHTML', 'previewToolsHTML', 'testsHubHTML', 'diagnosticsPanelHTML']) {
        expect(byName.get(name)).toBeLessThanOrEqual(60);
    }
});
