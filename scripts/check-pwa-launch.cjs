#!/usr/bin/env node
// Real Chromium + Service Worker + Cloudflare-style 308, entirely loopback.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const puppeteer = require('puppeteer-core');
const ROOT = path.resolve(__dirname,'..');
const DIST = path.join(ROOT,'dist');
const oldWorker = process.env.OLD_SW_FILE && fs.readFileSync(process.env.OLD_SW_FILE);
let legacy = Boolean(oldWorker);
const sockets = new Set();
const server = http.createServer((req,res)=>{
  const u = new URL(req.url,'http://localhost');
  const prefix = u.pathname.startsWith('/nested/') ? '/nested/' : '/';
  const rel = u.pathname.slice(prefix.length);
  if(rel==='index.html'){res.writeHead(308,{Location:prefix+u.search});return res.end();}
  let bytes;
  if(rel==='') bytes='<!doctype html><title>SA shell</title><link rel="manifest" href="manifest.json"><script>navigator.serviceWorker.register("sw.js",{scope:"./",updateViaCache:"none"})</script><main id="shell">SA shell</main>';
  else if(rel==='sw.js'&&legacy)bytes=oldWorker;
  else {const f=path.resolve(DIST,rel);if(!f.startsWith(DIST+path.sep)){res.writeHead(403);return res.end();}try{bytes=fs.readFileSync(f);}catch{res.writeHead(404);return res.end();}}
  res.setHeader('Content-Type',rel===''?'text/html':({'.js':'text/javascript','.json':'application/json','.css':'text/css','.woff2':'font/woff2','.png':'image/png','.svg':'image/svg+xml'}[path.extname(rel)]||'application/octet-stream'));
  res.setHeader('Cache-Control','no-store');res.end(bytes);
});
server.on('connection',s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));});
async function ready(page,url){
  await page.goto(url,{waitUntil:'load'});
  await page.waitForFunction(async url=>{
    const reg=await navigator.serviceWorker.getRegistration(url);
    return reg?.scope===url && reg.active?.state==='activated'
      && navigator.serviceWorker.controller?.scriptURL===new URL('sw.js',url).href;
  },{timeout:30000},url);
}
async function launch(page,url){
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:15000});
  assert.equal(await page.$eval('#shell',e=>e.textContent),'SA shell',url);
  assert.equal(new URL(page.url()).search,new URL(url).search,'query must survive');
  assert.equal(await page.evaluate(()=>!!navigator.serviceWorker.controller),true);
}
async function sentinels(page,write){
  return page.evaluate(async write=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('hotfix391-synthetic',1);r.onupgradeneeded=()=>r.result.createObjectStore('records');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    if(write){
      localStorage.setItem('sa391-pending','unsynced');
      await new Promise((resolve,reject)=>{const tx=db.transaction('records','readwrite');tx.objectStore('records').put({hours:8},'attendance');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
      await(await caches.open('sa391-user-media')).put('receipt.jpg',new Response('receipt'));
    }
    const record=await new Promise((resolve,reject)=>{const r=db.transaction('records').objectStore('records').get('attendance');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    db.close();return {local:localStorage.getItem('sa391-pending'),record,media:await (await(await caches.open('sa391-user-media')).match('receipt.jpg'))?.text()};
  },write);
}
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  let b;
  try{
    b=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
    const page=await b.newPage();
    await ready(page,origin+'/');
    if(legacy){
      await assert.rejects(()=>launch(page,origin+'/index.html'),/ERR_FAILED/);
      console.log('RED: legacy cached redirected navigation reproduces ERR_FAILED');
      await ready(page,origin+'/');
      const before=await sentinels(page,true);
      legacy=false;
      await page.evaluate(async()=>{const r=await navigator.serviceWorker.getRegistration();await r.update();});
      await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting,{timeout:30000});
      // Existing install: close last controlled window to allow normal activation.
      await page.close();
      const reopened=await b.newPage();await ready(reopened,origin+'/');
      await launch(reopened,origin+'/index.html?tab=attendance');
      assert.deepEqual(await sentinels(reopened,false),before);
      console.log('PASS: existing worker upgrade preserves localStorage, IndexedDB and media');
      await reopened.close();
    }else{
      await launch(page,origin+'/index.html');
      await page.close();
    }
    for(const scope of ['/', '/nested/']){
      const context=await b.createBrowserContext();
      const p=await context.newPage();const base=origin+scope;await ready(p,base);
      for(const route of ['', 'index.html','index.html?tab=attendance','?tab=dashboard','index.html?tab=dashboard'])await launch(p,base+route);
      const reply = await p.evaluate(async()=>{
        const send = data=>new Promise((resolve,reject)=>{
          const ch=new MessageChannel();ch.port1.onmessage=e=>{if(e.data.type!=='progress'){ch.port1.close();resolve(e.data);}};
          navigator.serviceWorker.controller.postMessage(data,[ch.port2]);
          setTimeout(()=>reject(Error('Worker message timeout')),45000);
        });
        const version=(await (await fetch('app-release.json')).json()).version;
        const prepared=await send({type:'PREPARE_APP_UPDATE',version,token:'launch-regression',force:true});
        if(!prepared.ok)return prepared;
        return send({type:'ACTIVATE_APP_UPDATE',version,cacheName:prepared.cacheName});
      });
      assert.equal(reply.ok,true,'prepared shell activated');
      await launch(p,base+'index.html?tab=attendance');
      await p.setOfflineMode(true);
      for(const route of ['', 'index.html','index.html?tab=attendance','?tab=dashboard'])await launch(p,base+route);
      await p.setOfflineMode(false);await context.close();
      console.log('PASS: online and offline legacy/root launches + query, scope '+scope);
    }
  }finally{await b?.close();for(const s of sockets)s.destroy();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
