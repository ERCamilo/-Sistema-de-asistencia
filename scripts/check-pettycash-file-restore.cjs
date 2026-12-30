// Synthetic multi-profile integration: actual file download and restore, no remote writes.
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), assert=require('node:assert/strict'), zlib=require('node:zlib');
const root=path.resolve(__dirname,'..'), stores=['employees','positions','leaders','attendance','projects','payrollClosures','pettyCashProjects','pettyCashPeriods','pettyCashMovements','mainSyncOutbox','pettyCashOutbox'];
const result={checks:[],formats:[]}; const check=(label,fn)=>{try{fn();result.checks.push({label,status:'PASS'});}catch(e){result.checks.push({label,status:'FAIL',detail:e.message.slice(0,600)});} console.log(JSON.stringify(result.checks.at(-1)));};
const projection=(s)=>({
 employees:s.employees.filter(e=>e.id.startsWith('COLD-')).map(e=>({id:e.id,number:e.number,projectId:e.projectId,name:e.name,loans:e.loans||[]})).sort((a,b)=>a.id.localeCompare(b.id)),
 attendance:s.attendance.filter(x=>x.employeeId.startsWith('COLD-')).map(x=>({key:x.key||x.employeeId+'-'+x.date,employeeId:x.employeeId,projectId:x.projectId,date:x.date,present:x.present,hoursWorked:x.hoursWorked,overtimeHours:x.overtimeHours,notes:x.notes||''})).sort((a,b)=>a.key.localeCompare(b.key)),
 projects:s.projects.filter(p=>p.id.startsWith('PRJ-cold')).map(p=>({id:p.id,name:p.name,status:p.status})).sort((a,b)=>a.id.localeCompare(b.id)),
 positions:s.positions.filter(x=>x.id.startsWith('POS-cold')).map(x=>({id:x.id,projectId:x.projectId,name:x.name,hourlyRate:x.hourlyRate})).sort((a,b)=>a.id.localeCompare(b.id)),
 payrollClosures:s.payrollClosures.filter(x=>x.projectId?.startsWith('PRJ-cold')).sort((a,b)=>a.id.localeCompare(b.id)),
 pettyCashProjects:s.pettyCashProjects.filter(x=>x.id.startsWith('PC-cold')).map(x=>({id:x.id,name:x.name,projectId:x.projectId})),
 pettyCashPeriods:s.pettyCashPeriods.filter(x=>x.id.startsWith('PER-cold')).map(x=>({id:x.id,projectId:x.projectId,status:x.status})),
 pettyCashMovements:s.pettyCashMovements.filter(x=>x.id.startsWith('MOV-cold')).map(x=>({id:x.id,projectId:x.projectId,periodId:x.periodId,amount:x.amount,type:x.type,description:x.description})),
});
const read=page=>page.evaluate(async stores=>{const {default:db}=await import('/js/modules/services/IndexedDBService.js');await db.init();return Object.fromEntries(await Promise.all(stores.map(async x=>[x,await db.getAll(x)])));},stores);
const exportProjection=d=>projection({...d,attendance:Object.entries(d.attendance||{}).map(([key,v])=>({key,...v})),pettyCashProjects:d.pettyCash?.projects||[],pettyCashPeriods:d.pettyCash?.periods||[],pettyCashMovements:d.pettyCash?.movements||[]});
(async()=>{
 const {default:puppeteer}=await import('puppeteer-core');
 const server=http.createServer((req,res)=>{const file=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/\/$/,'/index.html')); if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;} const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png'};fs.readFile(file,(err,data)=>{if(err){res.writeHead(404).end();return;}res.setHeader('Content-Type',mime[path.extname(file)]||'text/plain');res.end(data);});});
 await new Promise(r=>server.listen(0,'127.0.0.1',r)); const origin='http://127.0.0.1:'+server.address().port;
 let browser; const blocked=new Set();
 try{
 browser=await puppeteer.launch({executablePath:'/snap/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--ignore-certificate-errors']});
 async function newProfile(){
  const context=await browser.createBrowserContext();const page=await context.newPage();
  await page.setViewport({width:1280,height:900}); await page.setRequestInterception(true);
  page.on('request',req=>{const u=new URL(req.url()); if(u.origin===origin||['data:','blob:'].includes(u.protocol)||(req.method()==='GET'&&['www.gstatic.com','fonts.googleapis.com','fonts.gstatic.com','cdn.jsdelivr.net','cdnjs.cloudflare.com','unpkg.com'].includes(u.hostname)))req.continue().catch(()=>{});else{blocked.add(u.hostname);req.abort().catch(()=>{});}});
  page.on('pageerror',e=>console.log('PAGEERR',e.message.slice(0,240)));
  await page.goto(origin+'/design.md');await page.evaluate(()=>{localStorage.setItem('onboardingCompleted','true');localStorage.setItem('asistencia_feature_projects','true');});
  return {context,page};
 }
 const src=await newProfile();const page=src.page;
 await page.evaluate(async()=>{
  localStorage.setItem('asistencia_default_project_id','PRJ-cold-A');localStorage.setItem('asistencia_active_project_id','PRJ-cold-A');
  const {default:db}=await import('/js/modules/services/IndexedDBService.js'); await db.init();
  const {buildPayrollClosure,buildPayrollClosureSnapshot}=await import('/js/modules/features/payroll/PayrollClosure.js');
  const {Employee}=await import('/js/modules/features/employees/Employee.js');
  const {Attendance}=await import('/js/modules/features/attendance/Attendance.js');
  const stamp=Date.parse('2026-12-21T12:00:00Z');
  await db.update('settings',{key:'app',companyName:'Laboratorio ficticio',regularHoursPerDay:8,schemaVersion:3,legacyNavigation:false});
  for(const suffix of ['A','B']){
    const id='PRJ-cold-'+suffix, pos='POS-cold-'+suffix;
    await db.update('projects',{id,name:'Obra ficticia '+suffix,status:'active',schemaVersion:1,createdAt:stamp,updatedAt:stamp});
    await db.update('positions',{id:pos,projectId:id,name:'Ayudante '+suffix,active:true,hourlyRate:100,updatedAt:stamp});
  }
  const ids=Array.from({length:90},(_,i)=>'COLD-A-'+String(i+1).padStart(3,'0'));
  const rows=ids.map((id,i)=>({_employeeId:id,_number:String(i+1).padStart(3,'0'),_employeeName:'Empleado ficticio '+i,_brutoOriginal:1000+i,_loans:100,monto:900+i}));
  const opts={projectId:'PRJ-cold-A',periodStart:'2026-12-04',periodEnd:'2026-12-21',closedAt:stamp,rows,loanSettlementBatchId:'BATCH-cold-old',paymentRefs:ids.map(id=>({employeeId:id,loanId:'L-'+id,paymentId:'PAY-'+id}))};
  const fp=JSON.stringify(buildPayrollClosureSnapshot(opts));const closure=buildPayrollClosure({...opts,fingerprint:fp});
  for(const [i,id] of ids.entries()) {
    const p={id:'PAY-'+id,amount:100,date:'2026-12-21',source:'payroll',payrollProjectId:'PRJ-cold-A',payrollClosureId:closure.id,payrollBatchId:'BATCH-cold-old',payrollPreviewFingerprint:fp};
    if(i===0)p.payrollBatchSnapshot={id:'BATCH-cold-old',previewFingerprint:fp};
    await db.update('employees',new Employee({id,number:String(i+1).padStart(3,'0'),name:'Empleado ficticio '+i,projectId:'PRJ-cold-A',positions:['POS-cold-A'],active:true,updatedAt:stamp,loans:[{id:'L-'+id,amount:1000,balance:900,payments:[p]}]}).toJSON());
  }
  const b1='COLD-B-001',b2='COLD-B-002';const rowsB=[b1,b2].map((id,i)=>({_employeeId:id,_number:String(i+1).padStart(3,'0'),_employeeName:'Empleado B '+i,_brutoOriginal:800,_loans:50,monto:750}));
  const ob={projectId:'PRJ-cold-B',periodStart:'2026-12-04',periodEnd:'2026-12-21',closedAt:stamp,rows:rowsB,loanSettlementBatchId:'BATCH-cold-new',paymentRefs:[b1,b2].map(id=>({employeeId:id,loanId:'L-'+id,paymentId:'PAY-'+id}))};
  const fpB=JSON.stringify(buildPayrollClosureSnapshot(ob)),cb=buildPayrollClosure({...ob,fingerprint:fpB});
  for(const [i,id] of [b1,b2].entries())await db.update('employees',new Employee({id,number:String(i+1).padStart(3,'0'),name:'Empleado B '+i,projectId:'PRJ-cold-B',positions:['POS-cold-B'],active:true,updatedAt:stamp,loans:[{id:'L-'+id,amount:500,balance:450,payments:[{id:'PAY-'+id,amount:50,date:'2026-12-21',source:'payroll',payrollProjectId:'PRJ-cold-B',payrollClosureId:cb.id,payrollBatchId:'BATCH-cold-new',payrollPreviewFingerprint:i===0?fpB:null,...(i===0?{payrollBatchSnapshot:{id:'BATCH-cold-new',previewFingerprint:fpB}}:{payrollPreviewFingerprintRef:'BATCH-cold-new'})}]}]}).toJSON());
  for (const c of [closure,cb])await db.update('payrollClosures',c);
  for(const [id,proj,date,h,ex] of [[ids[0],'PRJ-cold-A','2026-12-21',8,2],[b1,'PRJ-cold-B','2026-12-21',7,1],[b2,'PRJ-cold-B','2026-03-17',6,0],[ids[0],'PRJ-cold-A','2025-05-15',5.5,0.5]]){
    const a=new Attendance({employeeId:id,projectId:proj,date,present:true,hoursWorked:h,overtimeHours:ex,notes:'Marca simulada',updatedAt:stamp});await db.update('attendance',{key:a.key,...a.toJSON()});
  }
  await db.update('pettyCashProjects',{id:'PC-cold-B',projectId:'PRJ-cold-B',name:'Caja ficticia B',updatedAt:stamp});
  await db.update('pettyCashPeriods',{id:'PER-cold-B',projectId:'PC-cold-B',status:'closed',name:'Periodo ficticio',updatedAt:stamp});
  await db.update('pettyCashMovements',{id:'MOV-cold-B',projectId:'PC-cold-B',periodId:'PER-cold-B',amount:123.45,type:'expense',description:'Gasto de prueba',updatedAt:stamp});
 });
 await page.goto(origin,{waitUntil:'networkidle2',timeout:90000});await page.waitForFunction(()=>typeof window.downloadBackupNow==='function'&&typeof window.loadBackupFromFile==='function',{timeout:60000});
 await page.waitForFunction(async()=>{const {state}=await import('/js/modules/core/AppState.js');return state.isDataLoaded&&state.employees?.some(e=>e.id==='COLD-A-001');},{timeout:60000});
 const before=await read(page);
 const oldKey='COLD-A-001-2025-05-15';
 const source=await read(page);const expected=projection(source);
 const sourceMem=await page.evaluate(async k=>{const {state}=await import('/js/modules/core/AppState.js');return {oldLoaded:!!state.attendance[k],employees:state.employees.length,attendance:Object.keys(state.attendance).length}},oldKey);
 console.log('BASELINE',JSON.stringify({sourceMem,dbAttendance:source.attendance.length,retainedOld:before.attendance.some(a=>a.date==='2026-03-17'),employees:expected.employees.length,closures:expected.payrollClosures.length,pettyCash:expected.pettyCashMovements.length}));
 assert.equal(sourceMem.oldLoaded,false);assert.equal(expected.attendance.length,4);assert.equal(expected.employees.length,92);
 let normalFile;
 for (const compact of [false,true]){
   const out=await page.evaluate(async compact=>{
      const {setDeduplicatedBackupPreference}=await import('/js/modules/services/UnifiedBackupBuilder.js');setDeduplicatedBackupPreference(compact);
      const o=URL.createObjectURL, c=HTMLAnchorElement.prototype.click;let blob,name;
      URL.createObjectURL=b=>{blob=b;return o.call(URL,b)};HTMLAnchorElement.prototype.click=function(){name=this.download};
      try{await window.downloadBackupNow();if(!blob)throw Error('Export did not return file');return {name,base64:await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=reject;r.readAsDataURL(blob)})};}
      finally{URL.createObjectURL=o;HTMLAnchorElement.prototype.click=c}
   },compact);
   const bytes=Buffer.from(out.base64,'base64'), raw=JSON.parse(zlib.gunzipSync(bytes).toString());const format=compact?'compact':'normal';
   if(!compact)normalFile=bytes;
   const decoded=await page.evaluate(async raw=>{const {decodePortableBackup}=await import('/js/modules/services/PortableBackupCodec.js');return decodePortableBackup(raw);},raw);
   const ep=exportProjection(decoded.data);
   result.formats.push({format,bytes:bytes.length,name:out.name,encoding:raw.saBackupEncoding||'ordinary',manifest:decoded.backupManifest?.counts,mode:decoded.backupManifest?.mode});
   console.log('FORMAT',JSON.stringify(result.formats.at(-1)));
   check(format+' actual format',()=>assert.equal(Boolean(raw.saBackupEncoding),compact));
   check(format+' manifest complete',()=>assert.equal(decoded.backupManifest.mode,'complete'));
   for(const k of ['pettyCashProjects','pettyCashPeriods','pettyCashMovements'])check(format+' export '+k,()=>assert.deepEqual(ep[k],expected[k]));
   const dst=await newProfile(), p=dst.page;
   await p.goto(origin,{waitUntil:'networkidle2',timeout:90000});await p.waitForFunction(()=>typeof window.loadBackupFromFile==='function',{timeout:60000});
   const guard=await p.evaluate(async()=>{const {ownerStamp,canDrainOwner}=await import('/js/modules/services/OutboxOwner.js');const {auth}=await import('/js/modules/data/firebase.js');return {ownerStamp:ownerStamp(),canDrainOwner:canDrainOwner(),uid:auth.currentUser?.uid||null};}); console.log('DEST GUARD',JSON.stringify(guard)); assert.equal(guard.uid,null); assert.equal(guard.ownerStamp.ownerUid,null);
   const empty=projection(await read(p));check(format+' clean context',()=>assert.equal(empty.employees.length,0));
   await p.evaluate(({base64,name})=>window.loadBackupFromFile(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],name,{type:'application/gzip'})),out);
   await p.waitForSelector('#btn-restore-local',{visible:true,timeout:30000});
   const nav=p.waitForNavigation({waitUntil:'networkidle2',timeout:45000});
   await p.click('#btn-restore-local');await nav.catch(async e=>{console.log('RESTORE UI',await p.evaluate(()=>document.body.innerText.slice(-2500)));throw e;});
   const restored=await read(p), rp=projection(restored);
   for(const k of ['pettyCashProjects','pettyCashPeriods','pettyCashMovements'])check(format+' restore '+k,()=>assert.deepEqual(rp[k],expected[k]));
   check(format+' no outbox uploads',()=>{assert.equal(restored.mainSyncOutbox.length,0);assert.equal(restored.pettyCashOutbox.length,0)});
   await p.reload({waitUntil:'networkidle2'});const reloaded=projection(await read(p));check(format+' repeat reload no change',()=>assert.deepEqual(reloaded,rp));
   if(compact&&raw.saBackupEncoding){
     const corrupt={...raw,checksum:raw.checksum==='00000000'?'11111111':'00000000'}; const bad=zlib.gzipSync(JSON.stringify(corrupt)).toString('base64');
     const current=projection(await read(p));
     await p.evaluate(base64=>{window.__corruptErr=false;window.loadBackupFromFile(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'corrupt.json.gz',{type:'application/gzip'}),{onError:()=>{window.__corruptErr=true;}})},bad);
     await p.waitForFunction(()=>window.__corruptErr===true,{timeout:15000});
     const afterCorrupt=projection(await read(p));check('corrupt compact rejected without writes',()=>assert.deepEqual(afterCorrupt,current));
   }
   if(compact){
     const malformed={...decoded,data:{...decoded.data,pettyCash:{}}};
     const malformedData=zlib.gzipSync(JSON.stringify(malformed)).toString('base64');
     const baseline=projection(await read(p));
     await p.evaluate(base64=>window.loadBackupFromFile(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'bad-cash.json.gz',{type:'application/gzip'})),malformedData);
     await p.waitForSelector('#btn-restore-local',{visible:true});
     const errorObserved=new Promise(resolve=>{
         const listener=m=>{if(m.text().includes('Error aplicando backup')){p.off('console',listener);resolve(true);}};
         p.on('console',listener);setTimeout(()=>{p.off('console',listener);resolve(false)},10000);
     });
     await p.click('#btn-restore-local');
     const errored=await errorObserved;
     check('malformed FILE rejected',()=>assert.equal(errored,true));
     const afterBad=projection(await read(p));
     check('malformed FILE preserved previously restored records',()=>assert.deepEqual(afterBad,baseline));
   }
   await dst.context.close();
 }
 const baseRaw=zlib.gunzipSync(normalFile).toString();
 const full=await newProfile(), f=full.page;
 await f.goto(origin,{waitUntil:'networkidle2',timeout:90000});await f.waitForFunction(()=>typeof window.confirmImportFull==='function',{timeout:60000});
 await f.evaluate(async()=>{const ctl=await import('/js/modules/features/export/ExportController.js');ctl.openImportFullModal();});
 await f.waitForSelector('.import-full-dialog',{visible:true});
 await f.evaluate(async raw=>{const ctl=await import('/js/modules/features/export/ExportController.js');ctl.setImportFullText(raw);ctl.confirmImportFull();},baseRaw);
 const nav=f.waitForNavigation({waitUntil:'networkidle2',timeout:45000});await f.click('[data-app-fn="applyConfirmedFullImport"]');await nav;
 const fr=projection(await read(f));for(const key of ['pettyCashProjects','pettyCashPeriods','pettyCashMovements'])check('FULL text restore '+key,()=>assert.deepEqual(fr[key],expected[key]));
 await full.context.close();
 const tabs=await browser.createBrowserContext(), tabA=await tabs.newPage(),tabB=await tabs.newPage();
 for(const tab of [tabA,tabB]){
   await tab.setRequestInterception(true);
   tab.on('request',req=>{const u=new URL(req.url());if(u.origin===origin||['data:','blob:'].includes(u.protocol)||(req.method()==='GET'&&['www.gstatic.com','fonts.googleapis.com','fonts.gstatic.com','cdn.jsdelivr.net','cdnjs.cloudflare.com','unpkg.com'].includes(u.hostname)))req.continue().catch(()=>{});else{blocked.add(u.hostname);req.abort().catch(()=>{});}});
 }
 await tabA.goto(origin+'/design.md');await tabB.goto(origin+'/design.md');
 await tabA.evaluate(async()=>{
    const {default:db}=await import('/js/modules/services/IndexedDBService.js');await db.init();
    await db.update('pettyCashMovements',{id:'existing',amount:17});
    const {PettyCashStore}=await import('/js/modules/features/pettycash/PettyCashStore.js');
    const {bindAuthOwner}=await import('/js/modules/services/OutboxOwner.js');bindAuthOwner(()=>null);
    window.__oldRestore=PettyCashStore.prepareLocalRestore({projects:[],periods:[],movements:[{id:'stale',amount:99}]});
 });
 const initiallyCurrent=await tabA.evaluate(()=>window.__oldRestore.isCurrent());
 check('real two-tab detached restore initially allowed',()=>assert.equal(initiallyCurrent,true));
 await tabB.evaluate(()=>localStorage.setItem('asistencia_dataset_replaced_v1',JSON.stringify({tab:'another-real-tab',nonce:'token-B',at:Date.now(),reason:'replace-in-progress'})));
 const actualCrossTab=await tabA.evaluate(async()=>{
    const {default:db}=await import('/js/modules/services/IndexedDBService.js');
    let rejected=false;try{await db.saveState({employees:[],positions:[],leaders:[],attendance:{},settings:{}},{clearFirst:true,pettyCashRestore:window.__oldRestore,entityScope:{enabled:false}});}catch(_){rejected=true}
    return {rejected, records:await db.getAll('pettyCashMovements')};
 });
 check('real two-tab shared token rejects stale restore',()=>assert.deepEqual(actualCrossTab,{rejected:true,records:[{id:'existing',amount:17}]}));
 const newAttempt=await tabA.evaluate(async()=>{
    const {default:db}=await import('/js/modules/services/IndexedDBService.js');
    const {PettyCashStore}=await import('/js/modules/features/pettycash/PettyCashStore.js');
    const {bindAuthOwner}=await import('/js/modules/services/OutboxOwner.js');bindAuthOwner(()=>null);
    const restore=PettyCashStore.prepareLocalRestore({projects:[],periods:[],movements:[{id:'stale2',amount:99}]});
    let rejected=false;try{await db.saveState({employees:[],positions:[],leaders:[],attendance:{},settings:{}},{clearFirst:true,pettyCashRestore:restore,entityScope:{enabled:false}});}catch(_){rejected=true}
    return {rejected, records:await db.getAll('pettyCashMovements')};
 });
 check('fresh bound tab cannot restore during cloud replacement',()=>assert.deepEqual(newAttempt,{rejected:true,records:[{id:'existing',amount:17}]}));
 await tabs.close();
 await src.context.close();
 }finally{result.blockedHosts=[...blocked];console.log('SUMMARY',JSON.stringify({passed:result.checks.filter(c=>c.status==='PASS').length,failed:result.checks.filter(c=>c.status==='FAIL').length}));if(result.checks.some(c=>c.status==='FAIL'))process.exitCode=1;if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1});
