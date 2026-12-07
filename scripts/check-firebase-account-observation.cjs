#!/usr/bin/env node
// Real Chromium + IndexedDB; synthetic events only, block all non-local traffic.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const root=path.resolve(__dirname,'..');
const fixture='<!doctype html><title>Local diagnostic benchmark</title>';
const server=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(pathname==='/'){res.setHeader('content-type','text/html');return res.end(fixture);}
    const file=path.resolve(root,'.'+pathname);
    if(!file.startsWith(path.join(root,'js/modules/services/diagnostics')+path.sep)||!file.endsWith('.js')){res.writeHead(404).end();return;}
    fs.readFile(file,(err,body)=>{if(err){res.writeHead(404).end();return;}res.setHeader('content-type','text/javascript');res.end(body);});
});
const N=10000;
(async()=>{
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    let browser;
    const external=[],errors=[];
    try{
        const {default:puppeteer}=await import('puppeteer-core');
        browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/snap/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
        const origin='http://127.0.0.1:'+server.address().port;
        async function pageFor(context){
            const page=await context.newPage();
            page.on('pageerror',error=>errors.push(error.message));
            await page.setRequestInterception(true);
            page.on('request',request=>{
                if(request.url().startsWith(origin+'/')||request.url().startsWith('data:'))request.continue();
                else{external.push(request.url());request.abort();}
            });
            await page.goto(origin);
            return page;
        }
        const samples=[];
        for(let run=0;run<3;run++){
            for(const account of (run%2?[true,false]:[false,true])){
                const context=await browser.createBrowserContext();
                try{
                    const page=await pageFor(context);
                    const sample=await page.evaluate(async({account,N})=>{
                        const {createFirestoreTracker}=await import('/js/modules/services/diagnostics/FirestoreTracking.js');
                        const tracker=createFirestoreTracker({schedule:()=>{},now:()=>Date.UTC(2026,11,7,10),session:'tab-a'});
                        if(account){tracker.setAuthenticatedAccount('synthetic-A');await tracker.flush();}
                        else await tracker.flush();
                        const token=account?tracker.captureAccountContext('synthetic-A'):undefined;
                        const events=[
                            {module:'attendance',operation:'getDocs',outcome:'server',documents:3},
                            {module:'attendance',operation:'getDocs',outcome:'attempt'},
                            {module:'sync',operation:'save-request',outcome:'start',reason:'post-integrity'},
                            {module:'sync',operation:'integrity',outcome:'ok',reason:'repair',count:2},
                            {module:'attendance',operation:'setDoc',outcome:'ok',documents:1}
                        ];
                        const t=performance.now();
                        for(let i=0;i<N;i++)tracker.record(events[i%events.length],token);
                        const recordMs=performance.now()-t;
                        const f=performance.now();await tracker.flush();const flushMs=performance.now()-f;
                        const r=performance.now();const report=account?await tracker.accountReport():await tracker.report();const reportMs=performance.now()-r;
                        let bytes=0;
                        if(account){
                            const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('sa-firebase360-account-observations-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
                            const rows=await new Promise((resolve,reject)=>{const q=db.transaction('observations').objectStore('observations').getAll();q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});db.close();
                            bytes=new TextEncoder().encode(JSON.stringify(rows)).byteLength;
                            if(rows.length!==1||JSON.stringify(rows).includes('synthetic-A'))throw Error('privacy or snapshot count');
                            if(report.windows.minute.current.serverDocuments!==6000||report.windows.minute.current.integrityFixes!==4000||report.windows.minute.current.mutationsConfirmed!==2000||report.windows.minute.current.postIntegritySaveRequests!==2000||report.storageStatus!=='saved')throw Error('incorrect account totals');
                        }
                        const aggregate=tracker.snapshot().counters['attendance|getDocs|server|direct'].documents;
                        if(aggregate!==6000)throw Error('incorrect aggregate');
                        return {recordMs,flushMs,reportMs,additionalAccountRowJsonBytes:bytes};
                    },{account,N});
                    samples.push({run:run+1,account,...sample});
                    if(account){
                        const b=await pageFor(context);
                        const totals=await b.evaluate(async()=>{
                            const {createFirestoreTracker}=await import('/js/modules/services/diagnostics/FirestoreTracking.js');
                            const tracker=createFirestoreTracker({schedule:()=>{},now:()=>Date.UTC(2026,11,7,10),session:'tab-b'});
                            tracker.setAuthenticatedAccount('synthetic-A');
                            const before=await tracker.accountReport();
                            tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:7},tracker.captureAccountContext('synthetic-A'));
                            await tracker.flush();
                            const after=await tracker.accountReport();
                            return [before.windows.minute.current.serverDocuments,after.windows.minute.current.serverDocuments];
                        });
                        assert.deepEqual(totals,[6000,6007]);
                        await b.reload();
                        const reload=await b.evaluate(async()=>{
                            const {createFirestoreTracker}=await import('/js/modules/services/diagnostics/FirestoreTracking.js');
                            const tracker=createFirestoreTracker({schedule:()=>{},now:()=>Date.UTC(2026,11,7,10),session:'tab-reload'});
                            tracker.setAuthenticatedAccount('synthetic-A');return (await tracker.accountReport()).windows.minute.current.serverDocuments;
                        });
                        assert.equal(reload,6007);
                    }
                }finally{await context.close();}
            }
        }
        // Real IDB, no broadcast delivery: stale admission, concurrent report,
        // wipe and new tab in the next durable generation.
        const context=await browser.createBrowserContext();
        try{
            const old=await pageFor(context),a=await pageFor(context);
            await old.evaluate(async()=>{
                const {createFirestoreTracker}=await import('/js/modules/services/diagnostics/FirestoreTracking.js');
                window.tracker=createFirestoreTracker({now:()=>Date.UTC(2026,11,7,11),session:'old',schedule:()=>{},channelFactory:()=>null});
                window.tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:11});
                await window.tracker.flush();
            });
            const report=await a.evaluate(async()=>{
                const {createFirestoreTracker}=await import('/js/modules/services/diagnostics/FirestoreTracking.js');
                let t=Date.UTC(2026,11,7,10);
                const tracker=createFirestoreTracker({now:()=>t,session:'wipe',schedule:()=>{},channelFactory:()=>null});
                tracker.setAuthenticatedAccount('fixture');
                const record=n=>tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:n},tracker.captureAccountContext('fixture'));
                record(3);await tracker.flush();
                const pending=tracker.accountReport();t+=1000;record(5);
                const r=await pending;
                t+=1000;const cleared=await tracker.clear();
                return {docs:r.windows.minute.current.serverDocuments,unflushed:r.localUnflushed,cleared};
            });
            assert.deepEqual(report,{docs:8,unflushed:true,cleared:true});
            const stale=await old.evaluate(async()=>{
                const tracker=window.tracker;tracker.setAuthenticatedAccount('fixture');
                tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:13},tracker.captureAccountContext('fixture'));
                await tracker.flush();return [(await tracker.accountReport()).storageStatus,(await tracker.report()).storageStatus];
            });
            assert.deepEqual(stale,['invalidated','invalidated']);
            const fresh=await pageFor(context);
            const after=await fresh.evaluate(async()=>{
                const {createFirestoreTracker}=await import('/js/modules/services/diagnostics/FirestoreTracking.js');
                const tracker=createFirestoreTracker({now:()=>Date.UTC(2026,11,7,10)+3000,session:'fresh',schedule:()=>{},channelFactory:()=>null});
                tracker.setAuthenticatedAccount('fixture');
                tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:2},tracker.captureAccountContext('fixture'));
                const r=await tracker.accountReport();
                const general=await tracker.report();
                return [r.storageStatus,r.windows.minute.current.serverDocuments,general.sessions.reduce((n,row)=>n+(row.counters['attendance|getDocs|server|direct']?.documents??0),0)];
            });
            assert.deepEqual(after,['saved',2,2]);
        }finally{await context.close();}
        console.log('Real IndexedDB: concurrent report, account + aggregate wipe, stale admission, fresh generation PASS');
        assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
        console.log(JSON.stringify({browser:await browser.version(),eventsPerRun:N,samples,realIndexedDBMultipage:'PASS 3/3',externalRequests:external.length,pageErrors:errors.length},null,2));
    }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
