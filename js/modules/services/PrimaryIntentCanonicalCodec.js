/**
 * Deterministic typed evidence for the original durable intent, shared
 * between local capture and a future trusted verifier. No writer or
 * authentication is installed. The digest is not the eventual merged day.
 */
const MAX_BYTES=8*1024*1024,MAX_NODES=200000,MAX_DEPTH=64;
const fail=()=>Object.assign(Error('Primary canonical content cannot be represented exactly'),{code:'primary-canonical-invalid'});
const plain=value=>!!value&&typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const safeKey=key=>typeof key==='string'&&!['__proto__','constructor','prototype'].includes(key);
const numberText=value=>Object.is(value,-0)?'-0':String(value);
function budget(options={}){
    const {maxBytes=MAX_BYTES,maxNodes=MAX_NODES}=options;
    if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_BYTES||
        !Number.isSafeInteger(maxNodes)||maxNodes<1||maxNodes>MAX_NODES||
        typeof TextEncoder!=='function')throw fail();
    let nodes=0,textUnits=0;
    return {maxBytes,maxNodes,touch(depth){if(++nodes>maxNodes||depth>MAX_DEPTH)throw fail();},
        text(value){if(typeof value!=='string'||(textUnits+=value.length)>maxBytes)throw fail();},
        bytes(text){if(typeof text!=='string'||text.length>maxBytes||new TextEncoder().encode(text).length>maxBytes)throw fail();}};
}
export function encodePrimaryCanonicalValue(value,options={}){
    const limit=budget(options),seen=new WeakSet();
    function encode(v,depth){
        limit.touch(depth);
        if(v===null)return ['z'];
        if(v===undefined)return ['u'];
        if(typeof v==='boolean')return ['b',v];
        if(typeof v==='number'&&Number.isFinite(v))return ['n',numberText(v)];
        if(typeof v==='string'){limit.text(v);return ['s',v];}
        if(!v||typeof v!=='object'||seen.has(v)||Object.getOwnPropertySymbols(v).length)throw fail();
        seen.add(v);
        let encoded;
        if(v instanceof Date){
            if(Object.getPrototypeOf(v)!==Date.prototype||Object.getOwnPropertyNames(v).length||
                !Number.isFinite(Date.prototype.getTime.call(v)))throw fail();
            encoded=['d',Date.prototype.toISOString.call(v)];
        }else if(Array.isArray(v)){
            if(v.length>limit.maxNodes||Object.getOwnPropertyNames(v).length!==v.length+1)throw fail();
            const items=[];
            for(let i=0;i<v.length;i++){
                const descriptor=Object.getOwnPropertyDescriptor(v,i);
                if(!descriptor||!own(descriptor,'value')||!descriptor.enumerable)throw fail();
                items.push(encode(descriptor.value,depth+1));
            }
            encoded=['a',items];
        }else if(plain(v)){
            const keys=Object.getOwnPropertyNames(v);
            if(keys.length>limit.maxNodes)throw fail();
            encoded=['o',keys.sort().map(k=>{
                limit.text(k);
                if(!safeKey(k))throw fail();
                const descriptor=Object.getOwnPropertyDescriptor(v,k);
                if(!descriptor||!own(descriptor,'value')||!descriptor.enumerable)throw fail();
                return [k,encode(descriptor.value,depth+1)];
            })];
        }else throw fail();
        seen.delete(v);return encoded;
    }
    const text=JSON.stringify(encode(value,0));
    limit.bytes(text);return text;
}
export function decodePrimaryCanonicalValue(text,options={}){
    const limit=budget(options);limit.bytes(text);
    let parsed;try{parsed=JSON.parse(text);}catch(_){throw fail();}
    function decode(item,depth){
        limit.touch(depth);
        if(!Array.isArray(item)||!item.length||item.length>2)throw fail();
        const [tag,v]=item;
        if(tag==='z'&&item.length===1)return null;
        if(tag==='u'&&item.length===1)return undefined;
        if(item.length!==2)throw fail();
        if(tag==='b'&&typeof v==='boolean')return v;
        if(tag==='s'&&typeof v==='string'){limit.text(v);return v;}
        if(tag==='n'&&typeof v==='string'){
            const number=Number(v);
            if(Number.isFinite(number)&&numberText(number)===v)return number;
            throw fail();
        }
        if(tag==='d'&&typeof v==='string'){
            const date=new Date(v);
            if(Number.isFinite(date.getTime())&&date.toISOString()===v)return date;
            throw fail();
        }
        if(tag==='a'&&Array.isArray(v)&&v.length<=limit.maxNodes)return v.map(x=>decode(x,depth+1));
        if(tag==='o'&&Array.isArray(v)&&v.length<=limit.maxNodes){
            let prior;
            return Object.fromEntries(v.map(pair=>{
                if(!Array.isArray(pair)||pair.length!==2||!safeKey(pair[0])||
                    (prior!==undefined&&pair[0]<=prior))throw fail();
                limit.text(pair[0]);prior=pair[0];
                return [pair[0],decode(pair[1],depth+1)];
            }));
        }
        throw fail();
    }
    const value=decode(parsed,0);
    // Reject alternate encodings, whitespace and duplicate keys, not just
    // malformed JSON. Every accepted payload has exactly one wire encoding.
    if(encodePrimaryCanonicalValue(value,options)!==text)throw fail();
    return value;
}
export async function canonicalPrimaryDigest(text,options={}){
    const limit=budget(options);limit.bytes(text);
    if(typeof globalThis.crypto?.subtle?.digest!=='function')throw fail();
    const digest=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
