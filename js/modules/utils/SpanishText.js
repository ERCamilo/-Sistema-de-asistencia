// Deterministic Spanish text extraction. Values are proposals, never writes.
export const normalizeSpanishText = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const units = {un:1,uno:1,una:1,dos:2,tres:3,cuatro:4,cinco:5,seis:6,siete:7,ocho:8,nueve:9};
const small = {cero:0,...units,diez:10,once:11,doce:12,trece:13,catorce:14,quince:15,dieciseis:16,diecisiete:17,dieciocho:18,diecinueve:19,veinte:20,veintiun:21,veintiuno:21,veintiuna:21,veintidos:22,veintitres:23,veinticuatro:24,veinticinco:25,veintiseis:26,veintisiete:27,veintiocho:28,veintinueve:29};
const tens = {treinta:30,cuarenta:40,cincuenta:50,sesenta:60,setenta:70,ochenta:80,noventa:90};
const hundreds = {cien:100,ciento:100,doscientos:200,doscientas:200,trescientos:300,trescientas:300,cuatrocientos:400,cuatrocientas:400,quinientos:500,quinientas:500,seiscientos:600,seiscientas:600,setecientos:700,setecientas:700,ochocientos:800,ochocientas:800,novecientos:900,novecientas:900};
const own = (obj,k) => Object.hasOwn(obj,k);
function under100(tokens) {
    if (tokens.length === 1 && own(small,tokens[0])) return small[tokens[0]];
    if (tokens.length === 1 && own(tens,tokens[0])) return tens[tokens[0]];
    if (tokens.length === 3 && own(tens,tokens[0]) && tokens[1] === 'y' && own(units,tokens[2])) return tens[tokens[0]]+units[tokens[2]];
    return null;
}
function under1000(tokens) {
    if (!tokens.length) return null;
    if(tokens.length===1 && /^\d{1,3}$/.test(tokens[0])) return Number(tokens[0]);
    if (own(hundreds,tokens[0])) {
        if (tokens.length === 1) return hundreds[tokens[0]];
        if (tokens[0] === 'cien') return null;
        const tail=under100(tokens.slice(1)); return tail > 0 ? hundreds[tokens[0]]+tail : null;
    }
    return under100(tokens);
}
function integerWords(tokens) {
    if (!tokens.length) return null;
    const million=tokens.findIndex(t=>t==='millon'||t==='millones');
    if (million>=0) {
        const lead=under1000(tokens.slice(0,million));
        if (!(lead>0) || (tokens[million]==='millon')!==(lead===1)) return null;
        const after=tokens.slice(million+1);
        if (after.some(t=>t==='millon'||t==='millones')) return null;
        const rest=after.length ? integerWords(after) : 0;
        return rest===null || rest>=1000000 ? null : lead*1000000+rest;
    }
    const thousand=tokens.indexOf('mil');
    if (thousand>=0) {
        if (tokens.slice(thousand+1).includes('mil')) return null;
        const lead=thousand===0?1:under1000(tokens.slice(0,thousand));
        const rest=tokens.length===thousand+1?0:under1000(tokens.slice(thousand+1));
        return lead>0 && rest!==null ? lead*1000+rest : null;
    }
    return under1000(tokens);
}

export function parseSpanishInteger(text) {
    const value=normalizeSpanishText(text);
    if (/^\d{1,9}$/.test(value)) return Number(value);
    if (!/^[a-z0-9 ]+$/.test(value)) return null;
    const n=integerWords(value.split(' '));
    return Number.isSafeInteger(n)&&n>=0&&n<=999999999?n:null;
}
function moneyNumber(text) {
    const value=normalizeSpanishText(text).replace(/^rd\s*\$\s*|^\$\s*/,'').replace(/\s+pesos?(?: dominicanos?)?$/,'').trim();
    if (/^\d{1,9}(?:[.,]\d{1,2})?$/.test(value)) return Number(value.replace(',','.'));
    if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(value)) return Number(value.replace(/,/g,''));
    // A lone dot followed by three digits is deliberately ambiguous.
    if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(value)) return Number(value.replace(/\./g,'').replace(',','.'));
    if (/^\d{1,3}(?: \d{3})+[.,]\d{1,2}$/.test(value)) return Number(value.replace(/ /g,'').replace(',','.'));
    return parseSpanishInteger(value);
}
export function parseVoiceMoney(text) {
    const value=normalizeSpanishText(text);
    if(value.length>200)return null;
    const cents=value.match(/^(.*?)\s+(?:con|y)\s+(.+?)\s+centavos?$/);
    const justCents=value.match(/^(.+?)\s+centavos?$/);
    let amount=null;
    if(cents){
        const base=moneyNumber(cents[1]),tail=parseSpanishInteger(cents[2]);
        if(Number.isInteger(base)&&base>=0&&tail!==null&&tail<100)amount=(base*100+tail)/100;
    }else if(justCents){
        const tail=parseSpanishInteger(justCents[1]);
        if(tail!==null&&tail<100)amount=tail/100;
    }else amount=moneyNumber(value);
    return Number.isFinite(amount)&&amount>0&&amount<=999999999.99?amount:null;
}

const months=Object.freeze(['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre']);
const monthIndex=text=>text==='setiembre'?9:months.indexOf(text)+1;
function realDate(year,month,day){
    if(!Number.isInteger(year)||year<1000||year>9999||!Number.isInteger(month)||!Number.isInteger(day)||month<1||month>12||day<1||day>31)return null;
    const iso=String(year)+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
    const date=new Date(iso+'T12:00:00Z');
    return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===iso?iso:null;
}
const knownReference=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&realDate(...value.split('-').map(Number))===value;
export function parseSpanishDate(text,referenceDate){
    const value=normalizeSpanishText(text).replace(/^(?:el\s+)?(?:dia\s+)?/,'');
    if(value.length>100)return null;
    const ref=knownReference(referenceDate)?referenceDate:null;
    const relative={hoy:0,ayer:-1,anteayer:-2,manana:1};
    if(Object.hasOwn(relative,value)){
        if(!ref)return null;
        const date=new Date(ref+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+relative[value]);
        return {date:date.toISOString().slice(0,10),assumedYear:false};
    }
    let y,m,d;
    const iso=value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const numeric=value.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
    const verbal=value.match(/^(.+?) de ([a-z]+)(?: de(?:l)? (.+))?$/);
    if(iso){[,y,m,d]=iso.map(Number);}
    else if(numeric){d=Number(numeric[1]);m=Number(numeric[2]);y=numeric[3]?Number(numeric[3]):null;}
    else if(verbal){
        d=['primero','primer'].includes(verbal[1])?1:parseSpanishInteger(verbal[1]);
        m=monthIndex(verbal[2]);
        y=verbal[3]?parseSpanishInteger(verbal[3]):null;
        if(verbal[3]&&y===null)return null;
    }else return null;
    const assumedYear=y==null;
    if(assumedYear){if(!ref)return null;y=Number(ref.slice(0,4));}
    let date=realDate(y,m,d);
    if(date&&assumedYear&&date>ref)date=realDate(y-1,m,d);
    return date?{date,assumedYear}:null;
}
// Only remove a date when its complete trailing expression is valid. An explicit
// but malformed date must not silently become today's date or a person's name.
export function splitSpanishDateSuffix(text,referenceDate){
    const input=normalizeSpanishText(text);
    const anchors=[];
    for(const match of input.matchAll(/(?:^|\s)(?:con fecha|fecha)(?: del?)?\s+/g))anchors.push({start:match.index,at:match.index+match[0].length});
    const monthPattern=months.concat('setiembre').join('|');
    const dayPattern='(?:\\d{1,2}|primero|primer|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieci[a-z]+|veinte|veinti[a-z]+|treinta(?: y uno)?)';
    const dateStart=new RegExp('(?:^|\\s)(?:el\\s+)?(?=(?:'+dayPattern+' de (?:'+monthPattern+')\\b|\\d{1,4}[/\\-]\\d{1,2}|(?:hoy|ayer|anteayer|manana)\\b))','g');
    for(const match of input.matchAll(dateStart))anchors.push({start:match.index,at:match.index+match[0].length});
    // Explicit day syntax with unknown month or malformed date is also caught.
    const explicit=new RegExp('(?:^|\\s)el\\s+(?:dia\\s+)?(?='+dayPattern+'(?:\\s+de\\s+|\\/))','g');
    for(const match of input.matchAll(explicit))anchors.push({start:match.index,at:match.index+match[0].length});
    if(!anchors.length)return {body:input,date:null,assumedYear:false,invalid:false};
    anchors.sort((a,b)=>a.start-b.start||b.at-a.at);
    const {start,at}=anchors[0],parsed=parseSpanishDate(input.slice(at),referenceDate);
    return parsed?{body:input.slice(0,start).trim(),...parsed,invalid:false}:{body:input,date:null,assumedYear:false,invalid:true};
}
