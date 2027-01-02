import { readVoiceResponse } from './VoiceCore.js';

const clean = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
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
export function parseVoiceMoney(text) {
    let value=clean(text).replace(/^rd\s*\$\s*|^\$\s*/,'').trim();
    const cents=value.match(/^(.*?)\s+(?:pesos(?: dominicanos)?\s+)?(?:con|y)\s+(.+?)\s+centavos$/);
    if(cents) {
        const base=parseVoiceMoney(cents[1]); const tail=integerWords(cents[2].split(' ')) ?? (/^\d{1,2}$/.test(cents[2])?Number(cents[2]):null);
        return base!==null && Number.isInteger(base) && tail!==null && tail>=0 && tail<100 ? base+tail/100:null;
    }
    value=value.replace(/\s+pesos(?: dominicanos)?$/,'').trim();
    let amount=null;
    if (/^\d{1,9}(?:[.,]\d{1,2})?$/.test(value)) amount=Number(value.replace(',','.'));
    else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(value)) amount=Number(value.replace(/,/g,''));
    else if (/^[a-z ]+$/.test(value)) amount=integerWords(value.split(' '));
    return Number.isFinite(amount) && amount>0 && amount<=999999999.99 ? amount:null;
}
const actionWords=/\b(?:crea|crear|registra|registrar|coloca|colocar|agrega|agregar|busca|buscar|abre|abrir|anota|anotar|haz|hacer|localiza|muestra)\b/;
const negate=/\b(?:no|nunca|jamas|cancelar|cancela|evita|evitar)\b/;
const bodyName = input => {
    const n=clean(input).replace(/^(?:al?\s+)?(?:empleado\s+)?/,'').trim();
    const number=n.match(/^(?:numero\s+|no\.\s*|#\s*)?(\d{1,12})$/);
    if(number) return {spokenName:null,spokenNumber:number[1]};
    if(!/^[\p{L}]+(?:[ -][\p{L}]+){0,7}$/u.test(n) || actionWords.test(n) || negate.test(n) || /\b(?:y|o|con|sin|por|al|para|pesos|prestamo|abono|cuota|cuotas|interes|intereses|tasa|plazo|ciento|efectivo|transferencia|nomina|gasto|nota|ayer|hoy|manana|mil|millones?)\b/.test(n) || n.split(' ').some(t=>own(small,t)||own(tens,t)||own(hundreds,t))) return null;
    return {spokenName:n,spokenNumber:null};
};
const emptyEmployee=()=>({spokenName:null,spokenNumber:null});
const issue=(code,message,field=null)=>({code,message,field});
const review=issue('LOCAL_REVIEW','Motor local experimental: comprueba el empleado, el texto y los importes antes de confirmar.');
const unknown=(text,message,code='UNCLEAR_INTENT')=>({transcript:text,intent:'desconocida',employee:emptyEmployee(),needsReview:true,issues:[issue(code,message)],loan:null});
const base=(text,intent,employee=emptyEmployee(),financial=false)=>({transcript:text,intent,employee,needsReview:financial,issues:financial?[review]:[],loan:null});
const verb='(?:crea|crear|registra|registrar|coloca|colocar|agrega|agregar|haz|hacer|anota|anotar)';
function moneyEmployee(body) {
    // Only two explicit and unambiguous grammars. Other words belong in the editable form.
    const m=body.match(/^(?:de\s+)?(.+?)\s+(?:a|al|para)\s+(.+)$/);
    if(m){const amount=parseVoiceMoney(m[1]), employee=bodyName(m[2]);if(amount!==null&&employee)return {amount,employee};}
    const n=body.match(/^(?:a|al|para)\s+(.+)\s+(?:de|por)\s+(.+)$/);
    if(n){const amount=parseVoiceMoney(n[2]),employee=bodyName(n[1]);if(amount!==null&&employee)return {amount,employee};}
    return null;
}
export function interpretLocalVoice(transcript, requestId) {
    const text=String(transcript||'').slice(0,16000).trim();
    const raw=clean(text).replace(/[.!?]+$/,'').replace(/^(?:por favor[,:]?\s+|sa[,:]?\s+)/,'');
    let result;
    // An explicit note delimiter permits a negation inside the dictated content,
    // but never multiple interpreted commands before that delimiter.
    const note=raw.match(new RegExp('^'+verb+'\\s+(?:una?\\s+)?nota\\s+(?:a|al|para|de)\\s+(.+?)(?:\\s*:\\s*|\\s+que diga\\s+)(.+)$'));
    if(note && !negate.test(note[1]) && !actionWords.test(note[1])) {
        const employee=bodyName(note[1]); if(employee) {
            const contents=text.match(/\bnota\s+(?:a|al|para|de)\s+.+?(?::\s*|\s+que diga\s+)(.+)$/iu);
            const original=(contents?.[1] || note[2]).trim().slice(0,2000);
            result={...base(text,'crear_nota',employee,true),note:{text:original,date:null}};
        }
    }
    if(!result && negate.test(raw)) result=unknown(text,'La instrucción contiene una negación o cancelación. No se preparó una operación.','NEGATED');
    if(!result && (actionWords.test(raw.replace(actionWords,'')) || /\b(?:y luego|ademas|tambien|despues)\b/.test(raw))) result=unknown(text,'Se detectaron varias instrucciones. Dicta una operación por vez.','MULTIPLE_ACTIONS');
    if(!result) {
        const search=raw.match(/^(?:busca|buscar|localiza|encuentra|muestra)\s+(?:a\s+|al\s+)?(?:el\s+)?(?:empleado\s+)?(.+)$/);
        const navigation=raw.match(/^(?:abre|abrir|muestra|ver)\s+(?:la\s+|los\s+)?(asistencia|prestamos)\s+(?:de|del|a|al)\s+(.+)$/);
        if(navigation) {const employee=bodyName(navigation[2]); if(employee) result=base(text,navigation[1]==='asistencia'?'abrir_asistencia':'abrir_prestamos',employee);}
        else if(search){const employee=bodyName(search[1]); if(employee) result=base(text,'buscar_empleado',employee);}
    }
    if(!result) {
        const loan=raw.match(new RegExp('^(?:'+verb+'\\s+)?(?:un\\s+)?prestamo\\s+(.+)$'));
        if(loan){const extracted=moneyEmployee(loan[1]);if(extracted) result={...base(text,'crear_prestamo',extracted.employee,true),extracted:{amount:extracted.amount}};}
        const payment=raw.match(new RegExp('^(?:'+verb+'\\s+)?(?:un\\s+)?abono\\s+(.+)$'));
        if(!result&&payment) {
            const channels=[[/[,\s]+(?:en efectivo|efectivo)$/,'cash'],[/[,\s]+(?:por transferencia|en transferencia)$/,'transfer'],[/[,\s]+(?:por nomina|en nomina)$/,'payroll']];
            let body=payment[1], channel=null;
            for(const [pattern,choice] of channels) if(pattern.test(body)){body=body.replace(pattern,'').trim();channel=choice;break;}
            const extracted=moneyEmployee(body);
            if(extracted) result={...base(text,'registrar_abono',extracted.employee,true),payment:{amount:extracted.amount,channel}};
        }
        const cash=raw.match(new RegExp('^(?:'+verb+'\\s+)?(?:un\\s+)?gasto\\s+(?:de\\s+)?caja chica\\s+(?:de\\s+)?(.+?)\\s+(?:para|por|en)\\s+(.+)$'));
        if(!result&&cash){const amount=parseVoiceMoney(cash[1]);const concept=cash[2];if(amount!==null&&concept.length<=2000&&!actionWords.test(concept)&&! /\d|\b(?:pesos|mil|cien|quinientos|doscientos|millones?)\b/.test(concept))result={...base(text,'registrar_gasto_caja_chica',emptyEmployee(),true),extracted:{amount,concept}};}
    }
    result ||= unknown(text,text?'No reconocí una orden local completa. Elige la acción y completa los datos manualmente o repite con una instrucción simple.':'No se reconoció voz. Repite la grabación.');
    return readVoiceResponse({ok:true,schemaVersion:1,requestId,result},requestId);
}
