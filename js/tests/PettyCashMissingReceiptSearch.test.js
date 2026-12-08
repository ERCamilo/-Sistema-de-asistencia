import { loadPettyCashScreen, PettyCashTab } from '../modules/features/pettycash/PettyCashUI.js';
import { state } from '../modules/core/AppState.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';

beforeAll(() => loadPettyCashScreen());

const base = { projectId:'p',periodId:'per',type:'gasto',date:'2026-11-10',amount:100 };
const records = [
    {...base,id:'missing',recordNumber:1,paidTo:'Ferretería sin foto'},
    {...base,id:'pending',recordNumber:2,paidTo:'Ferretería local',receiptStatus:'local'},
    {...base,id:'uploaded',recordNumber:3,paidTo:'Factura subida',hasReceipt:true,receiptStatus:'uploaded'},
    {...base,id:'declared',recordNumber:4,paidTo:'Factura declarada',hasReceipt:true},
    {...base,id:'review',recordNumber:5,paidTo:'Ferretería por revisar',reviewPending:true},
    {...base,id:'fund',recordNumber:6,type:'reposicion',description:'Fondo semanal'},
    {...base,id:'other',recordNumber:7,periodId:'other',paidTo:'Otro periodo'}
];
const previous = state.settings.newPettyCashScreen;
beforeEach(()=>{setProjectsEnabled(false);});
afterEach(()=>{state.pettyCash=null;state.settings.newPettyCashScreen=previous;document.body.innerHTML='';});
function paint(modern, filter='todos', query=''){
    state.settings.newPettyCashScreen=modern;
    state.pettyCash={projects:[{id:'p',name:'Obra'}],periods:[{id:'per',projectId:'p',label:'Noviembre',status:'abierta',openingDate:'2026-11-01'}],movements:records,selectedProjectId:'p',selectedPeriodId:'per',movementSearchQuery:query,screenFilter:filter,movementVisibleCount:50,receiptQueueHiddenIds:[]};
    document.body.innerHTML=PettyCashTab();
}
function row(id){return document.querySelector('[data-app-fn="pcOpenMovement"][data-arg="'+id+'"]');}
test.each([false,true])('marca sin comprobante y filtro junto a búsqueda (nueva=%s)',modern=>{
    paint(modern);
    const filter=document.querySelector('[data-app-fn="pcFilterState"][data-arg="respaldo"]');
    expect(filter.textContent).toContain('Sin comprobante');
    expect(filter.textContent).toContain('2');
    for(const id of ['missing','review'])expect(row(id).textContent).toContain('Sin comprobante');
    for(const id of ['pending','uploaded','declared','fund'])expect(row(id).textContent).not.toContain('Sin comprobante');
    expect(row('other')).toBeNull();
    const before=JSON.stringify(records);
    paint(modern,'respaldo','ferreteria');
    expect(row('missing')).not.toBeNull();
    expect(row('review')).not.toBeNull();
    for(const id of ['pending','uploaded','declared','fund','other'])expect(row(id)).toBeNull();
    expect(JSON.stringify(records)).toBe(before);
});
