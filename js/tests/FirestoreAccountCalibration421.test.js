import {IDBFactory} from 'fake-indexeddb';
import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {createFirestoreTracker} from '../modules/services/diagnostics/FirestoreTracking.js';
import {instrumentFirestore} from '../modules/services/diagnostics/TrackedFirestore.js';
import {openFirebaseDiagnostics} from '../modules/features/diagnostics/FirebaseDiagnosticsPanel.js';
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.structuredClone)globalThis.structuredClone=v=>JSON.parse(JSON.stringify(v));
const base=Date.UTC(2026,11,7,12);
const make=(idb,session,now)=>{
    const tracker=createFirestoreTracker({storage:()=>idb,cryptoProvider:()=>webcrypto,now,session,schedule:()=>{},channelFactory:()=>null});
    tracker.setAuthenticatedAccount('private-A');
    return {tracker,event:(operation,outcome,count=1,documents=0,purpose,reason='direct')=>tracker.record({module:'attendance',operation,outcome,count,documents,purpose,reason},tracker.captureAccountContext('private-A'))};
};
const repeated=r=>r.anomalies.signals.find(s=>s.code==='repeated-reads');
test('H05 contract: independent legitimate work still meets raw thresholds, never demonstrates causality',()=>{
    let t=base;const a=make(undefined,'a',()=>t);
    for(let i=0;i<4;i++){
        a.event('getDocs','attempt',20);a.event('getDocs','server',20,20);t+=5000;
    }
    const r=a.tracker.accountSnapshot();
    expect(repeated(r)).toBeDefined();
    expect(r.shadow.enforced).toBe(false);
});
test('H05: purpose distribution is explicit, bounded, does not suppress any candidate and does not expose arbitrary values',()=>{
    let t=base;const a=make(undefined,'a',()=>t);
    for(const purpose of ['attendance-range','snapshot-catalog','petty-cash-load','private/employee/secret']){
        a.event('getDocs','attempt',20,0,purpose);a.event('getDocs','server',20,20,purpose);t+=5000;
    }
    const r=a.tracker.accountSnapshot();
    expect(r.anomalies.readPurpose).toMatchObject({total:80,unknown:20,known:60,counts:{'attendance-range':20,'snapshot-catalog':20,'petty-cash-load':20}});
    expect(repeated(r)).toMatchObject({classification:'candidate-pattern',causality:'not-established'});
    expect(JSON.stringify(r)).not.toContain('private/employee/secret');
    expect(r.shadow.enforced).toBe(false);
});
test('H05: an explicit SDK read purpose survives async completion without altering SDK arguments or legacy counters',async()=>{
    const a=make(undefined,'a',()=>base);
    const ref={path:'users/private-A/attendance'},snap={size:2,metadata:{fromCache:false}};
    const sdk={getDocs:jest.fn().mockResolvedValue(snap)};
    const api=instrumentFirestore(sdk,a.tracker,()=>base,{getCurrentUid:()=> 'private-A'});
    expect(await api.getDocs.withPurpose('attendance-range',ref)).toBe(snap);
    expect(sdk.getDocs).toHaveBeenCalledWith(ref);
    const r=a.tracker.accountSnapshot();
    expect(r.anomalies.readPurpose).toMatchObject({known:1,unknown:0,counts:{'attendance-range':1}});
    expect(a.tracker.snapshot().counters['attendance|getDocs|server|direct'].documents).toBe(2);
    expect(JSON.stringify(a.tracker.snapshot())).not.toContain('private-A');
});
test('H07: aggregate other-tab warning and session conclusion have distinct containers, times and sources',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t),b=make(idb,'b',()=>t);
    for(let i=0;i<4;i++){b.event('getDocs','attempt',20);t+=5000;}
    await b.tracker.flush();a.event('getDocs','server',1,1);await a.tracker.flush();
    const report=await a.tracker.accountReport();
    expect(repeated(report)).toBeDefined();expect(report.shadow.stage).toBe('normal');
    HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new Event('close'));};
    const panel=openFirebaseDiagnostics({readReport:async()=>({sessions:[],storageStatus:'saved'}),readAccountReport:async()=>report,now:()=>t});
    try{
        await panel.refresh();
        const aggregate=document.querySelector('.fd-account-observations'),local=document.querySelector('.fd-account-shadow');
        expect(aggregate.textContent).toContain('Posibles lecturas repetitivas');
        expect(aggregate.textContent).toContain('Otras pestañas: hasta su último guardado');
        expect(aggregate.textContent).toContain('Muestra al');
        expect(local.textContent).toContain('Solo esta pestaña y sesión');
        expect(local.textContent).toContain('Evaluación al');
        expect(local.textContent).toContain('No descarta señales de otras pestañas');
        expect(local.textContent).not.toContain('Posibles lecturas repetitivas');
        expect(document.querySelector('.fd-account').textContent).not.toContain('private-A');
    }finally{panel.close();}
});

test.each([
    ['arranque',()=>[['getDocs','attempt',3,0],['getDocs','server',3,239]] ,[]],
    ['importación',()=>[['batch','attempt',1,0],['batch-write','ok',500,500]],['mutation-volume']],
    ['restauración',()=>[['getDocs','attempt',1,0],['getDocs','server',1,2000]],['server-volume']],
    ['asistencia',()=>[['setDoc','ok',2,2],['save-request','start',3,0,undefined,'local']],[]],
    ['nómina',()=>[['getDocs','attempt',3,0],['getDocs','server',3,100]],[]],
    ['caja chica activa',()=>[['getDocs','attempt',2,0,'petty-cash-load'],['getDocs','server',2,20,'petty-cash-load'],['listen','start',1,0]],[]],
])('H05 fixture legítimo: %s mantiene diagnóstico consultivo',(_,events,expected)=>{
    const a=make(undefined,'a',()=>base);
    for(const args of events())a.event(...args);
    const r=a.tracker.accountSnapshot();
    expect(r.anomalies.signals.map(s=>s.code)).toEqual(expected);
    expect(r.shadow.enforced).toBe(false);
});

test('H05: intermittent network and sustained repeated reads remain candidates, not inferred loops',()=>{
    let t=base;const a=make(undefined,'a',()=>t);
    for(let i=0;i<4;i++){
        a.event('getDocs','attempt',20,0,'petty-cash-load');
        a.event('getDocs','error',3);
        a.event('getDocs','server',17,17,'petty-cash-load');
        t+=5000;
    }
    const r=a.tracker.accountSnapshot();
    expect(r.anomalies.signals.map(s=>s.code)).toEqual(expect.arrayContaining(['repeated-reads','repeated-errors']));
    expect(r.anomalies.signals.every(s=>s.causality==='not-established')).toBe(true);
    expect(r.shadow.enforced).toBe(false);
});
test('H05: context from another tab is aggregated but never attributed to the current session',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t),b=make(idb,'b',()=>t);
    for(let i=0;i<4;i++){b.event('getDocs','attempt',20,0,'snapshot-catalog');t+=5000;}
    await b.tracker.flush();a.event('getDocs','server',1,1);
    const r=await a.tracker.accountReport();
    expect(r.anomalies.readPurpose).toMatchObject({known:80,unknown:0,counts:{'snapshot-catalog':80}});
    expect(r.shadow.stage).toBe('normal');
    expect(r.shadow.enforced).toBe(false);
});
