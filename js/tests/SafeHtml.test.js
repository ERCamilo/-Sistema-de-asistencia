/**
 * Suite TDD + Property-Based Testing para SafeHtml y fronteras DOM.
 * Trazabilidad SDD: REQ-R1A-01 .. REQ-R1A-08.
 */

import {
    html,
    unsafeHtml,
    safeUrl,
    isSafeHtml,
    safeJoin,
    toSafeHtmlString
} from '../modules/utils/SafeHtml.js';
import { escapeHTML, escapeAttr, safeText } from '../modules/utils/Sanitize.js';
import { DOMDiff } from '../modules/utils/DOMDiff.js';
import { renderManager, saveScrollPosition, restoreScrollPosition, render, setRootComponent } from '../modules/core/RenderManager.js';
import { Modal } from '../modules/components/Modal.js';
import {
    forAll,
    arbXssString,
    arbArray,
    arbForgedObject,
    arbString
} from './helpers/PropertyTest.js';

function assertDomTreeClean(root) {
    const badTags = root.querySelectorAll('script, img, svg, iframe, object, embed');
    expect(badTags.length).toBe(0);
    for (const el of root.querySelectorAll('*')) {
        for (const attr of [...el.attributes]) {
            expect(attr.name).not.toMatch(/^on/i);
            if (['href', 'src', 'action', 'formaction'].includes(attr.name)) {
                const cleaned = attr.value.replace(/[\u0000-\u001F\u007F]/g, '').trim();
                expect(cleaned).not.toMatch(/^(?:javascript|vbscript|data):/i);
                expect(cleaned).not.toMatch(/^(?:\/\/|\\|\/\\)/);
            }
        }
    }
}

describe('Slice 1A — SafeHtml Poka-Yoke Core (REQ-R1A-01 .. REQ-R1A-08)', () => {
    test('REQ-R1A-01: escapa texto y atributos entrecomillados en html`...`', () => {
        const text = '<img src=x onerror=alert(1)>';
        const attr = 'a" onmouseover="alert(1)';
        const frag = html`<div title="${attr}" data-label='${attr}'>${text}</div>`;

        expect(isSafeHtml(frag)).toBe(true);
        const host = document.createElement('div');
        DOMDiff.apply(host, frag);

        assertDomTreeClean(host);
        const node = host.firstElementChild;
        expect(node.textContent).toBe(text);
        expect(node.getAttribute('title')).toBe(attr);
        expect(node.getAttribute('data-label')).toBe(attr);
    });

    test('REQ-R1A-02: marca WeakMap infalsificable, prototipo nulo, sin constructor y guardia anti-TOCTOU/sparse', () => {
        const sample = html`<p>hola</p>`;
        expect(Object.isFrozen(sample)).toBe(true);
        expect(sample.constructor).toBeUndefined();
        expect(Object.getOwnPropertySymbols(sample)).toEqual([]);
        expect('valueOf' in sample).toBe(false);

        const symFake = { [Symbol.for('SafeHtml')]: true, toString: () => '<script>1</script>' };
        const jsonFake = JSON.parse('{"__html":"<script>alert(1)</script>","toString":"broken"}');
        const protoFake = Object.assign(Object.create(null), { toString: '<img onerror=1>' });
        expect(isSafeHtml(symFake)).toBe(false);
        expect(isSafeHtml(jsonFake)).toBe(false);
        expect(isSafeHtml(protoFake)).toBe(false);

        const mutableFake = ['<svg onload=1>'];
        mutableFake.raw = ['<svg onload=1>'];
        const polluted = ['<b>', '</b>'];
        // TOCTOU: arreglo congelado con getter cambiante en indice 0
        let reads = 0;
        const toctouArr = Object.defineProperty(['<b>', '</b>'], 0, {
            get() {
                reads++;
                return reads === 1 ? '<div>' : '<script>alert(1)</script>';
            }
        });
        Object.defineProperty(toctouArr, 'raw', { value: Object.freeze(['<div>', '</b>']) });
        Object.freeze(toctouArr);

        // Sparse array con Object.prototype[0] contaminado
        const sparseTpl = new Array(1);
        Object.defineProperty(sparseTpl, 'raw', { value: Object.freeze(['<div>']) });
        Object.freeze(sparseTpl);

        Object.defineProperty(Object.prototype, 'raw', { value: ['<b>', '</b>'], configurable: true });
        try {
            expect(() => html('<script>1</script>')).toThrow(TypeError);
            expect(() => html(mutableFake)).toThrow(TypeError);
            expect(() => html(polluted, 'x')).toThrow(TypeError);
            expect(() => html(Object.freeze(['<a>', '</a>']), 'x')).toThrow(TypeError);
            const rawTpl = Object.freeze(Object.defineProperty(['<a>', '</a>', ''], 'raw', { value: Object.freeze(['<a>', '</a>', '']) }));
            expect(() => html(rawTpl, 'solo-uno')).toThrow(TypeError);
        } finally {
            delete Object.prototype.raw;
        }

        let sparseThrew = false;
        Object.defineProperty(Object.prototype, 0, { value: '<script>', configurable: true });
        try {
            html(sparseTpl);
        } catch (err) {
            sparseThrew = err instanceof TypeError;
        } finally {
            delete Object.prototype[0];
        }
        expect(sparseThrew).toBe(true);

        expect(() => html(toctouArr, 'ok')).toThrow(TypeError);

        const escapedJson = toSafeHtmlString(html`<span>${jsonFake}</span>`);
        const escapedNullProto = toSafeHtmlString(html`<span>${protoFake}</span>`);
        expect(escapedJson).toContain('&lt;script&gt;');
        expect(escapedNullProto).not.toContain('<img');
    });

    test('REQ-R1A-03: composición sin doble escape, tabla de valores y resistencia ante Symbol.toStringTag/Proxy revocado', () => {
        const circular = {};
        circular.self = circular;
        const throwingObj = { toString() { throw new Error('bad toString'); } };
        const evilTag = Object.create(null);
        evilTag.self = evilTag;
        Object.defineProperty(evilTag, Symbol.toStringTag, {
            get() { throw new TypeError('tag boom'); }
        });
        const { proxy: revokedProxy, revoke } = Proxy.revocable({}, {});
        revoke();

        const items = [
            html`<b>${'A & B'}</b>`,
            '<script>x</script>',
            null,
            undefined,
            false,
            0,
            -0,
            NaN,
            Infinity,
            -Infinity,
            12n,
            true,
            Symbol('tag'),
            throwingObj,
            circular,
            evilTag,
            revokedProxy
        ];
        const rendered = toSafeHtmlString(html`<ul>${items}</ul>`);

        expect(rendered).toContain('<b>A &amp; B</b>');
        expect(rendered).not.toContain('&amp;amp;');
        expect(rendered).toContain('&lt;script&gt;x&lt;/script&gt;');
        expect(rendered).not.toContain('null');
        expect(rendered).not.toContain('undefined');
        expect(rendered).not.toContain('false');
        expect(rendered).toContain('00NaNInfinity-Infinity12true');
        expect(rendered).toContain('Symbol(tag)');
        expect(rendered).toContain('{}');
        expect(rendered).toContain('[object Object]');

        expect(toSafeHtmlString(html`<p>${revokedProxy}</p>`)).toBe('<p>[object Object]</p>');
        expect(escapeHTML(evilTag)).toBe('[object Object]');
        expect(escapeHTML(revokedProxy)).toBe('[object Object]');
        expect(escapeHTML(Object.create(null))).toBe('{}');
        expect(escapeHTML(throwingObj)).toBe('{}');
        expect(escapeHTML(Symbol('x'))).toBe('Symbol(x)');
        expect(escapeHTML(false)).toBe('false');
        expect(escapeHTML(null)).toBe('');
        expect(escapeHTML(0)).toBe('0');
        expect(escapeAttr('"a\'')).toBe('&quot;a&#39;');
        expect(safeText('<a>')).toBe('&lt;a&gt;');
    });

    test('REQ-R1A-04: unsafeHtml exige string y reason no vacío', () => {
        expect(() => unsafeHtml('<b>ok</b>')).toThrow(TypeError);
        expect(() => unsafeHtml('<b>ok</b>', '   ')).toThrow(TypeError);
        expect(() => unsafeHtml(123, 'número')).toThrow(TypeError);

        const trusted = unsafeHtml('<b>ok</b>', 'ícono SVG estático');
        expect(isSafeHtml(trusted)).toBe(true);
        expect(Object.isFrozen(trusted)).toBe(true);
        expect(toSafeHtmlString(html`<div>${trusted}</div>`)).toBe('<div><b>ok</b></div>');
    });

    test('REQ-R1A-05: cotas NASA P10 (MAX_DEPTH=16, MAX_ITEMS=10000) y safeJoin seguro', () => {
        const joined = safeJoin([html`<b>A</b>`, false, null, undefined, html`<b>B</b>`, '<x>'], ', ');
        expect(isSafeHtml(joined)).toBe(true);
        expect(toSafeHtmlString(joined)).toBe('<b>A</b>, <b>B</b>, &lt;x&gt;');

        expect(toSafeHtmlString(safeJoin(new Set([0, html`<i>1</i>`]), html`<span>|</span>`))).toBe('0<span>|</span><i>1</i>');
        expect(toSafeHtmlString(safeJoin(['1', '2'], '<img onerror=1>'))).toBe('1&lt;img onerror=1&gt;2');
        expect(toSafeHtmlString(safeJoin(null, ', '))).toBe('');
        expect(toSafeHtmlString(safeJoin(false, ', '))).toBe('');
        expect(() => safeJoin(42, ', ')).toThrow(TypeError);

        // Profundidad exacta permitida (MAX_DEPTH = 16 -> 17 niveles de arreglo) vs 17 (18 niveles)
        let okDeep = ['leaf'];
        for (let i = 0; i < 16; i++) okDeep = [okDeep];
        expect(toSafeHtmlString(html`<div>${okDeep}</div>`)).toBe('<div>leaf</div>');

        const tooDeep = [okDeep];
        expect(() => html`<div>${tooDeep}</div>`).toThrow(RangeError);
        expect(() => safeJoin(tooDeep, ',')).toThrow(RangeError);

        const cyclic = [];
        cyclic.push(cyclic);
        expect(() => html`<div>${cyclic}</div>`).toThrow(RangeError);

        const sparse = new Array(100000);
        expect(() => html`<div>${sparse}</div>`).toThrow(RangeError);
        expect(() => safeJoin(sparse, ',')).toThrow(RangeError);

        expect(escapeHTML('a\u0000b')).toBe('a\uFFFDb');

        const wideNested = Array.from({ length: 10001 }, () => []);
        expect(() => safeJoin(wideNested, ',')).toThrow(RangeError);

        function* infiniteGen() {
            while (true) yield 'x';
        }
        expect(() => safeJoin(infiniteGen(), ',')).toThrow(RangeError);
    });

    test('REQ-R1A-06: fronteras DOMDiff, RenderManager, Modal, cross-realm y rechazo de FakeNode/ownerDocument', () => {
        const box = document.createElement('div');
        box.id = 'safe-zone';
        document.body.appendChild(box);

        DOMDiff.apply(box, html`<p class="${'c"x'}">${'<script>1</script>'}</p>`);
        assertDomTreeClean(box);
        expect(box.querySelector('p').textContent).toBe('<script>1</script>');

        DOMDiff.patchSelf(box, html`<div id="safe-zone" data-ok="${'si'}"><span>${'<b>ok</b>'}</span></div>`);
        expect(box.querySelector('span').textContent).toBe('<b>ok</b>');
        expect(box.getAttribute('data-ok')).toBe('si');

        // CF-01: falsificacion de ownerDocument.defaultView.Node (clase propia y Object) y Document node
        class FakeNode {
            get ownerDocument() { return { defaultView: { Node: FakeNode } }; }
            hasAttribute() { return true; }
        }
        const f1 = new FakeNode();
        f1.nodeType = 1;
        f1.nodeName = 'DIV';
        f1.attributes = [{ name: 'onerror', value: 'alert(1)' }];
        f1.childNodes = [];

        const f2 = {
            ownerDocument: { defaultView: { Node: Object } },
            nodeType: 1,
            nodeName: 'DIV',
            attributes: [{ name: 'onmouseover', value: 'alert(1)' }],
            childNodes: []
        };
        const fakePlain = { nodeType: 1, nodeName: 'DIV', attributes: [{ name: 'onclick', value: 'alert(1)' }], childNodes: [] };
        Object.defineProperty(Object.prototype, 'ownerDocument', {
            value: { defaultView: { Node: Object } },
            configurable: true
        });
        try {
            DOMDiff.apply(box, f1);
            DOMDiff.apply(box, f2);
            DOMDiff.apply(box, fakePlain);
            DOMDiff.patchSelf(box, f1);
            DOMDiff.apply(box, document);
            expect(box.hasAttribute('onerror')).toBe(false);
            expect(box.hasAttribute('onmouseover')).toBe(false);
            expect(box.hasAttribute('onclick')).toBe(false);

            const badModal = new Modal({ title: 'Fake', content: f1 });
            expect(() => badModal.render()).not.toThrow();
            expect(badModal.render().querySelector('.modal-body').children.length).toBe(0);
            expect(() => badModal.updateContent(f2)).not.toThrow();
        } finally {
            delete Object.prototype.ownerDocument;
        }

        // patchSelf en nodo desconectado con distinta etiqueta no debe lanzar
        const detached = document.createElement('span');
        expect(() => DOMDiff.patchSelf(detached, html`<p>hola</p>`)).not.toThrow();

        // Cross-realm real Node desde iframe
        const iframe = document.createElement('iframe');
        document.body.appendChild(iframe);
        const crossNode = iframe.contentDocument.createElement('b');
        crossNode.textContent = 'cross-realm';
        const crossModal = new Modal({ title: 'Cross', content: crossNode });
        expect(crossModal.render().querySelector('.modal-body b')?.textContent).toBe('cross-realm');
        document.body.removeChild(iframe);

        // RenderManager: patchSelf y apply + render() con SafeHtml + restoreScrollPosition con saltos de linea
        renderManager.registerZone('safe-zone', () => html`<div id="safe-zone"><em>${'<img onerror=1>'}</em></div>`);
        expect(renderManager.renderZone('safe-zone')).toBe(true);
        expect(box.querySelectorAll('#safe-zone').length).toBe(0);
        expect(box.querySelector('em').textContent).toBe('<img onerror=1>');

        renderManager.registerZone('safe-zone', () => html`<span class="child">${'ok-apply'}</span>`);
        expect(renderManager.renderZone('safe-zone')).toBe(true);
        expect(box.querySelector('.child')?.textContent).toBe('ok-apply');
        renderManager.zones.delete('safe-zone');

        const appRoot = document.createElement('div');
        appRoot.id = 'root';
        document.body.appendChild(appRoot);
        setRootComponent(() => html`<section data-preserve-scroll="${'id\ncon\nsalto'}">ok</section>`);
        expect(() => render()).not.toThrow();
        saveScrollPosition();
        expect(() => restoreScrollPosition()).not.toThrow();
        setRootComponent(null);
        document.body.removeChild(appRoot);

        const modal = new Modal({
            title: 'Prueba',
            content: html`<div class="m-body">${'<svg onload=1>'}</div>`
        });
        const el = modal.render();
        expect(el.querySelector('.m-body').textContent).toBe('<svg onload=1>');
        assertDomTreeClean(el);

        modal.updateContent(html`<p class="m-upd">${'& < > "'}</p>`);
        expect(el.querySelector('.m-upd').textContent).toBe('& < > "');

        expect(window.escapeHTML('<b>')).toBe('&lt;b&gt;');
        expect(window.escapeAttr('"')).toBe('&quot;');
        expect(window.safeText("'")).toBe('&#39;');
        expect(() => toSafeHtmlString({ any: 1 })).toThrow(TypeError);
        expect(() => toSafeHtmlString(null)).toThrow(TypeError);

        document.body.removeChild(box);
    });

    test('REQ-R1A-08: safeUrl permite esquemas seguros y bloquea bypasses/comillas', () => {
        expect(safeUrl('https://example.com/a?b=1&c=2')).toBe('https://example.com/a?b=1&c=2');
        expect(safeUrl('http://localhost:8080/test')).toBe('http://localhost:8080/test');
        expect(safeUrl('HTTPS://EXAMPLE.COM/path')).toBe('HTTPS://EXAMPLE.COM/path');
        expect(safeUrl('/ruta/local#ancla')).toBe('/ruta/local#ancla');
        expect(safeUrl('./index.html')).toBe('./index.html');
        expect(safeUrl('../sub/page.html')).toBe('../sub/page.html');
        expect(safeUrl('#seccion')).toBe('#seccion');
        expect(safeUrl('mailto:soporte@example.com')).toBe('mailto:soporte@example.com');
        expect(safeUrl('tel:+18095551234')).toBe('tel:+18095551234');

        expect(safeUrl(' \u0001jAvAsCrIpT:alert(1)')).toBe('');
        expect(safeUrl('javascript&#58;alert(1)')).toBe('');
        expect(safeUrl('javascript&colon;alert(1)')).toBe('');
        expect(safeUrl('vbscript:msgbox(1)')).toBe('');
        expect(safeUrl('data:text/html,<script>alert(1)</script>')).toBe('');
        expect(safeUrl('//evil.example/x')).toBe('');
        expect(safeUrl('\\evil.example/x')).toBe('');
        expect(safeUrl('/\\evil.example/x')).toBe('');
        expect(safeUrl('https://example.com/" onclick="alert(1)')).toBe('');
        expect(safeUrl('https://example.com/<script>')).toBe('');
        expect(safeUrl(null)).toBe('');
    });

    test('REQ-R1A-07: Property-Based Testing (>=3,000 casos deterministas en jsdom)', () => {
        const host = document.createElement('div');
        let totalCases = 0;

        totalCases += forAll(arbXssString, (raw) => {
            DOMDiff.apply(host, html`<div title="${raw}" data-x='${raw}'>${raw}</div>`);
            assertDomTreeClean(host);
            const node = host.firstElementChild;
            const expected = raw.replace(/\u0000/g, '\uFFFD');
            return node.textContent === expected
                && node.getAttribute('title') === expected
                && node.getAttribute('data-x') === expected;
        }, { runs: 1000, seed: 101 });

        totalCases += forAll(arbArray(arbXssString, 8), (list) => {
            const inner = list.map((s) => html`<span>${s}</span>`);
            const joined = safeJoin(inner, '|');
            DOMDiff.apply(host, html`<div>${joined}</div>`);
            assertDomTreeClean(host);
            const spans = [...host.querySelectorAll('span')];
            return spans.length === list.length
                && spans.every((el, idx) => el.textContent === list[idx].replace(/\u0000/g, '\uFFFD'));
        }, { runs: 500, seed: 202 });

        totalCases += forAll(arbForgedObject, (forged) => {
            expect(isSafeHtml(forged)).toBe(false);
            DOMDiff.apply(host, html`<p>${forged}</p>`);
            assertDomTreeClean(host);
            return host.firstElementChild?.tagName === 'P';
        }, { runs: 500, seed: 303 });

        totalCases += forAll((rng) => (rng() < 0.5 ? arbXssString(rng) : arbString(rng, 24)), (u) => {
            const clean = safeUrl(u);
            DOMDiff.apply(host, html`<a href="${clean}">go</a>`);
            assertDomTreeClean(host);
            return true;
        }, { runs: 500, seed: 404 });

        totalCases += forAll(arbXssString, (raw) => {
            const modal = new Modal({ title: 'PBT', content: html`<span class="pbt">${raw}</span>` });
            const el = modal.render();
            assertDomTreeClean(el);
            const expected = raw.replace(/\u0000/g, '\uFFFD');
            if (el.querySelector('.pbt')?.textContent !== expected) return false;
            const patchBox = document.createElement('div');
            patchBox.id = 'pbt-patch';
            DOMDiff.patchSelf(patchBox, html`<div id="pbt-patch" data-p="${raw}">${raw}</div>`);
            assertDomTreeClean(patchBox);
            return patchBox.textContent === expected && patchBox.getAttribute('data-p') === expected;
        }, { runs: 500, seed: 505 });

        expect(totalCases).toBeGreaterThanOrEqual(3000);
    });
});
