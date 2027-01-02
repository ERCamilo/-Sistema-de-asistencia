'use strict';
// Isolated Chromium smoke test. Usage: node scripts/check-voice-tinyasr.cjs <fictitious-audio.wav>
const fs=require('fs'), path=require('path'), http=require('http'), assert=require('assert/strict');
const ROOT=path.resolve(__dirname,'..');
const audio=process.argv[2]; if(!audio || !fs.existsSync(audio)) throw Error('Pass a fictitious WAV recording.');
const fixture='<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><script type="module">import {VoiceEngineLab} from "/js/modules/features/voice/VoiceEngineLab.js"; window.remoteCalls=0; window.lab=new VoiceEngineLab({}, {guard:()=>{}, remote:async()=>{window.remoteCalls++;throw Error("Remote forbidden in smoke test");}}).open(); window.ready=true;</script></body></html>';
const server=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://fixture').pathname;
    if(pathname==='/lab'){res.setHeader('Content-Type','text/html');res.end(fixture);return;}
    if(pathname==='/fixture.wav'){res.setHeader('Content-Type','audio/wav');fs.createReadStream(audio).pipe(res);return;}
    const file=path.resolve(ROOT,'.'+(pathname==='/'?'/index.html':pathname));
    if(!file.startsWith(ROOT+path.sep)){res.writeHead(403).end();return;}
    fs.stat(file,(err,stat)=>{if(err||!stat.isFile()){res.writeHead(404).end();return;}res.setHeader('Content-Type',{'.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.html':'text/html','.json':'application/json','.png':'image/png','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream');res.setHeader('Content-Length',stat.size);fs.createReadStream(file).pipe(res);});
});
(async()=>{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); let browser;
    try{
        const {default:puppeteer}=await import('puppeteer-core');browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/snap/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
        const origin='http://127.0.0.1:'+server.address().port, context=await browser.createBrowserContext(), page=await context.newPage();
        await page.setViewport({width:390,height:844});const external=[],errors=[];
        page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(!r.url().startsWith(origin)&&!r.url().startsWith('blob:')&&!r.url().startsWith('data:')) external.push(r.url());});
        await page.goto(origin+'/lab'); await page.waitForFunction(()=>window.ready);console.log('LAB READY');
        // Use the actual SA service worker, which caches the tiny worker bridge but not the models.
        await page.evaluate(async()=>{const reg=await navigator.serviceWorker.register('/sw.js');await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('Service worker unavailable: '+(reg.installing?.state||reg.waiting?.state||'none'))),45000))]);});
        await page.waitForFunction(()=>!!navigator.serviceWorker.controller,{timeout:60000});console.log('SW READY');
        await page.evaluate(async()=>{const r=await fetch('/fixture.wav');window.smokeAudio=await r.blob();lab.setAudio(window.smokeAudio);});
        await page.click('[data-lab=run]');console.log('TRANSCRIBING');
        await page.waitForFunction(()=>!lab.busy,{timeout:180000});
        const online=await page.evaluate(()=>({result:lab.results.local,status:lab.status,remoteCalls:window.remoteCalls,cache:[]}));
        assert(online.result,online.status);console.log('RAW', JSON.stringify(online), 'PCM', await page.evaluate(()=>({length:lab.prepared.pcm.length,rms:Math.sqrt(lab.prepared.pcm.reduce((a,b)=>a+b*b,0)/lab.prepared.pcm.length)})));assert(online.result.transcript.trim().length>0,'No speech recognized; use an audible fictitious recording.');
        assert.equal(online.remoteCalls,0);
        const cache=await page.evaluate(async()=>{const c=await caches.open('sa-tinyasr-pilot-82df8aaa');return (await c.keys()).map(r=>new URL(r.url).pathname);});
        assert.equal(cache.length,4);console.log('ONLINE',JSON.stringify(online.result),'cached=',cache.length);
        await page.evaluate(async()=>{await import('/js/modules/features/voice/VoiceLocalProcessing.js');});
        await page.setOfflineMode(true);
        await page.click('[data-lab=run]'); await page.waitForFunction(()=>!lab.busy,{timeout:180000});
        const offline=await page.evaluate(()=>({result:lab.results.local,status:lab.status,remoteCalls:window.remoteCalls}));
        assert(offline.status.startsWith('Prueba finalizada'),offline.status);
        assert.equal(offline.result.transcript,online.result.transcript);assert.equal(offline.remoteCalls,0);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
        console.log('OFFLINE',JSON.stringify(offline.result),'remote=0 external=0');
        const normal=await page.evaluate(async()=>{
            // Same decoder/worker/intent path as a captured normal voice clip.
            const {processLocalVoiceRecord}=await import('/js/modules/features/voice/VoiceLocalProcessing.js');
            const audio=window.smokeAudio;
            return processLocalVoiceRecord({requestId:'asr-local:smoke',voiceEngine:'local',audio});
        });
        assert.equal(normal.transcript,online.result.transcript);
        assert.equal(typeof normal.intent,'string');assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
        console.log('NORMAL VOICE OFFLINE',JSON.stringify({transcript:normal.transcript,intent:normal.intent,needsReview:normal.needsReview}),'remote=0 external=0');
        const compact=await page.evaluate(async()=>{
            lab.dialog.querySelector('[data-lab-text]').value='prestamo Ana 500 pesos';
            await lab.perform('interpret');
            return lab.typedResult;
        });
        assert.equal(compact.result.intent,'crear_prestamo');
        assert.equal(compact.result.employee.spokenName,'ana');
        assert.equal(compact.result.extracted.amount,500);assert.equal(compact.result.needsReview,true);
        assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
        console.log('COMPACT ORDER OFFLINE',JSON.stringify({intent:compact.result.intent,employee:compact.result.employee,amount:compact.result.extracted.amount,needsReview:compact.result.needsReview}),'remote=0 external=0');
        await context.close();
    }finally{await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
