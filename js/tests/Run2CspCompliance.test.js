import fs from 'node:fs';
import path from 'node:path';
import { parseSync } from '@babel/core';

const root = path.resolve(__dirname, '../..');
const publishedPages = ['index.html', 'privacy.html', 'delete-account.html'];
const eventAttribute = /(?:^|[\s\x60+"'])on[a-z]+\s*=\s*["']/im;
const javascriptLink = /(?:^|[\s\x60+"'])href\s*=\s*["']\s*javascript:/im;

function* productionScripts(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory() && entry.name !== 'tests') yield* productionScripts(file);
        if (entry.isFile() && entry.name.endsWith('.js')) yield file;
    }
}

function isString(node) {
    return ['StringLiteral', 'TemplateLiteral'].includes(node?.type);
}

function findStringExecution(nodes, file) {
    const violations = [];
    while (nodes.length) {
        const node = nodes.pop();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
            nodes.push(...node);
            continue;
        }
        if (!node.type) continue;
        if (['CallExpression', 'OptionalCallExpression', 'NewExpression'].includes(node.type)) {
            const name = node.callee.name ?? node.callee.property?.name ?? node.callee.property?.value;
            if (name === 'eval' || name === 'Function' ||
                (['setTimeout', 'setInterval'].includes(name) && isString(node.arguments[0]))) {
                violations.push(file + ':' + node.loc.start.line + ' (' + name + ')');
            }
        }
        for (const key in node) {
            if (key !== 'loc' && key !== 'comments' && key !== 'tokens') nodes.push(node[key]);
        }
    }
    return violations;
}

test('REQ-R2A-04 / REQ-R2D-03: HTML publicado sin scripts, eventos ni URLs ejecutables inline', () => {
    for (const name of publishedPages) {
        const source = fs.readFileSync(path.join(root, name), 'utf8');
        const page = new DOMParser().parseFromString(source, 'text/html');
        for (const script of page.scripts) {
            expect([name, script.textContent.trim()]).toEqual([name, '']);
        }
        for (const element of page.querySelectorAll('*')) {
            const attributes = element.getAttributeNames().filter(attr => /^on[a-z]/i.test(attr));
            expect([name, ...attributes]).toEqual([name]);
            expect(element.getAttribute('href') ?? '').not.toMatch(/^\s*javascript:/i);
        }
    }
});

test('REQ-R2D-03: JS publicado sin atributos ni ejecución de cadenas', () => {
    const violations = [];
    for (const file of productionScripts(path.join(root, 'js'))) {
        const relative = path.relative(root, file);
        const source = fs.readFileSync(file, 'utf8');
        const ast = parseSync(source, { filename: file, configFile: false, babelrc: false, sourceType: 'unambiguous' });
        if (eventAttribute.test(source)) violations.push(relative + ' (atributo on*)');
        if (javascriptLink.test(source)) violations.push(relative + ' (href javascript:)');
        violations.push(...findStringExecution([ast.program], relative));
    }
    expect(violations).toEqual([]);
});
