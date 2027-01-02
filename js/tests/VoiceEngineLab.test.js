import { VoiceEngineLab } from '../modules/features/voice/VoiceEngineLab.js';
import { transcribeTinyASR } from '../modules/features/voice/VoiceTinyASR.js';

let lab;
beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open',''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    URL.createObjectURL = jest.fn(() => 'blob:test');
    URL.revokeObjectURL = jest.fn();
    if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { configurable:true, value:()=> 'test-uuid' });
});
afterEach(() => { lab?.close(); lab = null; document.body.replaceChildren(); });
function fixture(overrides = {}) {
    const local = jest.fn(async () => ({ transcript:'Doscientos cincuenta', inferenceMs: 12 }));
    const remote = jest.fn(async options => { await options.getToken(false); return { transcript:'Doscientos cincuenta', intent:'registrar_abono' }; });
    const decode = jest.fn(async () => ({ pcm:new Float32Array([0,0.1]), durationMs:1000 }));
    const getToken = jest.fn(async () => 'token-ficticio');
    const adapter = { getUser:()=>({getIdToken:getToken}), getEndpoint:()=> 'https://example.invalid/voice', onLoan:jest.fn(), onPaymentDraft:jest.fn(), onNoteDraft:jest.fn() };
    lab = new VoiceEngineLab(adapter,{guard:jest.fn(),decode,local,remote,...overrides}).open();
    return { local,remote,decode,getToken,adapter };
}
const audio = () => new Blob(['ficticio'], { type:'audio/wav' });
test('default local test performs inference with no authentication, remote call or business action', async () => {
    const { local,remote,getToken,adapter } = fixture();
    lab.setAudio(audio()); await lab.perform('run');
    expect(local).toHaveBeenCalledTimes(1); expect(remote).not.toHaveBeenCalled(); expect(getToken).not.toHaveBeenCalled();
    expect(lab.dialog.textContent).toContain('Doscientos cincuenta'); expect(adapter.onLoan).not.toHaveBeenCalled(); expect(adapter.onPaymentDraft).not.toHaveBeenCalled(); expect(adapter.onNoteDraft).not.toHaveBeenCalled();
});
test('switch alone does not send; explicit run compares exact same clip without persisting a draft', async () => {
    const {local,remote,decode} = fixture(); const clip = audio(); lab.setAudio(clip);
    await lab.perform('run'); await lab.perform('gemini'); expect(remote).not.toHaveBeenCalled();
    expect(lab.dialog.querySelector('[data-lab=run]').textContent).toBe('Enviar a Gemini');
    await lab.perform('run'); expect(remote).toHaveBeenCalledTimes(1);
    expect(remote.mock.calls[0][0].record.audio).toBe(clip); expect(decode).toHaveBeenCalledTimes(1);
    expect(local).toHaveBeenCalledTimes(1); expect(Object.keys(lab.results)).toEqual(['local','gemini']);
    expect(lab.dialog.textContent).toContain('registrar_abono');
});
test('local failure never switches to cloud', async () => {
    const failing = jest.fn(async () => { throw Error('modelo ausente'); });
    const { remote,getToken } = fixture({local:failing}); lab.setAudio(audio()); await lab.perform('run');
    expect(remote).not.toHaveBeenCalled(); expect(getToken).not.toHaveBeenCalled(); expect(lab.dialog.textContent).toContain('modelo ausente');
    expect(lab.mode).toBe('local');
});
test('closing aborts an outstanding local request and clears test data', async () => {
    let resolve,signal; const waiting = jest.fn((pcm,options) => { signal=options.signal; return new Promise(r=>resolve=r); });
    fixture({local:waiting}); lab.setAudio(audio()); const pending = lab.perform('run'); await Promise.resolve(); await Promise.resolve();
    expect(signal.aborted).toBe(false); lab.close(); expect(signal.aborted).toBe(true); resolve({transcript:'late',inferenceMs:1}); await pending;
    expect(lab.audio).toBeNull(); expect(lab.results).toEqual({}); expect(lab.dialog).toBeNull();
});
test('untrusted transcript is rendered as text, not markup; selecting new audio clears both results', async () => {
    fixture({local:async()=>({transcript:'<img src=x onerror=alert(1)>',inferenceMs:1})});
    lab.setAudio(audio()); await lab.perform('run'); expect(lab.dialog.querySelector('img')).toBeNull(); expect(lab.dialog.textContent).toContain('<img');
    lab.setAudio(audio()); expect(lab.results).toEqual({});
});
test('worker termination on cancellation, with no remote fallback', async () => {
    let instance;
    class FakeWorker { constructor() { instance=this; this.terminate=jest.fn(); } postMessage() {} }
    const controller=new AbortController(); const pending=transcribeTinyASR(new Float32Array([0]),{WorkerClass:FakeWorker,signal:controller.signal}); controller.abort();
    await expect(pending).rejects.toMatchObject({name:'AbortError'}); expect(instance.terminate).toHaveBeenCalledTimes(1);
});

test('audio lab uses the same structured local result as the ordinary microphone', async()=>{
    const {remote,getToken,adapter}=fixture({local:async()=>({transcript:'prestamo erlin 500 pesos',inferenceMs:12})});
    lab.setAudio(audio());await lab.perform('run');
    expect(lab.results.local.response).toMatchObject({ok:true,schemaVersion:1,result:{
        intent:'crear_prestamo',employee:{spokenName:'erlin'},extracted:{amount:500},needsReview:true
    }});
    expect(lab.dialog.querySelector('[data-lab-text]').value).toBe('prestamo erlin 500 pesos');
    expect(lab.dialog.querySelector('details pre').textContent).toContain('"amount": 500');
    expect(remote).not.toHaveBeenCalled();expect(getToken).not.toHaveBeenCalled();expect(adapter.onLoan).not.toHaveBeenCalled();
});
test('manual transcript correction produces an isolated JSON, without recording or cloud calls', async()=>{
    const {local,remote,decode,getToken,adapter}=fixture();
    lab.dialog.querySelector('[data-lab-text]').value='Abono Erlin 250 pesos';
    await lab.perform('interpret');
    expect(lab.typedResult).toMatchObject({result:{intent:'registrar_abono',employee:{spokenName:'erlin'},payment:{amount:250},needsReview:true}});
    const json=JSON.parse(lab.dialog.querySelector('[data-lab-typed-result] pre').textContent);
    expect(json.result.payment.amount).toBe(250);
    expect(lab.results).toEqual({});expect(local).not.toHaveBeenCalled();expect(decode).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();expect(getToken).not.toHaveBeenCalled();expect(adapter.onPaymentDraft).not.toHaveBeenCalled();
    lab.dialog.querySelector('[data-lab-text]').value='Otro texto';
    lab.dialog.querySelector('[data-lab-text]').dispatchEvent(new Event('input',{bubbles:true}));
    expect(lab.typedResult).toBeNull();expect(lab.dialog.querySelector('[data-lab-typed-result]').textContent).toBe('');
    lab.close();expect(lab.typedResult).toBeNull();
});
test('lab displays the normalized date and keeps the ISO date in the JSON',async()=>{
 const {remote,adapter}=fixture();
 lab.dialog.querySelector('[data-lab-text]').value='Préstamo Ana cinco mil quinientos pesos el primero de diciembre de 2026';
 await lab.perform('interpret');
 expect(lab.typedResult.result.extracted).toMatchObject({amount:5500,date:'2026-12-01'});
 expect(lab.dialog.querySelector('[data-lab-typed-result]').textContent).toContain('01/12/2026');
 expect(remote).not.toHaveBeenCalled();expect(adapter.onLoan).not.toHaveBeenCalled();
});
