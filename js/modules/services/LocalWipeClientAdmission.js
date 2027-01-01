import { APP_VERSION } from '../config/AppVersion.js';

// Capability understood by the updated controlling service worker. Old
// workers do not respond and cannot certify an explicit local reset.
const PROTOCOL=1;
export async function verifyLocalWipeClient({serviceWorker,Channel,timeoutMs=2500,expectedVersion=APP_VERSION}={}) {
    try {
        serviceWorker=serviceWorker??globalThis.navigator?.serviceWorker;
        Channel=Channel??globalThis.MessageChannel;
        const controller=serviceWorker?.controller;
        if(!controller||typeof Channel!=='function')return {ok:false,reason:'worker-unavailable'};
        const reply=await new Promise(resolve=>{
            const channel=new Channel();let timer,finished=false;
            const finish=value=>{if(finished)return;finished=true;clearTimeout(timer);channel.port1.close();resolve(value);};
            channel.port1.onmessage=event=>finish(event.data);
            timer=setTimeout(()=>finish(null),timeoutMs);
            try{controller.postMessage({type:'CHECK_LOCAL_RESET_CLIENTS',protocol:PROTOCOL,version:expectedVersion},[channel.port2]);}
            catch(_){finish(null);}
        });
        if(!reply||serviceWorker.controller!==controller)return {ok:false,reason:'worker-unavailable'};
        if(reply.ok!==true)return {ok:false,reason:reply.reason==='other-clients'?'other-clients':'worker-version'};
        if(reply.protocol!==PROTOCOL||reply.version!==expectedVersion||reply.clientCount!==1)return {ok:false,reason:'worker-version'};
        return {ok:true,controller};
    }catch(_){return {ok:false,reason:'worker-unavailable'};}
}

// Explain what the user can do, without suggesting another destructive
// action while a reset is only partially confirmed.
export function localWipeFailureMessage(result){
    const failure=result?.errors?.[0]||{};
    const {step,error}=failure;
    if(step==='wipe-context')return 'Los datos cambiaron mientras confirmabas. Recarga SA y vuelve a confirmar el borrado.';
    if(step==='wipe-lock'&&error==='unavailable')return 'Este navegador no permite coordinar el borrado de forma segura. Abre SA en un navegador actualizado (Chrome o Edge) y recarga.';
    if(step==='wipe-lock'&&error==='busy')return 'Hay otro borrado o restauración en curso. Espera a que termine y vuelve a intentarlo.';
    if(step==='wipe-cloud-recovery')return 'Hay una operación de nube sin confirmar. Revisa el aviso del Centro de sincronización antes de borrar estos datos locales.';
    if(step==='wipe-client'&&error==='other-clients')return 'Cierra todas las demás pestañas y ventanas de SA de este navegador, incluida la aplicación instalada. Luego vuelve a intentar el borrado.';
    if(step==='wipe-client')return 'No se pudo verificar que estás usando la versión actualizada de SA. Actualiza o recarga la aplicación e inténtalo de nuevo.';
    if(step==='wipe-marker'&&error==='not-published')return 'No se pudo preparar el borrado local de forma segura. Revisa el espacio y los permisos del navegador. No se inició el borrado.';
    return 'El borrado local quedó incompleto y no se ha confirmado. La sincronización permanece pausada. Cierra las demás ventanas de SA y vuelve a intentar Borrar Información Local; los datos de la nube no se borran con esta opción.';
}
