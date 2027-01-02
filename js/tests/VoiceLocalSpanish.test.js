import { interpretLocalVoice, parseVoiceMoney } from '../modules/features/voice/VoiceLocalIntent.js';
import { voiceFacts } from '../modules/features/voice/VoiceIntent.js';
import { voiceHardBlocked } from '../modules/features/voice/VoiceCore.js';
import { resolveVoiceEmployees, pickAutomaticVoiceMatch, rankVoiceEmployees } from '../modules/features/voice/VoiceMatching.js';
import { processLocalVoiceRecord } from '../modules/features/voice/VoiceLocalProcessing.js';
import { voiceActionDraft } from '../modules/features/voice/VoiceActionDrafts.js';
const ctx={localDate:'2027-01-02',timeZone:'America/Santo_Domingo'};
const interpret=text=>interpretLocalVoice(text,'asr-local:rules',ctx);
test.each([
 ['cinco mil quinientos pesos',5500],['5 mil 500 pesos',5500],['un peso',1],['RD$5.500,50',5500.5],
 ['5 500,50 pesos',5500.5],['quinientos pesos con un centavo',500.01],['cero pesos con cincuenta centavos',.5],
 ['cincuenta centavos',.5],['dos millones quinientos mil pesos',2500000],['quinientos y 50 centavos',500.5],
 ['5.500',null],['5, 500',null],['cinco mil 5000 pesos',null],['cinco mil quinientos dólares',null],
 ['quinientos pesos con cien centavos',null],['quinientos o seiscientos',null],['0 pesos',null]
])('money %s -> %s',(input,value)=>expect(parseVoiceMoney(input)).toBe(value));
test.each([
 ['Préstamo William cinco mil quinientos pesos el primero de diciembre','crear_prestamo','william',5500,'2026-12-01'],
 ['Préstamo de 5 mil 500 pesos a Jean-Luc el 01/12/2026','crear_prestamo','jean-luc',5500,'2026-12-01'],
 ["Préstamo a Siobhán O’Connor de un peso con cincuenta centavos con fecha primero de enero de dos mil veintisiete",'crear_prestamo',"siobhan o’connor",1.5,'2027-01-01'],
 ['Abono Jacques 250 pesos por transferencia ayer','registrar_abono','jacques',250,'2027-01-01'],
 ['Abono María 250 pesos el 1 de enero en efectivo','registrar_abono','maria',250,'2027-01-01'],
 ['Gasto de caja chica de cinco mil quinientos pesos para transporte hoy','registrar_gasto_caja_chica',null,5500,'2027-01-02'],
 ['Préstamo María 500 pesos el 29 de febrero de 2024','crear_prestamo','maria',500,'2024-02-29']
])('single operation %s',(text,intent,name,amount,date)=>{
 const r=interpret(text);expect(r.intent).toBe(intent);expect(voiceFacts(r)).toMatchObject({spokenName:name,amount,date});expect(r.needsReview).toBe(true);
});
test('missing year uses most recent matching calendar day and is flagged for review',()=>{
 const r=interpret('Abono Ana 500 pesos el primero de diciembre');
 expect(r.payment.date).toBe('2026-12-01');
 expect(r.issues).toContainEqual(expect.objectContaining({code:'LOCAL_DATE_ASSUMED_YEAR'}));
 expect(voiceActionDraft(r,'registrar_abono','2027-01-02').date).toBe('2026-12-01');
});
test.each([
 'Préstamo Ana 500 pesos el 31 de febrero de 2026','Abono Ana 500 pesos con fecha 32/12',
 'Préstamo Ana 500 pesos el 29 de febrero de 2026','Abono Ana 500 pesos el 1/12/26',
 'Préstamo Ana 500 pesos el primero de diciembre o el 2 de enero',
 'Préstamo Ana 500 pesos el 1 de diciembre el 2 de enero',
 'Préstamo Ana 500 pesos y abono Luis 250 pesos','Préstamo Ana 500 pesos; busca a Luis',
 'Nota para Ana: llegó tarde y luego registra un préstamo a Luis','No dejes nota para Ana: llegó tarde',
 'Préstamo Ana 500 pesos; nota Luis: llegó tarde','Abono Ana 500 pesos mañana'
])('unsafe or ambiguous %s blocks or produces no operation',text=>{
 const r=interpret(text);expect(r.intent).toBe('desconocida');expect(voiceFacts(r).amount).toBeNull();
});
test('dictated content is kept verbatim and date belongs to note header',()=>{
 const r=interpret('Nota para Émilie el primero de diciembre: No vino hoy, llegó tarde.');
 expect(r).toMatchObject({intent:'crear_nota',employee:{spokenName:'emilie'},note:{text:'No vino hoy, llegó tarde.',date:'2026-12-01'}});
 expect(voiceActionDraft(r,'crear_nota','2027-01-02')).toMatchObject({text:'No vino hoy, llegó tarde.',date:'2026-12-01'});
 expect(interpret('Nota para Ana: Volverá el primero de diciembre.').note).toMatchObject({text:'Volverá el primero de diciembre.',date:null});
});
test('existing name/alias matcher uses normalized punctuation and shared aliases remain ambiguous',()=>{
 const employees=[{id:'1',name:'Siobhán O’Connor'},{id:'2',name:'William Johnson'},{id:'3',name:'William Cooper'}];
 const aliases=[{employeeId:'2',aliases:['Uiliam']},{employeeId:'3',aliases:['Uiliam']}];
 const r=interpret("Busca a Siobhán O'Connor");
 expect(resolveVoiceEmployees(r.employee,employees,aliases)[0].employee.id).toBe('1');
 expect(pickAutomaticVoiceMatch(rankVoiceEmployees(interpret('Busca a Uiliam').employee,employees,aliases))).toBeNull();
});
test('date reference uses recording capture context even when processing is delayed',async()=>{
 const r=await processLocalVoiceRecord({requestId:'asr-local:date',audio:{},context:ctx},{decode:async()=>({pcm:new Float32Array([.1])}),transcribe:async()=>({transcript:'Abono Ana 250 pesos ayer'})});
 expect(r.payment.date).toBe('2027-01-01');
});
test.each([
 ['Abono Ana 250 pesos con fecha el primero de enero de 2027','2027-01-01'],
 ['Préstamo Ana 500 pesos el día primero de diciembre','2026-12-01'],
 ['Préstamo Ana 500 pesos 2026-12-01','2026-12-01']
])('date syntax %s',(text,date)=>expect(voiceFacts(interpret(text)).date).toBe(date));
test('colonless speech supports an explicit note delimiter',()=>{
 expect(interpret('Deja una nota para Jean-Luc que diga No vino hoy')).toMatchObject({intent:'crear_nota',employee:{spokenName:'jean-luc'},note:{text:'No vino hoy',date:null}});
});
test.each(['Préstamo Ana 500 600 pesos','Préstamo empleado número 500','Nota para Ana: llegó tarde, préstamo Luis 500 pesos'])('no guessing or silent extra commands: %s',text=>{
 const r=interpret(text);expect(r.intent).toBe('desconocida');expect(voiceFacts(r).amount).toBeNull();
});
test('explicit invalid dates and compound commands cannot be converted into manual actions',()=>{
 for(const text of ['Préstamo Ana 500 pesos el 31 de febrero','Nota para Ana: llegó tarde, préstamo Luis 500 pesos','Abono Ana 500 y busca a Luis'])expect(voiceHardBlocked(interpret(text))).toBe(true);
});
test.each([
 ['¿Puedes mostrarme la ficha de Hugo Navarro?','buscar_empleado','hugo navarro',null],
 ['Localízame a Valeria Méndez, por favor.','buscar_empleado','valeria mendez',null],
 ['A Benjamin Foster dale un nuevo préstamo por 950 pesos.','crear_prestamo','benjamin foster',950],
 ['Recibí de Vale un abono de mil doscientos cincuenta pesos; regístralo.','registrar_abono','vale',1250],
 ['Aplica siete mil trescientos pesos como abono al préstamo de Ellie.','registrar_abono','ellie',7300],
])('explicit natural single command %s',(text,intent,name,amount)=>{
 const r=interpret(text);expect(r.intent).toBe(intent);expect(voiceFacts(r)).toMatchObject({spokenName:name,amount});
});
test.each([
 ['Quiero una nota de Christopher Hill con el texto no pudo asistir a la reunión.','christopher hill','no pudo asistir a la reunión.'],
 ['En la ficha de Sébastien Garnier, añade esta nota: No pudo asistir a la reunión.','sebastien garnier','No pudo asistir a la reunión.'],
])('natural note keeps literal content %s',(text,name,note)=>{
 const r=interpret(text);expect(r).toMatchObject({intent:'crear_nota',employee:{spokenName:name},note:{text:note}});
});
test.each([
 'Por favor, crea una deuda nueva de 125 pesos para Abigail Turner.',
 'No le des un nuevo préstamo a Jean.',
 'Aplica 250 pesos como abono al préstamo de Ellie y registra un préstamo a Luis.',
 'En la ficha de Ana, añade esta nota: llegó tarde y luego busca a Luis.',
 'A Benjamin dale un nuevo préstamo por 950 pesos y luego un abono de 50 pesos.'
])('unsupported, negated or compound natural command %s',text=>expect(interpret(text).intent).toBe('desconocida'));
