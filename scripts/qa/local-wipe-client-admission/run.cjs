/* Isolated Chromium test of the real SW admission protocol. No SA dataset,
 * authentication or external requests. The worker's shell is a synthetic
 * fixture except for the two exact JS modules and release catalog used here. */
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const root=fs.realpathSync(process.cwd()),nonce=crypto.randomBytes(24).toString('hex');
const exact={
 '/sw.js':'sw.js','/app-release.json':'app-release.json',
 '/js/modules/services/LocalWipeClientAdmission.js':'js/modules/services/LocalWipeClientAdmission.js',
 '/js/modules/config/AppVersion.js':'js/modules/config/AppVersion.js'
};
const manifest='self.SW_PRECACHE_MANIFEST=["./app-release.json","./js/modules/services/LocalWipeClientAdmission.js","./js/modules/config/AppVersion.js"];';
const fixture=`<!doctype html><meta charset="utf-8"><script type="module">
import {verifyLocalWipeClient} from '/js/modules/services/LocalWipeClientAdmission.js';
if(location.hostname!=='127.0.0.1'||new URLSearchParams(location.search).get('run')!=='${nonce}')throw Error('Fixture boundary');
try{
 await navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'});
 await navigator.serviceWorker.ready;
 if(!navigator.serviceWorker.controller)await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('No controller')),10000);navigator.serviceWorker.addEventListener('controllerchange',()=>{clearTimeout(timer);resolve();},{once:true});});
 window.proof=async version=>{const {controller,...result}=await verifyLocalWipeClient(version?{expectedVersion:version}:{});return result;};
 window.ready=true;
}catch(e){window.failure=String(e);}
</script>`;
const server=http.createServer((req,res)=>{
 const authority='127.0.0.1:'+server.address().port;
 if(req.method!=='GET'||req.headers.host!==authority)return res.writeHead(403).end();
 const url=new URL(req.url,'http://'+authority),p=url.pathname;
 const send=(type,body)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type',type);res.end(body);};
 if(exact[p])return send(p.endsWith('.json')?'application/json':'text/javascript',fs.readFileSync(path.join(root,exact[p])));
 if(p==='/sw-precache-manifest.js')return send('text/javascript',manifest);
 if(p==='/fixture')return url.searchParams.get('run')===nonce?send('text/html',fixture):res.writeHead(403).end();
 // The worker caches static placeholders; never read arbitrary paths or serve
 // the real application UI. No credentials/data files are reachable.
 if(p==='/'||p==='/index.html')return send('text/html','<!doctype html><title>Synthetic shell</title>');
 if(p.endsWith('.js'))return send('text/javascript','// synthetic unused asset');
 if(p.endsWith('.css'))return send('text/css','/* synthetic unused asset */');
 if(/\.(?:json|svg|png|ico|webp|woff2?|jpg|jpeg|md|pdf|html)$/i.test(p))return send('application/octet-stream','synthetic unused asset');
 res.writeHead(404).end();
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const {default:puppeteer}=await import(pathToFileURL(require.resolve('puppeteer-core',{paths:[root]})).href);
 const executablePath=process.env.CHROMIUM_PATH||['/snap/bin/chromium','/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>fs.existsSync(p));
 let browser;
 try{
  browser=await puppeteer.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-timer-throttling','--disable-renderer-backgrounding']});
  const ctx=await browser.createBrowserContext();
  async function page(){const p=await ctx.newPage();await p.setRequestInterception(true);p.on('request',r=>new URL(r.url()).origin===origin?r.continue():r.abort());await p.goto(origin+'/fixture?run='+nonce);await p.bringToFront();await p.waitForFunction(()=>window.ready||window.failure,{polling:100,timeout:60000});assert.equal(await p.evaluate(()=>window.failure),undefined);return p;}
  const a=await page(),first=await a.evaluate(()=>window.proof());assert.equal(first.ok,true,JSON.stringify(first));
  const b=await page();await a.bringToFront();const two=await a.evaluate(()=>window.proof());assert.deepEqual(two,{ok:false,reason:'other-clients'});
  await b.close({runBeforeUnload:false});const only=await a.evaluate(()=>window.proof());assert.equal(only.ok,true,JSON.stringify(only));
  const old=await a.evaluate(()=>window.proof('0.0.1'));assert.deepEqual(old,{ok:false,reason:'worker-version'});
  console.log(JSON.stringify({singleCurrent:first,otherTab:two,singleAfterClose:only,incompatibleVersion:old},null,2));
  await ctx.close();
 }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);server.close();process.exitCode=1;});
