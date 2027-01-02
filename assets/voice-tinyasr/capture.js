/* Resampling follows the TinyASR upstream web demo (Apache-2.0, pinned
 * revision 82df8aaa266baacd80f54f80459028dd24e55b31). No audible output. */
class VoiceCaptureProcessor extends AudioWorkletProcessor {
    constructor() {
        super(); this.ratio=sampleRate/16000; this.offset=0;
        this.previous=0; this.previousFiltered=0; this.pending=[];
    }
    process(inputs) {
        const c=inputs[0]?.[0];
        if (!c?.length) return true;
        const n=c.length, x=new Float32Array(n), r=this.ratio;
        for(let i=0;i<n;i++) {
            const a=i?c[i-1]:this.previous, b=c[i], d=i+1<n?c[i+1]:b;
            x[i]=r>=2?(a+b+d)/3:b;
        }
        let t=this.offset;
        while(t<n-1) {
            const k=Math.floor(t), f=t-k, a=k<0?this.previousFiltered:x[k];
            this.pending.push(a+(x[k+1]-a)*f);
            t+=r;
        }
        this.offset=t-n; this.previous=c[n-1]; this.previousFiltered=x[n-1];
        if(this.pending.length>=3200) {
            const pcm=Float32Array.from(this.pending);this.pending=[];
            this.port.postMessage(pcm,[pcm.buffer]);
        }
        return true;
    }
}
registerProcessor('sa-voice-capture',VoiceCaptureProcessor);
