import { createAccountObservationPanel } from './AccountObservationPanel.js';
import { buildFirebaseDiagnostics } from './FirebaseDiagnosticsModel.js';
import { createSpendingRing, makeRoller } from './lab/spending-ring.js';
import { createStackedBars } from './lab/stacked-bars.js';
import { stillness } from './lab/motion.js';

const nf=new Intl.NumberFormat('es-DO');
const fmt=n=>nf.format(n);
const ORIGINS=[['server','Servidor','#22b8cf'],['cache','Caché local','#34d399'],['pending','Con cambios pendientes','#f5b544'],['unknown','Sin determinar','#94a3b8']];
const OUTCOMES={server:'Servidor',cache:'Caché',pending:'Pendiente',unknown:'Desconocido',ok:'Correcto',error:'Error',start:'Inicio',stop:'Cierre',attempt:'Intento',queued:'En cola'};
const OPERATIONS={getDoc:'Leer documento',getDocFromServer:'Leer del servidor',getDocs:'Consultar documentos',setDoc:'Guardar documento',updateDoc:'Actualizar documento',deleteDoc:'Eliminar documento',listen:'Suscripción','listen-delivery':'Entrega de suscripción',transaction:'Transacción','transaction-read':'Lectura de transacción','transaction-write':'Mutación de transacción',batch:'Lote','batch-write':'Mutación de lote','save-request':'Solicitud de guardado','save-execute':'Ejecución de guardado',integrity:'Correcciones de integridad',network:'Estado de red'};
const INTEGRITY_SOURCE_LABELS={manual:'Validación manual','local-save':'Guardado local','local-load':'Carga local','legacy-load':'Carga anterior','post-mirror':'Recepción del espejo','zonal-initial':'Carga inicial de asistencia'};
const INTEGRITY_LABELS={'nested-id':'Identificadores financieros recuperados','employee-positions':'Puestos en empleados','employee-salary':'Referencias salariales','position-leader':'Líder ausente','cross-project-leader':'Líder de otra obra','attendance-hours':'Distribución de horas','attendance-selected':'Puesto seleccionado','tombstone':'Compactación local','guard-employee':'Protección de empleados','guard-leader':'Protección de líderes','guard-attendance':'Protección de asistencia','guard-uncertain-position':'Puesto sin equivalencia segura'};
const REASONS={direct:'Directa',transaction:'Transacción',batch:'Lote',initial:'Inicial',change:'Cambio',metadata:'Metadatos',delivery:'Entrega',offline:'Sin conexión',online:'En línea',forced:'Forzado',date:'Por fecha',local:'Local',general:'General','post-integrity':'Tras validación',repair:'Reparación'};
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;};
const add=(p,...c)=>{p.append(...c);return p;};
const button=(text,fn,cls='fd-btn')=>{const b=el('button',cls,text);b.type='button';b.addEventListener('click',fn);return b;};
const title=(s)=>el('h3','fd-section-title',s);
let activePanel=null;

export function openFirebaseDiagnostics({readReport,readAccountReport,subscribeAccountContext,exportReport,version='',now=Date.now}={}){
    if(activePanel?.dialog.open){activePanel.focus();return activePanel;}
    if(typeof readReport!=='function')throw new TypeError('readReport');
    const previousFocus=document.activeElement;
    const dialog=el('dialog','fd-dialog');dialog.setAttribute('aria-labelledby','fd-title');
    const heading=el('h2','','Diagnóstico Firebase');heading.id='fd-title';
    const close=button('×',()=>dialog.close(),'fd-close');close.setAttribute('aria-label','Cerrar diagnóstico');
    const header=add(el('header','fd-header'),add(el('div'),heading,el('p','fd-muted','Actividad local · '+(version?'SA '+version:'SA'))),close);
    const tools=el('div','fd-tools'),period=el('div','fd-segment'),metrics=el('div','fd-segment');
    period.setAttribute('role','group');period.setAttribute('aria-label','Período de estadísticas (UTC)');
    metrics.setAttribute('role','group');metrics.setAttribute('aria-label','Tipo de actividad');
    const body=el('main','fd-body');body.setAttribute('aria-busy','true');
    const status=el('p','fd-muted','Cargando estadísticas locales…');status.setAttribute('role','status');
    let range='today',metric='reads',report=null,alive=true,revision=0,disposers=[];
    const dispose=()=>{for(const fn of disposers.splice(0))try{fn();}catch(_){}};
    const setPressed=()=>{for(const b of period.children)b.setAttribute('aria-pressed',String(b.dataset.value===range));for(const b of metrics.children)b.setAttribute('aria-pressed',String(b.dataset.value===metric));};
    for(const [key,label] of [['session','Sesión'],['today','Hoy UTC'],['week','7 días']]){
        const b=button(label,()=>{range=key;render();},'fd-seg');b.dataset.value=key;period.append(b);
    }
    for(const [key,label] of [['reads','Documentos'],['writes','Mutaciones']]){
        const b=button(label,()=>{metric=key;render();},'fd-seg');b.dataset.value=key;metrics.append(b);
    }
    const refreshBtn=button('Actualizar',()=>{void refresh();});
    const exportBtn=button('Exportar .log',async()=>{
        if(typeof exportReport!=='function')return;
        exportBtn.disabled=true;
        try{await exportReport();status.textContent='Informe preparado para descargar.';}catch(_){status.textContent='No se pudo exportar el informe local.';}finally{exportBtn.disabled=false;}
    });exportBtn.disabled=typeof exportReport!=='function';
    add(tools,period,metrics,add(el('div','fd-actions'),refreshBtn,exportBtn));
    const accountPanel=typeof readAccountReport==='function'?createAccountObservationPanel(readAccountReport,subscribeAccountContext):null;
    add(dialog,header,tools,status);
    if(accountPanel)dialog.append(accountPanel.host,el('p','fd-muted fd-aggregate-label','Historial general de este navegador · todas las sesiones locales'));
    dialog.append(body);
    document.body.append(dialog);
    const controller={dialog,close:()=>dialog.close(),focus:()=>close.focus(),refresh};
    dialog.addEventListener('keydown',e=>{if(e.key==='Escape')e.stopPropagation();});
    dialog.addEventListener('close',()=>{alive=false;revision++;accountPanel?.dispose();dispose();dialog.remove();if(activePanel===controller)activePanel=null;if(previousFocus?.isConnected)previousFocus.focus();},{once:true});
    try{dialog.showModal();}catch(error){accountPanel?.dispose();dialog.remove();throw error;}
    activePanel=controller;close.focus();setPressed();

    function kpi(label,value,sub){
        const card=el('div','fd-kpi'),number=el('div','rng-num fd-number');number.setAttribute('aria-label',fmt(value));number.setAttribute('role','img');
        add(card,el('span','fd-muted',label),number,el('small','fd-muted',sub));
        if(value>=1e7){number.classList.add('fd-long');number.textContent=fmt(value);}
        else {
            const roller=makeRoller(number,{prefix:'',sep:',',start:0,still:stillness(),stagger:25,blur:0});
            roller.setCell(30);roller.set(value);disposers.push(()=>roller.destroy());
        }
        return card;
    }
    function render(){
        setPressed();if(!report||!alive)return;
        dispose();body.replaceChildren();
        const model=buildFirebaseDiagnostics(report,range,metric,now()),t=model.totals;
        const cautions=['Observaciones de este navegador; no son cuota ni facturación oficial. Incluyen entregas de caché y pueden repetirse. Historial: hasta 40 registros de sesión y día en total dentro de 7 días UTC.'];
        if(model.storageStatus!=='saved')cautions.push('Historial local no confirmado: '+(model.storageStatus==='memory-only'?'solo memoria disponible.':'almacenamiento no verificado.'));
        if(model.historyAtCapacity)cautions.push('Límite de retención alcanzado: pueden faltar sesiones antiguas.');
        if(t.overflow)cautions.push('Hay '+fmt(t.overflow)+' eventos fuera del límite de contadores.');
        if(model.sessionWindowLimited)cautions.push(model.sessions?'La sesión supera la ventana de siete días: todos los totales y gráficas muestran solo los últimos siete días retenidos.':'La actividad registrada de esta sesión queda fuera de la ventana de siete días UTC.');
        if(model.clockWarning)cautions.push('Se detectó una fecha posterior al día UTC actual.');
        status.textContent=cautions.join(' ');
        body.setAttribute('aria-busy','false');
        const stats=add(el('div','fd-kpis'),
            kpi('Documentos observados',t.reads,'Lecturas y entregas del SDK'),
            kpi('Mutaciones confirmadas',t.writes,'Incluye altas, cambios y bajas'),
            kpi('Errores observados',t.errors,'Operaciones principales'),
            kpi('Correcciones',t.fixes,'Integridad · agregado'));
        body.append(stats);
        if(!model.sessions){body.append(el('p','fd-empty',model.sessionWindowLimited?'No hay muestras de esta sesión dentro de los últimos siete días UTC. Esto no significa que no haya tenido actividad anteriormente.':'Todavía no hay observaciones para este período. Utiliza SA normalmente y vuelve a actualizar.'));return;}
        const charts=el('div','fd-chart-grid');body.append(charts);
        const ringCard=add(el('section','fd-card'),title('Actividad por colección'));
        const ringHost=el('div','fd-ring-host');ringCard.append(ringHost);
        const legend=el('div','fd-legend');ringCard.append(legend);charts.append(ringCard);
        const total=t[model.metric];
        if(total>0&&model.categories.length){
            let ring=null,selected=null;
            const buttons=new Map();
            const select=id=>{selected=id;for(const [key,b] of buttons)b.setAttribute('aria-pressed',String(key===id));};
            ring=createSpendingRing(ringHost,{data:model.categories.map(c=>({...c,icon:'category'})),size:220,prefix:'',gap:2,roundness:60,blur:0,stagger:25,onSelect:select});
            ring.el.querySelector('.rng-sub').textContent=model.metric==='reads'?'documentos':'mutaciones';
            disposers.push(()=>ring.destroy());
            for(const c of model.categories){
                const b=button('',()=>{const next=selected===c.id?null:c.id;ring.select(next);select(next);},'fd-legend-row');b.setAttribute('aria-pressed','false');
                const dot=el('span','fd-dot');dot.style.backgroundColor=c.color;
                add(b,dot,el('span','fd-label',c.label),el('strong','fd-value',fmt(c.value)),el('small','fd-pct',(c.value/total*100).toFixed(1)+'%'));buttons.set(c.id,b);legend.append(b);
            }
        }else ringHost.append(el('p','fd-empty','Hay actividad registrada, pero ninguna cantidad de este tipo.'));
        if(model.breakdown.length>5){
            const details=el('details','fd-details');details.append(el('summary','','Todas las colecciones'));
            for(const c of model.breakdown)details.append(add(el('div','fd-line'),el('span','',c.label),el('strong','',fmt(c.value))));
            ringCard.append(details);
        }

        const dailyCard=add(el('section','fd-card'),title('Evolución por día UTC'));
        const chartHost=el('div','fd-bars-host');dailyCard.append(chartHost);charts.append(dailyCard);
        const dayDetail=el('div','fd-day-detail');dayDetail.setAttribute('aria-live','polite');
        const dayButtons=el('div','fd-days');dailyCard.append(dayButtons,dayDetail);
        if(model.categories.length){
            let chart=null,selectedDay=model.days.length-1,chartWidth=0;
            const showDay=(i,selectChart=true)=>{
                selectedDay=i;
                for(const [j,b] of [...dayButtons.children].entries())b.setAttribute('aria-pressed',String(i===j));
                if(selectChart)chart?.select(i,{silent:true});
                const day=model.days[i];dayDetail.replaceChildren(el('strong','',day.label+' · '+(day.hasData?fmt(day.total):'Sin muestra')));
                if(day.hasData)model.categories.forEach((c,j)=>{if(day.vals[j])dayDetail.append(add(el('div','fd-line'),el('span','',c.label),el('span','',fmt(day.vals[j]))));});
            };
            model.days.forEach((d,i)=>{const b=button(d.label,()=>showDay(i),'fd-day');b.setAttribute('aria-label',d.label+': '+(d.hasData?fmt(d.total):'sin muestra'));b.classList.toggle('fd-missing',!d.hasData);dayButtons.append(b);});
            const resizeChart=()=>{
                if(!alive||!chartHost.isConnected)return;
                const width=Math.max(210,Math.min(560,Math.floor(chartHost.clientWidth||240)));
                if(chart&&chartWidth===width)return;
                chart?.destroy();chartWidth=width;
                chart=createStackedBars(chartHost,{data:model.days,categories:model.categories.map(c=>c.label),width,gap:6,onSelect:i=>showDay(i,false)});
                model.categories.forEach((c,i)=>chart.el.style.setProperty('--stb-c'+(i+1),c.color));
                chart.select(selectedDay,{silent:true});
            };
            resizeChart();showDay(selectedDay,false);
            const observer=typeof ResizeObserver==='function'?new ResizeObserver(resizeChart):null;
            if(observer)observer.observe(chartHost);else window.addEventListener('resize',resizeChart);
            disposers.push(()=>{observer?.disconnect();window.removeEventListener('resize',resizeChart);chart?.destroy();});
        }else chartHost.append(el('p','fd-empty','No hay cantidades para graficar.'));
        dailyCard.append(el('small','fd-muted','Un día sin muestra no equivale a cero actividad. Selecciona una fecha para ver su detalle.'));

        const source=add(el('section','fd-card'),title('Clasificación de documentos observados'));
        const meter=el('div','fd-meter');meter.setAttribute('aria-hidden','true');source.append(meter);
        for(const [key,label,color] of ORIGINS){
            const value=t.origins[key];
            if(value&&t.reads){const segment=el('span');segment.style.backgroundColor=color;segment.style.flexGrow=String(value/t.reads);meter.append(segment);}
            const dot=el('span','fd-dot');dot.style.backgroundColor=color;
            source.append(add(el('div','fd-line'),dot,el('span','fd-label',label),el('strong','',fmt(value))));
        }
        source.append(el('small','fd-muted','Una entrega con cambios pendientes no es el tamaño de la cola de sincronización.'));
        body.append(source);
        const life=add(el('section','fd-card'),title('Actividad e integridad'));
        for(const [label,n] of [['Suscripciones abiertas (eventos)',t.listenStart],['Suscripciones cerradas (eventos)',t.listenStop],['Conexión del navegador recuperada',t.online],['Conexión del navegador perdida',t.offline],['Documentos retirados de consultas',t.removed],['Solicitudes de guardado',t.saveRequests],['Ejecuciones de guardado',t.saveExecutes],['Correcciones registradas',t.fixes]])life.append(add(el('div','fd-line'),el('span','fd-label',label),el('strong','',fmt(n))));
        life.append(el('small','fd-muted','Estos eventos no miden conexiones físicas, reconexiones del SDK, borrados remotos ni suscripciones activas actuales.'));
        if(model.integrity?.rounds){
            const detail=el('details','fd-details');detail.append(el('summary','','Detalle de integridad · '+fmt(model.integrity.rounds)+' rondas conservadas'));
            for(const [label,n] of [['Referencias distintas en la muestra',model.integrity.sampledUnique],['Referencias repetidas entre rondas',model.integrity.recurrent],['Referencias sin huella en la muestra',model.integrity.omitted]])detail.append(add(el('div','fd-line'),el('span','fd-label',label),el('strong','',fmt(n))));
            for(const [category,n] of Object.entries(model.integrity.categories))detail.append(add(el('div','fd-line'),el('span','fd-label',INTEGRITY_LABELS[category]||category),el('strong','',fmt(n))));
            for(const [category,n] of Object.entries(model.integrity.guards))detail.append(add(el('div','fd-line'),el('span','fd-label',(INTEGRITY_LABELS[category]||category)+' · afectados, no corregidos'),el('strong','',fmt(n))));
            for(const [source,n] of Object.entries(model.integrity.sources))detail.append(add(el('div','fd-line'),el('span','fd-label',(INTEGRITY_SOURCE_LABELS[source]||source)+' · rondas'),el('strong','',fmt(n))));
            detail.append(el('small','fd-muted','Muestra local: hasta 12 rondas de reparación y 12 de solo protección por sesión y día, 256 referencias por ronda de reparación. No prueba convergencia ni identifica personas. Los totales de correcciones pueden incluir más rondas; las protecciones pueden repetirse.'));
            life.append(detail);
        }
        const timeline=el('details','fd-details');timeline.append(el('summary','','Últimos eventos conservados ('+model.timeline.length+')'));
        const list=el('ol','fd-events');
        for(const e of model.timeline){
            const time=new Date(e.at);if(!Number.isFinite(time.getTime()))continue;
            const row=add(el('li','fd-event'),el('time','fd-muted',time.toISOString().slice(5,19).replace('T',' ')+' UTC'),el('strong','',OPERATIONS[e.operation]||'Operación'),el('span','',e.module+' · '+(OUTCOMES[e.outcome]||'Estado no clasificado')+' · '+(REASONS[e.reason]||'Motivo no clasificado')+(e.documents?' · '+fmt(e.documents)+' docs.':'')));
            list.append(row);
        }
        timeline.append(list);life.append(timeline);body.append(life);
    }
    async function refresh(){
        const id=++revision;body.setAttribute('aria-busy','true');refreshBtn.disabled=true;
        status.textContent='Leyendo estadísticas de este navegador…';
        const accountPending=accountPanel?.refresh();
        try{const next=await readReport();if(alive&&id===revision){if(!next)throw new Error('No report');report=next;render();}}
        catch(_){if(alive&&id===revision){status.textContent=report?'No se pudo actualizar el diagnóstico local. Se conserva la última muestra.':'No se pudo consultar el diagnóstico local.';body.setAttribute('aria-busy','false');}}
        finally{await accountPending;if(alive&&id===revision)refreshBtn.disabled=false;}
    }
    void refresh();return controller;
}
