import {openFirebaseDiagnostics} from '../modules/features/diagnostics/FirebaseDiagnosticsPanel.js';
import {createFirestoreTracker} from '../modules/services/diagnostics/FirestoreTracking.js';
const at=Date.UTC(2026,11,7,12);
let controller, tracker, reads, exports;
const tick=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const section=()=>document.querySelector('.fd-account');
const text=()=>section()?.textContent||'';
function open(readAccountReport=()=>Promise.resolve(tracker.accountSnapshot())){
    controller=openFirebaseDiagnostics({readReport:async()=>{reads++;return {sessions:[],storageStatus:'saved'};},readAccountReport,
        subscribeAccountContext:fn=>tracker.subscribeAccountContext(fn),exportReport:async()=>{exports++;},now:()=>at});
}
beforeEach(()=>{
    document.body.replaceChildren();reads=0;exports=0;
    HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new Event('close'));};
    tracker=createFirestoreTracker({now:()=>at,storage:()=>null,schedule:()=>{},channelFactory:()=>null});
});
afterEach(()=>{controller?.close();controller=null;});
function observe(uid,n){tracker.setAuthenticatedAccount(uid);tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:n},tracker.captureAccountContext(uid));}
test('account section exists even with no aggregate rows; volume is not a loop, refresh is explicit',async()=>{
    observe('private-account-A',777);open();await tick();
    expect(text()).toContain('Cuenta activa');
    expect(text()).toContain('777');
    expect(text()).toContain('Volumen elevado de lectura');
    expect(text()).toContain('Solo observación');
    expect(text()).not.toContain('private-account-A');
    expect(reads).toBe(1);
    document.querySelector('[data-value="week"]').click();
    expect(text()).toContain('777');expect(reads).toBe(1);
});
test('auth changes immediately erase old account data and discard stale completion',async()=>{
    observe('A',777);open();await tick();expect(text()).toContain('777');
    const old=tracker.accountSnapshot(),pending=deferred();
    controller.close();open(()=>pending.promise);
    tracker.setAuthenticatedAccount('B');
    expect(text()).not.toContain('777');expect(text()).toContain('Actualizar');
    pending.resolve(old);await tick();
    expect(text()).not.toContain('777');
});
test('refresh failure removes account data, does not present stale observations as current',async()=>{
    observe('A',777);let fail=false;
    open(()=>fail?Promise.reject(Error('private-error')):Promise.resolve(tracker.accountSnapshot()));
    await tick();expect(text()).toContain('777');
    fail=true;await controller.refresh();await tick();
    expect(text()).not.toContain('777');expect(text()).toContain('No se pudo');
    expect(text()).not.toContain('private-error');
});
test('wipe and logout clear account view; aggregate export stays independent',async()=>{
    observe('A',777);open();await tick();
    document.querySelector('.fd-actions button:last-child').click();await tick();
    expect(exports).toBe(1);expect(text()).toContain('777');
    tracker.setAuthenticatedAccount(null);expect(text()).not.toContain('777');
    observe('B',888);await controller.refresh();expect(text()).toContain('888');
    await tracker.clear();expect(text()).not.toContain('888');
});
test('coverage labels and no-signal state are honest',async()=>{
    observe('A',1);open();await tick();
    expect(text()).toContain('No se detectaron señales en esta muestra');
    expect(text()).toContain('no garantiza');
    expect(text()).toContain('Solo esta pestaña');
    expect(text()).toContain('No incluye otros dispositivos');
});


test('shadow simulation is explicitly separate from account-wide signals and never renders active restrictions',async()=>{
    observe('A',777);
    open();await tick();
    const shadow=section().querySelector('.fd-account-shadow');
    expect(shadow.textContent).toContain('Cortacircuito simulado');
    expect(shadow.textContent).toContain('Solo esta pestaña y sesión');
    expect(shadow.textContent).toContain('No se aplica ninguna restricción');
    expect(shadow.textContent).toContain('Sin señales no significa consumo normal');
    expect(shadow.querySelector('button')).toBeNull();
    tracker.setAuthenticatedAccount('B');expect(section().querySelector('.fd-account-shadow')).toBeNull();
});


test('task policy explains conditional review without asserting live classification or enabling restrictions',async()=>{
    observe('A',777);open();await tick();
    const shadow=section().querySelector('.fd-account-shadow');
    expect(shadow.textContent).toContain('Operaciones que podrían optimizarse');
    expect(shadow.textContent).toContain('no se están evaluando llamadas individuales');
    expect(shadow.textContent).toContain('operaciones desconocidas se mantienen');
    expect(shadow.querySelector('button')).toBeNull();
});


test('recovery plan shows hypothetical delay, never a successful retry or active countdown',async()=>{
    let t=at;
    tracker=createFirestoreTracker({now:()=>t,storage:()=>null,schedule:()=>{},channelFactory:()=>null});
    tracker.setAuthenticatedAccount('A');
    for(let round=0;round<2;round++){
        for(let i=0;i<4;i++){
            tracker.record({module:'attendance',operation:'getDocs',outcome:'attempt',count:20},tracker.captureAccountContext('A'));t+=5000;
        }
        tracker.accountSnapshot();if(round===0)t+=40000;
    }
    open();await tick();
    expect(text()).toContain('Recuperación simulada');
    expect(text()).toContain('Espera propuesta');
    expect(text()).toContain('No se han programado tareas ni confirmado reintentos');
    expect(section().querySelector('.fd-account-shadow button')).toBeNull();
    tracker.setAuthenticatedAccount('B');expect(text()).not.toContain('Espera propuesta');
});
