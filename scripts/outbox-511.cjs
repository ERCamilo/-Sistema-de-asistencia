// node scripts/outbox-511.cjs — Chromium aislado, sin red ni cuenta real
const { build } = require('esbuild');
const puppeteer = require('puppeteer-core');
const assert = require('node:assert/strict');

async function run() {
    const {outputFiles} = await build({
        stdin:{resolveDir:process.cwd(),contents:`
            import {MainSyncStore as q} from './js/modules/services/MainSyncStore.js';
            import {claimLocalOwnership} from './js/modules/services/LocalDataOwner.js';
            import db from './js/modules/services/IndexedDBService.js';
            import {state} from './js/modules/core/AppState.js';
            import {saveApplicationData} from './js/modules/services/PersistenceService.js';
            import {createLoan,recordPayment,getBalance} from './js/modules/features/loans/LoansService.js';
            import cash from './js/modules/features/pettycash/PettyCashStore.js';
            import payroll from './js/modules/features/payroll/PayrollClosureStore.js';
            import {buildPayrollClosure} from './js/modules/features/payroll/PayrollClosure.js';
            import {buildPayrollPreviewFingerprint} from './js/modules/features/payroll/PayrollLoanSettlement.js';
            import {legacySession} from './js/modules/services/LegacyAttendanceSession.js';
            import {reviewLegacy,recoverDay} from './js/modules/services/LegacyAttendanceRecovery.js';
            import {replaceEntityScope} from './js/modules/features/projects/EntityProjectScope.js';
            import {auth} from './js/modules/data/firebase.js';
            import {Attendance} from './js/modules/features/attendance/Attendance.js';
            import {upsertNote} from './js/modules/features/notes/NotesService.js';
            import {VoiceStore} from './js/modules/features/voice/VoiceStore.js';
            window.checkNote=async()=>{
                const dateKey='2026-12-13', key='e1-'+dateKey, scope={enabled:true,projectId:'p1'};
                const voiceSource={voiceActorUid:'A',voiceRequestId:crypto.randomUUID()};
                const voices=new VoiceStore();
                await voices.put({uid:'A',projectKey:'p1',requestId:'draft',audio:new Blob(['test'])});
                voices.close();
                const data={attendance:{},employees:[{id:'e1',projectId:'p1'}]};
                const note=upsertNote(data,'e1',dateKey,'Texto sintético',{voiceSource});
                await db.update('attendance',{...note,key});
                await db.update('mainSyncOutbox',{kind:'daily',status:'pending',scope,dateKey,records:{[key]:note}});
                const docs={'users/A/projectsV1/p1':{id:'p1',status:'active'},'users/A/employees/e1':data.employees[0]};
                const sent=[];
                window.mockTransaction=async(_,fn)=>fn({
                    get:async path=>({exists:()=>!!docs[path],data:()=>docs[path]}),
                    set:(path,payload)=>sent.push(payload.records[key])
                });
                const result=await recoverDay(legacySession(info=>info.voiceCount===1,()=>false),dateKey);
                const {_isDirty,...expected}=note;
                return {result,exact:sent.length===1 && JSON.stringify(sent[0])===JSON.stringify(expected),
                    present:note.present,updatedAt:note.updatedAt};
            };
            window.readDraft=async()=>{
                const voices=new VoiceStore();
                try {return await (await voices.get('A','draft')).audio.text();} finally {voices.close();}
            };
            window.checkLegacy=async()=>{
                login('A');
                auth.currentUser={uid:'A'};
                const scope={enabled:true,projectId:'p1'};
                replaceEntityScope(scope);
                const day='2026-12-14', key='e1-'+day;
                const record=new Attendance({employeeId:'e1',date:day,hoursWorked:0,projectId:'p1',updatedAt:100}).toJSON();
                const project={id:'p1',status:'active'};
                await db.update('projects',project);
                await db.update('attendance',{...record,key,lastAccessed:234,recoveryProtected:true});
                await db.update('mainSyncOutbox',{kind:'daily',status:'pending',scope,dateKey:day,records:{[key]:record}});
                const calls=[];
                const docs={'users/A/projectsV1/p1':project,'users/A/employees/e1':{id:'e1',projectId:'p1'}};
                window.mockTransaction=async(_,fn)=>fn({
                    get:async path=>({exists:()=>!!docs[path],data:()=>docs[path]}),
                    set:(path,payload,opts)=>calls.push([path,payload.records[key].hoursWorked,opts.merge])
                });
                const stale=legacySession(async()=>{login(null);login('A');return true;},()=>false);
                const before=await reviewLegacy(stale);
                const interrupted=await recoverDay(stale,day);
                const result=await recoverDay(legacySession(async()=>true,()=>false),day);
                const rows=await allRows();
                return {before,interrupted,result,calls,status:rows[0]?.status,kept:rows[0]?.records[key].updatedAt};
            };
            window.financialSave=async()=>{
                const emp={id:'e1',number:1,name:'Test',projectId:'p1',loans:[]};
                const loan=createLoan(emp,{concept:'Prueba',principal:1000,startDate:'2026-12-01'});
                recordPayment(emp,loan.id,{id:'pay1',amount:250,date:'2026-12-02'});
                Object.assign(state,{isDataLoaded:true,useIndexedDB:true,settings:{schemaVersion:4},
                    employees:[emp],positions:[],leaders:[],attendance:{}});
                const result=await saveApplicationData({immediate:true,skipValidation:true,loanEmployeeIds:['e1']});
                const rows=[{id:1,_employeeId:'e1',_employeeName:'Test',_number:'1',
                    _brutoOriginal:1000,_bonuses:0,_deductions:0,_loans:0,monto:1000}];
                const period={projectId:'p1',periodStart:'2026-12-01',periodEnd:'2026-12-15',rows};
                const closure=buildPayrollClosure({...period,fingerprint:buildPayrollPreviewFingerprint(period),closedAt:100});
                await payroll.saveWithEmployees(closure,[emp],{enqueueCloud:true,schemaVersion:4});
                await cash.save('movements',{id:'m1',amount:350},{immediate:true});
                return result;
            };
            window.cashOwners=async()=>[await db.getAll('pettyCashOutbox'),await db.getAll('pettyCashMirrorOutbox')]
                .map(rows=>rows.map(row=>row.ownerUid).sort());
            window.financeSend=async()=>{
                const changes=[];
                await q.flush({hasSession:()=>!!uid,isPaused:()=>false,isApplyingRemote:()=>false,
                    saveLoanLedger:async ledger=>changes.push([uid,'balance',getBalance(ledger.loans[0])]),
                    savePayrollEmployees:async list=>changes.push([uid,'paid',list.length]),
                    savePayrollClosure:async closure=>changes.push([uid,'closure',closure.periodEnd]),
                    onCloudResult:()=>{}});
                return changes;
            };
            window.saveInterrupted=async()=>{
                const day='2026-12-15';
                Object.assign(state,{isDataLoaded:true,useIndexedDB:true,settings:{schemaVersion:4},
                    employees:[{id:'1',name:'Test'}],positions:[],leaders:[],
                    attendance:{['1-'+day]:{employeeId:'1',date:day,hours:0,updatedAt:Date.now()}}});
                return saveApplicationData({dateKey:day,immediate:true});
            };
            // Detener el guardado después del commit de asistencia, antes de
            // guardar settings y antes de que saveApplicationData pueda retornar.
            window.interruptAtCommit=mode=>{
                const session=id=>{
                    auth.currentUser=window.currentUser=id?{uid:id}:null;
                    login(id);
                };
                session('A');
                if(mode==='resume') session(null);
                const dates=['2026-12-19','2026-12-20'];
                const attendance=Object.fromEntries(dates.map((date,i)=>['e1-'+date,
                    {employeeId:'e1',date,hoursWorked:i?0:8,updatedAt:123}]));
                Object.assign(state,{isDataLoaded:true,useIndexedDB:true,settings:{schemaVersion:4},
                    employees:[{id:'e1'}],positions:[],leaders:[],attendance});
                const batch=db.batchUpdate.bind(db);
                db.batchUpdate=async(...args)=>{
                    if(args[0]==='attendance') session(mode==='resume'?'A':null);
                    const result=await batch(...args);
                    if(args[0]==='attendance'){
                        window.atCommit=true;
                        await new Promise(()=>{});
                    }
                    return result;
                };
                saveApplicationData({immediate:true,dateKeys:dates,requireLocalSuccess:true});
            };
            import {PettyCashRepository as cashRepo} from './js/modules/services/PettyCashRepository.js';
            import {isReceiptBackupVerified} from './js/modules/features/pettycash/PettyCashReceiptBackup.js';
            window.savePhoto=async text=>{
                const photo=await db.saveReceiptOriginal('m1',new Blob([text],{type:'image/jpeg'}),'preview',
                    {ownerUid:'A',queueStatus:'confirmed',userConfirmedAt:100});
                return photo.originalId;
            };
            window.finishPhoto=async token=>{
                const expected={ownerUid:'A',userConfirmedAt:100,originalId:token,token,valid:()=>true};
                const path='A/m1/'+token;
                const receipt={storage_path:path,uploaded_at:'r1',transaction_id:'m1'};
                const upload={path:'bucket/'+path,receipt};
                const lookup={signedUrl:'signed',receipt};
                if (!isReceiptBackupVerified(lookup,'m1',upload,expected)
                    || isReceiptBackupVerified({...lookup,receipt:{...receipt,uploaded_at:'r2'}},'m1',upload,expected))
                    throw Error('Verificación remota inconsistente');
                return !!await db.finalizeReceiptBackup('m1',{expected,remotePath:path,remoteVersion:'r1',
                    remoteUploadToken:token,remoteVerifiedAt:300});
            };
            window.photoState=async()=>{
                const photo=await db.getReceipt('m1');
                return [await photo.originalBlob?.text()||null,photo.uploadStatus,(await db.queueMetadata()).length];
            };
            window.probeCashAck=async first=>{
                login('A');
                auth.currentUser=window.currentUser={uid:'A'};
                const out='pettyCashOutbox',actions=[];
                cashRepo.movements.saveOne=async item=>actions.push(['save',item.amount]);
                cashRepo.movements.deleteOne=async()=>actions.push(['delete']);
                if(first){
                    const base={col:'movements',id:'m1',ownerUid:'A',status:'pending'};
                    await db.update(out,{...base,op:'delete',operationId:'old'});
                    await db.update(out,{...base,op:'save',operationId:'new',data:{id:'m1',amount:250}});
                    const retire=db.retireCashGroup.bind(db);
                    db.retireCashGroup=rows=>retire(rows,()=>false);
                }
                await cash.flush();
                return {actions,remaining:(await db.getAll(out)).map(row=>[row.operationId,!!row.cloudAck])};
            };
            window.audit=async mode=>{
                const date='2026-12-15',key='e1-'+date;
                const emp={id:'e1',number:1,name:'Test',projectId:'p1',loans:[]};
                const loan=createLoan(emp,{concept:'Prueba',principal:1000,startDate:'2026-12-01'});
                const a={employeeId:'e1',date,hoursWorked:0,updatedAt:222,notes:'a',noteUpdatedAt:222};
                auth.currentUser=window.currentUser={uid:'A'};
                login('A');
                await db.init();
                await db.update('employees',emp);
                recordPayment(emp,loan.id,{id:'pay1',amount:250,date:'2026-12-02'});
                Object.assign(state,{isDataLoaded:true,useIndexedDB:true,settings:{schemaVersion:4},
                    employees:[emp],positions:[],leaders:[],attendance:{[key]:a}});
                const read=db.getAttendanceRecoveryProtectedKeys.bind(db);
                db.getAttendanceRecoveryProtectedKeys=async()=>{
                    if(mode==='revision') state.attendance[key]={...a,hoursWorked:6,updatedAt:333,notes:'b',noteUpdatedAt:333};
                    return read();
                };
                if(mode==='cash'){
                    const commit=db.commitPettyCash.bind(db);
                    db.commitPettyCash=async(...args)=>{
                        await commit(...args);
                        window.atCommit=true;
                        await new Promise(()=>{});
                    };
                    cash.save('movements',{id:'m1',amount:250},{requireLocal:true});
                    return;
                }
                const batch=db.batchUpdate.bind(db);
                db.batchUpdate=async(...args)=>{
                    const result=await batch(...args);
                    if(args[0]===(mode==='loan'?'employees':'attendance')){
                        window.atCommit=true;
                        await new Promise(()=>{});
                    }
                    return result;
                };
                const opts={immediate:true,requireLocalSuccess:true,skipValidation:true};
                if(mode!=='loan') opts.dateKey=date;
                if(mode!=='revision') opts.loanEmployeeIds=['e1'];
                saveApplicationData(opts).catch(e=>window.err=e.message);
            };
            window.readCash=()=>db.get("pettyCashMovements","m1");
            window.inspectAudit=async()=>{
                const e=await db.get('employees','e1');
                const a=await db.get('attendance','e1-2026-12-15');
                const entries=await allRows();
                const queued=entries.find(r=>r.kind==='daily')?.records['e1-2026-12-15'];
                return {balance:getBalance(e.loans[0]),payments:e.loans[0].payments.length,
                    persisted:a&&[a.hoursWorked,a.updatedAt,a.notes],
                    queue:entries.map(r=>[r.kind,r.ownerUid]),queued:queued&&[queued.hoursWorked,queued.updatedAt,queued.notes]};
            };
            window.localHours=async()=>(await db.getAll('attendance')).map(r=>r.hours);
            let uid;
            q.bindAuthOwner(()=>uid);
            window.queue=q;
            window.allRows=()=>db.getAll('mainSyncOutbox');
            window.login=id=>{
                uid=id;
                q.pauseForAuthChange();
                if(id) {
                    claimLocalOwnership(id);
                    if(!q.resumeForOwner(id)) throw Error('login');
                }
            };
            // Real IndexedDB + Web Locks; intentionally transient pause
            // after employees are sent but before the closure is dispatched.
            window.beginInterruptedPayrollBundle=async()=>{
                login('A');
                const row={key:'synthetic-bundle-574',ownerUid:'A',kind:'payrollClosureBundle',
                    status:'pending',ts:100,revision:'rev1',schemaVersion:4,attempts:2,
                    employees:[{id:'e1',loans:[{id:'l1',payments:[{id:'p1',amount:250}]}]}],
                    closure:{id:'c1',periodEnd:'2026-12-15'}};
                await db.update('mainSyncOutbox',row);
                let pause=false,first=true;
                const sent=[],acks=[];
                const guards={hasSession:()=>!!uid,isApplyingRemote:()=>false,
                    isPaused:()=>{if(!pause)return false;queueMicrotask(()=>{pause=false});return true;},
                    savePayrollEmployees:async()=>{sent.push('employees');if(first){first=false;pause=true;}},
                    savePayrollClosure:async()=>sent.push('closure'),
                    onCloudResult:ok=>acks.push(ok)};
                const started=Date.now();
                await q.flush(guards);
                window.awaitPayrollBundleRetry=async()=>{
                    while((await allRows()).length && Date.now()-started<12000)
                        await new Promise(r=>setTimeout(r,100));
                    return {sent,acks,remaining:(await allRows()).length,wait:Date.now()-started};
                };
                return {expected:row,remaining:await allRows(),sent:sent.slice(),acks:acks.slice()};
            };
            window.reopenInterruptedPayrollBundle=async()=>{
                login('A');
                const sent=[],acks=[];
                const before=await allRows();
                await q.flush({hasSession:()=>!!uid,isApplyingRemote:()=>false,isPaused:()=>false,
                    savePayrollEmployees:async()=>sent.push('employees'),
                    savePayrollClosure:async()=>sent.push('closure'),onCloudResult:ok=>acks.push(ok)});
                return {before,sent,acks,remaining:await allRows()};
            };
            window.send=async()=>{
                const sent=[];
                await q.flush({hasSession:()=>!!uid,isPaused:()=>false,isApplyingRemote:()=>false,
                    saveDaily:async(d,r)=>sent.push([uid,r.hours ?? r['1-2026-12-15'].hours]),onCloudResult:()=>{}});
                return sent;
            };
        `},
        bundle:true,write:false,format:'iife',
        plugins:[{name:'no-network',setup(b) {
            b.onLoad({filter:/data\/firebase\.js$/},({path})=>{
                const names=require('node:fs').readFileSync(path,'utf8').split('export {').pop()
                    .split('}')[0].replace(/\/\/[^\n]*/g,'').split(',').map(n=>n.trim()).filter(Boolean);
                const contents=names.map(name=>'export const '+name+'='+
                    (name==='doc'?'(_, ...parts)=>parts.join("/")':
                     name==='runTransaction'?'(...args)=>window.mockTransaction(...args)':
                     name==='serverTimestamp'?'()=>123':name==='auth'?'{}':name==='onAuthStateChanged'?'()=>()=>{}':
                        '()=>{throw Error("Unexpected Firebase call: '+name+'")}')+';').join('\n');
                return {contents};
            });
        }}]
    });
    const browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN || '/snap/bin/chromium'});
    try {
        let ctx=await browser.createBrowserContext();
        const open=async()=>{
            const page=await ctx.newPage();
            await page.setRequestInterception(true);
            page.on('request',r=>r.isNavigationRequest()
                ? r.respond({contentType:'text/html',body:'<!doctype html><body></body>'}) : r.abort());
            await page.goto('http://127.0.0.1:8123/');
            await page.evaluate(outputFiles[0].text);
            return page;
        };
        const a=await open();
        await a.evaluate(async()=>{login('A'); await queue.enqueueDaily('2026-12-15',{hours:8});});
        const b=await open();
        await b.evaluate(async()=>{login('B'); await queue.enqueueDaily('2026-12-15',{hours:4});});
        assert.deepEqual(await a.evaluate(()=>send()),[]);
        assert.equal(await b.evaluate(async()=>(await allRows()).length),2);
        assert.deepEqual(await b.evaluate(()=>send()),[['B',4]]);
        console.log('PASS dos pestañas, misma fecha y cuenta anterior bloqueada');
        await a.evaluate(()=>login(null));
        await a.close();
        await b.close();
        const c=await open();
        assert.equal(await c.evaluate(async()=>(await allRows()).length),1);
        assert.deepEqual(await c.evaluate(()=>send()),[]);
        assert.deepEqual(await c.evaluate(()=>{login('A'); return send();}),[['A',8]]);
        assert.equal(await c.evaluate(async()=>(await allRows()).length),0);
        console.log('PASS reapertura y recuperación del pendiente original');
        const saved=await c.evaluate(()=>{login(null);return saveInterrupted();});
        assert.equal(saved.localOk,true);
        assert.equal(saved.queuedOffline,true);
        assert.equal(saved.cloudRequested,false);
        await c.close();
        const d=await open();
        assert.deepEqual(await d.evaluate(()=>localHours()),[0]);
        assert.deepEqual(await d.evaluate(()=>{login('B');return send();}),[]);
        assert.deepEqual(await d.evaluate(()=>{login('A');return send();}),[['A',0]]);
        assert.deepEqual(await d.evaluate(()=>send()),[]);
        console.log('PASS edición a cero sin sesión, persistencia, reapertura y único envío a A');
        const result=await d.evaluate(async()=>{
            await queue.enqueueDaily('2026-12-16',{hours:9});
            let calls=0;
            const start=Date.now();
            const guards={hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,
                saveDaily:async()=>{
                    if(++calls===1) throw Object.assign(new Error('synthetic 503'),{code:'unavailable'});
                },onCloudResult:()=>{}};
            await queue.flush(guards);
            const pending=await queue.summary();
            await queue.flush(guards);
            const early=calls;
            while((await queue.summary()).pending && Date.now()-start<12000){
                await new Promise(resolve=>setTimeout(resolve,100));
            }
            return {calls,early,wait:Date.now()-start,pending,remaining:(await allRows()).length};
        });
        assert.equal(result.pending.pending,1);
        assert.equal(result.early,1);
        assert.equal(result.calls,2);
        assert.ok(result.wait>=5000);
        assert.equal(result.remaining,0);
        console.log('PASS reintento automático tras fallo temporal en',result.wait,'ms');
        const payment=await d.evaluate(()=>{login(null);return financialSave();});
        assert.equal(payment.queuedOffline,true);
        await d.close();
        const e=await open();
        assert.deepEqual(await e.evaluate(()=>cashOwners()),[['A'],['A']]);
        assert.deepEqual(await e.evaluate(()=>{login('B');return financeSend();}),[]);
        assert.deepEqual(await e.evaluate(()=>{login('A');return financeSend();}),
            [['A','balance',750],['A','paid',1],['A','closure','2026-12-15']]);
        assert.equal(await e.evaluate(async()=>(await allRows()).length),0);
        console.log('PASS reapertura de préstamo 1000, abono 250, saldo 750, cierre y colas de caja chica');
        const legacy=await e.evaluate(()=>checkLegacy());
        assert.deepEqual(legacy,{before:{days:['2026-12-14']},interrupted:'stale',result:'recovered',
            calls:[['users/A/attendance/2026-12-14',0,true]],status:'reconciled',kept:100});
        const note=await e.evaluate(()=>checkNote());
        assert.deepEqual(note,{result:'recovered',exact:true,present:false,updatedAt:-1});
        await e.close();
        const reopened=await open();
        assert.equal(await reopened.evaluate(async()=> (await allRows())[0].status),'reconciled');
        assert.deepEqual(await reopened.evaluate(()=>{login('A');return send();}),[]);
        assert.equal(await reopened.evaluate(()=>readDraft()),'test');
        assert.equal(await reopened.evaluate(async()=> (await allRows())[1].status),'reconciled');
        console.log('PASS nota dictada sin marcar asistencia, texto exacto y audio de otro borrador intacto');
        console.log('PASS asistencia antigua, cambio de sesión, 0h, conservación y reapertura sin reenvío');
        await reopened.close();
        for (const mode of ['loss','resume']) {
            const interrupted=await open();
            await interrupted.evaluate(mode=>interruptAtCommit(mode),mode);
            await interrupted.waitForFunction(()=>window.atCommit===true,{timeout:5000});
            await interrupted.close();
            const next=await open();
            const pending=await next.evaluate(async()=> (await allRows()).filter(r=>r.status==='pending')
                .map(r=>[r.ownerUid,r.dateKey,Object.values(r.records)[0].hoursWorked]));
            assert.deepEqual(pending,[['A','2026-12-19',8],['A','2026-12-20',0]]);
            assert.deepEqual(await next.evaluate(()=>{login('B');return send();}),[]);
            const sent=await next.evaluate(async()=>{
                login('A');
                const sent=[];
                await queue.flush({hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,
                    saveDaily:async day=>sent.push(day),onCloudResult:()=>{}});
                return sent;
            });
            assert.deepEqual(sent,['2026-12-19','2026-12-20']);
            await next.close();
            console.log('PASS cierre tras commit de dos fechas, reapertura y envío solo a A',mode);
        }
        for (const mode of ['revision','loan','mixed','cash']) {
            ctx=await browser.createBrowserContext();
            const tab=await open();
            await tab.evaluate(mode=>audit(mode),mode);
            await tab.waitForFunction(()=>window.atCommit||window.err,{timeout:8000});
            assert.equal(await tab.evaluate(()=>window.err),undefined);
            await tab.close();
            const next=await open();
            if(mode==='cash'){
                assert.deepEqual(await next.evaluate(()=>cashOwners()),[['A'],['A']]);
                assert.equal(await next.evaluate(async()=> (await readCash()).amount),250);
            } else {
                const result=await next.evaluate(()=>inspectAudit());
                if(mode!=='loan') {
                    assert.deepEqual(result.persisted,mode==='revision'?[6,333,'b']:[0,222,'a']);
                    assert.deepEqual(result.queued,result.persisted);
                }
                if(mode!=='revision'){
                    assert.equal(result.balance,750);
                    assert.equal(result.payments,1);
                    assert.deepEqual(result.queue.filter(([kind])=>kind==='loanLedger'),[['loanLedger','A']]);
                    const replay=uid=>next.evaluate(async uid=>{
                        login(uid);
                        const sent=[];
                        await queue.flush({hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,
                            saveDaily:async()=>{},saveLoanLedger:async ledger=>sent.push(ledger.loans[0].payments[0].amount),
                            onCloudResult:()=>{}});
                        return sent;
                    },uid);
                    assert.deepEqual(await replay('B'),[]);
                    assert.deepEqual(await replay('A'),[250]);
                    assert.deepEqual(await replay('A'),[]);
                }
            }
            await ctx.close();
            console.log('PASS cierre al confirmar IndexedDB y reapertura',mode);
        }
        ctx=await browser.createBrowserContext();
        const firstTab=await open(),secondTab=await open();
        const old=await firstTab.evaluate(()=>savePhoto('old'));
        const fresh=await secondTab.evaluate(()=>savePhoto('new'));
        assert.notEqual(old,fresh);
        assert.equal(await firstTab.evaluate(token=>finishPhoto(token),old),false);
        await firstTab.close();
        await secondTab.close();
        const reopenedPhoto=await open();
        assert.deepEqual(await reopenedPhoto.evaluate(()=>photoState()),['new','deferred',1]);
        assert.equal(await reopenedPhoto.evaluate(token=>finishPhoto(token),fresh),true);
        assert.deepEqual(await reopenedPhoto.evaluate(()=>photoState()),[null,'uploaded',0]);
        console.log('PASS dos pestañas, foto nueva del mismo tamaño y fecha, reapertura y acuse exacto');
        await ctx.close();
        ctx=await browser.createBrowserContext();
        const interrupted=await open();
        assert.deepEqual(await interrupted.evaluate(()=>probeCashAck(true)),
            {actions:[['save',250]],remaining:[['old',false],['new',true]]});
        await interrupted.close();
        const retry=await open();
        assert.deepEqual(await retry.evaluate(()=>probeCashAck(false)),{actions:[],remaining:[]});
        console.log('PASS retiro abortado, reapertura sin reenvío ni borrado obsoleto');
        await ctx.close();
        ctx=await browser.createBrowserContext();
        const bundleTab=await open();
        const partial=await bundleTab.evaluate(()=>beginInterruptedPayrollBundle());
        assert.deepEqual(partial.sent,['employees']);
        assert.deepEqual(partial.acks,[]);
        assert.deepEqual(partial.remaining,[partial.expected]);
        const automatic=await bundleTab.evaluate(()=>awaitPayrollBundleRetry());
        assert.deepEqual(automatic.sent,['employees','employees','closure']);
        assert.deepEqual(automatic.acks,[true]);
        assert.equal(automatic.remaining,0);
        assert.ok(automatic.wait>=5000);
        console.log('PASS pausa breve de nómina conserva paquete y reintenta sin falso éxito');
        await ctx.close();
        ctx=await browser.createBrowserContext();
        const beforeReload=await open();
        const durable=await beforeReload.evaluate(()=>beginInterruptedPayrollBundle());
        assert.deepEqual(durable.remaining,[durable.expected]);
        await beforeReload.close();
        const afterReload=await open();
        const replay=await afterReload.evaluate(()=>reopenInterruptedPayrollBundle());
        assert.deepEqual(replay.before,[durable.expected]);
        assert.deepEqual(replay.sent,['employees','closure']);
        assert.deepEqual(replay.acks,[true]);
        assert.deepEqual(replay.remaining,[]);
        console.log('PASS paquete de nómina parcial conserva datos exactos tras cerrar y reabrir');
    } finally { await browser.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
