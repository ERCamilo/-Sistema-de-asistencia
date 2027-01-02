import { IDBFactory } from 'fake-indexeddb';
import { Blob as NativeBlob } from 'node:buffer';
import { webcrypto, randomUUID } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { VoiceStore, VoiceEngineStore } from '../modules/features/voice/VoiceStore.js';
import { VoiceMvpUI } from '../modules/features/voice/VoiceUI.js';
import { getVoiceEngine, setVoiceEngine, setVoiceLiveTranscript, localVoiceRequestId } from '../modules/features/voice/VoiceEnginePreference.js';
import { sendVoiceRecording } from '../modules/features/voice/VoiceCore.js';
import { interpretLocalVoice } from '../modules/features/voice/VoiceLocalIntent.js';
globalThis.TextEncoder=TextEncoder;
Object.defineProperty(crypto,'subtle',{value:webcrypto.subtle,configurable:true});
crypto.randomUUID=randomUUID;
globalThis.structuredClone=function clone(value){if(value instanceof NativeBlob)return value.slice(0,value.size,value.type);if(Array.isArray(value))return value.map(clone);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,clone(v)]));return value;};
const uid='pilot',projectKey='p',localId=localVoiceRequestId('new'),cloudId='old';
const sample=(requestId,extra={})=>({uid,projectKey,requestId,createdAt:Date.now(),audio:new NativeBlob(['sound']),fileBase64:'c291bmQ=',mimeType:'audio/webm',fileName:'voice.webm',context:{localDate:'2027-01-02'},...extra});
const originalFetch=global.fetch;
let store, indexedDB, token, ui;
beforeEach(async()=>{
    localStorage.clear();indexedDB=new IDBFactory();store=new VoiceEngineStore({indexedDB});token=jest.fn(async()=> 'token');
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});global.fetch=jest.fn();
    const adapter={getUser:()=>({uid,getIdToken:token}),getScope:()=>({enabled:true,projectId:projectKey}),isEnabled:()=>true,getSettings:()=>({voiceMvpEnabled:true}),
        getEmployees:()=>[{id:'e',name:'Ana',number:'1'}],getEndpoint:()=> 'https://voice.example/test',onLoan:jest.fn(),onAttendance:jest.fn(),
        processLocalVoice:jest.fn(async record=>interpretLocalVoice('Préstamo de 250 a Ana',record.requestId))};
    ui=new VoiceMvpUI(adapter,{store});ui.dialog={open:false};ui.render=jest.fn();
});
afterEach(()=>{store.close();localStorage.clear();global.fetch=originalFetch;jest.restoreAllMocks();});
test('preference scoped to device/account, local-only failure when unavailable',()=>{
    expect(getVoiceEngine(uid)).toBe('gemini');setVoiceEngine(uid,'local');expect(getVoiceEngine(uid)).toBe('local');expect(getVoiceEngine('other')).toBe('gemini');
    expect(getVoiceEngine(uid,{getItem(){throw Error('blocked');}})).toBe('local');
});
test('local clip is invisible to older database, survives reopen and cannot be sent after switch off',async()=>{
    setVoiceEngine(uid,'local');await store.put(sample(localId,{voiceEngine:'local'}));await store.put(sample(cloudId));
    const older=new VoiceStore({indexedDB});expect(await older.get(uid,localId)).toBeUndefined();expect(await older.get(uid,cloudId)).toBeDefined();older.close();
    store.close();store=new VoiceEngineStore({indexedDB});ui.store=store;setVoiceEngine(uid,'gemini');ui.record=await store.get(uid,localId);
    await ui.process();const saved=await store.get(uid,localId);
    expect(saved).toMatchObject({processingState:'ready',result:{intent:'crear_prestamo',needsReview:true},draft:{principal:250}});
    expect(global.fetch).not.toHaveBeenCalled();expect(token).not.toHaveBeenCalled();expect(ui.adapter.onLoan).not.toHaveBeenCalled();
    await expect(sendVoiceRecording({url:'https://voice.example/test',record:saved,getToken:token})).rejects.toMatchObject({code:'LOCAL_ONLY'});
    expect(await store.list(uid,projectKey)).toHaveLength(2);
});
test('cloud pending remains queued in local mode, even online; local failures never fall back',async()=>{
    Object.defineProperty(navigator,'onLine',{configurable:true,value:true});setVoiceEngine(uid,'local');
    await store.put(sample(cloudId,{processingState:'queued',autoResume:true}));await store.put(sample(localId,{voiceEngine:'local'}));
    ui.adapter.processLocalVoice.mockRejectedValue(Error('model unavailable'));ui.record=await store.get(uid,localId);
    await ui.process();expect(await store.get(uid,localId)).toMatchObject({processingState:'error',autoResume:false,error:{retryable:true}});
    await ui.resumePending({automatic:true});expect(await store.get(uid,cloudId)).toMatchObject({processingState:'queued'});
    expect(global.fetch).not.toHaveBeenCalled();expect(token).not.toHaveBeenCalled();
});
test('local interpretation does not automatically select financial employee or invoke business save',async()=>{
    setVoiceEngine(uid,'local');await store.put(sample(localId,{voiceEngine:'local'}));ui.record=await store.get(uid,localId);await ui.process();
    ui.matches=[{employee:ui.adapter.getEmployees()[0],score:1}];await ui.routeResult();
    expect(ui.view).toBe('employees');expect(ui.record.selectedEmployeeId).toBeFalsy();expect(ui.adapter.onLoan).not.toHaveBeenCalled();
    await ui.selectEmployee(ui.adapter.getEmployees()[0]);expect(ui.view).toBe('loan');expect(ui.record.draft.principal).toBe(250);expect(ui.adapter.onLoan).not.toHaveBeenCalled();
});
test('the ordinary microphone freezes its engine at capture start, not completion',async()=>{
    setVoiceEngine(uid,'local');let callbacks;
    ui.dialog={open:false,showModal(){this.open=true;},close(){this.open=false;}};
    ui.view='audio';ui.setCaptureState=jest.fn();ui.showWave=jest.fn();ui.feedback={play:jest.fn()};ui.refreshMatches=jest.fn(async()=>{});
    ui.adapter.getSettings=()=>({voiceMvpEnabled:true,voiceReviewBeforeSend:true});
    ui.recorderFactory=options=>{callbacks=options;return {start:async()=>{},cancel:()=>{}};};
    await ui.action('record');expect(ui.recording).toBe(true);setVoiceEngine(uid,'gemini');
    await callbacks.onComplete({audio:new NativeBlob(['captured']),fileBase64:'Y2FwdHVyZWQ=',mimeType:'audio/webm',durationMs:2500});
    expect(ui.record.voiceEngine).toBe('local');expect(ui.record.requestId).toMatch(/^asr-local:/);
    expect(await store.local.get(uid,ui.record.requestId)).toBeDefined();expect(await store.cloud.get(uid,ui.record.requestId)).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
});

test('compact spoken order prepares the exact employee/amount in the normal loan review',async()=>{
    setVoiceEngine(uid,'local');
    ui.adapter.getEmployees=()=>[{id:'e',name:'Erlin',number:'1'}];
    ui.adapter.processLocalVoice.mockImplementation(async record=>interpretLocalVoice('prestamo erlin 500 pesos',record.requestId));
    await store.put(sample(localId,{voiceEngine:'local'}));ui.record=await store.get(uid,localId);
    await ui.process();await ui.routeResult();
    expect(ui.record.result).toMatchObject({intent:'crear_prestamo',employee:{spokenName:'erlin'},extracted:{amount:500}});
    expect(ui.view).toBe('employees');expect(ui.record.selectedEmployeeId).toBeFalsy();
    await ui.selectEmployee(ui.adapter.getEmployees()[0]);
    expect(ui.view).toBe('loan');expect(ui.record.draft.principal).toBe(500);
    expect(ui.adapter.onLoan).not.toHaveBeenCalled();expect(global.fetch).not.toHaveBeenCalled();
});

test.each([['gemini',true,false],['local',false,false],['local',true,true]])('live callbacks only on opt-in local capture: %s %s',async(engine,enabled,expected)=>{
    setVoiceEngine(uid,engine);setVoiceLiveTranscript(uid,enabled);
    ui.dialog={open:false,showModal(){this.open=true;},close(){this.open=false;}};
    ui.view='audio';ui.setCaptureState=jest.fn();ui.feedback={play:jest.fn()};let callbacks;
    ui.recorderFactory=options=>{callbacks=options;return{start:async()=>{},cancel:()=>{}};};
    await ui.action('record');expect(typeof callbacks.onLiveText==='function').toBe(expected);
    expect(typeof callbacks.onLiveStatus==='function').toBe(expected);
    expect(global.fetch).not.toHaveBeenCalled();expect(token).not.toHaveBeenCalled();
});

test('spoken date and amount survive local processing and employee selection in an editable loan',async()=>{
    setVoiceEngine(uid,'local');
    ui.adapter.getEmployees=()=>[{id:'e',name:'Jean-Luc',number:'1'}];
    ui.adapter.processLocalVoice.mockImplementation(async record=>interpretLocalVoice('Préstamo Jean-Luc cinco mil quinientos pesos el primero de diciembre',record.requestId,record.context));
    await store.put(sample(localId,{voiceEngine:'local'}));ui.record=await store.get(uid,localId);
    await ui.process();await ui.routeResult();
    expect(ui.record.draft).toMatchObject({principal:5500,startDate:'2026-12-01'});
    expect(ui.record.selectedEmployeeId).toBeFalsy();
    await ui.selectEmployee(ui.adapter.getEmployees()[0]);
    expect(ui.record.draft).toMatchObject({principal:5500,startDate:'2026-12-01'});
    expect(ui.adapter.onLoan).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
});
test('invalid dictated date does not open an alternative action or create a financial draft',async()=>{
    setVoiceEngine(uid,'local');
    ui.adapter.processLocalVoice.mockImplementation(async record=>interpretLocalVoice('Préstamo Ana 250 pesos el 31 de febrero',record.requestId,record.context));
    await store.put(sample(localId,{voiceEngine:'local'}));ui.record=await store.get(uid,localId);
    await ui.process();await ui.routeResult();
    expect(ui.record.result.intent).toBe('desconocida');expect(ui.record.draft).toBeNull();expect(ui.view).toBe('audio');
    await expect(ui.chooseIntent('crear_prestamo')).rejects.toThrow('Aclara');
    expect(ui.adapter.onLoan).not.toHaveBeenCalled();expect(global.fetch).not.toHaveBeenCalled();
});
