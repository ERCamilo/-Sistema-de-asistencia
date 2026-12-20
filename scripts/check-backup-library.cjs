const puppeteer = require('puppeteer-core');
const { buildSync } = require('esbuild');
const assert = require('node:assert/strict');

(async () => {
    const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
        args: ['--no-sandbox'], headless: true });
    try {
        for (const width of [360, 1280]) {
            const page = await browser.newPage();
            await page.setViewport({ width, height: 740 });
            await page.setContent('<!DOCTYPE html><html lang="es"><body></body></html>');
            await page.addStyleTag({ path: 'css/settings.css' });
            const bundle = buildSync({ entryPoints: ['js/modules/ui/BackupLibrary.js'], bundle: true,
                globalName: 'library', write: false, format: 'iife' });
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            const result = await page.evaluate(async () => {
                let copy, restored, owner = true;
                const wait = () => new Promise(r => setTimeout(r, 20));
                const dialog = library.openBackupLibrary({
                    store: {
                        async list() { return { items: copy ? [{ name: 'test', date: new Date(), size: copy.size }] : [] }; },
                        async save(b) { copy = b; },
                        async read() { return copy; }
                    },
                    account: 'demo@example.test', current: () => true, owner: () => owner,
                    observe: () => () => {},
                    prepare: () => ({ filename: 'demo.json', blob: new Blob(['{"demo":"ñ"}']) }),
                    restore: file => { restored = file; }
                });
                const click = async text => {
                    [...dialog.querySelectorAll('button')].find(b => b.textContent === text).click();
                    await wait();
                };
                await wait();
                await click('Preparar nueva copia');
                if (copy) throw Error('Unexpected upload');
                owner = false;
                await click('Guardar en Supabase');
                if (copy) throw Error('Owner guard');
                owner = true;
                await click('Guardar en Supabase');
                const fits = dialog.scrollWidth <= dialog.clientWidth && dialog.offsetWidth <= innerWidth;
                await click('Restaurar…');
                return [fits, await restored.text(), dialog.open];
            });
            assert.deepEqual(result, [true, '{"demo":"ñ"}', false]);
            console.log('OK', width);
            await page.close();
        }
    } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
