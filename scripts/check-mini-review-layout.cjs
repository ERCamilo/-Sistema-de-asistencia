#!/usr/bin/env node
// Real shipped modal/CSS, synthetic attendance, no external services.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const ROOT = path.resolve(__dirname, '..');
let phase = 'inicio de Chromium';
const styles = [...fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)].map(m => `<link rel="stylesheet" href="/${m[1]}">`).join('');
const names = fs.readFileSync(path.join(ROOT, 'js/modules/data/firebase.js'), 'utf8').match(/export\s*\{([\s\S]*?)\}/)[1].replace(/\/\/[^\n]*/g, '').split(',').map(n => n.trim()).filter(Boolean);
const stub = names.map(n => n === 'auth' ? 'export const auth={currentUser:null};' : `export const ${n}=()=>{};`).join('\n');
const fixture = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}<title>Revisión de Mini</title></head><body><main><h1>Prueba de revisión</h1></main><script type="module">
import {MiniAttendanceImportModal} from '/js/modules/ui/modals/MiniAttendanceImportModal.js';
import {Modal} from '/js/modules/components/Modal.js';
import {assertRevisionesWriteScope,assertRevisionesForcePayrollOpen} from '/js/modules/features/attendance/RevisionesExcelImport.js';
import {createMultiDayAttendanceResolver} from '/js/modules/features/attendance/MultiDayAttendanceResolver.js';
const date='2026-10-21', project='layout-project';
const employees=Array.from({length:20},(_,i)=>({id:'emp-'+i,number:String(i+1),name:'Empleado de prueba '+(i+1),positions:['pos'],active:true,projectId:project}));
const positions=[{id:'pos',name:'Albañil'}];
window.showNotification=()=>{};
window.rosterRequests=0;window.openP2PRosterTransfer=async()=>{window.rosterRequests++;};
window.draw=(view='consolidation',profile=true)=>{
 window.modal?.close();
 const modal=new MiniAttendanceImportModal({employees,positions,attendance:{},saProjectId:project,importMode:view==='paste'?'paste':'connected',connectedReviewMode:'compare',proposedDate:date,confirmImportDates:()=>true,applyPlan:async plan=>({appliedCount:plan.writes.length,keptCount:0,writtenKeys:plan.writes.map(w=>w.key)})});
 window.modal=modal;
 if(view==='paste') {modal.source='001. Empleado de prueba 1 *8h*';modal.analyze();modal.confirmDate();modal.startReview();}
 else {
  const items=Array.from({length:5},(_,i)=>({id:'unresolved-'+i,saProjectId:project,workDate:date,saEmployeeId:null,status:'identity_conflict',normalHours:8,overtimeHours:0,displayName:i===0?'Nombre de empleado largo para revisar':'Empleado nuevo '+i,displayNumber:String(401+i),sources:[{miniLocalId:'mini-'+i,sourceId:'source',deviceId:'Mini Norte',rawDeviceId:'mini-norte',sourcePeerId:'mini-norte',sourcePeerName:'Mini Norte',number:String(401+i),name:'Empleado nuevo '+i,normalHours:8,overtimeHours:0,status:'present',workDate:date,...(profile?{positionName:'Albañil',dailySalary:1200}:{})}]}));
  const consolidation={saProjectId:project,workDates:[date],devices:['Mini Norte'],contributingSubmissions:[],items,summary:{totalItems:5,resolvedCount:0,unresolvedIdentityCount:5,hoursConflictCount:0}};
  modal.consolidatedResult=consolidation;
  modal.multiDayResolver=createMultiDayAttendanceResolver({consolidation,employees,positions,attendance:{},saProjectId:project,stage:'mini'});
  modal.connectedView='consolidation';
 }
 modal.open();
};
window.drawExcel=()=>{
 window.modal?.close();
 const dates=[date,'2026-10-22','2026-10-23'];
 const scope={enabled:true,projectId:project,defaultProjectId:'another'};
 const attendance={
  ['emp-0-'+dates[0]]:{employeeId:'emp-0',date:dates[0],projectId:project,hoursWorked:8,overtimeHours:0,present:true,selectedPosition:'pos'},
  ['emp-1-'+dates[1]]:{employeeId:'emp-1',date:dates[1],projectId:'another',hoursWorked:9,overtimeHours:0,present:true,selectedPosition:'pos'}
 };
 const items=[[0,0],[1,1],[2,1],[3,2]].map(([i,d])=>({
  id:'excel-'+i,saEmployeeId:'emp-'+i,displayNumber:String(i+1),displayName:employees[i].name,
  workDate:dates[d],normalHours:8,overtimeHours:0,sources:[]
 }));
 window.excelWrites=[];window.excelWrittenRecords=[];
 window.showConfirm=options=>Modal.confirm(options);
 const modal=new MiniAttendanceImportModal({employees,positions,attendance,saProjectId:project,entityScope:scope,
  importMode:'document',proposedDate:date,actorUid:'layout-user',guardRevisionesExcel:async({plan,forceCandidate}={})=>{if(forceCandidate)assertRevisionesForcePayrollOpen(forceCandidate,[],scope);assertRevisionesWriteScope(plan,{employees,attendance,scope});return {employees,positions};},
  confirmImportDates:()=>true,applyPlan:async plan=>{window.excelWrittenRecords.push(...plan.writes);window.excelWrites.push(...plan.writes.map(w=>w.key));return {appliedCount:plan.writes.length,keptCount:plan.keptKeys.length};}});
 window.modal=modal;modal.open();modal.prepareRevisionesDateSelection({fromRevisionesExcel:true,sourceProjectId:project,saProjectId:project,items,sumRevisionesOvertime:true});
};
window.drawExcelDetail=(count=20)=>{
 window.modal?.close();
 const scope={enabled:true,projectId:project,defaultProjectId:project};
 const attendance=Object.fromEntries(employees.map(e=>[e.id+'-'+date,{employeeId:e.id,date,projectId:project,hoursWorked:8,overtimeHours:0,present:true,selectedPosition:'pos'}]));
 const items=employees.slice(0,count).map((e,i)=>({id:'detail-'+i,saEmployeeId:e.id,displayNumber:e.number,displayName:e.name,workDate:date,normalHours:9,overtimeHours:0,sources:[]}));
 const modal=new MiniAttendanceImportModal({employees,positions,attendance,saProjectId:project,entityScope:scope,
  importMode:'document',proposedDate:date,guardRevisionesExcel:async()=>({employees,positions}),
  confirmImportDates:()=>true,applyPlan:async plan=>({appliedCount:plan.writes.length,keptCount:plan.keptKeys.length})});
 window.modal=modal;window.completedDayWrites=0;modal.applyPlan=async plan=>{window.completedDayWrites+=plan.writes.length;return {appliedCount:plan.writes.length,keptCount:plan.keptKeys.length};};modal.open();modal.prepareRevisionesDateSelection({fromRevisionesExcel:true,sourceProjectId:project,saProjectId:project,items,sumRevisionesOvertime:true});
};
window.drawExcelNormalize=(merge)=>{
 window.modal?.close();
 const scope={enabled:true,projectId:project,defaultProjectId:project}, dates=[date,'2026-10-22'];
 const attendance={
   ['emp-0-'+date]:{employeeId:'emp-0',date,projectId:project,hoursWorked:merge?8:9,overtimeHours:merge?1:0,present:true,selectedPosition:'pos'},
   ['emp-1-'+date]:{employeeId:'emp-1',date,projectId:project,hoursWorked:8,overtimeHours:0,present:true,selectedPosition:'pos'}
 };
 const items=[[0,0,8,1],[1,0,9,0],[1,1,9,0]].map(([i,d,n,e])=>({
   id:'normal-'+i+'-'+d,saEmployeeId:'emp-'+i,displayNumber:String(i+1),displayName:employees[i].name,workDate:dates[d],normalHours:n,overtimeHours:e,sources:[]
 }));
 window.normalizedWrites=[];
 const modal=new MiniAttendanceImportModal({employees,positions,attendance,saProjectId:project,entityScope:scope,
   importMode:'document',proposedDate:date,guardRevisionesExcel:async()=>({employees,positions}),confirmImportDates:()=>true,
   applyPlan:async plan=>{window.normalizedWrites.push(...plan.writes);return {appliedCount:plan.writes.length,keptCount:plan.keptKeys.length};}});
 window.modal=modal;modal.open();modal.prepareRevisionesDateSelection({fromRevisionesExcel:true,sourceProjectId:project,saProjectId:project,items,sumRevisionesOvertime:merge});
};
window.drawExcelZero=()=>{
 window.modal?.close();
 const scope={enabled:true,projectId:project,defaultProjectId:project};
 const attendance=Object.fromEntries([0,2].map(i=>['emp-'+i+'-'+date,{employeeId:'emp-'+i,date,projectId:project,hoursWorked:8,overtimeHours:0,present:true,selectedPosition:'pos'}]));
 const roster=employees.slice(0,4).map(e=>({saEmployeeId:e.id,displayNumber:e.number,displayName:e.name}));
 const items=roster.slice(0,2).map((e,i)=>({...e,id:'zero-'+i,workDate:date,normalHours:0,overtimeHours:0,sources:[]}));
 window.zeroWrites=[];
 const modal=new MiniAttendanceImportModal({employees,positions,attendance,saProjectId:project,entityScope:scope,
  importMode:'document',proposedDate:date,guardRevisionesExcel:async()=>({employees,positions}),confirmImportDates:()=>true,
  applyPlan:async plan=>{window.zeroWrites.push(...plan.writes);return {appliedCount:plan.writes.length,keptCount:plan.keptKeys.length};}});
 window.modal=modal;modal.open();modal.prepareRevisionesDateSelection({fromRevisionesExcel:true,sourceProjectId:project,saProjectId:project,items,roster,sumRevisionesOvertime:true});
};
window.draw();window.ready=true;
</script></body></html>`;
(async()=>{
 const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://fixture').pathname;
  if(pathname==='/fixture'){res.setHeader('Content-Type','text/html');return res.end(fixture);}
  if(pathname==='/js/modules/data/firebase.js'){res.setHeader('Content-Type','text/javascript');return res.end(stub);}
  const file=path.resolve(ROOT,'.'+decodeURIComponent(pathname));
  if(!file.startsWith(ROOT+path.sep)) return res.writeHead(403).end();
  fs.readFile(file,(error,data)=>{if(error)return res.writeHead(404).end();res.setHeader('Content-Type',{'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'}[path.extname(file)]||'application/octet-stream');res.end(data);});
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try {
  const {default:puppeteer}=await import('puppeteer-core');
  browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const page=await browser.newPage();const errors=[];page.on('pageerror',error=>{errors.push(error.message);console.error('Error de página:',error.message);});
  await page.setRequestInterception(true);page.on('request',r=>new URL(r.url()).hostname==='127.0.0.1'?r.continue():r.abort());
  await page.goto('http://127.0.0.1:'+server.address().port+'/fixture');await page.waitForFunction(()=>window.ready);
  await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});
  for(const width of [1440,1024,820,640,390,320]) {
   await page.setViewport({width,height:900});
   for(const profile of [true,false]) {
    phase = `vínculo ${width}px, perfil ${profile}`;
    await page.evaluate(profile=>window.draw('consolidation',profile),profile);
    await page.waitForFunction(()=>document.querySelectorAll('.mini-attendance-review-overlay').length===1);
    await page.waitForSelector('[data-mini-unresolved-identity]');
    // Also reproduce a 640px desktop modal, where viewport media queries cannot help.
    if(width===1440) await page.$eval('[data-modal-container]',el=>{
     el.style.setProperty('max-width','640px','important');
     el.style.setProperty('width','640px','important');
    });
    await new Promise(resolve=>setTimeout(resolve,350));
    const layout=await page.evaluate(()=>{
     const rect=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
     return [...document.querySelectorAll('[data-mini-unresolved-identity]')].map(row=>({row:rect(row),picker:rect(row.querySelector('.mini-employee-combobox-trigger')),controls:[...row.querySelectorAll('button')].filter(el=>el.getBoundingClientRect().height&&el.closest('.mini-employee-combobox-panel')===null).map(el=>({text:el.textContent,rect:rect(el)}))}));
    });
    for(const row of layout) {
     assert.ok(row.picker.width>=Math.min(200,row.row.width-1),`Selector comprimido a ${width}: ${JSON.stringify(row)}`);
     for(const control of row.controls) {
      const r=control.rect;
      assert.ok(r.x>=row.row.x-1&&r.right<=row.row.right+1,`Fuera de tarjeta a ${width}: ${JSON.stringify(control)}`);
      assert.ok(r.height>=44,`Acción pequeña: ${JSON.stringify(control)}`);
      assert.ok(r.width>=44,`Acción estrecha: ${JSON.stringify(control)}`);
     }
     for(let i=0;i<row.controls.length;i++)for(let j=i+1;j<row.controls.length;j++) {
      const a=row.controls[i].rect,b=row.controls[j].rect;
      assert.ok(a.right<=b.x+1||b.right<=a.x+1||a.bottom<=b.y+1||b.bottom<=a.y+1,`Controles solapados a ${width}: ${JSON.stringify(row.controls)}`);
     }
    }
    const first='[data-mini-unresolved-identity="unresolved-0"]';
    assert.equal(await page.$$eval(first+' [data-mini-action="create-from-attendance"]',els=>els.length),profile?1:0);
    await page.click(first+' [data-mini-employee-trigger]');
    await page.type(first+' .mini-employee-search','Empleado de prueba 2');
    const picker=await page.$eval(first+' .mini-employee-combobox-panel',el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth}));
    assert.ok(picker.width>=Math.min(200,layout[0].row.width-1)&&picker.scroll<=picker.client+1,`Panel: ${JSON.stringify(picker)}`);
    const option=await page.$(first+' [data-mini-employee-option="emp-1"]');await option.click();
    assert.equal(await page.$eval(first+' [data-mini-action="resolve-identity"]',el=>el.disabled),false);
    const selected=await page.$eval(first+' [data-mini-employee-trigger]',el=>el.textContent);
    assert.ok(selected.includes('Empleado de prueba 2'));
    const bottomRegister=await page.$('[data-mini-unresolved-identity="unresolved-4"] [data-mini-action="register-mini-employee"]');
    await bottomRegister.evaluate(el=>el.scrollIntoView({block:'center'}));
    const before=await page.evaluate(()=>window.rosterRequests);await bottomRegister.click();
    assert.equal(await page.evaluate(()=>window.rosterRequests),before+1,'El pie no tapa la última acción');
    await page.$eval(first,el=>el.scrollIntoView({block:'start'}));
    if(process.env.MINI_REVIEW_SCREENSHOT_DIR&&profile){fs.mkdirSync(process.env.MINI_REVIEW_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.MINI_REVIEW_SCREENSHOT_DIR,'mini-review-'+width+'.png'),fullPage:true});}
    console.log('PASS '+width+'px, perfil '+profile+': selector, botones, panel y selección sin solapamiento');
   }
  }
  for(const [width, height, dialogWidth] of [[1440,900], [1024,600,480], [800,500], [640,600], [390,844], [320,640]]) {
   phase = `editor individual ${width}×${height}${dialogWidth ? ` (modal ${dialogWidth}px)` : ''}`;
   await page.setViewport({width,height});await page.evaluate(()=>window.draw('paste'));
   await page.waitForFunction(()=>document.querySelectorAll('.mini-attendance-review-overlay').length===1);
   await page.waitForSelector('.mini-import-connected-view-sa-comparison');
   if (dialogWidth) await page.$eval('[data-modal-container]', (el, size) => {
    el.style.setProperty('width', `${size}px`, 'important');
   }, dialogWidth);
   await assertReadableReviewChrome(page);
   const screenshotDir = process.env.MINI_REVIEW_SCREENSHOT_DIR;
   if (screenshotDir) await page.screenshot({path:path.join(screenshotDir, `mini-comparison-${width}.png`)});
   if (width === 320) {
    const stats = await page.$$eval('[data-mini-executive-status] .mini-summary-tile', tiles =>
     tiles.map(tile => tile.getBoundingClientRect().top));
    assert.ok(stats.length >= 2 && Math.abs(stats[0] - stats[1]) < 1, 'Los indicadores de comparación comparten fila');
   }
   await page.locator('[data-mini-action="review-text-detail"]').click();
   await page.waitForSelector('.mini-import-individual-review');
   assert.equal(await page.$('.mini-import-connected-view-sa-comparison'),null);
   await assertReadableReviewChrome(page);
   if (screenshotDir) await page.screenshot({path:path.join(screenshotDir, `mini-individual-${width}.png`)});
   const pickerTrigger='[data-mini-review-unit] [data-mini-employee-trigger]';
   await page.locator(pickerTrigger).click();
   const recommended='[data-mini-review-unit] [data-mini-recommended-section] [data-mini-employee-option="emp-0"]';
   await page.waitForSelector(recommended,{visible:true});
   assert.match(await page.$eval(recommended,el=>el.innerText),/Nombre exacto/);
   await page.locator('[data-mini-review-unit] .mini-employee-search').fill('Empleado de prueba 1');
   await page.locator(recommended).click();
   assert.equal(await page.$eval('[data-mini-employee]',el=>el.value),'emp-0');
   await page.$eval('[data-mini-position-normal]',el=>{el.value='9';el.dispatchEvent(new Event('input',{bubbles:true}));});
   assert.equal(await page.$eval('[data-mini-action="confirm-unit"]',el=>el.disabled),false);
   // The narrow viewport may have the confirmation below the fold.
   await page.$eval('[data-mini-action="confirm-unit"]',el=>el.scrollIntoView({block:'center'}));
   await page.locator('[data-mini-action="confirm-unit"]').click();
   await page.waitForSelector('[data-mini-adjusted-allocation]');
   // Inspect the completed queue without reopening the row for editing.
   await page.evaluate(()=>{window.modal.reviewStep='individual';window.modal.individualReviewMode='queue';window.modal.render();});
   await page.waitForSelector('.mini-import-review-navigation');
   const footerLayout=await page.$eval('.mini-import-review-navigation',el=>{
    const r=el.getBoundingClientRect();
    return {right:r.right,left:r.left,buttons:[...el.querySelectorAll('button')].map(b=>{
     const br=b.getBoundingClientRect();return {label:b.textContent,right:br.right,left:br.left,height:br.height};
    })};
   });
   for(const b of footerLayout.buttons) {
    assert.ok(b.left>=footerLayout.left-1&&b.right<=footerLayout.right+1&&b.height>=44,
     `Navegación cortada a ${width}: ${JSON.stringify(footerLayout)}`);
   }
   await page.locator('[data-mini-action="back-review"]').click();
   await page.waitForSelector('[data-mini-adjusted-allocation]');
   assert.ok((await page.$eval('[data-mini-adjusted-allocation]',el=>el.textContent)).includes('9h'));
   await page.locator('[data-mini-action="review-text-detail"]').click();
   await page.waitForSelector('.mini-import-individual-review');
   await page.locator('[data-mini-action="back-review"]').click();
   await page.waitForSelector('.mini-import-connected-view-sa-comparison');
   const size=await page.$eval('[data-modal-container]',el=>({width:el.clientWidth,scroll:el.scrollWidth}));
   assert.ok(size.scroll<=size.width+1,`Texto desborda a ${width}: ${JSON.stringify(size)}`);
   const accessibility=await page.evaluate(async()=>{
    const result=await axe.run('.mini-attendance-review-overlay',{runOnly:{type:'rule',values:['label','button-name','aria-allowed-attr','aria-required-attr','aria-valid-attr-value']}});
    return result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}));
   });
   assert.deepEqual(accessibility,[],'Etiquetas y atributos accesibles');
   console.log('PASS '+phase+': texto → comparación compartida → revisión individual → comparación');
  }
  for(const width of [852,828,640,390,320]) {
   phase=`pie Excel ${width}px`;
   await page.setViewport({width,height:900});
   await page.evaluate(()=>window.draw('paste'));
   // A closing modal from the previous viewport can still have a footer at
   // scale(.9). Wait for it to exit before testing the current modal.
   await page.waitForFunction(()=>document.querySelectorAll('.mini-attendance-review-overlay').length===1);
   await page.waitForSelector('.mini-import-connected-view-sa-comparison');
   await page.locator('[data-mini-action="review-text-detail"]').click();
   await page.waitForSelector('.mini-import-individual-review');
   // This assertion isolates geometry of the summary footer. The real pointer
   // interaction is already exercised by the editor loop above.
   await page.$eval('[data-mini-action="confirm-unit"]',el=>el.click());
   await page.waitForSelector('[data-mini-adjusted-allocation], .mini-import-connected-view-sa-comparison');
   await page.evaluate(()=>{
    const modal=window.modal;
    const date=modal.draft.confirmedDate;
    modal.connectedReview={consolidation:{fromRevisionesExcel:true},dates:[date,'2026-10-22'],index:0,appliedDates:new Set(),skippedDates:new Set()};
    modal.excelDayNotice='21/10/2026: 11 jornadas guardadas.';
    modal.showFinalSummary();
   });
   await page.waitForSelector('.mini-import-excel-footer-actions');
   // The modal enters at scale(.9). Measure the final CSS geometry after
   // its opening transform, not a transient scaled-down frame.
   await page.waitForFunction(()=>{
    const shell=window.modal.modal?.element?.querySelector('[data-modal-container]');
    if(!shell || !shell.classList.contains('modal-visible')) return false;
    const transform=getComputedStyle(shell).transform;
    return !shell.getAnimations().some(animation=>animation.playState==='running') &&
     (transform==='none'||Math.abs(new DOMMatrixReadOnly(transform).a-1)<.001);
   });
   const layout=await page.evaluate(()=>{
    const el=window.modal.host.querySelector('.mini-import-excel-footer-actions');
    const r=el.getBoundingClientRect(),b=el.lastElementChild.getBoundingClientRect();
    return {right:r.right,buttonRight:b.right,height:b.height,width:r.width};
   });
   assert.ok(Math.abs(layout.right-layout.buttonRight)<=1 && layout.height>=44,`Botón sin alinear a ${width}: ${JSON.stringify(layout)}`);
   console.log('PASS '+width+'px: Aplicar y continuar al extremo derecho');
  }
  for(const width of [1280,390,320]) {
   phase='selector Excel '+width+'px';
   await page.setViewport({width,height:900});await page.evaluate(()=>window.drawExcel());
   await page.waitForSelector('[data-mini-excel-date-row]');
   await page.waitForFunction(()=>{
    const shell=window.modal.modal?.element?.querySelector('[data-modal-container]');
    return shell?.classList.contains('modal-visible') && !shell.getAnimations().some(a=>a.playState==='running');
   });
   const selection=await page.$$eval('[data-mini-excel-date-row]',els=>els.map(el=>{
    const r=el.getBoundingClientRect();return {text:el.textContent,checked:el.querySelector('input').checked,overflow:el.scrollWidth>el.clientWidth+1,height:r.height};
   }));
   assert.equal(selection.length,3);
   assert.match(selection[0].text,/Coincide/);assert.equal(selection[0].checked,false);
   assert.match(selection[1].text,/1 de otra obra/);assert.equal(selection[1].checked,true);
   assert.ok(selection.every(row=>!row.overflow&&row.height>=44),JSON.stringify(selection));
   const diagnostic='.mini-import-excel-diagnostics';
   await page.locator(diagnostic+' > summary').click();
   assert.match(await page.$eval(diagnostic,el=>el.innerText),/N.º 2.*Otra obra: 9 h normales.*Obra registrada: another/s);
   const lastDate='[data-mini-excel-date="2026-10-23"]';
   await page.$eval(lastDate,el=>el.scrollIntoView({block:'center'}));
   assert.equal(await page.$eval(lastDate,el=>{
    const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    return hit===el||el.closest('label')?.contains(hit);
   }),true,'El pie no debe tapar la última fecha');
   await page.locator(lastDate).click();
   assert.equal(await page.$eval(lastDate,el=>el.checked),false);
   await page.locator('[data-mini-action="excel-dates-continue"]').click();
   const inspect='[data-mini-action="review-foreign-record"]';
   await page.waitForSelector(inspect,{visible:true});
   await page.$eval(inspect,el=>el.scrollIntoView({block:'center'}));
   await page.locator(inspect).click();
   await page.waitForSelector('[data-mini-review-unit]');
   assert.equal(await page.$('[data-mini-attendance-source]'),null,'No se debe comparar la asistencia de otra obra');
   assert.equal(await page.$eval('[data-mini-action="confirm-unit"]',el=>el.disabled),true);
   const defer='[data-mini-action="excel-defer-row"]';
   await page.$eval(defer,el=>el.scrollIntoView({block:'center'}));
   await page.locator(defer).click();
   await page.locator('[data-mini-action="accept-automatic"]').click();
   assert.ok((await page.$eval('[data-mini-action="apply"]',el=>el.textContent)).includes('finalizar'));
   await page.locator('[data-mini-action="apply"]').click();
   await page.waitForFunction(()=>window.excelWrites.length===1 && window.modal.stage==='paste');
   assert.deepEqual(await page.evaluate(()=>window.excelWrites),['emp-2-2026-10-22']);
   assert.match(await page.$eval('.mini-attendance-import',el=>el.textContent),/Jornadas dejadas pendientes: 1/);
   console.log('PASS '+width+'px: selección de fechas, omisión de una fila y confirmación del resto');
  }
  for(const width of [1024,390]) {
   phase='excepción de obra '+width+'px';
   await page.setViewport({width,height:900});await page.evaluate(()=>window.drawExcel());
   await page.waitForFunction(()=>document.querySelectorAll('.mini-attendance-review-overlay').length===1);
   await page.locator('[data-mini-excel-date="2026-10-23"]').click();
   await page.locator('[data-mini-action="excel-dates-continue"]').click();
   const force='[data-mini-action="force-revisiones-row"]';
   await page.$eval(force,el=>el.scrollIntoView({block:'center'}));
   await page.locator(force).click();
   const dialog='[data-modal-overlay]:not(.mini-attendance-review-overlay):not([data-modal-closing])';
   await page.waitForSelector(dialog+' [data-button-index="1"]',{visible:true});
   assert.match(await page.$eval(dialog,el=>el.innerText),/dejará de pertenecer a la otra obra/);
   await page.locator(dialog+' [data-button-index="0"]').click();
   await page.waitForFunction(()=>document.querySelectorAll('[data-modal-overlay]').length===1);
   assert.equal(await page.evaluate(()=>window.modal.conflictPlan.rows.some(r=>r.foreignExisting)),true);
   await page.locator(force).click();
   await page.locator(dialog+' [data-button-index="1"]').click();
   await page.waitForFunction(()=>document.querySelectorAll('[data-modal-overlay]').length===1 &&
    window.modal.reviewStep==='individual'&&!!window.modal.host.querySelector('[data-mini-review-unit]'));
   // The popup exits asynchronously; a pointer click must hit the actual current
   // review control rather than the closing overlay or an offscreen button.
   const clickForceStep=async selector=>{
    await page.waitForSelector(selector,{visible:true});
    await page.$eval(selector,el=>el.scrollIntoView({block:'center',inline:'nearest'}));
    await page.waitForFunction(sel=>{
     const el=window.modal.host.querySelector(sel);
     if(!el||el.disabled)return false;
     const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
     return el.contains(hit) && r.width>0 && r.height>0;
    },{timeout:10000},selector);
    await page.click(selector);
   };
   await clickForceStep('[data-mini-action="confirm-unit"]');
   await page.waitForFunction(()=>window.modal.reviewStep==='automatic'&&!!window.modal.host.querySelector('[data-mini-action="accept-automatic"]'));
   await clickForceStep('[data-mini-action="accept-automatic"]');
   assert.match(await page.$eval('[data-mini-final-summary]',el=>el.innerText),/Forzada · Cambio de obra y nota/);
   assert.equal(await page.evaluate(()=>window.excelWrites.length),0);
   await clickForceStep('[data-mini-action="apply"]');
   await page.waitForFunction(()=>window.excelWrites.length===2&&window.modal.stage==='paste');
   const forced=await page.evaluate(()=>window.excelWrittenRecords.find(w=>w.revisionesForce));
   assert.equal(forced.record.projectId,'layout-project');
   assert.match(forced.record.notes,/Importación forzada Revisiones.*another → layout-project/);
   assert.equal(forced.record.miniImportAudit.worksiteOverride.actorUid,'layout-user');
   console.log('PASS '+width+'px: cancelar y confirmar excepción, nota y aplicación del resto');
  }
  for(const width of [1024,703,390,320]) {
   phase='tabla detallada Excel '+width+'px';
   await page.setViewport({width,height:830});
   await page.evaluate(()=>window.drawExcelDetail());
   await page.waitForFunction(()=>document.querySelectorAll('.mini-attendance-review-overlay').length===1);
   await page.locator('[data-mini-action="excel-dates-continue"]').click();
   await page.locator('[data-mini-action="open-detailed-table"]').click();
   await page.waitForFunction(()=>{
    const shell=window.modal.modal?.element?.querySelector('[data-modal-container]');
    return shell?.classList.contains('is-detailed-table') && !shell.getAnimations().some(a=>a.playState==='running');
   });
   const geom=await page.evaluate(()=>{
    const modal=window.modal.host.closest('[data-modal-container]');
    const shell=modal.getBoundingClientRect();
    const body=window.modal.host.querySelector('[data-mini-automatic-review]');
    const nodes=[...body.querySelectorAll('.mini-import-attention-bulk button, .mini-import-attention-table tr:first-child button, .mini-import-attention-table tr:last-child button, .mini-import-footer button')];
    return {shell:{left:shell.left,right:shell.right,top:shell.top,bottom:shell.bottom},controls:nodes.filter(e=>e.getBoundingClientRect().width).map(e=>{
     const r=e.getBoundingClientRect();return {label:e.textContent,left:r.left,right:r.right,height:r.height};
    }),width:body.clientWidth,scroll:body.scrollWidth};
   });
   assert.ok(geom.controls.length>=5,JSON.stringify(geom));
   assert.ok(geom.scroll<=geom.width+1,JSON.stringify(geom));
   assert.ok(geom.controls.every(b=>b.left>=geom.shell.left-1&&b.right<=geom.shell.right+1&&b.height>=43.5),JSON.stringify(geom));
   const clickWithinModal=async selector=>{
    await page.waitForSelector(selector,{visible:true});
    await page.$eval(selector,el=>el.scrollIntoView({block:'center',inline:'nearest'}));
    await page.waitForFunction(sel=>{
     const el=window.modal.host.querySelector(sel);
     if(!el||el.disabled)return false;
     const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
     return el.contains(hit) && r.width>0 && r.height>0;
    },{timeout:10000},selector);
    await page.click(selector);
   };
   await clickWithinModal('[data-mini-action="use-sa-all"]');
   await page.waitForFunction(()=>window.modal.conflictPlan.rows.every(row=>row.decision.action==='keep_existing'&&row.decision.acknowledged));
   await clickWithinModal('[data-mini-attention-row]:first-child [data-mini-action="edit-resolved-attention"]');
   await page.waitForFunction(()=>window.modal.reviewStep==='individual'&&!!window.modal.host.querySelector('[data-mini-position-normal]'));
   assert.equal(await page.$eval('[data-mini-position-normal]',el=>el.value),'8');
   // Rebuilding the hour fields after changing the source must retain the +/- handlers.
   await page.$eval('[data-mini-attendance-source][value="use_imported"]',el=>{el.checked=true;el.dispatchEvent(new Event('change',{bubbles:true}));});
   await page.$eval('[data-mini-attendance-source][value="keep_existing"]',el=>{el.checked=true;el.dispatchEvent(new Event('change',{bubbles:true}));});
   await clickWithinModal('[data-mini-hour-stepper="overtime"] [data-mini-hour-adjust="0.25"]');
   assert.equal(await page.$eval('[data-mini-position-overtime]',el=>el.value),'0.25');
   await page.$eval('[data-mini-position-overtime]',el=>{el.value='2';el.dispatchEvent(new Event('input',{bubbles:true}));});
   assert.match(await page.$eval('[data-mini-manual-hours-notice]',el=>el.innerText),/10 h.*supera las horas seleccionadas en 2 h/);
   await clickWithinModal('[data-mini-action="confirm-unit"]');
   await page.waitForSelector('[data-mini-automatic-review]');
   assert.equal(await page.evaluate(()=>window.modal.conflictPlan.rows.find(r=>r.employeeId==='emp-0').decision.manualBase),'keep_existing');
   await clickWithinModal('[data-mini-action="accept-automatic"]');
   await page.waitForSelector('[data-mini-final-summary]');
   const secondEdit='[data-mini-action="edit-summary-hours"][data-mini-summary-key="1"]';
   assert.equal(await page.$eval(secondEdit,el=>!!el.querySelector('svg')&&!el.textContent.includes('Editar horas')),true);
   await clickWithinModal(secondEdit);
   await page.waitForSelector('[data-mini-summary-quick-edit="true"]');
   assert.equal(await page.$eval('[data-mini-action="apply"]',el=>el.disabled),true);
   assert.equal(await page.$eval('[data-mini-summary-quick-edit] [data-mini-position-normal]',el=>el.value),'8');
   await page.$eval('[data-mini-summary-quick-edit] [data-mini-position-overtime]',el=>{el.value='1';el.dispatchEvent(new Event('input',{bubbles:true}));});
   await clickWithinModal('[data-mini-action="cancel-summary-hours"]');
   assert.equal(await page.evaluate(()=>window.modal.conflictPlan.rows.find(r=>r.employeeId==='emp-1').decision.action),'keep_existing');
   await clickWithinModal(secondEdit);
   await page.$eval('[data-mini-summary-quick-edit] [data-mini-position-overtime]',el=>{el.value='1';el.dispatchEvent(new Event('input',{bubbles:true}));});
   await clickWithinModal('[data-mini-summary-quick-edit] [data-mini-action="confirm-unit"]');
   await page.waitForFunction(()=>!window.modal.summaryEditingKey);
   assert.equal(await page.evaluate(()=>window.modal.reviewStep),'summary');
   assert.equal(await page.evaluate(()=>window.modal.conflictPlan.rows.find(r=>r.employeeId==='emp-1').decision.manualBase),'keep_existing');
   assert.equal(await page.$eval('[data-mini-action="apply"]',el=>el.disabled),false);
   console.log('PASS '+width+'px: tabla, acciones dentro del modal, ajuste manual y edición rápida del resumen');
  }
  for(const width of [1024,390]) {
   phase='último pendiente y resumen '+width+'px';
   await page.setViewport({width,height:830});await page.evaluate(()=>window.drawExcelDetail(2));
   await page.waitForFunction(()=>document.querySelectorAll('.mini-attendance-review-overlay').length===1);
   await page.locator('[data-mini-action="excel-dates-continue"]').click();
   await page.locator('[data-mini-action="accept-automatic"]').click();
   const confirm='[data-mini-action="confirm-unit"]';
   async function clickConfirm(){
    await page.$eval(confirm,el=>el.scrollIntoView({block:'center',inline:'nearest'}));
    await page.waitForFunction(sel=>{
     const el=window.modal.host.querySelector(sel);
     if(!el||el.disabled)return false;
     const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    },{timeout:10000},confirm);
    await page.click(confirm);
   }
   await clickConfirm();
   assert.equal(await page.evaluate(()=>window.modal.reviewStep),'individual');
   assert.equal(await page.$('[data-mini-day-review-completion]'),null);
   await clickConfirm();
   await page.waitForSelector('[data-mini-day-review-completion]',{visible:true});
   assert.match(await page.$eval('[data-mini-day-review-completion]',el=>el.innerText),/Revisión completa.*2 jornadas confirmadas/s);
   assert.equal(await page.evaluate(()=>window.modal.reviewStep),'summary');
   assert.equal(await page.evaluate(()=>window.completedDayWrites),0);
   const box=await page.$eval('.mini-import-day-completion-card',el=>{
    const r=el.getBoundingClientRect(),s=el.closest('.mini-attendance-review-shell').getBoundingClientRect();
    return {fits:r.left>=s.left&&r.right<=s.right&&r.top>=s.top&&r.bottom<=s.bottom};
   });
   assert.equal(box.fits,true);
   await page.waitForFunction(()=>!document.querySelector('[data-mini-day-review-completion]'),{timeout:5000});
   assert.ok(await page.$('[data-mini-final-summary]'));
   assert.equal(await page.evaluate(()=>window.completedDayWrites),0);
   console.log('PASS '+width+'px: último pendiente, confirmación breve, resumen automático y sin escrituras');
  }
  for(const [width,merge] of [[1024,true],[390,false]]) {
   phase='reparto automático y fecha '+width+'px';
   await page.setViewport({width,height:830});await page.evaluate(merge=>window.drawExcelNormalize(merge),merge);
   await page.waitForFunction(()=>document.querySelectorAll('.mini-attendance-review-overlay').length===1);
   await page.locator('[data-mini-action="excel-dates-continue"]').click();
   assert.equal(await page.evaluate(()=>window.modal.conflictPlan.rows[0].autoNormalizedEqualTotal),true);
   await page.locator('[data-mini-action="accept-automatic"]').click();
   assert.equal(await page.$eval('[data-mini-topbar-date]',el=>el.innerText),'21/10/2026');
   assert.match(await page.$eval('[data-mini-topbar-day]',el=>el.innerText),/Día 1\/2 · 1 día restante/i);
   const geometry=await page.$eval('[data-mini-topbar-workdate]',el=>{
    const r=el.getBoundingClientRect(),s=el.closest('.mini-attendance-review-shell').getBoundingClientRect();
    return r.width>0&&r.height>0&&r.left>=s.left-1&&r.right<=s.right+1;
   });assert.equal(geometry,true);
   assert.match(await page.$eval('[data-mini-hours-comparison]',el=>el.textContent),/Revisiones: 9 h · SA actual: 8 h/);
   const confirm='[data-mini-action="confirm-unit"]';
   await page.$eval(confirm,el=>el.scrollIntoView({block:'center',inline:'nearest'}));
   await page.waitForFunction(sel=>{const el=window.modal.host.querySelector(sel);if(!el||el.disabled)return false;const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));},{timeout:10000},confirm);
   await page.click(confirm);
   await page.waitForSelector('[data-mini-final-summary]');
   const splitCells=await page.$eval('[data-mini-summary-row="0"]',el=>[el.children[3].textContent,el.children[4].textContent,el.children[5].textContent]);
   assert.deepEqual(splitCells,merge?['9 h','8+1 h→9 h','0 h']:['8+1 h','9 h→8+1 h','0 h']);
   const transition=await page.$eval('[data-mini-summary-row="0"] [data-mini-summary-transition]',el=>{
    const r=el.getBoundingClientRect(),cell=el.closest('td').getBoundingClientRect();
    return {fits:r.left>=cell.left-1&&r.right<=cell.right+1,arrow:!!el.querySelector('.mini-import-summary-arrow')};
   });assert.deepEqual(transition,{fits:true,arrow:true});
   assert.equal(await page.evaluate(()=>window.normalizedWrites.length),0);
   await page.locator('[data-mini-action="apply"]').click();
   await page.waitForFunction(()=>window.normalizedWrites.length===1);
   const write=await page.evaluate(()=>window.normalizedWrites[0]);
   assert.equal(write.record.hoursWorked,merge?9:8);assert.equal(write.record.overtimeHours,merge?0:1);
   assert.equal(write.record.miniImportAudit.normalization,merge?'equal-total-to-normal':'equal-total-to-split');
   console.log('PASS '+width+'px: fecha y día, igual total automático '+(merge?'combinado':'separado'));
  }
  for(const width of [1024,390]) {
   phase='cero explícito y vacío '+width+'px';
   await page.setViewport({width,height:830});await page.evaluate(()=>window.drawExcelZero());
   await page.waitForFunction(()=>document.querySelectorAll('.mini-attendance-review-overlay').length===1);
   await page.locator('[data-mini-action="excel-dates-continue"]').click();
   await page.locator('[data-mini-action="accept-automatic"]').click();
   const confirm='[data-mini-action="confirm-unit"]';
   async function selectAndConfirm(source){
    await page.waitForSelector(confirm);
    assert.equal(await page.$eval(confirm,el=>el.disabled),true);
    assert.equal(await page.$('[data-mini-attendance-source]:checked'),null);
    await page.locator('[data-mini-attendance-source][value="'+source+'"]').click();
    await page.$eval(confirm,el=>el.scrollIntoView({block:'center',inline:'nearest'}));
    await page.waitForFunction(sel=>{const el=window.modal.host.querySelector(sel);if(!el||el.disabled)return false;const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));},{timeout:10000},confirm);
    await page.click(confirm);
   }
   await selectAndConfirm('use_imported');
   await page.waitForFunction(()=>window.modal.reviewStep==='individual'&&window.modal.host.textContent.includes('Puede ser un día sin marca'));
   await selectAndConfirm(width===1024?'keep_existing':'use_imported');
   await page.waitForSelector('[data-mini-final-summary]');
   assert.equal(await page.$eval('[data-mini-summary-transition]',el=>el.textContent),'8 h→0 h');
   assert.match(await page.$eval('[data-mini-summary-non-write="zero"]',el=>el.textContent),/Ausencia · Sin cambios/);
   assert.match(await page.$eval('[data-mini-summary-non-write="blank"]',el=>el.textContent),/Sin dato en Excel/);
   assert.match(await page.$eval('[data-mini-final-summary]',el=>el.textContent),width===1024?/Sin marca · Conservar SA/:/Ausencia confirmada desde vacío/);
   assert.equal(await page.evaluate(()=>window.zeroWrites.length),0);
   await page.waitForFunction(()=>!document.querySelector('[data-mini-day-review-completion]'),{timeout:5000});
   await page.locator('[data-mini-action="apply"]').click();
   const count=width===1024?1:2;
   await page.waitForFunction(n=>window.zeroWrites.length===n,{},count);
   const writes=await page.evaluate(()=>window.zeroWrites);assert.equal(writes[0].record.present,false);assert.equal(writes[0].record.hoursWorked,0);assert.deepEqual(writes[0].record.positionHours,[]);
   if(width===390)assert.equal(writes.find(w=>w.record.employeeId==='emp-2').record.miniImportAudit.originalBlank,true);
   console.log('PASS '+width+'px: cero explícito y vacío requieren elección, resumen distingue ambos y vacío sin jornada no escribe');
  }
  assert.deepEqual(errors,[],'Errores de ejecución');
 } finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{
 console.error(error);
 const detail=`${phase}: ${error.stack||error.message}`.replace(/%/g,'%25').replace(/\r/g,'%0D').replace(/\n/g,'%0A');
 console.error('::error title=Mini review layout::'+detail);
 process.exitCode=1;
});

async function assertReadableReviewChrome(page) {
 const clipped = await page.$eval('[data-modal-container]', dialog => {
  const bounds = dialog.getBoundingClientRect();
  const issues = [];
  if (bounds.left < -1 || bounds.right > innerWidth + 1 ||
      bounds.top < -1 || bounds.bottom > innerHeight + 1) issues.push('modal fuera de la pantalla');
  for (const el of dialog.querySelectorAll(
   '.mini-import-topbar-title, .mini-import-topbar-step, .mini-import-review-summary-line, .mini-import-identity-source p, [data-mini-review-navigation] button'
  )) {
   if (!el.getClientRects().length) continue;
   const rect = el.getBoundingClientRect();
   if (rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || el.scrollWidth > el.clientWidth + 1) {
    issues.push(el.textContent.trim());
   }
  }
  return issues;
 });
 assert.deepEqual(clipped, [], 'El encabezado, el resumen y la navegación deben caber en el modal');
}
