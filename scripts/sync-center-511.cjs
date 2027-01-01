// node scripts/sync-center-511.cjs — solo el modal, sin Firebase ni datos reales.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const {buildSync} = require('esbuild');
const src = fs.readFileSync('js/app.js', 'utf8');
const modal = src.slice(src.indexOf('let reviewingLegacy = false;'),src.indexOf('function AttendanceTab()'));
const {outputFiles} = buildSync({stdin:{resolveDir:process.cwd(),contents:`
    import {retryFeedback} from './js/modules/services/SaveOutcomeNotifier.js';
    import {refreshQueueView} from './js/modules/services/SyncQueueView.js';
    import {confirmDataOperation} from './js/modules/ui/DataOpsModals.js';
    import {isPrimaryEraseHeld,readCloudOperationRecovery,beginCloudOperationRecovery,advanceCloudOperationRecovery} from './js/modules/services/CloudOperationRecovery.js';
    import {isCloudDownloadFenced} from './js/modules/services/CrossTabDatasetGuard.js';
    const legacySession=confirm=>({confirm});
    const reviewLegacy=async()=>({days:['2026-12-14']});
    const recoverDay=async(api,day)=>{
        const yes=await api.confirm({day,count:2,voiceCount:window.innerWidth===390?1:0,projectId:'p1',account:'test@example.invalid'});
        if (!yes) return 'cancelled';
        return 'matched';
    };
    const showNotification=msg=>{window.feedback=msg};
    const SyncStatus={refresh:()=>{},getLastSyncedAt:()=>Date.now(),isSyncing:()=>false};
    const SYNC_PAUSE_ENABLED=true, isSyncPaused=()=>false,isDownloadPaused=()=>false;
    const escapeHTML=x=>x,canDrainOwner=()=>true;
    const MainSyncStore={summary:async()=>{if(window.badRead) throw Error('IDB');return window.totals;},captureSession:()=>()=>true};
    const PettyCashStore={retryAll:async()=>{}};
    const uploadPendingReceipts=async()=>{},drainPendingReceiptDeletes=async()=>{};
    const retryFailedCloudSync=async()=>{window.totals={pending:0,failed:0,unassigned:0};return {...window.totals,verified:true,confirmed:3}};
    window.currentUser={uid:'A',displayName:'Prueba'};
    const auth={currentUser:window.currentUser};
    window.totals={pending:2,failed:1,unassigned:3};
    ${src.slice(src.indexOf('let badgeQueue;'),src.indexOf('window.renderSyncStatusBadgeForHeader ='))}
    ${modal}
    document.body.innerHTML=SyncCenterModal();
    window.readQueue=readBadgeQueue;
    window.testPrimaryEraseRecovery=()=>{
        const receipt=beginCloudOperationRecovery('A',{kind:'erase',snapshotId:'synthetic-snapshot'});
        advanceCloudOperationRecovery('A',receipt,'delete');
        document.body.innerHTML=SyncCenterModal();
    };
`},bundle:true,write:false});
(async()=>{
    const browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||'/snap/bin/chromium'});
    try {
        for (const width of [320,390,1440]) {
            const page=await browser.newPage();
            await page.setViewport({width,height:780});
            await page.setRequestInterception(true);
            page.on('request',r=>r.respond({contentType:'text/html',body:'<style>*{box-sizing:border-box;font-family:Arial}</style><body></body>'}));
            await page.goto('http://127.0.0.1:8123/');
            await page.addStyleTag({path:'css/header.css'});
            await page.evaluate(outputFiles[0].text);
            await page.waitForSelector('[data-sync-outbox] button:not([hidden])',{timeout:3000});
            const review=await page.evaluate(async()=>{
                const button=document.querySelector('[data-app-fn="syncCenterReviewLegacy"]');
                if(button.hidden || button.offsetHeight<44) throw Error('No se ve el botón de revisión');
                const run=window[button.dataset.appFn]();
                await new Promise(resolve=>requestAnimationFrame(resolve));
                const active=()=>[...document.querySelectorAll('[data-modal-overlay]:not([data-modal-closing])')].pop();
                const submit=()=>active().querySelector('[data-button-index="1"]');
                if(!active().querySelector('[data-check-id="day0"]').checked) throw Error('Fecha');
                submit().click();
                await new Promise(resolve=>requestAnimationFrame(resolve));
                const text=active().innerText;
                const locked=submit().disabled;
                const input=active().querySelector('.dataops-typing');
                input.value='RECUPERAR';
                input.dispatchEvent(new Event('input'));
                if(window.innerWidth===390) {
                    if(!submit().disabled || !text.includes('notas dictadas')) throw Error('Falta aviso de notas');
                    input.value='RECUPERAR CON NOTAS';
                    input.dispatchEvent(new Event('input'));
                }
                if(submit().disabled) throw Error('Confirmación no disponible');
                submit().click();
                await run;
                return {text,locked,feedback:window.feedback};
            });
            assert.match(review.text,/test@example.invalid/);
            assert.match(review.text,/2026-12-14/);
            assert.ok(review.locked);
            assert.match(review.feedback,/sin volver a subirlo/);
            console.log('PASS',width,'px, selección, cuenta, fecha y confirmación escrita');
            const result=await page.evaluate(async()=>{
                const modal=document.querySelector('.sync-center-modal');
                const line=modal.querySelector('[data-sync-outbox]');
                const button=line.querySelector('button');
                const before=line.innerText;
                const height=button.offsetHeight;
                const overflow=modal.scrollWidth-modal.clientWidth;
                await window[button.dataset.appFn]();
                return {before,height,overflow,after:line.innerText,hidden:button.hidden,feedback:window.feedback};
            });
            assert.match(result.feedback,/Confirmados: 3.*Pendientes: 0/);
            assert.match(result.before,/2 envíos pendientes/);
            assert.match(result.before,/1 envío fallido/);
            assert.match(result.after,/Sin envíos pendientes/);
            assert.ok(result.hidden && result.height>=44 && result.overflow===0,JSON.stringify(result));
            console.log('PASS',width,'px, botón',result.height,'px, sin desbordamiento');
            await page.close();
        }
        const open=async()=>{
            const page=await browser.newPage();
            await page.setRequestInterception(true);
            page.on('request',r=>r.respond({contentType:'text/html',body:'<body></body>'}));
            await page.goto('http://127.0.0.1:8123/');
            await page.evaluate(outputFiles[0].text);
            return page;
        };
        const target=await open(),sender=await open();
        await target.evaluate(()=>{window.totals={pending:7,failed:0,unassigned:0};});
        await sender.evaluate(()=>window.dispatchEvent(new Event('sa:outbox-change')));
        await target.waitForFunction(()=>window.readQueue().pending===7,{polling:50,timeout:5000});
        await target.evaluate(()=>{window.badRead=true;});
        await sender.evaluate(()=>window.dispatchEvent(new Event('sa:outbox-change')));
        await target.waitForFunction(()=>window.readQueue().unknown &&
            document.querySelector('[data-sync-outbox]').textContent.includes('Estado desconocido'),{polling:50,timeout:5000});
        console.log('PASS otra pestaña actualiza sin foco y un error de lectura invalida el indicador');
        // Isolated synthetic browser origin: use the real recovery module, not a stub.
        const recovery=await target.evaluate(()=>{
            const before=document.body.innerText;
            window.testPrimaryEraseRecovery();
            return {before,after:document.body.innerText,rebuild:!!document.querySelector('[role=alert] [data-app-fn=syncCenterUploadToCloud]'),review:!!document.querySelector('[role=alert] [data-app-fn=reviewCloudOperationRecovery]')};
        });
        assert.doesNotMatch(recovery.before,/Descarga protegida tras borrar la nube/);
        assert.match(recovery.after,/Descarga protegida tras borrar la nube/);
        assert.match(recovery.after,/Operación de nube sin confirmar/);
        assert.ok(recovery.rebuild && recovery.review);
        console.log('PASS recuperación real de borrado principal visible en Centro de sincronización');
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
