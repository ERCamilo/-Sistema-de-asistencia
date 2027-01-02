import { interpretLocalVoice, parseVoiceMoney } from '../modules/features/voice/VoiceLocalIntent.js';
import { voiceFacts } from '../modules/features/voice/VoiceIntent.js';
import { processLocalVoiceRecord } from '../modules/features/voice/VoiceLocalProcessing.js';

const interpret = text => interpretLocalVoice(text,'asr-local:test');
test.each([
    ['250',250],['RD$ 250,50',250.5],['2,500',2500],['dos mil quinientos',2500],
    ['ciento veinticinco pesos',125],['mil treinta y cinco',1035],['doscientos cincuenta pesos con cincuenta centavos',250.5],
    ['2.500',null],['menos quinientos',null],['quinientos y cien',null],['0',null],['cinco mil y pico',null]
])('strict amount %s -> %s',(text,value)=>expect(parseVoiceMoney(text)).toBe(value));
test.each([
    ['Busca a Juan Pérez','buscar_empleado','juan perez',null],
    ['Buscar empleado número 125','buscar_empleado',null,'125'],
    ['Abre los préstamos de Juan Pérez','abrir_prestamos','juan perez',null],
    ['Abre la asistencia de Ana','abrir_asistencia','ana',null]
])('navigation %s',(text,intent,name,number)=>expect(interpret(text)).toMatchObject({intent,employee:{spokenName:name,spokenNumber:number}}));
test.each([
    ['Crea un préstamo de mil quinientos pesos a Juan Pérez',1500,'juan perez'],
    ['Coloca préstamo a Juan de la Cruz de doscientos cincuenta',250,'juan de la cruz'],
    ['Préstamo a Ana por 250,50',250.5,'ana']
])('loan %s requires review',(text,amount,name)=>{
    const result=interpret(text);
    expect(result).toMatchObject({intent:'crear_prestamo',needsReview:true,employee:{spokenName:name},loan:null});
    expect(voiceFacts(result).amount).toBe(amount);
    expect(result.issues).toContainEqual(expect.objectContaining({code:'LOCAL_REVIEW'}));
});
test('payment, cash and note use existing editable contracts',()=>{
    expect(interpret('Registra abono de 250 pesos a Juan en efectivo')).toMatchObject({intent:'registrar_abono',needsReview:true,payment:{amount:250,channel:'cash'},employee:{spokenName:'juan'}});
    expect(interpret('Registra gasto de caja chica de 350 pesos para transporte')).toMatchObject({intent:'registrar_gasto_caja_chica',needsReview:true,extracted:{amount:350,concept:'transporte'}});
    expect(interpret('Crea una nota para Juan: No vino hoy')).toMatchObject({intent:'crear_nota',needsReview:true,note:{text:'No vino hoy'}});
    expect(interpret('Crea una nota para Juan que diga No vino hoy')).toMatchObject({intent:'crear_nota',needsReview:true,note:{text:'No vino hoy'}});
});
test.each(['No crea préstamo de 500 a Juan','Crea préstamo de 500 a Juan y luego busca a Ana','Préstamo de 500 a Juan y Pedro','Préstamo de 500 a Juan al veinte por ciento','Préstamo de 500 a Juan 100','Préstamo de cinco mil y pico a Juan','Préstamo a Juan',''])('ambiguous or unsafe %s does not guess',(text)=>{
    expect(interpret(text)).toMatchObject({intent:'desconocida',needsReview:true,loan:null});
    expect(voiceFacts(interpret(text)).amount).toBeNull();
});
test('local processor calls decoder and speech recognizer, then existing intent contract',async()=>{
    const pcm=new Float32Array([.1,.2]);const decode=jest.fn(async()=>({pcm})),transcribe=jest.fn(async()=>({transcript:'Préstamo de 250 a Ana'}));
    const audio={};const record={requestId:'asr-local:1',audio};
    expect(await processLocalVoiceRecord(record,{decode,transcribe})).toMatchObject({intent:'crear_prestamo',extracted:{amount:250}});
    expect(decode).toHaveBeenCalledWith(audio);expect(transcribe).toHaveBeenCalledWith(pcm,expect.any(Object));
    await expect(processLocalVoiceRecord({...record,requestId:'cloud'},{decode,transcribe})).rejects.toThrow('motor local');
});
