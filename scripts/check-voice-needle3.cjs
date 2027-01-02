// Needle 3 text-only probe: no actual business functions, no cloud fallback.
// Requires the pinned cactus.js, cactus.wasm and needle3.cact files.
// Run: node scripts/check-voice-needle3.cjs /path/to/verified-files
const fs=require('fs'),http=require('http'),path=require('path'),crypto=require('crypto');
if(!process.argv[2])throw Error('Provide the isolated directory of verified assets.');
const DIR=path.resolve(process.argv[2]);
const hashes={
 'cactus.js':'5c86183d227d5a4a82f7cc80079fff3d85543841c7086a357953218a4a7f0912',
 'cactus.wasm':'97e7cd983709da956bd9a9baf53ca452d4c82c78a128ca04ec5676310e554b39',
 'needle3.cact':'c9d915eca282ed42d1a09b143b592adb4cc6744ffe2d294adf5cfc5548170c38'
};
for(const [file,hash] of Object.entries(hashes)){
 if(crypto.createHash('sha256').update(fs.readFileSync(path.join(DIR,file))).digest('hex')!==hash)throw Error('Unexpected asset hash: '+file);
}
const files={'/cactus.js':'text/javascript','/cactus.wasm':'application/wasm','/needle3.cact':'application/octet-stream'};
const server=http.createServer((req,res)=>{if(req.url==='/favicon.ico')return res.writeHead(204).end();if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end('<script src="/cactus.js"></script>');}if(!files[req.url])return res.writeHead(404).end();res.setHeader('Content-Type',files[req.url]);fs.createReadStream(DIR+req.url).pipe(res);});
(async()=>{
  let browser;await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
    const {default:puppeteer}=await import('puppeteer-core');
    browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/snap/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
    const page=await browser.newPage(),origin='http://127.0.0.1:'+server.address().port;
    await page.setRequestInterception(true);page.on('request',r=>{if(r.url().startsWith(origin))r.continue();else r.abort();});
    page.on('console',m=>console.log('WEB',m.text().slice(0,300)));
    await page.goto(origin);
    const results=await page.evaluate(async()=>{
      const M=await createCactus({locateFile:f=>'/'+f});
      const bytes=new Uint8Array(await (await fetch('/needle3.cact')).arrayBuffer());
      const p=M._malloc(bytes.length);M.HEAPU8.set(bytes,p);
      let loaded;try{loaded=M._cactus_load(p,BigInt(bytes.length));}catch(e){if(!(e instanceof TypeError))throw e;loaded=M._cactus_load(p,bytes.length,0);}
      M._free(p);
      const api=(name,ret,types,values)=>M.ccall(name,ret,types,values);
      const err=()=>api('cactus_last_error','string',[],[]);
      console.log('load='+loaded+' models='+M._cactus_models()+' error='+err());if(loaded<0||!(M._cactus_models()&1))throw Error('load '+loaded+' '+err());
      const functionDef=(name,description,properties,required)=>({type:'function',function:{name,description,parameters:{type:'object',properties,required}}});
      const str={type:'string'},num={type:'number'};
      const tools=[
        functionDef('find_employee','Find an employee by name',{employee:str},['employee']),
        functionDef('create_loan','Draft a loan of the specified amount in Dominican pesos for an employee',{employee:str,amount:num},['employee','amount']),
        functionDef('create_note','Draft a text note about an employee',{employee:str,note:str},['employee','note']),
        functionDef('mark_present','Mark an employee present for attendance',{employee:str},['employee']),
        functionDef('record_payment','Draft a repayment of the specified amount in pesos on an employee loan',{employee:str,amount:num},['employee','amount'])
      ];
      const sys='Interpret user requests in Spanish or English. Only propose explicitly requested calls. Never guess an employee, amount or action.';
      const rc=api('cactus_init','number',['string','string','number'],[sys,JSON.stringify(tools),0]);console.log('load='+loaded+' init='+rc+' error='+err());
      if(rc<0)throw Error('init: '+err());
      const inputs=['Busca a Ana Pérez.','Préstamo Erlin 500 pesos.','Crea un préstamo de quinientos pesos a Ana.','Deja una nota a Pedro: llegó tarde.','Marca presentes a Juan, Carlos y Miguel.','Pon un préstamo de 500 pesos a Erlin y deja una nota a Pedro que llegó tarde.','Registra un abono de 250 pesos a Luis y marca presente a Ana.','No le hagas un préstamo a Ana.','Crea un préstamo a Pedro.','¿Qué tiempo hará mañana?', 'Find employee Ana.', 'Make a 500 peso loan to Erlin.'];
      const out=M._malloc(65536),rows=[];
      for(const input of inputs){
        M._cactus_reset();const init=api('cactus_init','number',['string','string','number'],[sys,JSON.stringify(tools),0]);if(init<0)throw Error(err());
        const start=performance.now();
        const n=api('cactus_complete','number',['string','number','number','number','number','number'],[input,0,0,512,out,65536]);
        const response=M.UTF8ToString(out);
        rows.push({input,ms:Math.round(performance.now()-start),n,response:n<0?err():response}); 
        console.log(input+' -> '+rows.at(-1).response.slice(0,800));
      }
      M._free(out);
      return rows;
    });
    console.log('RESULTS',JSON.stringify(results));
  }finally{await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
