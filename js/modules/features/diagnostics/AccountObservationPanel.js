// Separate account-scoped snapshot; never render identities or raw report strings.
const nf=new Intl.NumberFormat('es-DO');
const number=n=>Number.isFinite(n)&&n>=0?nf.format(n):'—';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;};
const add=(p,...children)=>{p.append(...children);return p;};
const SIGNALS={
    'server-volume':['Volumen elevado de lectura','Documentos del servidor observados'],
    'mutation-volume':['Volumen elevado de mutaciones','Mutaciones confirmadas'],
    'repeated-reads':['Posibles lecturas repetitivas','Intentos de lectura'],
    'repeated-errors':['Posibles errores recurrentes','Errores observados'],
    'listener-churn':['Posible reapertura de suscripciones','Aperturas observadas'],
    'integrity-save-cycle':['Posible ciclo de integridad y guardado','Solicitudes tras validación'],
    'transaction-retries':['Posible repetición de transacciones','Ejecuciones de callbacks']
};
const COVERAGE={
    'this-tab-only':'Solo esta pestaña.',
    'last-saved-other-tabs':'Otras pestañas: hasta su último guardado.',
    'local-origin-only':'No incluye otros dispositivos.',
    'retention-capacity':'Límite de retención alcanzado; pueden faltar muestras.',
    'pre-anomaly-snapshots':'Hay registros anteriores al detector; su actividad reciente no puede reconstruirse.',
    'clock-warning':'Reloj incoherente: se excluyeron muestras dudosas.',
    'no-authenticated-account':'No hay una cuenta autenticada.'
};
const SHADOW_STAGES={unknown:'Evidencia insuficiente',normal:'Sin patrón candidato en la muestra',warning:'Advertencia',reduced:'Reducción sugerida',protection:'Protección sugerida',recovery:'Recuperación sugerida'};
const SHADOW_ADVICE={
    'inspect-repeated-pattern':'Revisar el patrón repetido.',
    'defer-nonessential-refresh':'Evaluar aplazar refrescos no esenciales.',
    'review-nonessential-listener-reopens':'Revisar reaperturas de suscripciones no esenciales.',
    'review-gradual-resumption':'Evaluar reanudación gradual.'
};
function renderShadow(report){
    const shadow=report.shadow;
    if(!shadow||shadow.mode!=='shadow'||shadow.enforced!==false||!Object.hasOwn(SHADOW_STAGES,shadow.stage))return null;
    const node=add(el('div','fd-account-signal fd-account-shadow'),
        el('strong','','Cortacircuito simulado · '+SHADOW_STAGES[shadow.stage]),
        el('small','fd-muted','Solo esta pestaña y sesión; evaluación al actualizar. No se aplica ninguna restricción.'));
    for(const code of Array.isArray(shadow.recommendations)?shadow.recommendations:[]){
        if(Object.hasOwn(SHADOW_ADVICE,code))node.append(el('span','fd-muted',SHADOW_ADVICE[code]));
    }
    if(shadow.reason==='insufficient-positive-evidence')node.append(el('small','fd-muted','La inactividad, caché o intentos sin confirmar no demuestran recuperación. Se necesitan nuevas muestras con resultados del servidor.'));
    const plan=shadow.recoveryPlan;
    if(plan?.mode==='shadow'&&plan.enforced===false&&['cooldown','review-one'].includes(plan.status)){
        const reviewDate=new Date(plan.reviewAfter);
        const reviewTime=Number.isFinite(plan.reviewAfter)&&Number.isFinite(reviewDate.getTime())?reviewDate.toISOString().slice(11,19)+' UTC':'no verificada';
        node.append(el('strong','','Recuperación simulada'));
        node.append(el('span','fd-muted',plan.status==='cooldown'?'Espera propuesta: '+number(Math.ceil(plan.delayMs/1000))+' s. Revisión no antes de '+reviewTime+'.':'Evaluar una sola tarea redundante a la vez.'));
        node.append(el('small','fd-muted','No se han programado tareas ni confirmado reintentos. Se necesita otra muestra y verificar el contexto antes de actuar.'));
    }
    node.append(el('small','fd-muted','Asistencia, persistencia local, integridad y pendientes durables no se limitan. Sin señales no significa consumo normal.'));
    if(shadow.taskPolicy?.mode==='shadow'&&shadow.taskPolicy.liveClassification===false){
        const policy=el('details','fd-details');
        policy.append(el('summary','','Operaciones que podrían optimizarse'));
        policy.append(el('p','fd-muted','Refrescos redundantes de la lista de respaldos: solo si no existe demanda visible, proceso activo ni trabajo pendiente y se verifica que la consulta es redundante.'));
        policy.append(el('p','fd-muted','Reaperturas de Caja Chica sin actividad: revisar su política de inactividad existente. No cerrar suscripciones necesarias ni interferir con comprobantes pendientes.'));
        policy.append(el('p','fd-muted','Respaldos, restauraciones, nómina, sincronización manual y operaciones desconocidas se mantienen. Clasificación de diseño; no se están evaluando llamadas individuales.'));
        node.append(policy);
    }
    return node;
}
export function createAccountObservationPanel(readReport,subscribeContext){
    const host=el('section','fd-card fd-account');
    let revision=0,alive=true,unsubscribe=()=>{};
    function render(report,message){
        host.replaceChildren(el('h3','fd-section-title','Cuenta activa · observación'),el('p','fd-account-mode','Solo observación · sin restricciones'));
        if(message){host.append(el('p','fd-muted',message));return;}
        if(!report?.authenticated||!report.anomalies){
            host.append(el('p','fd-muted','No hay una muestra disponible para la cuenta activa. Actualizar después de iniciar sesión.'));return;
        }
        const a=report.anomalies,stamp=new Date(a.observedThrough);
        host.append(el('small','fd-muted',Number.isFinite(stamp.getTime())?'Muestra al '+stamp.toISOString().slice(0,19).replace('T',' ')+' UTC · ventana aprox. 55–60 s. Actualizar para volver a medir.':'Hora de muestra no verificada. Actualizar para volver a medir.'));
        host.append(el('p','fd-muted','Indicadores experimentales, no cuotas ni facturación. El volumen alto puede ser legítimo; una señal no demuestra un bucle.'));
        const shadow=renderShadow(report);if(shadow)host.append(shadow);
        const counts=el('div','fd-account-counts');
        for(const [key,label] of [['minute','Minuto UTC'],['hour','Hora UTC'],['day','Día UTC']]){
            const data=report.windows?.[key]?.current;
            counts.append(add(el('div','fd-account-count'),el('span','fd-muted',label),el('strong','',number(data?.serverDocuments)),el('small','fd-muted','Docs. servidor')));
        }
        host.append(counts);
        const details=el('details','fd-details');
        details.append(el('summary','','Actividad de la ventana reciente'));
        for(const [label,key] of [['Intentos de lectura','readAttempts'],['Mutaciones confirmadas','mutationsConfirmed'],['Errores','errors'],['Aperturas de suscripción','listenerStarts'],['Cierres de suscripción','listenerStops'],['Rondas de integridad','integrityRounds'],['Guardados tras validación','postIntegritySaves']]){
            details.append(add(el('div','fd-line'),el('span','fd-label',label),el('strong','',number(a.totals?.[key]))));
        }
        host.append(details);
        const signals=Array.isArray(a.signals)?a.signals.filter(s=>Object.hasOwn(SIGNALS,s?.code)):[];
        if(!signals.length)host.append(el('p','fd-muted','No se detectaron señales en esta muestra; esto no garantiza un consumo normal.'));
        for(const signal of signals){
            const [label,metric]=SIGNALS[signal.code],volume=signal.code==='server-volume'||signal.code==='mutation-volume';
            const row=add(el('div','fd-account-signal '+(volume?'fd-account-volume':'fd-account-pattern'),
                ''),el('strong','',label),el('span','fd-muted',metric+': '+number(signal.observed)+' · referencia experimental: '+number(signal.threshold)));
            row.append(el('small','fd-muted',volume?'Aviso de volumen, no evidencia de bucle.':'Patrón candidato; revisar contexto antes de tomar medidas.'));
            if(!volume&&signal.activeBins>0)row.append(el('small','fd-muted','Intervalos con actividad: '+number(signal.activeBins)));
            host.append(row);
        }
        const coverage=Array.isArray(a.coverage)?a.coverage.filter(key=>Object.hasOwn(COVERAGE,key)).map(key=>COVERAGE[key]):[];
        if(report.storageStatus!=='saved')coverage.push('Persistencia no confirmada; solo memoria local.');
        if(report.localUnflushed)coverage.push('Incluye observaciones recientes de esta pestaña aún no confirmadas en disco.');
        if(report.windows?.logicalLegacySnapshots>0)coverage.push('Cobertura parcial de guardados e integridad.');
        host.append(el('small','fd-muted',coverage.join(' ')+' Se excluyen respuestas tardías y operaciones sin atribución.'));
    }
    function invalidate(){
        revision++;
        if(alive)render(null,'La sesión cambió o se borraron los datos. Pulsa Actualizar para consultar la cuenta activa.');
    }
    try{unsubscribe=subscribeContext?.(invalidate)||(()=>{});}catch(_){}
    async function refresh(){
        const id=++revision;
        render(null,'Leyendo la muestra local de la cuenta activa…');
        try{const report=await readReport();if(alive&&id===revision)render(report);}
        catch(_){if(alive&&id===revision)render(null,'No se pudo consultar la cuenta activa. Pulsa Actualizar para reintentar.');}
    }
    function dispose(){alive=false;revision++;try{unsubscribe();}catch(_){}host.replaceChildren();}
    return {host,refresh,dispose};
}
