// Chromium native lifecycle check, synthetic only; no cloud network calls.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const root=path.resolve(__dirname,'..');
const server=http.createServer((req,res)=>{
    const target=new URL(req.url,'http://localhost').pathname;
    if(target==='/') {res.setHeader('Content-Type','text/html');res.end('<html lang="es"><meta charset="utf-8"><title>Fictitious payroll lifecycle</title></html>');return;}
    const file=path.resolve(root,'.'+target);
    if(!file.startsWith(root+'/js/modules/')&&file!==path.join(root,'scripts/fixtures/payroll-lifecycle527-fixture.js')){res.writeHead(404).end();return;}
    fs.readFile(file,(err,data)=>{if(err){res.writeHead(404).end();return;}res.setHeader('Content-Type','text/javascript');res.end(data);});
});
(async()=>{
    await new Promise(r=>server.listen(0,'127.0.0.1',r)); const origin='http://127.0.0.1:'+server.address().port;
    const {default:puppeteer}=await import('puppeteer-core');
    let browser;
    try {
        browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/snap/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
        const reports=[];
        for(const packed of [false,true]){
            const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
            page.on('pageerror',e=>errors.push(e.message));await page.setRequestInterception(true);
            page.on('request',r=>r.url().startsWith(origin+'/')?r.continue():r.abort());await page.goto(origin);
            const first=await page.evaluate(async packed=>{
                const {IndexedDBService}=await import('/js/modules/services/IndexedDBService.js');
                const {PayrollClosureStore}=await import('/js/modules/features/payroll/PayrollClosureStore.js');
                const {setProjectsEnabled}=await import('/js/modules/config/FeatureFlags.js');
                const {replaceEntityScope}=await import('/js/modules/features/projects/EntityProjectScope.js');
                const {claimLocalOwnership}=await import('/js/modules/services/LocalDataOwner.js');
                const {bindAuthOwner,resumeForOwner}=await import('/js/modules/services/OutboxOwner.js');
                const {buildPayrollClosureDraft,applyPayrollClosureEffects,undoPayrollClosureEffects,getEffectivePayrollClosures}=await import('/js/modules/features/payroll/PayrollClosureWorkflow.js');
                const {LOCAL_BUNDLE_POOL}=await import('/js/modules/services/LocalPayrollBundleCodec.js');
                const {employees,rows}=await import('/scripts/fixtures/payroll-lifecycle527-fixture.js');
                const uid='fiction-owner',projectId='fiction-work';
                claimLocalOwnership(uid);bindAuthOwner(()=>uid);if(!resumeForOwner(uid))throw Error('owner');
                setProjectsEnabled(true);replaceEntityScope({enabled:true,projectId,defaultProjectId:projectId});
                const db=new IndexedDBService('synthetic-527-lifecycle-native',24,{pilotPayrollBundleOwner:packed?uid:null}); await db.init();
                const store=new PayrollClosureStore({db});let people=employees();
                const draft=(opt={})=>buildPayrollClosureDraft({employees:people,rows:rows(people,opt),projectId,
                    periodStart:'2026-08-01',periodEnd:'2026-08-15',closedAt:opt.closedAt||100,closedBy:'fiction-operator',supersedesId:opt.supersedesId||null});
                async function save(closure,t){await store.saveWithEmployees(closure,people,{enqueueCloud:true,schemaVersion:4,queuedAt:t});
                    people=await db.getAll('employees');return db.get('payrollClosures',closure.id);}
                const first=draft();applyPayrollClosureEffects(people,first,{now:100,recordedBy:'fiction-operator'});const original=await save(first.closure,100);
                const correction=draft({bonus:25,closedAt:200,supersedesId:original.id});
                applyPayrollClosureEffects(people,correction,{now:200,recordedBy:'fiction-operator'});const corrected=await save(correction.closure,200);
                if(JSON.stringify(corrected.paymentRefs)!==JSON.stringify(original.paymentRefs)||people.some(e=>e.loans[0].payments.length!==1))throw Error('duplicated payment');
                if(getEffectivePayrollClosures(await db.getAll('payrollClosures'))[0].id!==corrected.id)throw Error('incorrect active correction');
                const undo=undoPayrollClosureEffects(people,corrected,{now:220,voidedBy:'fiction-operator',activeClosures:[original,corrected]});
                if(undo.voidedPaymentCount!==8)throw Error('undo count');await save(undo.closure,220);
                const reopened=draft({bonus:25,amount:60,closedAt:300,supersedesId:corrected.id});
                applyPayrollClosureEffects(people,reopened,{now:300,recordedBy:'fiction-operator'});const replacement=await save(reopened.closure,300);
                const live=people.flatMap(e=>e.loans[0].payments.filter(p=>!p.voided));
                if(live.length!==8||live.reduce((n,p)=>n+p.amount,0)!==480||live.some(p=>p.payrollClosureId!==replacement.id))throw Error('reclose amount');
                if(JSON.stringify(await db.get('payrollClosures',original.id))!==JSON.stringify(original))throw Error('original changed');
                const entry=(await db.getAll('mainSyncOutbox')).find(q=>q.closureId===replacement.id);
                await db.atomicMutate('mainSyncOutbox',entry.key,r=>({write:true,value:{...r,status:'dead',attempts:5}}));
                const raw=await new Promise((res,rej)=>{const q=db.db.transaction(['mainSyncOutbox'],'readonly').objectStore('mainSyncOutbox').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);});
                const fields=['employees','payrollClosures','mainSyncOutbox'];
                const records=Object.fromEntries(await Promise.all(fields.map(async field=>[field,await db.getAll(field)])));
                const normalized={...records,mainSyncOutbox:records.mainSyncOutbox.map(({revision,...r})=>r)};
                async function digest(x){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(x)))),v=>v.toString(16).padStart(2,'0')).join('');}
                db.db.close();return{digest:await digest(records),normalized:await digest(normalized),physicalPacked:raw.filter(r=>Object.hasOwn(r,LOCAL_BUNDLE_POOL)).length,live:live.length,total:480};
            },packed);
            await page.reload();
            const reload=await page.evaluate(async()=>{
                const {IndexedDBService}=await import('/js/modules/services/IndexedDBService.js');
                const db=new IndexedDBService('synthetic-527-lifecycle-native',24);await db.init();
                const fields=['employees','payrollClosures','mainSyncOutbox'];
                const rows=Object.fromEntries(await Promise.all(fields.map(async field=>[field,await db.getAll(field)])));
                db.db.close();return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(rows)))),v=>v.toString(16).padStart(2,'0')).join('');
            });
            assert.equal(reload,first.digest);assert.equal(first.physicalPacked,packed?3:0);assert.deepEqual(errors,[]);
            reports.push(first); console.log('SA527_LIFECYCLE_NATIVE',JSON.stringify({packed,...first,reloadExact:true}));await context.close();
        }
        assert.equal(reports[0].normalized,reports[1].normalized);console.log('PASS native close/correct/undo/reclose, exact raw vs compact and reload');
    }finally{if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
