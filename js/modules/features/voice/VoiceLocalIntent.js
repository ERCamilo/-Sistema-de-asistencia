import { readVoiceResponse } from './VoiceCore.js';

import { normalizeSpanishText as clean, parseSpanishInteger, parseVoiceMoney, splitSpanishDateSuffix } from '../../utils/SpanishText.js';
export { parseVoiceMoney } from '../../utils/SpanishText.js';

const actionWords=/\b(?:crea|crear|creale|registra|registrar|registrale|coloca|colocar|colocale|pon|ponle|agrega|agregar|agregale|busca|buscar|buscame|busqueme|abre|abrir|abreme|anota|anotar|anotale|haz|hacer|hazle|dale|presta|prestale|prestarle|abona|abonale|abonarle|localiza|localizame|encuentra|encuentrame|muestra|muestrame|anade|agrega|aplica)\b/;
const negate=/\b(?:no|nunca|jamas|cancelar|cancela|evita|evitar)\b/;
const bodyName = input => {
    const n=clean(input).replace(/^(?:al?\s+)?(?:el\s+)?(?:empleado\s+)?(?:llamad[oa]\s+)?/,'').trim();
    const number=n.match(/^(?:numero\s+|no\.\s*|#\s*)?(\d{1,12})$/);
    if(number) return {spokenName:null,spokenNumber:number[1]};
    const spoken=n.match(/^numero\s+([a-z ]+)$/);
    if(spoken){const value=parseSpanishInteger(spoken[1]);if(Number.isSafeInteger(value)&&value>0)return {spokenName:null,spokenNumber:String(value)};}
    if(!/^[\p{L}]+(?:[ ’'\-][\p{L}]+){0,7}$/u.test(n) || actionWords.test(n) || negate.test(n) || /(?:^| )(?:y|o|con|sin|por|al|para|peso|pesos|numero|prestamo|abono|cuota|cuotas|interes|intereses|tasa|plazo|ciento|aproximadamente|aproximado|aproximada|casi|quizas|tal vez|pico|como|menos|mas|maximo|minimo|negativo|negativa|entre|hasta|sobre|cerca|efectivo|transferencia|nomina|gasto|nota|ayer|hoy|manana|mil|millones?)(?= |$)/.test(n) || /\b(?:de|del|la|las|los|el)$/.test(n) || n.split(' ').some(t=>parseSpanishInteger(t)!==null)) return null;
    return {spokenName:n,spokenNumber:null};
};
const emptyEmployee=()=>({spokenName:null,spokenNumber:null});
const issue=(code,message,field=null)=>({code,message,field});
const review=issue('LOCAL_REVIEW','Motor local experimental: comprueba el empleado, el texto y los importes antes de confirmar.');
const unknown=(text,message,code='UNCLEAR_INTENT')=>({transcript:text,intent:'desconocida',employee:emptyEmployee(),needsReview:true,issues:[issue(code,message)],loan:null});
const base=(text,intent,employee=emptyEmployee(),financial=false)=>({transcript:text,intent,employee,needsReview:financial,issues:financial?[review]:[],loan:null});
const verb='(?:crea|crear|registra|registrar|coloca|colocar|agrega|agregar|haz|hacer|anota|anotar)';
// Try explicit connectors first. Compact orders are accepted only if every
// token belongs to precisely one unambiguous employee/amount pair.
// A bare numeric employee ID needs an explicit connector or "número".
function moneyEmployee(body) {
    const candidates=[];
    const add=(amountText,employeeText,{compact=false}={})=>{
        const amount=parseVoiceMoney(amountText),employee=bodyName(employeeText);
        if(amount===null||!employee)return;
        if(compact&&employee.spokenNumber&&!/^(?:a(?:l)?\s+|para\s+)?(?:el\s+)?(?:(?:empleado\s+)?numero\s+|#\s*)/u.test(employeeText))return;
        if(!candidates.some(v=>v.amount===amount&&v.employee.spokenName===employee.spokenName&&v.employee.spokenNumber===employee.spokenNumber))candidates.push({amount,employee});
    };
    const forward=body.replace(/^de\s+/,'');
    for(const m of forward.matchAll(/\s+(?:a|al|para)\s+/g))add(forward.slice(0,m.index),forward.slice(m.index+m[0].length));
    const reverse=body.match(/^(?:a|al|para)\s+(.+)$/);
    if(reverse)for(const m of reverse[1].matchAll(/\s+(?:de|por)\s+/g))add(reverse[1].slice(m.index+m[0].length),reverse[1].slice(0,m.index));
    if(candidates.length)return candidates.length===1?candidates[0]:null;
    const compact=body.replace(/^(?:de\s+|a\s+|al\s+|para\s+)/,'').trim();
    // Delimited employee then amount (or the reverse), without connectors:
    // "préstamo Erlin 500 pesos", "abono 250 pesos Erlin".
    const words=compact.split(' ');
    if(words.length>40)return null;
    for(let i=1;i<words.length;i++){
        const left=words.slice(0,i).join(' '),right=words.slice(i).join(' ');
        add(right,left,{compact:true});
        add(left,right,{compact:true});
    }
    return candidates.length===1?candidates[0]:null;
}
function canonicalCommand(text) {
    let command=clean(text).replace(/^[¿¡]+|[.!?¿¡]+$/g,'').trim();
    // Only discard recognized polite framing, never arbitrary words or negation.
    for(let i=0;i<3;i++)command=command.replace(/^(?:por favor[,:]?\s+|sa[,:]?\s+|(?:quiero|necesito)\s+(?:que\s+)?)/,'');
    command=command.replace(/[,\s]+por favor$/,'').trim();
    // Keep decimal commas; pause commas merely separate spoken clauses.
    command=command.replace(/,\s+/g,' ');
    // Explicit paraphrases only; the ordinary amount/name validation still applies.
    command=command.replace(/^(?:puedes\s+)?(?:muestrame|mostrarme|muestra|mostrar)\s+la\s+ficha\s+de\s+/,'busca a ');
    command=command.replace(/^localizame\s+/,'busca ');
    command=command.replace(/^(?:a|al|para)\s+(.+?)\s+(?:dale|creale|registrale|ponle)\s+(?:un\s+)?(?:nuevo\s+)?prestamo\s+(?:de|por)\s+(.+)$/,'prestamo a $1 por $2');
    command=command.replace(/^recibi de (.+?) un abono de (.+?)[;,]?\s+registralo$/,'abono a $1 de $2');
    command=command.replace(/^aplica\s+(.+?)\s+como abono al prestamo de\s+(.+)$/,'abono de $1 a $2');
    command=command.replace(/^(?:prestale|prestarle|presta)\s+/,'prestamo ').replace(/^(?:abonale|abonarle|abona)\s+/,'abono ');
    command=command.replace(/^(?:creale|registrale|colocale|ponle|pon|agregale|hazle|dale|anotale)\s+/,'registra ');
    command=command.replace(/^(?:buscame|busqueme|encuentrame)\s+/,'busca ').replace(/^abreme\s+/,'abre ').replace(/^muestrame\s+/,'muestra ');
    // Put the explicit operation before the employee in either word order.
    const reordered=command.match(/^((?:crea|crear|registra|registrar|coloca|colocar|agrega|agregar|haz|hacer|anota|anotar))\s+(?:a|al|para)\s+(.+?)\s+(?:un\s+)?(prestamo|abono)\s+(?:de\s+|por\s+)?(.+)$/);
    if(reordered)command=reordered[1]+' '+reordered[3]+' a '+reordered[2]+' de '+reordered[4];
    return command;
}
const followingAction=/\b(?:y(?: luego| despues| tambien)?|ademas|tambien|despues)\s+(?:(?:un|una)\s+)?(?:prestamo|abono|nota|gasto|busca|buscar|crear|crea|registra|registrar|pon|ponle|marca|marcar|anota|dale|prestale|abonale|abre|deja|dejale|escribe|escribele|localiza|encuentra)\b/;
const secondSentence=/(?:[;,!?]|\.(?!\d))\s*(?:(?:un|una)\s+)?(?:prestamo|abono|nota|gasto|busca|buscar|crea|registra|pon|marca|anota|abre|deja|dejale|escribe|escribele|localiza|encuentra)\b/;
function multipleActions(raw){
    return followingAction.test(raw)||secondSentence.test(raw)||actionWords.test(raw.replace(actionWords,''))||/\b(?:y luego|ademas|tambien|despues)\b/.test(raw);
}
const blockedDate=text=>unknown(text,'La fecha indicada no es válida, es ambigua o no corresponde a la operación. Repite la orden con una fecha exacta.','LOCAL_INVALID_DATE');
const blockedMultiple=text=>unknown(text,'Se detectaron varias instrucciones. Dicta una operación por vez.','MULTIPLE_ACTIONS');
function datedResult(result, dateInfo){
    if(dateInfo.assumedYear)result.issues.push(issue('LOCAL_DATE_ASSUMED_YEAR','Se propuso el año de la fecha más reciente. Comprueba la fecha antes de confirmar.','date'));
    return result;
}
function removePaymentChannel(body){
    const channels=[[/[,\s]+(?:en efectivo|efectivo)$/,'cash'],[/[,\s]+(?:por transferencia|en transferencia)$/,'transfer'],[/[,\s]+(?:por nomina|en nomina)$/,'payroll']];
    for(const [pattern,channel] of channels)if(pattern.test(body))return {body:body.replace(pattern,'').trim(),channel};
    return {body,channel:null};
}
export function interpretLocalVoice(transcript, requestId, context = {}) {
    const text=String(transcript||'').slice(0,16000).trim();
    const raw=canonicalCommand(text),referenceDate=context?.localDate;
    let result;
    // A note has an explicit boundary. Its literal text (including negations)
    // is data, but a clearly separate imperative still requires another audio.
    const note=raw.match(new RegExp('^(?:(?:'+verb+'|deja|dejale|dejar|escribe|escribele|escribir)\\s+)?(?:una?\\s+)?nota\\s+(?:a|al|para|de)\\s+(.+?)(?:\\s*:\\s*|\\s+que diga\\s+|\\s+con el texto\\s+)(.+)$'))
        ||raw.match(/^en la ficha de (.+?)\s+(?:anade|agrega)\s+(?:esta|una)\s+nota\s*:\s*(.+)$/);
    if(note&&!negate.test(note[1])&&!actionWords.test(note[1])){
        const dateInfo=splitSpanishDateSuffix(note[1],referenceDate);
        const contents=text.match(/\bnota\s+(?:a|al|para|de)\s+.+?(?::\s*|\s+que diga\s+|\s+con el texto\s+)(.+)$/iu)
            ||text.match(/\ben la ficha de .+?\s+(?:añade|anade|agrega)\s+(?:esta|una)\s+nota\s*:\s*(.+)$/iu);
        const original=contents?.[1]?.trim();
        if(dateInfo.invalid)result=blockedDate(text);
        else if(followingAction.test(note[2])||secondSentence.test(note[2])||original&&secondSentence.test(clean(original)))result=blockedMultiple(text);
        else {
            const employee=bodyName(dateInfo.body);
            if(employee&&original&&original.length<=2000)result=datedResult({...base(text,'crear_nota',employee,true),note:{text:original,date:dateInfo.date}},dateInfo);
        }
    }
    if(!result&&negate.test(raw))result=unknown(text,'La instrucción contiene una negación o cancelación. No se preparó una operación.','NEGATED');
    if(!result&&(multipleActions(raw)||secondSentence.test(clean(text))))result=blockedMultiple(text);
    if(!result){
        const search=raw.match(/^(?:busca|buscar|localiza|encuentra|muestra)\s+(?:a\s+|al\s+)?(?:el\s+|un\s+)?(?:empleado\s+)?(.+)$/);
        const navigation=raw.match(/^(?:abre|abrir|muestra|ver)\s+(?:la\s+|los\s+)?(asistencia|prestamos)\s+(?:de|del|a|al)\s+(.+)$/);
        if(navigation){const employee=bodyName(navigation[2]);if(employee)result=base(text,navigation[1]==='asistencia'?'abrir_asistencia':'abrir_prestamos',employee);}
        else if(search){const employee=bodyName(search[1]);if(employee)result=base(text,'buscar_empleado',employee);}
    }
    if(!result){
        const loan=raw.match(new RegExp('^(?:'+verb+'\\s+)?(?:un\\s+)?prestamo\\s+(.+)$'));
        if(loan){
            const dateInfo=splitSpanishDateSuffix(loan[1],referenceDate);
            if(dateInfo.invalid)result=blockedDate(text);
            else {
                const extracted=moneyEmployee(dateInfo.body);
                if(extracted)result=datedResult({...base(text,'crear_prestamo',extracted.employee,true),extracted:{amount:extracted.amount,date:dateInfo.date}},dateInfo);
            }
        }
        const payment=raw.match(new RegExp('^(?:'+verb+'\\s+)?(?:un\\s+)?abono\\s+(.+)$'));
        if(!result&&payment){
            const after=removePaymentChannel(payment[1]);
            const dateInfo=splitSpanishDateSuffix(after.body,referenceDate);
            const before=removePaymentChannel(dateInfo.body);
            if(dateInfo.invalid||dateInfo.date&&referenceDate&&dateInfo.date>referenceDate)result=blockedDate(text);
            else if(after.channel&&before.channel)result=blockedMultiple(text);
            else {
                const extracted=moneyEmployee(before.body);
                if(extracted)result=datedResult({...base(text,'registrar_abono',extracted.employee,true),payment:{amount:extracted.amount,channel:after.channel||before.channel,date:dateInfo.date}},dateInfo);
            }
        }
        const cash=raw.match(new RegExp('^(?:'+verb+'\\s+)?(?:un\\s+)?gasto\\s+(?:de\\s+)?caja chica\\s+(?:de\\s+)?(.+)$'));
        if(!result&&cash){
            const dateInfo=splitSpanishDateSuffix(cash[1],referenceDate);
            if(dateInfo.invalid||dateInfo.date&&referenceDate&&dateInfo.date>referenceDate)result=blockedDate(text);
            else {
                const parts=dateInfo.body.match(/^(.+?)\s+(?:para|por|en)\s+(.+)$/);
                if(parts){
                    const amount=parseVoiceMoney(parts[1]),concept=parts[2];
                    if(amount!==null&&concept.length<=2000&&!actionWords.test(concept)&&! /\d|\b(?:pesos|mil|cien|quinientos|doscientos|millones?|prestamo|abono|nota|gasto)\b/.test(concept))result=datedResult({...base(text,'registrar_gasto_caja_chica',emptyEmployee(),true),extracted:{amount,concept,date:dateInfo.date}},dateInfo);
                }
            }
        }
    }
    result ||= unknown(text,text?'No reconocí una orden local completa. Elige la acción y completa los datos manualmente o repite con una instrucción simple.':'No se reconoció voz. Repite la grabación.');
    return readVoiceResponse({ok:true,schemaVersion:1,requestId,result},requestId);
}
