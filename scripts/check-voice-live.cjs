// Isolated Chromium test using a public or fictitious Spanish WAV, not a real account.
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert/strict');
const root=path.resolve(__dirname,'..'),fixture=process.argv[2];
if(!fixture||!fs.existsSync(fixture))throw Error('Pass a public/fictitious WAV file.');
const html='<!doctype html><meta name="viewport" content="width=device-width"><script type="module">import {VoiceRecorder} from "/js/modules/features/voice/VoiceRecorder.js"; import {processLocalVoiceRecord} from "/js/modules/features/voice/VoiceLocalProcessing.js"; window.Recorder=VoiceRecorder; window.processLocal=processLocalVoiceRecord; window.ready=true;</script>';
const server=http.createServer((req,res)=>{
    const name=new URL(req.url,'http://fixture').pathname;
    if(name==='/fixture'){res.setHeader('Content-Type','text/html');return res.end(html);}
    if(name==='/speech.wav'){res.setHeader('Content-Type','audio/wav');return fs.createReadStream(fixture).pipe(res);}
    const file=path.resolve(root,'.'+(name==='/'?'/index.html':name));
    if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
    fs.stat(file,(err,stat)=>{if(err||!stat.isFile())return res.writeHead(404).end();res.setHeader('Content-Type',{'.js':'text/javascript','.wasm':'application/wasm','.json':'application/json','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'}[path.extname(file)]||'application/octet-stream');res.setHeader('Content-Length',stat.size);fs.createReadStream(file).pipe(res);});
});
(async()=>{
    let browser;
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    try {
        const {default:puppeteer}=await import('puppeteer-core');
        browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/snap/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required']});
        const page=await browser.newPage(),origin='http://127.0.0.1:'+server.address().port,external=[],errors=[];
        await page.setViewport({width:390,height:844});
        page.on('request',request=>{if(!request.url().startsWith(origin)&&!request.url().startsWith('blob:')&&!request.url().startsWith('data:'))external.push(request.url());});
        page.on('pageerror',error=>{errors.push(error.message);console.log('PAGE ERROR',error.message);});page.on('console',m=>console.log('PAGE',m.text().slice(0,300)));
        await page.goto(origin+'/fixture');await page.waitForFunction(()=>window.ready,{timeout:20000});console.log('FIXTURE READY');
        await page.evaluate(async()=>{window.wav=await(await fetch('/speech.wav')).arrayBuffer();});console.log('WAV READY');
        if(!process.env.LIVE_ONLINE_ONLY){await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js');await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('SW not ready')),45000))]);});await page.waitForFunction(()=>!!navigator.serviceWorker.controller,{timeout:45000});console.log('SW READY');}
        for(const offline of process.env.LIVE_ONLINE_ONLY?[false]:[false,true]){
            if(offline)await page.setOfflineMode(true);
            const result=await page.evaluate(async()=>{
                const ctx=new AudioContext(),dest=ctx.createMediaStreamDestination();
                const decoded=await ctx.decodeAudioData(window.wav.slice(0)),src=ctx.createBufferSource();
                src.buffer=decoded;src.connect(dest);await ctx.resume();
                const texts=[],statuses=[];let rec,active=true,output;
                try {
                    const finished=new Promise((resolve,reject)=>{rec=new window.Recorder({
                        mediaDevices:{getUserMedia:async()=>dest.stream},onLiveText:text=>{if(text)texts.push({text,recording:rec.recorder.state==='recording',ms:performance.now()-start});},
                        onLiveStatus:s=>{statuses.push(s);console.log('LIVE STATUS',s);},onComplete:resolve,onError:reject
                    });});
                    const start=performance.now();
                    await rec.start();console.log('CAPTURE READY');src.start();
                    while(!texts.length&&performance.now()-start<20000)await new Promise(resolve=>setTimeout(resolve,100));
                    if(!texts.length)throw Error('No live result: '+statuses.join('; '));
                    // Let the entire clip finish before ending the normal MediaRecorder.
                    await new Promise(resolve=>setTimeout(resolve,Math.max(0,decoded.duration*1000+500-(performance.now()-start))));
                    rec.stop();output=await finished;active=false;
                    const count=texts.length;await new Promise(resolve=>setTimeout(resolve,250));
                    if(count!==texts.length)throw Error('Live callback after stop');
                    console.log('CAPTURE STOPPED');const final=await window.processLocal({requestId:'asr-local:live-test',voiceEngine:'local',audio:output.audio});
                    return {first:texts[0],updates:texts.length,statuses,final:final.transcript,track:dest.stream.getTracks()[0].readyState};
                }finally{if(active)rec?.cancel();await ctx.close();}
            });
            assert(result.first.recording);assert(result.final.trim());assert.equal(result.track,'ended');
            assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
            console.log(offline?'OFFLINE':'ONLINE',JSON.stringify(result));
        }
    }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
