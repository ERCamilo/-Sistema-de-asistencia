#!/usr/bin/env node
// Native V23 test. New Chromium profile, loopback origin, fictional employees,
// actual queue writer and coalescer, no network/cloud calls or real data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const ROOT = path.resolve(__dirname, '..');
const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><html lang="es"><meta charset="utf-8"><title>SA queue index lab</title></html>'); return; }
    const file = path.resolve(ROOT, '.' + url.pathname);
    if (!file.startsWith(ROOT + '/js/modules/')) { res.writeHead(404).end(); return; }
    fs.readFile(file, (error, data) => {
        if (error) { res.writeHead(404).end(); return; }
        res.setHeader('Content-Type', 'text/javascript'); res.end(data);
    });
});
async function run() {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const { default: puppeteer } = await import('puppeteer-core');
    let browser;
    try {
        browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/snap/bin/chromium',headless:true,
            args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
        const ctx=await browser.createBrowserContext(),page=await ctx.newPage(), errors=[];
        page.on('pageerror',error=>errors.push(error.message));
        await page.setRequestInterception(true);
        page.on('request',request=>request.url().startsWith(origin+'/')?request.continue():request.abort());
        await page.goto(origin);
        const initial=await page.evaluate(async()=>{
            const { default:db }=await import('/js/modules/services/IndexedDBService.js');
            const { PayrollClosureStore }=await import('/js/modules/features/payroll/PayrollClosureStore.js');
            const { MainSyncStore }=await import('/js/modules/services/MainSyncStore.js');
            const { buildPayrollClosure,buildPayrollClosureSnapshot }=await import('/js/modules/features/payroll/PayrollClosure.js');
            const { setProjectsEnabled }=await import('/js/modules/config/FeatureFlags.js');
            const { replaceEntityScope }=await import('/js/modules/features/projects/EntityProjectScope.js');
            const { claimLocalOwnership }=await import('/js/modules/services/LocalDataOwner.js');
            const { bindAuthOwner,resumeForOwner }=await import('/js/modules/services/OutboxOwner.js');
            const uid='fiction-index-owner';
            claimLocalOwnership(uid);bindAuthOwner(()=>uid);if(!resumeForOwner(uid)) throw Error('Owner not admitted');
            await db.init(); setProjectsEnabled(true);
            const store=new PayrollClosureStore({db});
            for(const [projectId,legacy] of [['fiction-A',true],['fiction-B',false]]){
                replaceEntityScope({enabled:true,projectId,defaultProjectId:projectId});
                let previous=[];
                for(let period=1;period<=6;period++){
                    const month=String(period).padStart(2,'0'),periodStart='2026-'+month+'-01',periodEnd='2026-'+month+'-15';
                    const rows=Array.from({length:44},(_,i)=>({
                        _employeeId:projectId+'-e'+i,_employeeName:'Ficticio ñ 🧱 '+i,_number:String(i+1),
                        _brutoOriginal:1000+i,_bonuses:0,_deductions:0,_loans:100,monto:900+i
                    }));
                    const fingerprint=JSON.stringify(buildPayrollClosureSnapshot({projectId,periodStart,periodEnd,rows}));
                    const closure=buildPayrollClosure({projectId,periodStart,periodEnd,rows,fingerprint,closedAt:1000+period});
                    const batchId=projectId+'-batch-'+period;
                    previous=rows.map((row,i)=>{
                        const payment={id:'p'+period+'-'+i,amount:100,source:'payroll',payrollBatchId:batchId,
                           payrollPreviewFingerprint:legacy||i===0?fingerprint:null,
                           ...(legacy||i===0?{}:{payrollPreviewFingerprintRef:batchId}),
                           ...(i===0?{payrollBatchSnapshot:{previewFingerprint:fingerprint}}:{})};
                        return {id:row._employeeId,number:row._number,name:row._employeeName,projectId,
                            loans:[{id:'L'+i,payments:[...(previous[i]?.loans[0].payments||[]),payment]}]};
                    });
                    await store.saveWithEmployees(closure,previous,{enqueueCloud:true,schemaVersion:4,queuedAt:1000+period});
                }
            }
            const beforeRows=await db.getAll('mainSyncOutbox');
            await db.update('mainSyncOutbox',{...beforeRows[0],key:'fiction-dead',status:'dead'});
            const all=await db.getAll('mainSyncOutbox');
            const digest=async rows=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(rows)))),
                b=>b.toString(16).padStart(2,'0')).join('');
            const originalHash=await digest(all);
            const bytes=new TextEncoder().encode(JSON.stringify(all)).length;
            const dailyDates=['2026-12-10','2026-12-11'];
            await MainSyncStore.enqueueDaily(dailyDates[0],{e:{hoursWorked:0}},null);
            await MainSyncStore.enqueueDaily(dailyDates[1],{e:{hoursWorked:0}},null);
            const fullTimes=[], indexedTimes=[], atomicWrites=[];
            for(let i=0;i<16;i++){
                for(const indexed of (i%2===0?[false,true]:[true,false])){
                    const t=performance.now();
                    const selected=indexed?await db.readMainQueueIndex('kind',['daily']):(await db.getAll('mainSyncOutbox')).filter(row=>row.kind==='daily');
                    (indexed?indexedTimes:fullTimes).push(performance.now()-t);
                    if(selected.length!==2)throw Error('Wrong daily selection');
                    const w=performance.now();
                    await MainSyncStore.enqueueDaily(dailyDates[indexed?1:0],{e:{hoursWorked:i+1}},null);
                    atomicWrites.push(performance.now()-w);
                }
            }
            const after=await db.getAll('mainSyncOutbox'), daily=after.filter(r=>r.kind==='daily');
            const unchanged=await digest(after.filter(r=>r.kind!=='daily'))===originalHash;
            const stats=xs=>{const sorted=[...xs].sort((a,b)=>a-b);return {median:sorted[sorted.length/2],p95:sorted[Math.ceil(sorted.length*.95)-1]};};
            return {version:db.db.version,queueRows:all.length,queueJsonBytes:bytes,unchanged,
               daily:daily.map(r=>[r.dateKey,r.records.e.hoursWorked]).sort(),fullRead:stats(fullTimes),indexedRead:stats(indexedTimes),
               atomicCoalesce:stats(atomicWrites),digest:await digest(after),beforeHash:originalHash};
        });
        assert.equal(initial.version,23);assert.equal(initial.queueRows,13);assert(initial.unchanged);
        assert.deepEqual(initial.daily,[['2026-12-10',16],['2026-12-11',16]]);
        await page.reload();
        const reloaded=await page.evaluate(async()=>{
            const {default:db}=await import('/js/modules/services/IndexedDBService.js');await db.init();
            const all=await db.getAll('mainSyncOutbox');
            const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(all)))),b=>b.toString(16).padStart(2,'0')).join('');
            const daily=await db.readMainQueueIndex('kind',['daily']);
            return {hash,count:daily.length,version:db.db.version};
        });
        assert.equal(reloaded.hash,initial.digest);assert.equal(reloaded.count,2);assert.equal(reloaded.version,23);assert.deepEqual(errors,[]);
        // Same real browser origin, two independent tabs and connections.
        const peer=await ctx.newPage();
        peer.on('pageerror',error=>errors.push(error.message));
        await peer.setRequestInterception(true);
        peer.on('request',request=>request.url().startsWith(origin+'/')?request.continue():request.abort());
        await peer.goto(origin);
        for(const tab of [page,peer]) await tab.evaluate(async()=>{
            const {claimLocalOwnership}=await import('/js/modules/services/LocalDataOwner.js');
            const {bindAuthOwner,resumeForOwner}=await import('/js/modules/services/OutboxOwner.js');
            const {default:db}=await import('/js/modules/services/IndexedDBService.js');
            const uid='fiction-index-owner';
            claimLocalOwnership(uid);bindAuthOwner(()=>uid);if(!resumeForOwner(uid))throw Error('Owner not admitted');
            await db.init();
        });
        const enqueue=(tab,n)=>tab.evaluate(async value=>{
            const {MainSyncStore:q}=await import('/js/modules/services/MainSyncStore.js');
            await q.enqueueMirror({settings:{schemaVersion:4,n:value}});
            await q.enqueueDaily('2026-12-12',{e:{hoursWorked:value}},null);
            await q.enqueueEntities([{id:'fiction-e',n:value}],[],[],4);
            await q.enqueueSettings({n:value});
            await q.enqueuePayrollClosure({id:'fiction-atomic-C',n:value});
            await q.enqueueDelete('employee','fiction-atomic-e',4,{deletedAt:100,mergedIntoId:'fiction-target'});
        },n);
        for(let i=0;i<6;i++)await Promise.all([enqueue(page,i),enqueue(peer,i)]);
        const concurrency=await page.evaluate(async()=>{
            const {default:db}=await import('/js/modules/services/IndexedDBService.js');
            const all=await db.getAll('mainSyncOutbox');
            const matches=all.filter(r=>['mirror','entities','settings','payrollClosure','delete'].includes(r.kind)
                || r.kind==='daily'&&r.dateKey==='2026-12-12');
            const hash=async rows=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(rows)))),b=>b.toString(16).padStart(2,'0')).join('');
            return {kinds:matches.map(r=>r.kind).sort(),
                exactUnrelated:await hash(all.filter(r=>r.kind==='payrollClosureBundle')),
                tombstones:matches.filter(r=>r.kind==='delete'),
                beforeHash:await hash(all)};
        });
        assert.deepEqual([...new Set(concurrency.kinds)],['daily','delete','entities','mirror','payrollClosure','settings']);
        assert.equal(concurrency.exactUnrelated,initial.beforeHash);
        assert(concurrency.tombstones.every(row=>row.deletedAt===100&&row.mergedIntoId==='fiction-target'));
        const aborted=await peer.evaluate(async()=>{
            const {MainSyncStore:q}=await import('/js/modules/services/MainSyncStore.js');
            const original=IDBObjectStore.prototype.delete;
            IDBObjectStore.prototype.delete=function(key) {
                const tx=this.transaction,req=original.call(this,key);
                if(this.name==='mainSyncOutbox')req.addEventListener('success',()=>tx.abort(),{once:true});
                return req;
            };
            try {await q.enqueueDaily('2026-12-12',{e:{hoursWorked:99}},null);return false;}
            catch {return true;}
            finally{IDBObjectStore.prototype.delete=original;}
        });
        assert(aborted);
        await peer.reload();
        const recovered=await peer.evaluate(async()=>{
            const {default:db}=await import('/js/modules/services/IndexedDBService.js');await db.init();
            const all=await db.getAll('mainSyncOutbox');
            return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(all)))),b=>b.toString(16).padStart(2,'0')).join('');
        });
        assert.equal(recovered,concurrency.beforeHash);
        // A barrier after the readonly observation makes distinct simultaneous
        // snapshots deterministic, so neither can erase the other's edits.
        for(const tab of [page,peer]) await tab.evaluate(async()=>{
            const {default:db}=await import('/js/modules/services/IndexedDBService.js');
            const {claimLocalOwnership}=await import('/js/modules/services/LocalDataOwner.js');
            const {bindAuthOwner,resumeForOwner}=await import('/js/modules/services/OutboxOwner.js');
            const uid='fiction-index-owner';claimLocalOwnership(uid);
            bindAuthOwner(()=>uid);if(!resumeForOwner(uid))throw Error('Owner not admitted');
            await db.init();
            const original=db.readMainQueueIndex.bind(db);
            db.readMainQueueIndex=async(...args)=>{
                const rows=await original(...args);
                window.__atomicReadReady=true;
                await new Promise(resolve=>window.__releaseAtomicRead=resolve);
                return rows;
            };
        });
        const divergent=(tab,who,n)=>tab.evaluate(async({who,n})=>{
            const {MainSyncStore:q}=await import('/js/modules/services/MainSyncStore.js');
            await q.enqueueDaily('2026-12-13',{[who]:{hoursWorked:n,updatedAt:100+n}},null,'receipt-'+who);
        },{who,n});
        const first=divergent(page,'A',8),second=divergent(peer,'B',9);
        await Promise.all([page.waitForFunction(()=>window.__atomicReadReady===true),
            peer.waitForFunction(()=>window.__atomicReadReady===true)]);
        await Promise.all([page.evaluate(()=>window.__releaseAtomicRead()),peer.evaluate(()=>window.__releaseAtomicRead())]);
        await Promise.all([first,second]);
        const distinct=await page.evaluate(async()=>{
            const {default:db}=await import('/js/modules/services/IndexedDBService.js');
            return (await db.getAll('mainSyncOutbox')).filter(row=>row.kind==='daily'&&row.dateKey==='2026-12-13')
                .map(row=>[row.receiptId,row.records]).sort((a,b)=>a[0].localeCompare(b[0]));
        });
        assert.deepEqual(distinct,[['receipt-A',{A:{hoursWorked:8,updatedAt:108}}],
            ['receipt-B',{B:{hoursWorked:9,updatedAt:109}}]]);
        assert.deepEqual(errors,[]);
        // With only auto-increment numeric keys and no intervening operation,
        // identical concurrent intents may collapse. Mixed keys deliberately
        // preserve redundant intents if chronological adjacency is unprovable.
        const clean=await browser.createBrowserContext();
        const cleanTabs=await Promise.all([clean.newPage(),clean.newPage()]);
        for(const tab of cleanTabs){
            await tab.setRequestInterception(true);
            tab.on('request',request=>request.url().startsWith(origin+'/')?request.continue():request.abort());
            await tab.goto(origin);
            await tab.evaluate(async()=>{
                const {default:db}=await import('/js/modules/services/IndexedDBService.js');
                const {claimLocalOwnership}=await import('/js/modules/services/LocalDataOwner.js');
                const {bindAuthOwner,resumeForOwner}=await import('/js/modules/services/OutboxOwner.js');
                const uid='fiction-clean-owner';claimLocalOwnership(uid);
                bindAuthOwner(()=>uid);if(!resumeForOwner(uid))throw Error('Owner not admitted');
                await db.init();
            });
        }
        const kinds=['mirror','daily','entities','settings','payrollClosure','delete'];
        for(const kind of kinds) await Promise.all(cleanTabs.map(tab=>tab.evaluate(async kind=>{
            const {MainSyncStore:q}=await import('/js/modules/services/MainSyncStore.js');
            if(kind==='mirror')await q.enqueueMirror({settings:{schemaVersion:4,n:5}});
            if(kind==='daily')await q.enqueueDaily('2026-12-14',{e:{hoursWorked:5}},null);
            if(kind==='entities')await q.enqueueEntities([{id:'fiction-e',n:5}],[],[],4);
            if(kind==='settings')await q.enqueueSettings({n:5});
            if(kind==='payrollClosure')await q.enqueuePayrollClosure({id:'fiction-C',n:5});
            if(kind==='delete')await q.enqueueDelete('employee','fiction-e',4,{deletedAt:100});
        },kind)));
        const cleanKinds=await cleanTabs[0].evaluate(async()=>{
            const {default:db}=await import('/js/modules/services/IndexedDBService.js');
            return (await db.getAll('mainSyncOutbox')).map(row=>row.kind).sort();
        });
        assert.deepEqual(cleanKinds,[...kinds].sort());
        await clean.close();
        console.log('SA568_NATIVE',JSON.stringify({concurrency:concurrency.kinds,aborted,exactRollback:recovered===concurrency.beforeHash,distinctIntents:distinct.length,cleanDedup:cleanKinds.length}));
        console.log('SA527_INDEX_NATIVE',JSON.stringify(initial));
        console.log('PASS: V23 unchanged, exact bundles/reload, two-tab consolidation and rollback, no cloud calls.');
        await ctx.close();
    } finally {if(browser)await browser.close();server.close();}
}
run().catch(error=>{console.error(error);server.close();process.exitCode=1;});
