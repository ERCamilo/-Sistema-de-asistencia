/**
 * Read-only canonical codec for Firestore REST v1 Document/Value JSON.
 * No provider call, credential, side effect, projection or application import.
 * Keep raw typed inputs separate from the logical SA state (particularly
 * packed employees, tombstones, the mirror and nested daily attendance).
 * A source inventory and complete authoritative read are separate obligations.
 */
const VERSION=1;
const collections=new Set(['employees','positions','leaders','attendance','projectsV1','projectAliasesV1','projectRegistryV1','data']);
const fail=message=>{throw new Error('Primary source codec: '+message);};
const sortKeys=(a,b)=>a<b?-1:a>b?1:0; // UTF-16 code unit order, independent of locale.
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function keys(value){
    if(value===null||typeof value!=='object'||Array.isArray(value)||
        ![Object.prototype,null].includes(Object.getPrototypeOf(value)))fail('expected plain JSON object');
    const all=Reflect.ownKeys(value);
    if(all.some(k=>typeof k!=='string'||!Object.getOwnPropertyDescriptor(value,k)?.enumerable||
        !('value' in Object.getOwnPropertyDescriptor(value,k))))fail('non-JSON object property');
    return all;
}
function limitedObject(value,allowed){
    if(keys(value).some(k=>!allowed.includes(k)))fail('unexpected JSON field');
}
function timestamp(value){
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3}|\.\d{6}|\.\d{9})?Z$/.test(value)||
        value.startsWith('0000-'))fail('invalid source timestamp');
    const millis=Date.parse(value);
    if(!Number.isFinite(millis)||new Date(millis).toISOString().slice(0,19)!==value.slice(0,19))fail('invalid source timestamp');
    return value; // do not truncate sub-millisecond precision.
}
function int64(value){
    if(typeof value!=='string'||! /^-?(?:0|[1-9][0-9]{0,18})$/.test(value)||value==='-0')fail('invalid integer');
    const n=BigInt(value);
    if(n< -9223372036854775808n||n>9223372036854775807n)fail('integer outside int64');
    return value;
}
function numericDouble(value){
    if(typeof value==='number'&&Number.isFinite(value))return Object.is(value,-0)?'-0':value;
    if(['NaN','Infinity','-Infinity'].includes(value))return value;
    return fail('invalid double');
}
function plainNumber(value,min,max){
    if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)fail('invalid geo point');
    return Object.is(value,-0)?'-0':value;
}
function checkedDepth(depth){if(depth>64)fail('value nesting exceeds supported source limit');}
function encodeFields(value,depth){
    checkedDepth(depth);
    return keys(value).sort(sortKeys).map(k=>{
        if(!k)fail('empty field name');
        return [k,encodeValue(value[k],depth+1)];
    });
}
function encodeValue(value,depth){
    checkedDepth(depth);
    const tags=keys(value);
    if(tags.length!==1)fail('ambiguous Value');
    const tag=tags[0],v=value[tag];
    switch(tag){
    case 'nullValue': if(v!==null)fail('invalid null');return [tag,null];
    case 'booleanValue': if(typeof v!=='boolean')fail('invalid boolean');return [tag,v];
    case 'stringValue': if(typeof v!=='string')fail('invalid string');return [tag,v];
    case 'integerValue': return [tag,int64(v)];
    case 'doubleValue': return [tag,numericDouble(v)];
    case 'timestampValue': return [tag,timestamp(v)];
    case 'bytesValue':
        if(typeof v!=='string'||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v))fail('invalid bytes');
        return [tag,v];
    case 'referenceValue':
        if(typeof v!=='string'||!/^projects\/[^/]+\/databases\/[^/]+\/documents(?:\/[^/]+\/[^/]+)+$/.test(v))fail('invalid reference');
        return [tag,v];
    case 'geoPointValue':
        limitedObject(v,['latitude','longitude']);
        // Protobuf JSON may omit default zero coordinates. Preserve omission
        // distinctly from an explicit numeric zero; actual null is invalid.
        return [tag,[own(v,'latitude')?plainNumber(v.latitude,-90,90):null,
            own(v,'longitude')?plainNumber(v.longitude,-180,180):null]];
    case 'mapValue':
        limitedObject(v,['fields']);
        return [tag,own(v,'fields')?encodeFields(v.fields,depth+1):null];
    case 'arrayValue':
        limitedObject(v,['values']);
        if(!own(v,'values'))return [tag,null];
        if(!Array.isArray(v.values))fail('invalid array');
        if(Object.keys(v.values).length!==v.values.length)fail('sparse or augmented array');
        return [tag,Array.from(v.values,item=>encodeValue(item,depth+1))];
    default: return fail('unsupported Value type '+tag);
    }
}
function decodeFields(value,depth){
    checkedDepth(depth);
    if(!Array.isArray(value))fail('invalid field entries');
    const seen=new Set();
    return Object.fromEntries(value.map(pair=>{
        if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||seen.has(pair[0]))fail('invalid or duplicate field');
        seen.add(pair[0]);return [pair[0],decodeValue(pair[1],depth+1)];
    }));
}
const decodeNumber=v=>v==='-0'?-0:v;
function decodeValue(value,depth){
    checkedDepth(depth);
    if(!Array.isArray(value)||value.length!==2||typeof value[0]!=='string')fail('invalid typed entry');
    const [tag,v]=value;
    switch(tag){
    case 'doubleValue': return {[tag]:decodeNumber(v)};
    case 'geoPointValue':
        if(!Array.isArray(v)||v.length!==2)fail('invalid geo entry');
        return {[tag]:{...(v[0]===null?{}:{latitude:decodeNumber(v[0])}),
            ...(v[1]===null?{}:{longitude:decodeNumber(v[1])})}};
    case 'mapValue': return {[tag]:v===null?{}:{fields:decodeFields(v,depth+1)}};
    case 'arrayValue':
        if(v!==null&&!Array.isArray(v))fail('invalid array entry');
        return {[tag]:v===null?{}:{values:v.map(item=>decodeValue(item,depth+1))}};
    default: return {[tag]:v};
    }
}
function checkRoot(root,generation=null){
    if(generation===null){
        if(typeof root!=='string'||!/^projects\/[^/]+\/databases\/[^/]+\/documents\/users\/[^/]+$/.test(root))fail('explicit source root required');
        return VERSION;
    }
    // Explicitly different namespace and envelope version. A caller using
    // the legacy codec/projection cannot interpret a versioned capture.
    if(typeof generation!=='string'||!/^g-[A-Za-z0-9_-]{1,64}$/.test(generation)||
        typeof root!=='string'||!/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}\/primaryGenerationsV1\/g-[A-Za-z0-9_-]{1,64}$/.test(root)||
        !root.endsWith('/primaryGenerationsV1/'+generation))fail('explicit versioned source root required');
    return 2;
}
function checkName(name,root){
    if(typeof name!=='string'||!name.startsWith(root+'/'))fail('different source root');
    const path=name.slice(root.length+1).split('/');
    if(path.length!==2||!path[1]||!collections.has(path[0])||
        (path[0]==='data'&&!['current','settings'].includes(path[1]))||
        (path[0]==='projectRegistryV1'&&path[1]!=='default'))fail('unrecognized primary source path');
}
export function encodePrimarySourceDocuments(documents,{root,generation=null}={}){
    const version=checkRoot(root,generation);
    if(!Array.isArray(documents)||Object.keys(documents).length!==documents.length)fail('expected document array');
    const seen=new Set();
    const entries=Array.from(documents,document=>{
        limitedObject(document,['name','fields','createTime','updateTime']);
        checkName(document.name,root);
        if(seen.has(document.name))fail('duplicate document');
        seen.add(document.name);
        return [document.name,own(document,'fields')?encodeFields(document.fields,0):null,
            own(document,'createTime')?timestamp(document.createTime):null,
            own(document,'updateTime')?timestamp(document.updateTime):null];
    }).sort((a,b)=>sortKeys(a[0],b[0]));
    return JSON.stringify([version,root,entries]);
}
export function decodePrimarySourceDocuments(encoded,{root,generation=null}={}){
    const version=checkRoot(root,generation);
    if(typeof encoded!=='string')fail('expected canonical text');
    const parsed=JSON.parse(encoded);
    if(!Array.isArray(parsed)||parsed.length!==3||parsed[0]!==version||parsed[1]!==root||!Array.isArray(parsed[2]))
        fail('unrecognized source envelope');
    const docs=parsed[2].map(entry=>{
        if(!Array.isArray(entry)||entry.length!==4)fail('invalid document entry');
        const [name,fields,createTime,updateTime]=entry;
        return {name,...(fields===null?{}:{fields:decodeFields(fields,0)}),
            ...(createTime===null?{}:{createTime}),...(updateTime===null?{}:{updateTime})};
    });
    // Reject invalid, duplicate, ambiguous, noncanonical or out-of-scope data.
    if(encodePrimarySourceDocuments(docs,{root,generation})!==encoded)fail('noncanonical source envelope');
    return docs;
}
