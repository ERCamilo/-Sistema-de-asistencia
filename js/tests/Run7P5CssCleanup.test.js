import fs from 'fs';
import path from 'path';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('Run 7 P5: limpieza de CSS muerto y pulido táctil/accesibilidad', () => {
    test('css/pettycash-screen.css elimina .pc-legacy-movement* muerto y min-height:38px duplicado', () => {
        const css = read('css/pettycash-screen.css');
        expect(css).not.toContain('.pc-legacy-movement');
        expect(css).not.toMatch(/\.pcn-sort-select\s*\{[^}]*min-height:\s*38px/);
        expect(css).not.toMatch(/\.pcn-sort-direction\s*\{[^}]*min-height:\s*38px/);
        expect(css).toMatch(/\.pcn-sort-select\s*\{[^}]*min-height:\s*44px/);
        expect(css).toMatch(/\.pcn-sort-direction\s*\{[^}]*min-height:\s*44px/);
    });

    test('css/loan-account.css limpia fallback redundante, agrega transición moz y alinea .lp-seg/.lp-add a 44px', () => {
        const css = read('css/loan-account.css');
        expect(css).not.toContain('var(--la-t-bad, #ff8585)');
        expect(css).toMatch(/\.lp-seg button\s*\{[^}]*min-height:\s*44px/);
        expect(css).toMatch(/\.lp-add\s*\{[^}]*min-height:\s*44px/);
        const startIdx = css.indexOf('@media (prefers-reduced-motion: no-preference)');
        expect(startIdx).toBeGreaterThan(-1);
        const openIdx = css.indexOf('{', startIdx);
        let depth = 0;
        let endIdx = -1;
        for (let i = openIdx; i < css.length; i += 1) {
            if (css[i] === '{') depth += 1;
            else if (css[i] === '}' && --depth === 0) { endIdx = i; break; }
        }
        expect(endIdx).toBeGreaterThan(openIdx);
        const mediaBlock = css.slice(openIdx + 1, endIdx);
        expect(mediaBlock).toMatch(/\.la-meter__bar::-moz-progress-bar\s*\{\s*transition:/);
    });

    test('css/voice-mvp.css eleva .voice-cash-photo button a min-height: 44px', () => {
        const css = read('css/voice-mvp.css');
        expect(css).toMatch(/\.voice-cash-photo button\s*\{[^}]*min-height:\s*44px/);
    });
});
