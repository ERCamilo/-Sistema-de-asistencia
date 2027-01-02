import { getVoiceEngine,setVoiceEngine,getVoiceLiveTranscript,setVoiceLiveTranscript } from '../modules/features/voice/VoiceEnginePreference.js';
import { startVoiceLiveTranscript } from '../modules/features/voice/VoiceLiveTranscript.js';
import { VoiceMvpUI } from '../modules/features/voice/VoiceUI.js';

beforeEach(()=>localStorage.clear());
test('captions are opt-in and scoped to account independently of engine',()=>{
    expect(getVoiceLiveTranscript('a')).toBe(false);
    setVoiceEngine('a','local');setVoiceLiveTranscript('a',true);
    expect(getVoiceEngine('a')).toBe('local');expect(getVoiceLiveTranscript('a')).toBe(true);
    expect(getVoiceLiveTranscript('b')).toBe(false);
    setVoiceEngine('a','gemini');expect(getVoiceLiveTranscript('a')).toBe(true);
    expect(getVoiceLiveTranscript('a',{getItem(){throw Error('blocked')}})).toBe(false);
});
function fixture() {
    let worker,node;
    class Worker {constructor(){worker=this;this.postMessage=jest.fn();this.terminate=jest.fn();}}
    class Worklet {constructor(){node=this;this.port={};this.disconnect=jest.fn();}}
    const context={audioWorklet:{addModule:jest.fn(async()=>{})}},source={connect:jest.fn(),disconnect:jest.fn()};
    const onText=jest.fn(),onStatus=jest.fn();
    const stop=startVoiceLiveTranscript({context,source,onText,onStatus,WorkerClass:Worker,WorkletClass:Worklet});
    return {get worker(){return worker;},get node(){return node;},context,source,onText,onStatus,stop};
}
test('buffers only local PCM until ready, receives provisional updates and stops cleanly',async()=>{
    const f=fixture();await Promise.resolve();
    expect(f.worker.postMessage).toHaveBeenCalledWith({type:'live-start'});
    const pcm=new Float32Array(3200);f.node.port.onmessage({data:pcm});
    expect(f.worker.postMessage).toHaveBeenCalledTimes(1);
    f.worker.onmessage({data:{type:'live-ready'}});
    expect(f.worker.postMessage).toHaveBeenCalledWith({type:'live-audio',pcm},[pcm.buffer]);
    f.worker.onmessage({data:{type:'live-text',text:'Ana 500'}});
    expect(f.onText).toHaveBeenCalledWith('Ana 500');f.stop();
    f.worker.onmessage({data:{type:'live-text',text:'stale'}});
    expect(f.onText).toHaveBeenCalledTimes(1);expect(f.worker.terminate).toHaveBeenCalledTimes(1);
    expect(f.node.port.onmessage).toBe(null);expect(f.source.disconnect).toHaveBeenCalled();
});
test('cancel before worklet initialization cannot attach microphone',async()=>{
    const f=fixture();f.stop();await Promise.resolve();
    expect(f.source.connect).not.toHaveBeenCalled();expect(f.worker.terminate).toHaveBeenCalledTimes(1);
});
test('worker failure stops captions without throwing or invoking final processing',async()=>{
    const f=fixture();await Promise.resolve();f.worker.onmessage({data:{type:'error'}});
    expect(f.onStatus).toHaveBeenLastCalledWith(expect.stringContaining('El audio se transcribirá al terminar'));
    expect(f.worker.terminate).toHaveBeenCalledTimes(1);expect(f.onText).not.toHaveBeenCalled();
});
test('caption is plain text and cleared on end; stale/foreign updates ignored',()=>{
    let uid='a';const ui=new VoiceMvpUI({getUser:()=>({uid})},{store:{}});
    ui.liveCaption=document.createElement('section');ui.liveCaption.hidden=true;
    ui.liveCaption.innerHTML='<div data-live-text></div>';ui.recording=true;ui.recordingUid='a';const token={};ui.liveCaptionToken=token;
    ui.updateLiveCaption(token,'<img src=x onerror=alert(1)>');expect(ui.liveCaption.querySelector('img')).toBeNull();
    expect(ui.liveCaption.textContent).toContain('<img');expect(ui.liveCaption.hidden).toBe(false);
    uid='b';ui.updateLiveCaption(token,'foreign');expect(ui.liveCaption.textContent).not.toContain('foreign');
    ui.clearLiveCaption();expect(ui.liveCaption.hidden).toBe(true);expect(ui.liveCaption.textContent).toBe('');
    uid='a';ui.updateLiveCaption(token,'stale');expect(ui.liveCaption.textContent).toBe('');
});
