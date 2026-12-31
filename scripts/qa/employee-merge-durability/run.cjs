/* Diagnostic only. Real browser storage, synthetic data, network blocked. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
function bootstrap() {
    const root=fs.realpathSync(process.cwd());
    const jsRoot=fs.realpathSync(path.join(root,'js'));
    if(!jsRoot.startsWith(root+path.sep)) throw Error('js tree is outside checkout');
    const html=fs.readFileSync(path.join(__dirname,'fixture.html'),'utf8');
    const names=fs.readFileSync(path.join(jsRoot,'modules/data/firebase.js'),'utf8').match(/export\s*\{([\s\S]*?)\}/);
    if(!names) throw Error('Firebase adapter exports not found');
    return {root,jsRoot,html,names:names[1].replace(/\/\/[^\n]*/g,'').split(',').map(x=>x.trim()).filter(Boolean)};
}
let setup;
try { setup=bootstrap(); } catch(e){console.error(e);process.exit(2);}
const {root,jsRoot,html,names}=setup;
const nonce=crypto.randomBytes(24).toString('hex');
const cookieName='sa571_run';
const flags = new Set(process.argv.slice(2));
// The only replaced application module is Firebase's external SDK adapter.
const firebase = names.map(n => n === 'auth' ? 'export const auth={currentUser:null};' : 'export const ' + n + '=()=>{};').join('\n');
const server = http.createServer(async (req,res) => {
    const authority='127.0.0.1:'+server.address().port;
    const origin='http://'+authority;
    res.setHeader('Cache-Control','no-store');
    if(req.method!=='GET'||req.headers.host!==authority){res.writeHead(403).end();return;}
    let url; try { url=new URL(req.url,origin); } catch(_){res.writeHead(400).end();return;}
    if(url.origin!==origin){res.writeHead(403).end();return;}
    if(url.pathname==='/fixture'){
        if(url.searchParams.get('run')!==nonce){res.writeHead(403).end();return;}
        res.setHeader('Set-Cookie',cookieName+'='+nonce+'; Path=/js; HttpOnly; SameSite=Strict');
        res.setHeader('Content-Type','text/html; charset=utf-8');
        return res.end(html.replace('__SA571_ORIGIN__',origin).replace('__SA571_RUN__',nonce));
    }
    if(!String(req.headers.cookie||'').split(';').some(c=>c.trim()===cookieName+'='+nonce)){
        res.writeHead(403).end();return;
    }
    if(url.pathname==='/js/modules/data/firebase.js'){
        res.setHeader('Content-Type','text/javascript');return res.end(firebase);
    }
    // Only regular JavaScript under the canonical js tree is necessary. Do
    // not serve .git, arbitrary checkout files, or symlinks outside it.
    if(!url.pathname.startsWith('/js/')||!url.pathname.endsWith('.js')){res.writeHead(404).end();return;}
    try{
        const file=await fs.promises.realpath(path.resolve(root,'.'+url.pathname));
        if(!file.startsWith(jsRoot+path.sep)||!file.endsWith('.js')||!(await fs.promises.stat(file)).isFile()){
            res.writeHead(403).end();return;
        }
        const body=await fs.promises.readFile(file);
        res.setHeader('Content-Type','text/javascript');res.end(body);
    }catch(_){res.writeHead(404).end();}
});
async function main() {
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    const { default: puppeteer } = await import(pathToFileURL(require.resolve('puppeteer-core',{paths:[root]})).href);
    const executablePath=process.env.CHROMIUM_PATH || ['/snap/bin/chromium','/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>fs.existsSync(p));
    if(!executablePath) throw Error('Set CHROMIUM_PATH to an installed browser');
    const browser = await puppeteer.launch({ executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows'] });
    const date = new Date().toISOString().slice(0,10);
    const origin='http://127.0.0.1:'+server.address().port;
    const base=origin+'/fixture?date='+date+'&run='+nonce;
    const outcomes = [];
    async function pageFor(ctx, mode, owner=null) {
        const p=await ctx.newPage();
        await p.setRequestInterception(true);
        p.on('request',r=>new URL(r.url()).origin===origin?r.continue():r.abort());
        await p.goto(base+'&mode='+mode+(owner?'&owner='+encodeURIComponent(owner):''));
        await p.waitForFunction(()=>window.result,{timeout:30000});
        const result=await p.evaluate(()=>window.result);
        assert.equal(result.error,undefined,JSON.stringify(result));
        return { p,result };
    }
    function bootSafe(x,initial){
        return Boolean(x.loaded===true && x.bootVisibleLoan && x.bootAttendanceWithLoan && x.bootAttendanceCopies===1 &&
            x.bootFinancial?.loanCount===1 && x.bootFinancial?.paymentCount===1 && x.bootFinancial?.balance===103 &&
            JSON.stringify(x.bootFinancial.loanIds)===JSON.stringify(initial.loanIds) &&
            JSON.stringify(x.bootFinancial.paymentIds)===JSON.stringify(initial.paymentIds) &&
            (!x.sourceMergeTombstone || x.masterLoan));
    }
    try {
        // Exercise boundary protection without importing any app module.
        assert.equal((await fetch(origin+'/fixture')).status,403);
        assert.equal((await fetch(origin+'/js/modules/core/AppState.js')).status,403);
        const authorizedHeader={cookie:cookieName+'='+nonce};
        assert.equal((await fetch(origin+'/.git/config',{headers:authorizedHeader})).status,404);
        const guardContext=await browser.createBrowserContext();
        try {
            const p=await guardContext.newPage();
            await p.goto('data:text/html;charset=utf-8,'+encodeURIComponent(html));
            await p.waitForFunction(()=>window.result,{timeout:10000});
            assert.match((await p.evaluate(()=>window.result)).error,/isolated harness/);
        } finally {await guardContext.close();}
        for(const scenario of ['manual-cut','incoming-cut','manual-failure','manual-both-fail','manual-purge-before-save','manual-success','incoming-success','incoming-failure']) {
            const ctx=await browser.createBrowserContext();
            try {
                const {p,result}=await pageFor(ctx,scenario);
                assert.equal(result.before.sourceLoan,true);
                assert.equal(result.before.visibleLoan,true);
                assert.equal(result.before.masterLoan,false);
                assert.equal(result.ramMasterLoan,true);
                let parallel=null;
                if (scenario==='manual-cut' || scenario==='incoming-cut') {
                    const second=await pageFor(ctx,'read');
                    parallel=second.result;
                    await second.p.close({runBeforeUnload:false});
                }
                await p.close({runBeforeUnload:false});
                const {p:reopened,result:after}=await pageFor(ctx,'read');
                await reopened.close({runBeforeUnload:false});
                const initial=result.before.visibleFinancial;
                assert.ok(initial.loanIds[0] && initial.paymentIds[0], 'Synthetic movements need stable IDs');
                const safe=bootSafe(after,initial) && (!parallel || bootSafe(parallel,initial));
                const control=scenario.endsWith('success') || scenario==='incoming-failure';
                if(control) assert.equal(safe,true,scenario+' positive control');
                if(scenario.endsWith('success')) assert.equal(after.masterLoan,true,scenario+' durable master');
                if(scenario==='incoming-failure') assert.equal(result.failed,true);
                outcomes.push({scenario,safe,control,initial:result,parallel,after});
                console.error(scenario, safe?'SAFE':'UNSAFE');
            } finally { await ctx.close(); }
        }
        // Independent dataset boundary: legitimate merge in A, real wipe,
        // fresh owner B seeded only after proof that A's IDB is empty.
        {
            const ctx=await browser.createBrowserContext();
            try {
                const stale=await pageFor(ctx,'owner-A-stale');
                const backupTab=await pageFor(ctx,'owner-A-auto-backup');
                assert.equal(backupTab.result.backup,true);
                // Begin a normal save before the explicit wipe. Hold the
                // actual durable write while the other tab clears the DB.
                await stale.p.bringToFront();
                await stale.p.evaluate(()=>{void window.startStaleSave();});
                await stale.p.waitForFunction(()=>window.saveEntered,{polling:100,timeout:30000});
                const a=await pageFor(ctx,'manual-success','fictional-owner-A');
                assert.equal(a.result.after.owner,'fictional-owner-A');
                assert.equal(a.result.after.masterLoan,true);
                await a.p.close({runBeforeUnload:false});
                // A competing restore lock must prevent this explicit reset.
                const held=await pageFor(ctx,'hold-wipe-lock');
                assert.equal(held.result.holding,true);
                const blocked=await pageFor(ctx,'wipe-lock-busy');
                assert.equal(blocked.result.wipe.ok,false);
                assert.equal(blocked.result.after.owner,'fictional-owner-A');
                assert.equal(blocked.result.after.masterLoan,true);
                assert.equal(blocked.result.after.marker,'probe-master');
                assert.equal(blocked.result.fenced,false);
                await blocked.p.close({runBeforeUnload:false});
                await held.p.evaluate(()=>window.releaseFixtureLock());
                await held.p.close({runBeforeUnload:false});
                // Simulate a failed storage operation, then close the tab.
                // The owner and merge evidence must survive until retry.
                const failed=await pageFor(ctx,'wipe-failure');
                assert.equal(failed.result.wipe.ok,false);
                assert.equal(failed.result.after.owner,'fictional-owner-A');
                assert.equal(failed.result.after.masterLoan,true);
                assert.equal(failed.result.after.marker,'probe-master');
                assert.equal(failed.result.fenced,true);
                await failed.p.close({runBeforeUnload:false});
                const w=await pageFor(ctx,'wipe-with-held-owner');
                assert.deepEqual(w.result.afterRegistry.rawIds,[]);
                const during=await stale.p.evaluate(()=>window.tryStaleMutations());
                assert.equal(during.merged.merged,0);assert.equal(during.marker,false);assert.equal(during.written,false);
                assert.equal(during.after.marker,null);assert.deepEqual(during.after.rawIds,[]);
                await w.p.evaluate(()=>window.releaseOwnerClear());
                await w.p.waitForFunction(()=>window.finished);
                const completed=await w.p.evaluate(()=>window.finished);
                assert.equal(completed.wipe.ok,true);assert.equal(completed.fenced,false);
                assert.equal(completed.after.owner,null);assert.deepEqual(completed.after.rawIds,[]);
                await stale.p.bringToFront();
                await stale.p.evaluate(()=>window.releaseStaleSave());
                await stale.p.waitForFunction(()=>window.saved,{polling:100,timeout:30000});
                const saved=await stale.p.evaluate(()=>window.saved);
                assert.equal(saved.result?.localOk,false);assert.deepEqual(saved.after.rawIds,[]);
                const late=await stale.p.evaluate(()=>window.tryStaleMutations());
                assert.equal(late.merged.merged,0);assert.equal(late.marker,false);assert.equal(late.written,false);
                assert.deepEqual(late.after.rawIds,[]);assert.equal(late.after.queueKinds.length,0);
                await w.p.close({runBeforeUnload:false});
                // The other tab retains its sessionStorage across navigation.
                // Its A backup must not restore any data into the empty successor.
                await backupTab.p.bringToFront();
                await backupTab.p.goto(base+'&mode=auto-backup-read');
                await backupTab.p.waitForFunction(()=>window.result,{polling:100,timeout:30000});
                const oldBackup=await backupTab.p.evaluate(()=>window.result);
                assert.equal(oldBackup.restored,false);assert.deepEqual(oldBackup.rawIds,[]);assert.deepEqual(oldBackup.visibleIds,[]);assert.equal(oldBackup.backup,null);
                await backupTab.p.close({runBeforeUnload:false});
                const b=await pageFor(ctx,'owner-B-seed');
                assert.equal(b.result.before.owner,'fictional-owner-B');
                assert.equal(b.result.before.sourceLoan,true);
                assert.equal(b.result.before.masterLoan,false);
                assert.notDeepEqual(b.result.before.rawFinancial.loanIds,a.result.after.rawFinancial.loanIds);
                await b.p.close({runBeforeUnload:false});
                // A still-open old confirmation cannot wipe the new owner.
                const delayedReset=await stale.p.evaluate(()=>window.tryDelayedReset());
                assert.equal(delayedReset.confirmed.ok,false);assert.equal(delayedReset.direct.ok,false);
                assert.equal(delayedReset.after.owner,'fictional-owner-B');assert.equal(delayedReset.after.sourceLoan,true);
                await stale.p.close({runBeforeUnload:false});
                const r=await pageFor(ctx,'read');
                assert.equal(r.result.owner,'fictional-owner-B');
                const safe=bootSafe(r.result,b.result.before.rawFinancial);
                await r.p.close({runBeforeUnload:false});
                outcomes.push({scenario:'owner-switch-after-wipe',safe,control:false,initial:b.result,wipe:completed,failedWipe:failed.result,busyWipe:blocked.result,staleDuring:during,staleAfter:late,staleSave:saved,delayedReset,oldBackup,ownerA:a.result,parallel:null,after:r.result});
                console.error('owner-switch-after-wipe',safe?'SAFE':'UNSAFE');
            } finally { await ctx.close(); }
        }
        console.log(JSON.stringify({diagnostic:'SA-571',boundaryChecks:4,outcomes,summary:{safe:outcomes.filter(x=>x.safe).length,unsafe:outcomes.filter(x=>!x.safe).length,total:outcomes.length}},null,2));
        // Reporting mode documents failures, not a passing product test.
        // Strict mode is a minimal RED contract; full B1/B2 checks remain separate.
        if(flags.has('--require-safe') && outcomes.some(x=>!x.safe)) process.exitCode=1;
    } finally { await browser.close();server.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=2;server.close();});
