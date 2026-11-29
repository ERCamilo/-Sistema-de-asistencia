import 'fake-indexeddb/auto';
import { randomUUID } from 'crypto';
import { auth, getDocs, runTransaction } from '../modules/data/firebase.js';

if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: randomUUID });
if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { describeDailyEvent, summarizeCashDay, summarizeWorkDay, validDailyLogDate } from '../modules/features/dailylog/DailyLogModel.js';
import { pullDailyLogEvents, readLocalDailyLog, saveDailyLogEvent, syncDailyLogEvents } from '../modules/features/dailylog/DailyLogStore.js';

jest.mock('../modules/services/IndexedDBService.js', () => {
    const Real = jest.requireActual('actual/services/IndexedDBService.js').IndexedDBService;
    return {indexedDBService:new Real('daily-log-tests')};
});

const day = '2026-11-29';
const scope = {enabled:true,projectId:'a',defaultProjectId:'a'};
const context = {uid:'u',projectId:'a',day,isCurrent:()=>true};
const original = {kind:'pour',description:'Vaciado de la losa',time:'14:15'};

test('attendance counts unique people, records worked positions and excludes other worksites', () => {
    const here = {day,date:day,projectId:'a',present:true};
    const rows = [
        {...here,employeeId:'1',positionHours:[{positionId:'mason',hours:4},{positionId:'mason',hours:1},{positionId:'helper',hours:3}]},
        {...here,employeeId:'2',selectedPosition:'mason'},
        {...here,employeeId:'3',projectId:'b',selectedPosition:'mason'},
        {...here,employeeId:'4',deletedAt:1,selectedPosition:'mason'},
        {...here,employeeId:'5',present:false,selectedPosition:'helper'}
    ];
    expect(summarizeWorkDay(rows,[{id:'mason',name:'Albañil'},{id:'helper',name:'Ayudante'}],day,scope)).toMatchObject({
        total:2,multiple:1,positions:[{name:'Albañil',count:2},{name:'Ayudante',count:1}]
    });
});

test('cash uses expense date and linked closed periods, excludes deposits and other worksites', () => {
    const expense = {id:'one',type:'gasto',date:day,periodId:'p',category:'Materiales',amount:2500.33};
    const data = { day, projectId:'a', cajas:[{id:'cash',officialProjectId:'a'},{id:'other',officialProjectId:'b'}],
        periods:[{id:'p',projectId:'cash',status:'cerrada'},{id:'q',projectId:'other'}],
        movements:[expense,expense,{...expense,id:'two',amount:0.67},{...expense,id:'three',type:'reposicion',amount:900},
            {...expense,id:'four',periodId:'q'}, {...expense,id:'five',deletedAt:1}] };
    expect(summarizeCashDay(data)).toMatchObject({total:250100,categories:[['Materiales',250100]],expenses:[{id:'one'},{id:'two'}]});
});

test('calendar and event validation keep invalid days and empty text out', () => {
    expect(validDailyLogDate('2026-02-30')).toBe(false);
    expect(validDailyLogDate(day)).toBe(true);
    expect(() => describeDailyEvent({...original,description:'   '})).toThrow('descripción');
    expect(() => describeDailyEvent({...original,time:'24:01'})).toThrow('hora');
});

test('local transactions preserve independent events, block stale revisions and isolate account and project', async () => {
    const first = await saveDailyLogEvent(context,original);
    const second = await saveDailyLogEvent(context,{...original,kind:'delivery',description:'Llegó el acero'});
    await saveDailyLogEvent(context,{...original,description:'Terminó el vaciado'},first);
    await expect(saveDailyLogEvent(context,original,first)).rejects.toThrow('cambió');
    await expect(saveDailyLogEvent({...context,isCurrent:()=>false},original)).rejects.toThrow('Cambió la obra');
    expect((await readLocalDailyLog(context)).map(row=>row.description).sort()).toEqual(['Llegó el acero','Terminó el vaciado']);
    expect(await readLocalDailyLog({...context,uid:'otra'})).toEqual([]);
    expect(await readLocalDailyLog({...context,projectId:'otra'})).toEqual([]);
    const deleted = await saveDailyLogEvent(context,{...second,deleted:true},second);
    expect(deleted.deletedAt).not.toBeNull();
    expect((await saveDailyLogEvent(context,{...deleted,deleted:false},deleted)).deletedAt).toBeNull();
});

test('daily records and their scope exist in the upgraded database', async () => {
    const db = new IndexedDBService('daily-log-migration');
    await db.init();
    expect(db.db.version).toBe(23);
    const store = db.db.transaction('dailyLogEvents').objectStore('dailyLogEvents');
    expect(store.keyPath).toEqual(['uid','projectId','eventId']);
    expect(store.index('workDay').keyPath).toEqual(['uid','projectId','day']);
});

test('cloud retries use a stable ID and remote conflicts preserve the local draft', async () => {
    const ctx = {...context,uid:'cloud-test'};
    auth.currentUser = {uid:ctx.uid};
    const event = await saveDailyLogEvent(ctx,original);
    let remote = null;
    const set = jest.fn((_ref,data) => { remote = data; });
    runTransaction.mockImplementation((_db,fn) => fn({
        get:async () => ({exists:()=>remote != null,data:()=>remote}), set
    }));
    try {
        await syncDailyLogEvents(ctx.uid);
        expect(remote.eventId).toBe(event.eventId);
        expect(remote).not.toHaveProperty('pending');
        expect(set).toHaveBeenCalledTimes(1);
        await syncDailyLogEvents(ctx.uid);
        expect(set).toHaveBeenCalledTimes(1);
        const [local] = await readLocalDailyLog(ctx);
        await saveDailyLogEvent(ctx,{...original,description:'Cambio local'},local);
        remote = {...remote,description:'Cambio remoto',revision:'another-device'};
        await syncDailyLogEvents(ctx.uid);
        getDocs.mockResolvedValueOnce({metadata:{fromCache:false},docs:[{data:()=>remote}]});
        await pullDailyLogEvents(ctx);
        expect(await readLocalDailyLog(ctx)).toMatchObject([{description:'Cambio local',pending:true,conflict:true}]);
        expect(set).toHaveBeenCalledTimes(1);
    } finally {
        delete auth.currentUser;
    }
});
