// Optional, ephemeral captions. Never changes the captured recording or draft.
export function startVoiceLiveTranscript({context,source,onText,onStatus=()=>{},WorkerClass=globalThis.Worker,WorkletClass=globalThis.AudioWorkletNode}) {
    let worker,node,closed=false,ready=false,buffer=[],samples=0;
    const stop=()=>{
        if(closed)return;
        closed=true;buffer=[];
        if(node){node.port.onmessage=null;try{source.disconnect(node);node.disconnect();}catch(_){}}
        worker?.terminate();
    };
    const fail=()=>{if(!closed){onStatus('Vista en vivo no disponible. El audio se transcribirá al terminar.');stop();}};
    const send=pcm=>worker.postMessage({type:'live-audio',pcm},[pcm.buffer]);
    try {
        if(!WorkerClass||!WorkletClass||!context?.audioWorklet||!source)throw Error('No compatible');
        worker=new WorkerClass(new URL('./assets/voice-tinyasr/worker.js',document.baseURI));
        worker.onmessage=({data})=>{
            if(closed)return;
            try {
                if(data?.type==='live-ready'){ready=true;onStatus('Escuchando…');for(const pcm of buffer)send(pcm);buffer=[];}
                else if(data?.type==='progress')onStatus(data.message);
                else if(data?.type==='live-text'&&typeof data.text==='string'&&data.text.length<=16000)onText(data.text);
                else fail();
            }catch(_){fail();}
        };
        worker.onerror=fail;
        onStatus('Preparando texto en vivo…');
        worker.postMessage({type:'live-start'});
        context.audioWorklet.addModule(new URL('./assets/voice-tinyasr/capture.js',document.baseURI)).then(()=>{
            if(closed)return;
            // Zero outputs: process microphone frames without feeding sound back.
            node=new WorkletClass(context,'sa-voice-capture',{numberOfInputs:1,numberOfOutputs:0,channelCount:1});
            node.port.onmessage=({data:pcm})=>{
                if(closed||!(pcm instanceof Float32Array)||!pcm.length||pcm.length>16000)return;
                samples+=pcm.length;if(samples>16000*61){fail();return;}
                try{if(ready)send(pcm);else buffer.push(pcm);}catch(_){fail();}
            };
            source.connect(node);
        }).catch(fail);
    }catch(_){fail();}
    return stop;
}
