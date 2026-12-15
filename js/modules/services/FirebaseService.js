import { 
    auth, googleProvider, db, storage,
    signInWithPopup, signOut, onAuthStateChanged,
    doc, getDoc, setDoc, updateDoc, deleteDoc, collection, serverTimestamp, 
    query, orderBy, limit, getDocs,
    ref, uploadString, getDownloadURL, onSnapshot, where, documentId, writeBatch, getBlob, deleteObject, runTransaction
} from '../data/firebase.js';
import { isProjectsEnabled } from '../config/FeatureFlags.js';
import { getDeviceId } from '../config/Config.js';
import { sanitizePettyCashForSnapshot } from './SnapshotSanitizer.js';
import { indexedDBService } from './IndexedDBService.js';
import { getLocalOwnerUid } from './LocalDataOwner.js';
import { isDetachedRestoreSyncBlocked } from './DetachedRestoreGuard.js';
import { selectSnapshotsToPrune } from './SnapshotRetention.js';
import { SNAPSHOT_REASONS, defaultReasonForType } from './SnapshotReasons.js';
import { notifySnapshotCreated } from './SnapshotNotifier.js';
import { runMigrationIfNeeded } from './SchemaMigrationRunner.js';
import { needsMigration, sameMigrationCopy } from './SchemaMigration.js';
import { EmployeeRepository } from './EmployeeRepository.js';
import { mergeAttendanceRecords } from '../features/attendance/AttendanceMerge.js';
import { entityInScope, peekEntityScope } from '../features/projects/ProjectContext.js';
import { PositionRepository } from './PositionRepository.js';
import { LeaderRepository } from './LeaderRepository.js';
import { Notification } from '../components/Notification.js';
import { SyncStatus } from './SyncStatus.js';
import { checkMirrorDocSize } from './MirrorSizeGuard.js';
import { createEntityUploadTracker } from './EntityUploadTracker.js';
import {
    supportsGzipCodec, gzipToBase64, gunzipFromBase64,
    splitIntoChunks, joinChunks, chunkDocId, snapshotChecksum, SNAPSHOT_MAX_OUTPUT_BYTES, SNAPSHOT_MAX_BASE64_BYTES
} from './SnapshotCodec.js';
import { resolveSettingsWrite } from './SettingsWriteGuard.js';
import { sanitizeExportConfig } from './ExportConfigSanitizer.js';

import { classifySyncError, entityFailureCode, entityReviewReason, entityReviewCode } from './SyncErrorClassifier.js';

// Compare requested and confirmed IDs. A fulfilled batch promise alone
// is not a confirmation, including for legacy result shapes.
function entityBatchFailures(type, requested, result) {
    const savedIds = new Set((result?.saved || []).map(item => String(item?.id)));
    const codes = new Map((result?.failed || []).map(item => [String(item.id),item]));
    return requested.filter(item => !savedIds.has(String(item.id))).map(item => ({
        type,id:String(item.id),code:entityFailureCode(codes.get(String(item.id))),reviewReason:entityReviewReason(codes.get(String(item.id))?.reviewReason)
    }));
}
// Validate before watermark filtering: a malformed or ambiguous ID must
// never disappear merely because it was not a candidate for upload.
function usableEntityId(item){
        if(!item||typeof item!=='object'||Array.isArray(item))return false;
        const value=item.id;
        if(typeof value!=='string'&&!(Number.isSafeInteger(value)&&value!==0))return false;
        const id=String(value);
        if(!id||id!==id.trim()||id.includes('/')||id==='.'||id==='..'||/^__.*__$/.test(id))return false;
        // Count UTF-8 bytes without depending on a test/browser TextEncoder.
        // Malformed surrogate pairs cannot identify a Firestore document.
        try{return encodeURIComponent(id).replace(/%[0-9A-F]{2}/g,'x').length<=1500;}catch(_){return false;}
    }
function partitionEntityBatch(type,items,tracker,previousReview){
    const all=Array.isArray(items)?items:[];
    const usable=usableEntityId;
    const counts=new Map();
    for(const item of all)if(usable(item)){
        const id=String(item.id);counts.set(id,(counts.get(id)||0)+1);
    }
    if(previousReview!=null&&(!Array.isArray(previousReview)||previousReview.length!==all.length||
        previousReview.some(reason=>reason!==null&&!entityReviewReason(reason)))){
        throw Object.assign(Error('No se pudo verificar el registro de conflictos.'),{code:'failed-precondition'});
    }
    const failures=[],valid=[],review=new Map();
    for(let i=0;i<all.length;i++){
        const item=all[i];
        const reason=previousReview?.[i]??(!usable(item)?'invalid-id':counts.get(String(item.id))!==1?'duplicate-id':null);
        if(reason){
            review.set(i,reason);
            failures.push({type,code:entityReviewCode(reason)});
        }else valid.push(item);
    }
    const regressed=new Set(tracker.findRegressed(valid));
    for(let i=0;i<all.length;i++)if(!review.has(i)&&regressed.has(all[i])){
        review.set(i,'local-clock-regressed');
        failures.push({type,code:'failed-precondition'});
    }
    return {valid:valid.filter(item=>!regressed.has(item)),failures,review};
}

// Keep review markers aligned to the actual remaining array in the same
// durable checkpoint. Only IDs actually requested may acknowledge a row.
function entityCheckpoint(items,batch,requested,result){
    const all=Array.isArray(items)?items:[];
    const requestedIds=new Set(requested.map(item=>String(item.id)));
    const confirmed=new Set((result?.saved||[]).map(item=>String(item?.id)).filter(id=>requestedIds.has(id)));
    const remoteReview=new Map((result?.failed||[]).filter(item=>requestedIds.has(String(item.id))&&entityReviewReason(item.reviewReason))
        .map(item=>[String(item.id),entityReviewReason(item.reviewReason)]));
    const remaining=[],reasons=[];
    for(let i=0;i<all.length;i++){
        const item=all[i];
        const reason=batch.review.get(i)??(item&&remoteReview.get(String(item.id)))??null;
        if(reason||(requestedIds.has(String(item?.id))&&!confirmed.has(String(item?.id)))){
            remaining.push(item);reasons.push(reason);
        }
    }
    return {remaining,reasons:reasons.some(Boolean)?reasons:null};
}

function entitySyncError(failures) {
    const err = new Error('Hay entidades pendientes de confirmar en la nube.');
    // Mixed permanent/transient batches remain retryable so one permission
    // error does not prematurely dead-letter other retryable entities.
    err.code = failures.every(item => classifySyncError(item) === 'permanent')
        ? failures[0].code : failures.find(item => classifySyncError(item) !== 'permanent')?.code || 'unknown';
    // Keep IDs out of errors consumed by console, toast and durable lastError.
    err.failedCount = failures.length;
    return err;
}

// Fix crítico post-Fase-2-U1 (test de campo, 2026-07-05): saveEntities() subía
// TODAS las entidades en CADA guardado, aunque el guardado fuera por algo no
// relacionado (una nota, un día de asistencia). Con mergeRemote:true (lectura
// + escritura por entidad) eso agotó la cuota diaria de Firestore en horas.
// Un tracker POR TIPO de entidad (no uno compartido — mezclaría ids entre
// empleados/puestos/líderes) filtra a solo lo que cambió desde la última
// subida exitosa.
// storageKey por tipo: el watermark se persiste y sobrevive al reload (sin
// esto, el primer guardado tras recargar re-subía el roster entero).
// DIR-U3-001: generation+UID guard (reuses AuthStartupGuard concept)
import {_captureAuthIdentity,_isCapturedAuthCurrent,assertWriterAuth,assertWriterCurrent} from './WriterAuthContext.js';
export {_testGetAuthGeneration,_testResetAuthGeneration,_testBumpAuthGenerationForTest} from './WriterAuthContext.js';

const _employeeUploadTracker = createEntityUploadTracker('entityUpload.employees.v1', {getOwner:()=>auth?.currentUser?.uid??null});
const _positionUploadTracker = createEntityUploadTracker('entityUpload.positions.v1', {getOwner:()=>auth?.currentUser?.uid??null});
const _leaderUploadTracker = createEntityUploadTracker('entityUpload.leaders.v1', {getOwner:()=>auth?.currentUser?.uid??null});

class FirebaseService {
    constructor() {
        this.user = null;
        this._attendanceInitialized = false;
    }

    /**
     * Olvida los watermarks de subida de entidades (empleados/puestos/líderes).
     * Para la RESTAURACIÓN de un snapshot: el estado restaurado debe re-subirse
     * ENTERO aunque los ids ya figuren como "subidos" — sin este reset,
     * filterChanged() filtraría el roster restaurado y la nube conservaría la
     * copia que el usuario justamente quiso reemplazar.
     */
    captureEntitySyncContext() { return _captureAuthIdentity(); }
    isEntitySyncContextCurrent(context) { return _isCapturedAuthCurrent(context); }

    resetEntityUploadTrackers() {
        _employeeUploadTracker.reset();
        _positionUploadTracker.reset();
        _leaderUploadTracker.reset();
    }

    /**
     * Inicia sesión con Google (POPUP)
     */
    async loginWithGoogle() {
        try {
            const result = await signInWithPopup(auth, googleProvider);
            this.user = result.user;
            console.log('Usuario autenticado:', this.user.email);
            return this.user;
        } catch (error) {
            console.error('Error en login con Google:', error);
            throw error;
        }
    }

    /**
     * Cierra la sesión activa
     */
    async logout() {
        // 🔐 M6: el auto-backup de sessionStorage guarda el estado completo en
        // claro (salarios, préstamos, RNC). En un equipo compartido NO debe
        // sobrevivir al cierre de sesión. Lo limpiamos ANTES del signOut para
        // que se borre aunque signOut falle.
        try {
            sessionStorage.removeItem('attendance-backup');
        } catch (_) { /* sessionStorage no disponible: nada que limpiar */ }

        try {
            await signOut(auth);
            this.user = null;
            console.log('Sesión cerrada correctamente');
        } catch (error) {
            console.error('Error al cerrar sesión:', error);
            throw error;
        }
    }

    /**
     * Escucha cambios en el estado de autenticación
     */
    onAuthStateChanged(callback) {
        return onAuthStateChanged(auth, (user) => {
            this.user = user;
            callback(user);
        });
    }

    /**
     * Guarda el estado completo de la aplicación (Mirror Sync)
     * @param {object} state El objeto de estado global
     * @param {object} [opts] { skipEntities?: boolean } — SOLO lo usa
     *   _mainSyncGuards().saveMirror (PersistenceService.js): en el camino
     *   normal de guardado (_executeSave), la entrada 'entities' del outbox
     *   (sin gate de watermark, ver MainSyncStore._resolveCloudCall) YA
     *   escribe las entidades por separado — llamar a saveEntities() acá
     *   TAMBIÉN las escribiría dos veces por guardado.
     */
    async saveFullState(state, opts = {}) {
        const _capturedAuth = _captureAuthIdentity();
        if (!_capturedAuth.expectedUid) return;
        if (!_isCapturedAuthCurrent(_capturedAuth)) return;
        const check=async()=>{if(opts.ensureCurrent)await assertWriterCurrent(_capturedAuth,opts.ensureCurrent);};

        try {
            // Firestore no acepta instancias de clases personalizadas ni valores undefined.
            // Limpiamos el estado de propiedades de UI/Sesión y redundancias (como la lista de snapshots dentro del snapshot)
            const snapshotContext = { ...state };
            delete snapshotContext.snapshots;
            delete snapshotContext.isLoadingSnapshots;
            delete snapshotContext.currentUser;
            delete snapshotContext.attendance; // ⚡ OPT: La asistencia se guarda por separado en su propia colección
            delete snapshotContext.attendanceByDate; // ⚡ OPT: Índices locales no se suben
            // 🧼 C3: la caja chica vive per-doc en projects/cashPeriods/pettyCash.
            // Además, su estado de UI (form/_editPhoto) puede contener fotos
            // base64 que harían superar el límite de 1 MB del doc espejo.
            delete snapshotContext.pettyCash;

            const schemaVersion = state?.settings?.schemaVersion;
            const isMigratedEmployees = typeof schemaVersion === 'number' && schemaVersion >= 2;
            const isMigratedGranular = typeof schemaVersion === 'number' && schemaVersion >= 3;

            // Fase 2 U1 (fix de regresión): saveFullState vuelve a escribir las
            // entidades ella misma — U1 la había sacado por completo, rompiendo a
            // TODO llamador directo de saveFullState que no pasa por el outbox
            // (Reemplazo Total de la Nube, Subir y Reemplazar, Sync Now manual,
            // uploadToCloud, la migración de primera vez). opts.skipEntities sólo
            // lo usa _mainSyncGuards().saveMirror: en el camino normal de guardado
            // (_executeSave), el nuevo outbox kind 'entities' (sin gate de
            // watermark) YA escribe las entidades por separado — llamarlo acá
            // TAMBIÉN las escribiría dos veces por guardado.
            if (!opts.skipEntities) {
                if (!_isCapturedAuthCurrent(_capturedAuth)) return;
                await this.saveEntities(state.employees, state.positions, state.leaders, schemaVersion, _capturedAuth);
                if (!_isCapturedAuthCurrent(_capturedAuth)) return;
            } else {
                if (!_isCapturedAuthCurrent(_capturedAuth)) return;
            }

            // ⚡ FASE 4.1 / Schema v3: Si la cuenta migró al modelo granular, el
            // doc espejo no lleva estas entidades inline — se escriben en sus
            // propias colecciones (arriba, vía saveEntities).
            if (isMigratedEmployees) {
                delete snapshotContext.employees;
            }

            if (isMigratedGranular) {
                delete snapshotContext.positions;
                delete snapshotContext.leaders;
            }

            // H-05 A5: exportConfig es estado transitorio de UI/sesión — nunca al espejo
            sanitizeExportConfig(snapshotContext);

            const cleanState = JSON.parse(JSON.stringify(snapshotContext));
            const settingsMap = cleanState.settings;

            if (!_isCapturedAuthCurrent(_capturedAuth)) return;
            const docRef = doc(db, 'users', _capturedAuth.expectedUid, 'data', 'current');

            // 🛡️ R4: guard de tamaño del doc espejo. En cuentas LEGACY (<v2) los
            // empleados/posiciones/líderes siguen INLINE y una nómina grande con
            // préstamos puede superar el límite de 1 MiB de Firestore → setDoc tira
            // y el sync se pierde en silencio. Si excede el margen, NO recortamos
            // entidades (perderíamos préstamos de la única copia espejo): omitimos
            // el write inline y pedimos migración a per-doc.
            // JD#8: las cuentas migradas (>=v2) ya escribieron sus entidades en
            // subcolecciones arriba y nunca exceden inline, así que evitamos el
            // doble JSON.stringify corriendo el check SÓLO para cuentas legacy.
            if (!isMigratedEmployees) {
                const sizeCheck = checkMirrorDocSize(cleanState, schemaVersion);
                if (sizeCheck.needsMigration) {
                    console.warn(`⚠️ R4: doc espejo legacy demasiado grande (${sizeCheck.bytes} bytes, cerca del límite de 1 MiB). Se omite el write inline y se solicita migración a per-doc.`);
                    // JD#5: aunque no podamos escribir las entidades inline, sí
                    // sincronizamos settings (preferencias) — es un write chico de un
                    // único campo que no toca las entidades grandes.
                    if (settingsMap && typeof settingsMap === 'object') {
                        try {
                            if (!_isCapturedAuthCurrent(_capturedAuth)) return;
                            await check();
                            await setDoc(docRef, { settings: settingsMap }, { merge: true });
                        } catch (e) {
                            console.warn('⚠️ R4: no se pudo sincronizar settings aparte:', e?.message);
                        }
                    }
                    // JD#6: un subscriber de eventBus que lance no debe romper el save.
                    try {
                        if (globalThis.eventBus) {
                            globalThis.eventBus.emit('sync:mirror-too-large', { bytes: sizeCheck.bytes });
                        }
                    } catch (e) {
                        console.warn('⚠️ subscriber de sync:mirror-too-large lanzó:', e?.message);
                    }
                    SyncStatus.markError(new Error('mirror-too-large'));
                    if(opts.ensureCurrent)throw Object.assign(Error("El espejo necesita migración antes de sincronizar."),{code:"failed-precondition"});
                    return; // no escribir el doc inline que excede 1 MiB ni recortar entidades
                }
            }
            // 🛡️ merge: true evita que un guardado parcial borre campos top-level
            // que este dispositivo no conoce. Combinado con el split de empleados
            // arriba, esto cierra la ruta de pérdida de datos en multi-dispositivo
            // para todo lo que vive en el empleado (préstamos, segundos empleos,
            // adelantos, etc.).
            //
            // ⚠️ settings SE INCLUYE en este write para que el snapshot lleve el
            // localUpdatedAt correcto en una sola operación (si lo excluyéramos,
            // el otro dispositivo vería un snapshot con settings/localUpdatedAt
            // viejos y el watermark dispararía un re-sync innecesario).
            if (!_isCapturedAuthCurrent(_capturedAuth)) return;
            await check();
            await setDoc(docRef, {
                ...cleanState,
                updatedAt: serverTimestamp(),
                lastDevice: navigator.userAgent,
                lastChangedBy: getDeviceId()
            }, { merge: true });

            if (settingsMap && typeof settingsMap === 'object') {
                if (!_isCapturedAuthCurrent(_capturedAuth)) return;
                await check();
                await updateDoc(docRef, { settings: settingsMap });
            }
            await check();
            console.log(`☁️ Estado sincronizado en Firebase (schemaVersion=${schemaVersion || 'legacy'})`);
            SyncStatus.markSynced();
        } catch (error) {
            console.error('❌ Error sincronizando estado:', error);
            throw error;
        }
    }

    /**
     * Fase 2 U1: escribe empleados/puestos/líderes en sus colecciones per-doc,
     * DESACOPLADO del write del espejo. Antes vivía inline dentro de
     * saveFullState, atado al MISMO gate de watermark que protege el espejo —
     * pero cada saveOne/saveMany ya hace su propio LWW por updatedAt, así que
     * ese gate grueso sólo difería en silencio ediciones que el merge fino
     * sabe resolver bien (ver MainSyncStore.enqueueEntities).
     *
     * Fix crítico (test de campo 2026-07-05): este método se llama en CADA
     * guardado (MainSyncStore encola 'entities' junto con 'mirror' en cada
     * _executeSave), sin importar si algo relacionado a empleados/puestos/
     * líderes cambió. Sin el filtro de _employeeUploadTracker (et al.), un
     * guardado de asistencia o una nota volvía a subir TODAS las entidades
     * — con mergeRemote:true eso es lectura+escritura por entidad, y agotó
     * la cuota diaria de Firestore en horas con una cuenta de tamaño normal.
     */
    async saveEntities(employees, positions, leaders, schemaVersion, _capturedFromCaller = null, onProgress = null, previousReview = null, fence = null, restoreExact=false) {
        const _captured = _capturedFromCaller || _captureAuthIdentity();
        const stillCurrent = () => {
            if (_isCapturedAuthCurrent(_captured)) return true;
            // Preserve saveFullState's established abort contract; direct
            // outbox calls must reject, otherwise a stale batch is deleted.
            if (_capturedFromCaller && !onProgress) return false;
            throw Object.assign(new Error('La sesión cambió antes de confirmar las entidades.'), { code: 'unauthenticated' });
        };
        const check=async()=>{
            if(!stillCurrent())return false;
            if(fence&&!await fence())throw Object.assign(Error('Se perdió el permiso de sincronización.'),{code:'aborted'});
            return stillCurrent();
        };
        // Clone synchronously before first await; SDK result references must
        // never acquire a later edit from the caller.
        const copy=items=>typeof structuredClone==='function'?structuredClone(items):JSON.parse(JSON.stringify(items));
        employees=copy(Array.isArray(employees)?employees:[]);
        positions=copy(Array.isArray(positions)?positions:[]);
        leaders=copy(Array.isArray(leaders)?leaders:[]);
        if (!await check()) return;
        const failures = [];
        const isMigratedEmployees = typeof schemaVersion === 'number' && schemaVersion >= 2;
        const isMigratedGranular = typeof schemaVersion === 'number' && schemaVersion >= 3;

        if (isMigratedEmployees) {
            if (!await check()) return;
            const employeesBatch=partitionEntityBatch('employee',employees,restoreExact?{findRegressed:()=>[]}:_employeeUploadTracker,previousReview?.employees);
            failures.push(...employeesBatch.failures);
            const emps = restoreExact?employeesBatch.valid:await _employeeUploadTracker.filterChangedVerified(employeesBatch.valid,()=>_isCapturedAuthCurrent(_captured));
            if (!await check()) return;
            if (emps.length > 0) {
                const res = await EmployeeRepository.saveMany(emps, { mergeRemote: true, suppressSyncStatus:true, ensureCurrent:check, ...(restoreExact?{restoreExact:true}:{}) });
                if (!await check()) return;
                failures.push(...entityBatchFailures('employee', emps, res));
                if (onProgress) {
                    const checkpoint=entityCheckpoint(employees,employeesBatch,emps,res);
                    await onProgress('employees',checkpoint.remaining,checkpoint.reasons);
                    if (!await check()) return;
                }
                await _employeeUploadTracker.markUploadedVerified(res.saved,()=>_isCapturedAuthCurrent(_captured),check);
                if (!await check()) return;
            }else if(onProgress&&employeesBatch.review.size){
                const checkpoint=entityCheckpoint(employees,employeesBatch,emps,null);
                await onProgress('employees',checkpoint.remaining,checkpoint.reasons);
                if (!await check()) return;
            }
        }

        if (isMigratedGranular) {
            if (!await check()) return;
            const positionsBatch=partitionEntityBatch('position',positions,restoreExact?{findRegressed:()=>[]}:_positionUploadTracker,previousReview?.positions);
            failures.push(...positionsBatch.failures);
            const pos = restoreExact?positionsBatch.valid:await _positionUploadTracker.filterChangedVerified(positionsBatch.valid,()=>_isCapturedAuthCurrent(_captured));
            if (!await check()) return;
            if (pos.length > 0) {
                const res = await PositionRepository.saveMany(pos, { mergeRemote: true, suppressSyncStatus:true, ensureCurrent:check, ...(restoreExact?{restoreExact:true}:{}) });
                if (!await check()) return;
                failures.push(...entityBatchFailures('position', pos, res));
                if (onProgress) {
                    const checkpoint=entityCheckpoint(positions,positionsBatch,pos,res);
                    await onProgress('positions',checkpoint.remaining,checkpoint.reasons);
                    if (!await check()) return;
                }
                await _positionUploadTracker.markUploadedVerified(res.saved,()=>_isCapturedAuthCurrent(_captured),check);
                if (!await check()) return;
            }else if(onProgress&&positionsBatch.review.size){
                const checkpoint=entityCheckpoint(positions,positionsBatch,pos,null);
                await onProgress('positions',checkpoint.remaining,checkpoint.reasons);
                if (!await check()) return;
            }
            if (!await check()) return;
            const leadersBatch=partitionEntityBatch('leader',leaders,restoreExact?{findRegressed:()=>[]}:_leaderUploadTracker,previousReview?.leaders);
            failures.push(...leadersBatch.failures);
            const leads = restoreExact?leadersBatch.valid:await _leaderUploadTracker.filterChangedVerified(leadersBatch.valid,()=>_isCapturedAuthCurrent(_captured));
            if (!await check()) return;
            if (leads.length > 0) {
                const res = await LeaderRepository.saveMany(leads, { mergeRemote: true, suppressSyncStatus:true, ensureCurrent:check, ...(restoreExact?{restoreExact:true}:{}) });
                if (!await check()) return;
                failures.push(...entityBatchFailures('leader', leads, res));
                if (onProgress) {
                    const checkpoint=entityCheckpoint(leaders,leadersBatch,leads,res);
                    await onProgress('leaders',checkpoint.remaining,checkpoint.reasons);
                    if (!await check()) return;
                }
                await _leaderUploadTracker.markUploadedVerified(res.saved,()=>_isCapturedAuthCurrent(_captured),check);
                if (!await check()) return;
            }else if(onProgress&&leadersBatch.review.size){
                const checkpoint=entityCheckpoint(leaders,leadersBatch,leads,null);
                await onProgress('leaders',checkpoint.remaining,checkpoint.reasons);
                if (!await check()) return;
            }
        }
        if (failures.length) {
            const error = entitySyncError(failures);
            SyncStatus.markError(error);
            throw error;
        }
    }

    /**
     * Fase 2B U1: escribe el mapa de settings COMPLETO en su propio doc
     * per-registro (users/{uid}/data/settings), desacoplado del espejo —
     * mismo espíritu que saveEntities (Fase 2 U1) pero para preferencias.
     *
     * setDoc SIN merge:true (full-replace): con merge:true Firestore fusiona
     * mapas en profundidad y una clave borrada localmente sobreviviría (mismo
     * motivo por el que saveFullState hace un updateDoc({settings}) aparte,
     * ver M9). El dispositivo siempre tiene el mapa completo en memoria, así
     * que reemplazar entero es seguro y es la semántica LWW por dispositivo
     * que el diseño pide.
     * @param {object} settingsMap El mapa de settings completo del dispositivo
     * @param {object} [opts]
     * @param {boolean} [opts.force=false] Si es true, omite por completo el
     *   guard LWW (shouldWriteSettings) y el read remoto previo, y escribe
     *   incondicionalmente. Reservado para overrides explícitos del usuario
     *   (p.ej. el flujo de "reemplazar nube con mis datos") donde la decisión
     *   de pisar la nube ya fue tomada explícitamente — el guard LWW normal
     *   (JD-B1) NO debe poder silenciar esa decisión (JD Ronda 2, fix F1). El
     *   path normal (drenaje del outbox 'settings' vía MainSyncStore) sigue
     *   usando force=false, o sea sigue LWW-protegido.
     */
    async saveSettings(settingsMap, { force = false, ensureCurrent=null, requireRemoteRead=false } = {}) {
        if (!auth.currentUser) return;
        const context=_captureAuthIdentity();

        try {
            const cleanSettings = JSON.parse(JSON.stringify(settingsMap || {}));
            const docRef = doc(db, 'users', context.expectedUid, 'data', 'settings');

            await assertWriterCurrent(context,ensureCurrent);
            if (!force) {
                // Fase 2B JD-B1: read-compare-write LWW antes de reemplazar el doc
                // entero, mismo espíritu que EmployeeRepository.saveOne con
                // mergeRemote — sin esto, saveSettings era un setDoc a ciegas sin
                // comparar contra la nube, y un dispositivo drenando una entrada
                // STALE del outbox 'settings' (p.ej. tras estar offline) podía
                // pisar un settings más nuevo ya escrito por otro dispositivo.
                // Si el read remoto falla (offline, permisos), cae al write
                // directo — mejor un save sin comparar que perder el save del
                // usuario.
                let remoteExists = false;
                let remoteUpdatedAt = 0;
                try {
                    const remoteSnap = await getDoc(docRef);
                    remoteExists = !!(remoteSnap && typeof remoteSnap.exists === 'function' && remoteSnap.exists());
                    if (remoteExists) {
                        const remoteData = typeof remoteSnap.data === 'function' ? remoteSnap.data() : null;
                        remoteUpdatedAt = remoteData?.settings?.localUpdatedAt || 0;
                    }
                } catch (e) {
                    if(requireRemoteRead)throw e;
                    console.warn('⚠️ saveSettings: read remoto para comparar LWW falló, escribiendo sin comparar:', e);
                }

                await assertWriterCurrent(context,ensureCurrent);
                const payloadUpdatedAt = cleanSettings?.localUpdatedAt || 0;
                if (!resolveSettingsWrite({ force, remoteExists, payloadUpdatedAt, remoteUpdatedAt })) {
                    console.log('☁️ saveSettings: doc remoto más nuevo que el payload — se omite el write (LWW)');
                    return;
                }
            }

            await assertWriterCurrent(context,ensureCurrent);
            await setDoc(docRef, {
                settings: cleanSettings,
                updatedAt: serverTimestamp(),
                lastChangedBy: getDeviceId()
            }); // sin { merge: true } — reemplazo TOTAL del mapa de settings
            await assertWriterCurrent(context,ensureCurrent);
            console.log(force
                ? '☁️ Settings sincronizados en Firebase (doc per-registro) [force: override explícito, sin guard LWW]'
                : '☁️ Settings sincronizados en Firebase (doc per-registro)');
        } catch (error) {
            console.error('❌ Error sincronizando settings:', error);
            throw error;
        }
    }

    /**
     * Fase 2B U1: lectura one-shot del doc per-registro de settings.
     * `null` significa v3/legacy (el doc todavía no existe) — el caller debe
     * tratar la copia dual-escrita en el espejo como autoritativa hasta que
     * la cuenta migre a v4.
     * @returns {Promise<{settings: object, updatedAt: *, lastChangedBy: string}|null>}
     */
    async getSettings() {
        if (!auth.currentUser) return null;

        try {
            const docRef = doc(db, 'users', auth.currentUser.uid, 'data', 'settings');
            const docSnap = await getDoc(docRef);

            if (!docSnap.exists()) return null;

            const data = docSnap.data();
            return {
                settings: data.settings || {},
                updatedAt: data.updatedAt,
                lastChangedBy: data.lastChangedBy
            };
        } catch (error) {
            console.error('❌ Error cargando settings desde Firebase:', error);
            throw error;
        }
    }

    /**
     * Fase 2B U2: listener en vivo sobre el doc per-registro de settings
     * (users/{uid}/data/settings) — hermano de subscribeToChanges (el
     * listener del espejo), mismo patrón de filtro de eco por lastChangedBy.
     * app.js combina el watermark de esta fuente con el del espejo vía
     * mergeCloudWatermark (SyncWatermark.js) para que ninguna de las dos
     * "atrase" a la otra.
     * @param {function} callback recibe {settings, updatedAt, lastChangedBy}
     * @returns {function} función para cancelar la suscripción
     */
    subscribeToSettings(callback) {
        if (!auth.currentUser) return () => {};

        const docRef = doc(db, 'users', auth.currentUser.uid, 'data', 'settings');
        return onSnapshot(docRef, (docSnap) => {
            if (!docSnap.exists() || docSnap.metadata.hasPendingWrites) return;

            const data = docSnap.data();

            // 🛡️ Filtro de Eco: mismo criterio que subscribeToChanges — ignorar
            // si el cambio fue hecho por este mismo dispositivo.
            if (data.lastChangedBy === getDeviceId()) {
                if (window.debug) window.debug.log('📡 Ignorando eco de settings: cambio local detectado via deviceId');
                return;
            }

            callback({
                settings: data.settings || {},
                updatedAt: data.updatedAt,
                lastChangedBy: data.lastChangedBy
            });
        }, (error) => {
            console.error('❌ Error en suscripción de settings:', error);
        });
    }

    /**
     * Marca empleados como subidos en el watermark del EntityUploadTracker.
     * Seam público para flujos que escriben empleados por FUERA de saveEntities
     * (p.ej. CloudReconcile): sin esto el watermark queda stale y el próximo
     * saveEntities re-sube todo (cuota). Recibe la lista efectivamente escrita.
     */
    markEmployeesUploaded(list, context) {
        if (_isCapturedAuthCurrent(context)) _employeeUploadTracker.markUploaded(list);
    }

    /**
     * 🔄 TRUE OVERWRITE: Replace cloud data entirely with local state.
     *
     * Unlike saveFullState (which uses merge:true and leaves cloud-only
     * data intact), this method:
     *   1. Reads all cloud employee doc IDs
     *   2. Deletes any doc NOT present in the local employee list (orphans)
     *   3. Writes the main state doc WITHOUT merge:true (full overwrite)
     *   4. Saves all local employees via EmployeeRepository.saveMany
     *
     * Only use this when the user explicitly confirms they want their
     * local data to win over the cloud — it's destructive to cloud-only data.
     */
    async replaceCloudFull(state) {
        const context = _captureAuthIdentity();
        if (!context.expectedUid) return;

        const assertCurrent=()=>{if(!_isCapturedAuthCurrent(context))throw Object.assign(Error("La sesión cambió."),{code:"unauthenticated"});};
        try {
            assertCurrent();
            console.log('🔄 replaceCloudFull: Reemplazando nube con datos locales (overwrite real)...');

            const schemaVersion = state?.settings?.schemaVersion;
            const isMigrated = typeof schemaVersion === 'number' && schemaVersion >= 2;

            // Verify the complete plan before destructive steps.
            if (isMigrated) {
                const emps=Array.isArray(state.employees)?state.employees:[];
                const cloudEmps=await EmployeeRepository.loadAll();
                assertCurrent();
                if(!Array.isArray(cloudEmps))throw Object.assign(Error('No se pudo verificar el catálogo remoto.'),{code:'unavailable'});
                const ids=new Set(emps.map(e=>String(e?.id)));
                if(emps.some(e=>!e?.id)||ids.size!==emps.length)throw Object.assign(Error('Identificadores de restauración inválidos.'),{code:'invalid-argument'});
                const orphanIds=cloudEmps.map(e=>String(e.id)).filter(id=>!ids.has(id));
                // Upload first: a partial upload must not trigger orphan deletion.
                if(emps.length){
                    const res=await EmployeeRepository.saveMany(emps,{mergeRemote:false,suppressSyncStatus:true,ensureCurrent:()=>{assertCurrent();return true;}});
                    assertCurrent();
                    const failures=entityBatchFailures('employee',emps,res);
                    if(failures.length)throw entitySyncError(failures);
                    _employeeUploadTracker.reset();
                    _employeeUploadTracker.markUploaded(res.saved);
                }
                for(const id of orphanIds){
                    assertCurrent();
                    await EmployeeRepository.deleteOne(id);
                    assertCurrent();
                }
            }

            // --- 2. Build main doc payload (same cleanup as saveFullState) ---
            const snapshotContext = { ...state };
            delete snapshotContext.snapshots;
            delete snapshotContext.isLoadingSnapshots;
            delete snapshotContext.currentUser;
            delete snapshotContext.attendance;
            delete snapshotContext.attendanceByDate;
            // 🧼 C3: igual que en saveFullState — per-doc + riesgo de fotos base64.
            delete snapshotContext.pettyCash;
            if (isMigrated) delete snapshotContext.employees;

            // H-05 A5: exportConfig transitorio — nunca al doc replace
            sanitizeExportConfig(snapshotContext);

            const cleanState = JSON.parse(JSON.stringify(snapshotContext));

            // --- 3. Write WITHOUT merge:true (true overwrite) ---
            const docRef = doc(db, 'users', context.expectedUid, 'data', 'current');
            assertCurrent();
            await setDoc(docRef, {
                ...cleanState,
                updatedAt: serverTimestamp(),
                lastDevice: navigator.userAgent,
                lastChangedBy: getDeviceId()
            }); // NO { merge: true } — this REPLACES the doc entirely

            // Fase 2B JD-A2: reescribe el doc per-registro de settings para que
            // "reemplazar nube con mis datos" no lo deje STALE.
            // Fase 2B JD Ronda 2, fix F1: force:true — override explícito de
            // "local gana", no debe poder ser silenciado por el guard LWW de
            // saveSettings (JD-B1) ante una carrera o desfasaje de reloj. El
            // drenaje normal del outbox (guards.saveSettings) sigue sin force.
            assertCurrent();
            await this.saveSettings(state.settings, { force: true });
            assertCurrent();

            console.log('✅ replaceCloudFull: Nube reemplazada con datos locales');
            SyncStatus.markSynced();
        } catch (error) {
            if(_isCapturedAuthCurrent(context))SyncStatus.markError(error);
            console.error('❌ Error en replaceCloudFull:', error);
            throw error;
        }
    }

    /**
     * Crea un punto de restauración (Snapshot) en la colección de backups
     * @param {object} state Estado global a respaldar
     * @param {string} type Tipo (auto/manual/pre-restore) — compat hacia atrás
     * @param {string|object} [reasonOrOpts] Razón específica (código del catálogo
     *   SnapshotReasons) o un objeto { reason, userNote } para snapshots manuales
     *   con comentario libre del usuario.
     */
    async createSnapshot(state, type = 'auto', reasonOrOpts = null) {
        const collectLocalFinancial=reasonOrOpts?.collectLocalFinancial===true;
        if(!auth.currentUser){
            if(collectLocalFinancial)throw Object.assign(Error('No se verificó la cuenta del respaldo.'),{code:'unauthenticated'});
            return;
        }
        const context=_captureAuthIdentity();
        const fence=typeof reasonOrOpts==='object'?reasonOrOpts?.ensureCurrent:null;
        const assertLocalOwner=()=>{
            if(collectLocalFinancial&&(getLocalOwnerUid()!==context.expectedUid||
                globalThis.currentUser?.uid!==context.expectedUid||isDetachedRestoreSyncBlocked())){
                throw Object.assign(Error('No se verificó el dueño de los datos financieros del respaldo.'),{code:'unauthenticated'});
            }
        };
        const check=async()=>{
            assertLocalOwner();
            await assertWriterCurrent(context,fence);
            assertLocalOwner();
        };

        // Permitir tanto string (reason) como objeto { reason, userNote }
        let reason = null;
        let userNote = null;
        if (typeof reasonOrOpts === 'string') {
            reason = reasonOrOpts;
        } else if (reasonOrOpts && typeof reasonOrOpts === 'object') {
            reason = reasonOrOpts.reason || null;
            userNote = reasonOrOpts.userNote || null;
        }

        // Resolver reason desde el type si no vino explícita
        const resolvedReason = reason || defaultReasonForType(type);
        const reasonInfo = SNAPSHOT_REASONS[resolvedReason] || null;
        const reasonLabel = reasonInfo?.label || null;

        try {
            assertLocalOwner();
            const snapshotContext = { ...state };
            delete snapshotContext.snapshots;
            delete snapshotContext.isLoadingSnapshots;
            delete snapshotContext.currentUser;
            // 🧼 C3: el snapshot SÍ conserva los datos de caja chica (es un
            // respaldo de los datos suministrados), pero saneados: sin form/fotos base64/estado UI.
            snapshotContext.pettyCash = collectLocalFinancial?null:sanitizePettyCashForSnapshot(snapshotContext.pettyCash);
            if (snapshotContext.pettyCash === null) delete snapshotContext.pettyCash;

            // H-05 A5: snapshots no persisten estado transitorio de exportConfig
            sanitizeExportConfig(snapshotContext);

            const cleanState = JSON.parse(JSON.stringify(snapshotContext));
            await check();
            let financialCoverage=null;
            if(collectLocalFinancial){
                const durable=await indexedDBService.readSnapshotFinancialSurface();
                await check();
                if(!Array.isArray(durable?.payrollClosures)||
                    ['projects','periods','movements'].some(key=>!Array.isArray(durable?.pettyCash?.[key]))){
                    throw Object.assign(Error('No se confirmó la lectura financiera del respaldo.'),{code:'failed-precondition'});
                }
                const employees=new Map((cleanState.employees||[]).map(employee=>[String(employee.id),employee]));
                const storedEmployees=new Map((durable.employees||[]).map(employee=>[String(employee.id),employee]));
                const financialFields=row=>Object.fromEntries(['loans','advances','bonuses','deductions','loanAgreements','deletedItemIds'].map(key=>[key,row?.[key]??null]));
                for(const [id,employee] of employees){
                    const stored=storedEmployees.get(id);
                    if(stored&&!sameMigrationCopy(financialFields(employee),financialFields(stored)))throw Object.assign(Error('El respaldo contiene revisiones económicas distintas entre memoria y almacenamiento.'),{code:'failed-precondition'});
                }
                for(const closure of durable.payrollClosures){
                    for(const ref of closure.paymentRefs||[]){
                        const employee=employees.get(String(ref.employeeId));
                        if(!employee)continue; // historical employee may be omitted
                        const payment=employee.loans?.find(loan=>String(loan.id)===String(ref.loanId))?.payments?.find(payment=>String(payment.id)===String(ref.paymentId));
                        const stored=storedEmployees.get(String(ref.employeeId));
                        const durablePayment=stored?.loans?.find(loan=>String(loan.id)===String(ref.loanId))?.payments?.find(payment=>String(payment.id)===String(ref.paymentId));
                        // Current payroll batches use identity-only references.
                        // Older/imported formats may additionally supply an amount.
                        const hasAmount=ref.amount!==undefined&&ref.amount!==null;
                        if(!payment||!Number.isFinite(Number(payment.amount))||(hasAmount&&Number(payment.amount)!==Number(ref.amount))||
                            (stored&&(!durablePayment||Number(durablePayment.amount)!==Number(payment.amount)||!!durablePayment.voided!==!!payment.voided))){
                            throw Object.assign(Error('El cierre y su abono pertenecen a revisiones diferentes.'),{code:'failed-precondition'});
                        }
                    }
                }
                cleanState.payrollClosures=JSON.parse(JSON.stringify(durable.payrollClosures));
                cleanState.pettyCash=sanitizePettyCashForSnapshot(durable.pettyCash);
                // These are local stores, not a census of all remote periods.
                cleanState.pettyCashCoverage={mode:'local-only',remoteSynced:false};
                financialCoverage={
                    mode:'local-only',payrollClosures:cleanState.payrollClosures.length,
                    cashProjects:cleanState.pettyCash.projects.length,cashPeriods:cleanState.pettyCash.periods.length,
                    cashMovements:cleanState.pettyCash.movements.length,receiptBlobsIncluded:false
                };
            }

            const timestamp = Date.now();
            if(!globalThis.crypto?.getRandomValues)throw Error('No se pudo generar un ID de respaldo seguro.');
            const nonce=Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
            const snapshotId=`snapshot_${timestamp}_${nonce}`;
            const docRef = doc(db, 'users', context.expectedUid, 'snapshots', snapshotId);
            
            const stateString = JSON.stringify(cleanState);
            const FIRESTORE_SAFE_BYTES = 800000; // margen bajo el límite de ~1MB por doc
            const stateBytes=typeof TextEncoder==='function'?new TextEncoder().encode(stateString).byteLength:new Blob([stateString]).size;
            if(stateBytes>SNAPSHOT_MAX_OUTPUT_BYTES)throw Error('El respaldo supera el límite permitido.');
            const checksum=await snapshotChecksum(cleanState);
            await check();
            const tooBigInline = stateBytes > FIRESTORE_SAFE_BYTES;
            let compressedState = null;
            let encoding = null;
            let chunkCount = 0;

            if (tooBigInline) {
                // 📦 Comprimir: el estado es JSON repetitivo (gzip ~10x).
                // 2026-11-16: el bucket de Storage NO está aprovisionado
                // (preflight CORS fallido + ~2 min de reintentos), así que ya
                // no se sube nada allí. Si el base64 comprimido sigue sin
                // caber en un doc, se reparte en documentos-trozo hermanos
                // (`<id>__chunk_<n>`). No llevan `metadata`, así que las
                // consultas por metadata.* (listar/podar/borrar) los ignoran.
                if (!supportsGzipCodec()) {
                    throw new Error('Snapshot demasiado grande y el navegador no soporta compresión gzip');
                }
                const b64 = await gzipToBase64(stateString);
                await check();
                if(b64.length>SNAPSHOT_MAX_BASE64_BYTES)throw Error("El respaldo comprimido supera el límite permitido.");
                if (b64.length <= FIRESTORE_SAFE_BYTES) {
                    compressedState = b64;
                    encoding = 'gzip-base64';
                    console.log(`📦 Snapshot grande (${(stateString.length / 1024).toFixed(1)} KB) comprimido a ${(b64.length / 1024).toFixed(1)} KB (inline en Firestore).`);
                } else {
                    const parts = splitIntoChunks(b64, FIRESTORE_SAFE_BYTES);
                    // Trozos PRIMERO: si el doc principal existe, sus trozos también.
                    for (let i = 0; i < parts.length; i++) {
                        const chunkRef = doc(db, 'users', context.expectedUid, 'snapshots', chunkDocId(snapshotId, i));
                        await check();
                        await setDoc(chunkRef, { snapshotId, index: i, data: parts[i] });
                    }
                    chunkCount = parts.length;
                    encoding = 'gzip-base64-chunked';
                    console.log(`📦 Snapshot enorme (${(stateString.length / 1024).toFixed(1)} KB) comprimido a ${(b64.length / 1024).toFixed(1)} KB en ${chunkCount} trozo(s) de Firestore.`);
                }
            }

            await check();
            await setDoc(docRef, {
                state: tooBigInline ? null : cleanState,
                compressedState: compressedState,
                encoding: encoding,
                chunkCount: chunkCount,
                integrity:{version:1,algorithm:"SHA-256",checksum},
                isExternal: false,
                storageUrl: null,
                metadata: {
                    timestamp,
                    type,
                    reason: resolvedReason,
                    reasonLabel,
                    userNote,
                    isProtected: type === 'pre-restore' || !!reasonInfo?.protected,
                    size: stateBytes,
                    ...(financialCoverage?{financialCoverage}:{}),
                    employeeCount: state.employees?.length || 0,
                    attendanceCount: Object.keys(state.attendance || {}).length,
                    createdAt: serverTimestamp(),
                    lastChangedBy: getDeviceId()
                }
            });
            await check();
            console.log(`📸 Snapshot (${type}/${resolvedReason}) creado en Firebase${chunkCount ? ` (${chunkCount} trozos)` : ''}`);

            // 📣 Notificar al usuario (solo snapshots automáticos/del sistema;
            // los manuales ya muestran su propio toast desde el botón).
            notifySnapshotCreated({
                reason: resolvedReason,
                reasonLabel,
                type,
                isProtected: type === 'pre-restore' || !!reasonInfo?.protected
            });

            // 🧹 M5: retención. Tras un snapshot AUTOMÁTICO (los que se acumulan),
            // podamos los autos antiguos. Best-effort y fire-and-forget: nunca
            // debe bloquear ni romper la creación del snapshot.
            if (type === 'auto') {
                this.pruneOldSnapshots().catch(e =>
                    console.warn('⚠️ Retención de snapshots no crítica falló:', e));
            }

            return snapshotId;
        } catch (error) {
            console.error('❌ Error creando snapshot:', error);
            throw error;
        }
    }

    /**
     * 🔄 Migración v1→v2: Si el doc parent indica que aún no migró
     * (schemaVersion < 2) y hay empleados en el arreglo legacy, ejecuta:
     *   1. Snapshot pre-migration-v2 (red de seguridad)
     *   2. Escritura granular: un doc por empleado en users/{uid}/employees/{id}
     *   3. Marca schemaVersion: 2 en el parent (merge:true para no romper otros campos)
     *   4. Toast de éxito al usuario
     *
     * Idempotente: si se interrumpe a medias, el próximo arranque lo retoma.
     *
     * @param {object|null} parentDoc El doc users/{uid}/data/current
     * @param {object} [opts]         { isDemo?: boolean }
     * @returns {Promise<{migrated: boolean, count?: number}>}
     */
    async migrateIfNeeded(parentDoc, opts = {}) {
        const context = _captureAuthIdentity();
        if (!context.expectedUid || !needsMigration(parentDoc,opts)) return { migrated: false };
        const assertCurrent=()=>{assertWriterAuth(context);return true;};
        const original=JSON.parse(JSON.stringify(parentDoc));
        const input=JSON.parse(JSON.stringify(original));
        // Preflight every catalog involved before any migration write. The
        // historical planner may deduplicate/drop invalid records; that is
        // unsafe when changing the authoritative storage schema.
        const version=input.schemaVersion||0;
        for(const key of [...(version<2?['employees']:[]),...(version<3?['positions','leaders']:[])]){
            const list=input[key];
            if(list==null)continue;
            if(!Array.isArray(list)||list.some(item=>!usableEntityId(item))||
                new Set(list.map(item=>String(item.id))).size!==list.length){
                throw Object.assign(Error('La migración requiere revisar identificadores del catálogo.'),{code:'invalid-argument'});
            }
            // Missing timestamps are not evidence of a new edit. Use a
            // deterministic baseline for safe retries, never Date.now().
            for(const item of list)if(!Number.isFinite(item.updatedAt))item.updatedAt=0;
        }
        const confirmedCatalogs=new Map();
        const migrateCatalog=async(type,repo,items)=>{
            assertCurrent();
            if(!items.length)return;
            const result=await repo.saveMany(items,{mergeRemote:true,migrationCopy:true,suppressSyncStatus:true,ensureCurrent:assertCurrent});
            assertCurrent();
            const failures=entityBatchFailures(type,items,result);
            if(failures.length)throw entitySyncError(failures);
            if(result?.failed?.length||result?.written!==items.length||result?.saved?.length!==items.length){
                throw Object.assign(Error('No se pudo comprobar la confirmación completa de la migración.'),{code:'failed-precondition'});
            }
            // Every copy has been created or verified identical in a
            // transaction. Defer watermark until the schema commit succeeds.
            confirmedCatalogs.set(type,items);
        };

        const result=await runMigrationIfNeeded({
            parentDoc:input,
            isDemo: !!opts.isDemo,
            createSnapshot: async () => {
                assertCurrent();
                const id=await this.createSnapshot(original,'pre-restore',{reason:'pre-migration-v4',ensureCurrent:assertCurrent});
                assertCurrent();
                if(typeof id!=='string'||!id.trim())throw Error('No se confirmó el respaldo previo a la migración.');
            },
            saveEmployees: employees=>migrateCatalog('employee',EmployeeRepository,employees),
            savePositions: positions=>migrateCatalog('position',PositionRepository,positions),
            saveLeaders: leaders=>migrateCatalog('leader',LeaderRepository,leaders),
            saveSettings: (settings) => this.saveSettings(settings,{ensureCurrent:assertCurrent,requireRemoteRead:true}),
            markSchemaVersion: async (version) => {
                assertCurrent();
                const docRef = doc(db, 'users', context.expectedUid, 'data', 'current');
                // Do not switch the authoritative source if another device
                // changed the legacy data while this migration was running.
                await runTransaction(db,async tx=>{
                    assertCurrent();
                    const snapshot=await tx.get(docRef);
                    assertCurrent();
                    const latest=snapshot.exists()?snapshot.data():null;
                    const keys=['schemaVersion','settings',...(input.schemaVersion<2||!input.schemaVersion?['employees']:[]),
                        ...(input.schemaVersion<3||!input.schemaVersion?['positions','leaders']:[])];
                    if(!latest||keys.some(key=>!sameMigrationCopy(latest[key],original[key]))){
                        throw Object.assign(Error('El origen de la migración cambió; vuelve a cargar antes de reintentar.'),{code:'failed-precondition'});
                    }
                    tx.set(docRef,{
                        schemaVersion:version,lastChangedBy:getDeviceId(),updatedAt:serverTimestamp()
                    },{merge:true});
                });
                assertCurrent();
            },
            notifyMigrationStart: () => {
                try {
                    if (globalThis.eventBus) globalThis.eventBus.emit('sync:migration-start', {});
                } catch (e) {
                    console.warn('⚠️ subscriber de sync:migration-start lanzó:', e?.message);
                }
            },
            notify: (msg) => {assertCurrent();Notification.success(msg, 5000);}
        });
        assertCurrent();
        if(result.migrated){
            if(confirmedCatalogs.has('employee'))_employeeUploadTracker.markUploaded(confirmedCatalogs.get('employee'));
            if(confirmedCatalogs.has('position'))_positionUploadTracker.markUploaded(confirmedCatalogs.get('position'));
            if(confirmedCatalogs.has('leader'))_leaderUploadTracker.markUploaded(confirmedCatalogs.get('leader'));
        }
        return result;
    }

    /**
     * 📥 Carga la lista actual de empleados aplicando el modelo correcto:
     *   - Si schemaVersion >= 2: lee de users/{uid}/employees/* (per-doc).
     *   - Si schemaVersion < 2 o ausente: usa el arreglo legacy del parent.
     *
     * @param {object|null} parentDoc El doc users/{uid}/data/current
     * @returns {Promise<Array>}
     */
    async loadEmployeesIfMigrated(parentDoc, {includeDeleted=false} = {}) {
        const version = parentDoc?.schemaVersion;
        if (typeof version === 'number' && version >= 2) {
            return await EmployeeRepository.loadAll({includeDeleted});
        }
        // Modelo viejo: confiar en el arreglo legacy.
        return Array.isArray(parentDoc?.employees) ? parentDoc.employees : [];
    }

    /**
     * 📥 Carga la lista actual de cargos aplicando el modelo correcto:
     *   - Si schemaVersion >= 3: lee de users/{uid}/positions/* (per-doc).
     *   - Si schemaVersion < 3 o ausente: usa el arreglo legacy del parent.
     */
    async loadPositionsIfMigrated(parentDoc) {
        const version = parentDoc?.schemaVersion;
        if (typeof version === 'number' && version >= 3) {
            return await PositionRepository.loadAll();
        }
        return Array.isArray(parentDoc?.positions) ? parentDoc.positions : [];
    }

    /**
     * 📥 Carga la lista actual de líderes aplicando el modelo correcto:
     *   - Si schemaVersion >= 3: lee de users/{uid}/leaders/* (per-doc).
     *   - Si schemaVersion < 3 o ausente: usa el arreglo legacy del parent.
     */
    async loadLeadersIfMigrated(parentDoc) {
        const version = parentDoc?.schemaVersion;
        if (typeof version === 'number' && version >= 3) {
            return await LeaderRepository.loadAll();
        }
        return Array.isArray(parentDoc?.leaders) ? parentDoc.leaders : [];
    }

    /**
     * Lista los últimos snapshots del usuario
     */
    async listSnapshots(limitCount = 10) {
        if (!auth.currentUser) return [];

        try {
            const snapshotsRef = collection(db, 'users', auth.currentUser.uid, 'snapshots');
            const q = query(snapshotsRef, orderBy('metadata.createdAt', 'desc'), limit(limitCount));
            const querySnapshot = await (typeof getDocs.withPurpose==='function'?getDocs.withPurpose('snapshot-catalog',q):getDocs(q));
            
            return querySnapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data().metadata,
                createdAt: doc.data().metadata?.createdAt?.toDate() || new Date(doc.data().metadata.timestamp)
            }));
        } catch (error) {
            console.error('❌ Error listando snapshots:', error);
            return [];
        }
    }

    /**
     * Recupera un snapshot específico
     */
    async getSnapshot(snapshotId) {
        const context=_captureAuthIdentity();
        if (!context.expectedUid) return null;
        const check=()=>assertWriterAuth(context);
        const invalid=()=>Object.assign(Error('El respaldo está incompleto o su formato no es verificable.'),{code:'failed-precondition'});
        try {
            const docRef = doc(db, 'users', context.expectedUid, 'snapshots', snapshotId);
            const docSnap = await getDoc(docRef);
            check();
            if (!docSnap.exists()) return null;
            const data = docSnap.data();
            if(!data||typeof data!=='object')throw invalid();
            let state = data.state;
            if(data.encoding==='gzip-base64'){
                if(state!=null||data.isExternal||typeof data.compressedState!=='string'||!data.compressedState)throw invalid();
                state=JSON.parse(await gunzipFromBase64(data.compressedState));
            }else if(data.encoding==='gzip-base64-chunked'){
                const count=data.chunkCount;
                // Bound fan-out for malformed metadata and avoid flooding the SDK.
                if(state!=null||data.isExternal||!Number.isSafeInteger(count)||count<1||count>1000)throw invalid();
                const parts=[];let totalBase64=0;
                for(let start=0;start<count;start+=8){
                    check();
                    const group=await Promise.all(Array.from({length:Math.min(8,count-start)},async(_,offset)=>{
                        check();
                        const i=start+offset;
                        const snap=await getDoc(doc(db,'users',context.expectedUid,'snapshots',chunkDocId(snapshotId,i)));
                        check();
                        const part=snap.exists()?snap.data():null;
                        if(!part||part.snapshotId!==snapshotId||part.index!==i||typeof part.data!=='string'||!part.data)throw invalid();
                        return part.data;
                    }));
                    check();
                    for(const part of group){totalBase64+=part.length;if(totalBase64>SNAPSHOT_MAX_BASE64_BYTES)throw invalid();parts.push(part);}
                }
                state=JSON.parse(await gunzipFromBase64(joinChunks(parts)));
            }else if(data.encoding!=null){
                throw invalid();
            }else if(data.isExternal){
                const timestamp=data.metadata?.timestamp||snapshotId.replace('snapshot_','');
                check();
                const storageRef=ref(storage,`users/${context.expectedUid}/snapshots/snapshot_${timestamp}.json`);
                const blob=await getBlob(storageRef);
                check();
                if(blob.size>SNAPSHOT_MAX_OUTPUT_BYTES)throw invalid();
                state=JSON.parse(await blob.text());
            }
            check();
            if(!state||typeof state!=='object'||Array.isArray(state))throw invalid();
            let integrityVerified=false;
            if(data.integrity==null&&/^snapshot_\d+_[a-f0-9]{32}$/.test(snapshotId))throw invalid();
            if(data.integrity!=null){
                const proof=data.integrity;
                if(proof.version!==1||proof.algorithm!=='SHA-256'||typeof proof.checksum!=='string'||!(/^[a-f0-9]{64}$/.test(proof.checksum)))throw invalid();
                if(await snapshotChecksum(state)!==proof.checksum)throw invalid();
                check();integrityVerified=true;
            }
            sanitizeExportConfig(state);
            return {state,metadata:{...(data.metadata||{}),integrityVerified}};
        }catch(error){
            console.error('❌ No se pudo verificar el respaldo:',error);
            throw error;
        }
    }

    /**
     * Suscribe a los cambios del estado global
     * @param {function} callback Función que recibe el nuevo estado
     * @returns {function} Función para cancelar la suscripción
     */
    subscribeToChanges(callback) {
        if (!auth.currentUser) return () => {};

        const docRef = doc(db, 'users', auth.currentUser.uid, 'data', 'current');
        return onSnapshot(docRef, (docSnap) => {
            if (docSnap.exists() && !docSnap.metadata.hasPendingWrites) {
                const data = docSnap.data();
                
                // 🛡️ Filtro de Eco: Ignorar si el cambio fue hecho por este mismo dispositivo
                if (data.lastChangedBy === getDeviceId()) {
                    if (window.debug) window.debug.log('📡 Ignorando eco de red: cambio local detectado via deviceId');
                    return;
                }
                
                callback(data);
            }
        }, (error) => {
            console.error('❌ Error en suscripción de estado:', error);
        });
    }

    /**
     * Suscribe a los cambios en la colección de asistencia (opcional, para tiempo real total)
     * @param {function} callback
     */
    /**
     * Suscribe a los cambios en la colección de asistencia de forma granular (Zonal)
     * Soporta filtrado por rango de fechas (basado en el ID del documento: YYYY-MM-DD)
     * @param {object} options { onAdded, onModified, onRemoved, onInitialLoad, startDate, endDate }
     * @returns {function} Función para cancelar la suscripción
     */
    subscribeToAttendanceZonal(options = {}) {
        if (!auth.currentUser) return () => {};

        const { onAdded, onModified, onRemoved, onInitialLoad, startDate, endDate } = options;
        let attendanceRef = collection(db, 'users', auth.currentUser.uid, 'attendance');

        // 🔥 OPTIMIZACIÓN FASE 3: Filtrado por Rango de Fechas
        // Firestore permite filtrar por ID de documento usando documentId()
        if (startDate || endDate) {
            const constraints = [];
            if (startDate) constraints.push(where(documentId(), '>=', startDate));
            if (endDate) constraints.push(where(documentId(), '<=', endDate));
            attendanceRef = query(attendanceRef, ...constraints);
        }

        console.log(`📡 Suscribiendo a asistencia ${startDate ? `desde ${startDate}` : ''} ${endDate ? `hasta ${endDate}` : ''}`);

        return onSnapshot(attendanceRef, (querySnapshot) => {
            // No procesar si hay escrituras locales pendientes (evitar bucles infinitos)
            if (querySnapshot.metadata.hasPendingWrites) return;

            if (querySnapshot.docs.length > 0 && onInitialLoad && !this._attendanceInitialized) {
                const allAttendance = {};
                querySnapshot.forEach(doc => {
                    const dateKey = doc.id;
                    const records = doc.data().records || {};
                    // Normalizar llaves. Una descarga pasiva NO cuenta como
                    // acceso del usuario; AttendanceRangeLoader marca sólo los
                    // rangos solicitados explícitamente.
                    Object.entries(records).forEach(([key, r]) => {
                        // ⚡ FIX: Asegurar clave canónica (id-fecha)
                        const canonicalKey = `${r.employeeId}-${dateKey}`;
                        allAttendance[canonicalKey] = r;
                    });
                });
                this._attendanceInitialized = true;
                onInitialLoad(allAttendance);
            }

            querySnapshot.docChanges().forEach((change) => {
                const data = change.doc.data();
                
                // 🛡️ Filtro de Eco Granular: Ignorar si el documento fue actualizado por este dispositivo
                if (data.deviceId === getDeviceId()) {
                    // if (window.debug) window.debug.log(`📡 Ignorando eco de asistencia: ${change.doc.id}`);
                    return;
                }

                const dateKey = change.doc.id;
                const records = data.records || {};

                if (change.type === "added" || change.type === "modified") {
                    const normalizedRecords = {};
                    // Normalizar sin alterar lastAccessed (sync pasivo).
                    Object.entries(records).forEach(([key, r]) => {
                        // ⚡ FIX: Asegurar clave canónica (id-fecha)
                        const canonicalKey = `${r.employeeId}-${dateKey}`;
                        normalizedRecords[canonicalKey] = r;
                    });
                    if (onModified) onModified(dateKey, normalizedRecords);
                }
                if (change.type === "removed") {
                    if (onRemoved) onRemoved(dateKey);
                }
            });
        }, (error) => {
            console.error('❌ Error en suscripción zonal de asistencia:', error);
        });
    }

    /**
     * Recupera el estado actual desde Firebase
     */
    async getFullState() {
        if (!auth.currentUser) return null;
        
        const docRef = doc(db, 'users', auth.currentUser.uid, 'data', 'current');
        try {
            const docSnap = await getDoc(docRef);
            if (!docSnap.exists()) return null;
            const data = docSnap.data();
            // H-05 A5: ingress legacy — nube puede traer exportConfig transitorio, sanear antes de entregar
            if (data && typeof data === 'object') sanitizeExportConfig(data);
            return data;
        } catch (error) {
            console.error('❌ Error cargando estado desde Firebase:', error);
            throw error;
        }
    }

    /**
     * Guarda un registro de asistencia específico para una fecha
     * @param {string} dateKey Formato YYYY-MM-DD
     * @param {object} dayAttendance Mapa de { empId: data } para ese día
     * @param {object} [opts] F1.5: { scope } estampa del remitente capturada al
     *   ENCOLAR (entry.scope) — evita filtrar con el scope vivo si el usuario
     *   cambió de proyecto entre el enqueue y el flush. Sin estampa, fallback
     *   al snapshot síncrono actual (peekEntityScope).
     */
    async saveRestoreDaily(dateKey,records,scope,ensureCurrent,{exact=false}={}){
        const context=_captureAuthIdentity();
        const check=()=>assertWriterCurrent(context,ensureCurrent);
        const incoming=JSON.parse(JSON.stringify(records||{}));
        const conflict=()=>Object.assign(Error('La asistencia remota difiere del respaldo y requiere revisión.'),{code:'failed-precondition'});
        if(Object.values(incoming).some(row=>!entityInScope(row,scope)))throw conflict();
        const target=doc(db,'users',context.expectedUid,'attendance',dateKey);
        await check();
        await runTransaction(db,async tx=>{
            await check();
            const snap=await tx.get(target);
            await check();
            const remote=snap.exists()?(snap.data()?.records||{}):{};
            const next={...remote};
            for(const [key,row] of Object.entries(incoming)){
                const old=remote[key];
                if(old&&sameMigrationCopy(old,row))continue;
                if(old&&(exact||!entityInScope(old,scope)||(old.updatedAt||0)>=(row.updatedAt||0)))throw conflict();
                // Preserve a more recent independently versioned note/card.
                const merged=mergeAttendanceRecords({[key]:row},old?{[key]:old}:{});
                if(!sameMigrationCopy(merged[key],row))throw conflict();
                next[key]=row;
            }
            if(snap.exists()&&sameMigrationCopy(next,remote))return;
            const data={records:next,date:dateKey,updatedAt:serverTimestamp(),deviceId:getDeviceId()};
            if(snap.exists())tx.update(target,data);
            else tx.set(target,data);
        });
        await check();
    }

    // Restore settings through a transaction, including the mirror's settings
    // field, without replacing unrelated modules or advancing schema versions.
    async saveRestoreSettings(settings,ensureCurrent,mirror=false){
        const context=_captureAuthIdentity();
        const check=()=>assertWriterCurrent(context,ensureCurrent);
        const clean=JSON.parse(JSON.stringify(settings||{}));
        const conflict=()=>Object.assign(Error('La configuración remota requiere revisión antes de restaurar.'),{code:'failed-precondition'});
        const target=doc(db,'users',context.expectedUid,'data',mirror?'current':'settings');
        await check();
        await runTransaction(db,async tx=>{
            await check();
            const snap=await tx.get(target);
            await check();
            const previous=snap.exists()?snap.data():null;
            if(mirror&&(!previous||Number(previous.schemaVersion)<3||Number(previous.schemaVersion)>Number(clean.schemaVersion)))throw conflict();
            const old=previous?.settings;
            if(old&&sameMigrationCopy(old,clean))return;
            if(old&&(old.localUpdatedAt||0)>=(clean.localUpdatedAt||0))throw conflict();
            const data={settings:clean,updatedAt:serverTimestamp(),lastChangedBy:getDeviceId()};
            if(mirror)tx.update(target,data);
            else tx.set(target,data);
        });
        await check();
    }

    async saveDailyAttendance(dateKey, dayAttendance, opts = {}) {
        if (!auth.currentUser) return;
        const context=_captureAuthIdentity();
        const check=()=>assertWriterCurrent(context,opts.ensureCurrent);

        try {
            // F1.5 (ADR-008 slice 2) — DUEÑO DEL PAYLOAD SALIENTE: sólo viajan
            // los registros del alcance efectivo del remitente (projectId
            // propio ?? predeterminado === scope.projectId), incluidos SUS
            // tombstones. Un registro ajeno que llegue acá (estado local
            // completo o copia stale de otro contexto) se excluye ANTES del
            // merge LWW: así jamás puede competir por frescura contra la
            // verdad remota ni restaurar estado viejo (escenario de
            // divergencia A/B con relojes desincronizados). Flag OFF o scope
            // sin resolver ⇒ entityInScope es identidad (paridad legacy).
            const _scope = opts?.scope || peekEntityScope();
            const ownScopeRecords = {};
            Object.entries(dayAttendance || {}).forEach(([key, record]) => {
                if (entityInScope(record, _scope)) ownScopeRecords[key] = record;
            });
            let cleanAttendance = JSON.parse(JSON.stringify(ownScopeRecords));
            const docRef = doc(db, 'users', context.expectedUid, 'attendance', dateKey);

            // Fase 1 (U4): read-merge-write por-registro (mismo patrón que
            // EmployeeRepository.saveOne con mergeRemote). setDoc({merge:true})
            // hace deep-merge CAMPO A CAMPO dentro de `records` — un registro
            // local con menos campos que el remoto heredaba campos viejos
            // (franken-merge: horas de hoy + notas de la semana pasada en el
            // mismo registro). Leer primero y resolver con mergeAttendanceRecords
            // (LWW por updatedAt) asegura que cada clave se escriba COMPLETA de
            // un solo lado — nunca mezclada — y de paso preserva registros de
            // otros empleados/dispositivos ese mismo día que este dispositivo
            // no conoce localmente.
            // Payload builder compartido por ambas rutas: merge LWW contra la
            // base remota y recorte al alcance del remitente (los registros
            // ajenos que el merge trajo NO viajan — {merge:true} preserva
            // byte-intacta cualquier clave de `records` no mencionada).
            const buildScopedPayload = latestRecords => {
                const merged = mergeAttendanceRecords(cleanAttendance, latestRecords || {});
                const scopedPayload = {};
                Object.entries(merged).forEach(([key, record]) => {
                    if (entityInScope(record, _scope)) scopedPayload[key] = record;
                });
                return {
                    records: scopedPayload,
                    updatedAt: serverTimestamp(),
                    date: dateKey,
                    deviceId: getDeviceId()
                };
            };

            // F1.5 micro-closure (H-10) — carrera TRUE dos-clientes sobre el
            // MISMO alcance: el patrón anterior (getDoc fuera de la escritura)
            // dejaba que dos dispositivos que leyeron el mismo estado inicial
            // reconstruyeran `records` desde bases stale; el segundo
            // setDoc({merge:true}) pisaba clave-a-clave la edición del primero
            // (lost update, ver F15MicroClosure.test.js). La transacción
            // re-lee el doc LATEST dentro del tx y Firestore reintenta sola
            // ante conflicto. Sólo la vía CONECTADA con flag ON lo usa:
            // offline/enqueue/local quedan igual y flag OFF conserva la ruta
            // legacy byte-exacta (paridad).
            await check();
            if (isProjectsEnabled()) {
                await runTransaction(db, async (tx) => {
                    await check();
                    let latestRecords = {};
                    try {
                        const snap = await tx.get(docRef);
                        if (snap && typeof snap.exists === 'function' && snap.exists()) {
                            const remoteData = typeof snap.data === 'function' ? snap.data() : null;
                            latestRecords = (remoteData && remoteData.records) || {};
                        }
                    } catch (e) {
                        // Read transaccional falló (offline/permisos): igual
                        // que el fallback histórico, se escribe sin merge.
                        console.warn(`⚠️ saveDailyAttendance(${dateKey}): lectura transaccional falló, escribiendo sin merge:`, e);
                    }
                    await check();
                    tx.set(docRef, buildScopedPayload(latestRecords), { merge: true });
                });
            } else {
                let latestRecords = {};
                try {
                    const remoteSnap = await getDoc(docRef);
                    if (remoteSnap && typeof remoteSnap.exists === 'function' && remoteSnap.exists()) {
                        const remoteData = typeof remoteSnap.data === 'function' ? remoteSnap.data() : null;
                        latestRecords = (remoteData && remoteData.records) || {};
                    }
                } catch (e) {
                    // Si el read falla (offline, permisos), fallback al fast-path.
                    // Mejor un save sin merge que perder el save del usuario.
                    console.warn(`⚠️ saveDailyAttendance(${dateKey}): read remoto falló, escribiendo sin merge:`, e);
                }
                await check();
                await setDoc(docRef, buildScopedPayload(latestRecords), { merge: true });
            }
            
            await check();
            console.log(`☁️ Asistencia sincronizada: ${dateKey}`);
        } catch (error) {
            console.error(`❌ Error sincronizando asistencia del ${dateKey}:`, error);
            // 🔔 H6: re-lanzar para que el caller notifique al usuario
            // (_notifySyncError). Tragarse el error aquí dejaba el badge en
            // "Sincronizado" mientras la asistencia llevaba días sin subir.
            throw error;
        }
    }

    /**
     * Sube la asistencia de varias fechas en UNA transacción (subida agrupada
     * del outbox). Mismo contrato por fecha que saveDailyAttendance: sólo
     * viajan los registros del alcance del remitente, fusionados LWW contra el
     * documento remoto releído dentro de la transacción. Todo o nada: si una
     * fecha falla no se escribe ninguna y el caller reintenta fecha por fecha
     * para aislar la que falla.
     * @param {{dateKey: string, records: Object, scope?: Object}[]} items fechas distintas
     */
    async saveDailyAttendanceBatch(items,{ensureCurrent=null}={}) {
        if (!auth.currentUser) return;
        const list = (items || []).filter(item => item && item.dateKey);
        if (list.length === 0) return;
        const dateKeys = list.map(item => item.dateKey);
        if (new Set(dateKeys).size !== dateKeys.length) {
            throw new TypeError('saveDailyAttendanceBatch: fechas repetidas en el mismo lote');
        }
        const context=_captureAuthIdentity();
        const check=()=>assertWriterCurrent(context,ensureCurrent);
        const uid = context.expectedUid;
        const prepared = list.map(item => {
            const scope = item.scope || peekEntityScope();
            const own = {};
            Object.entries(item.records || {}).forEach(([key, record]) => {
                if (entityInScope(record, scope)) own[key] = record;
            });
            return {
                dateKey: item.dateKey,
                scope,
                records: JSON.parse(JSON.stringify(own)),
                ref: doc(db, 'users', uid, 'attendance', item.dateKey)
            };
        });
        const deviceId = getDeviceId();
        await check();
        await runTransaction(db, async (tx) => {
            await check();
            // Firestore exige todas las lecturas antes de la primera escritura.
            const snaps = await Promise.all(prepared.map(item => tx.get(item.ref)));
            await check();
            prepared.forEach((item, index) => {
                const snap = snaps[index];
                const remote = snap && typeof snap.exists === 'function' && snap.exists()
                    ? (snap.data()?.records || {})
                    : {};
                const merged = mergeAttendanceRecords(item.records, remote);
                const scopedPayload = {};
                Object.entries(merged).forEach(([key, record]) => {
                    if (entityInScope(record, item.scope)) scopedPayload[key] = record;
                });
                tx.set(item.ref, {
                    records: scopedPayload,
                    updatedAt: serverTimestamp(),
                    date: item.dateKey,
                    deviceId
                }, { merge: true });
            });
        });
        await check();
        console.log(`☁️ Asistencia sincronizada en lote: ${dateKeys.length} fecha(s) (${dateKeys[0]} … ${dateKeys[dateKeys.length - 1]})`);
    }

    /**
     * Sincroniza todo el historial de asistencia local con la nube
     * Útil para la primera migración o reconstrucción de datos
     * @param {object} allAttendance Objeto con todo el historial de asistencia
     */
    async syncHistory(allAttendance) {
        if (!auth.currentUser || !allAttendance) return;

        console.log('🚀 Iniciando sincronización masiva de historial con Batches...');
        // F1.5 (ADR-008): el historial masivo también es payload saliente —
        // sólo sube registros del alcance efectivo actual. Flag OFF ⇒ sin
        // filtrado (paridad legacy exacta).
        const _scope = peekEntityScope();
        const entries = Object.entries(allAttendance);
        const daysToSync = {};

        // 1. Agrupar por fecha
        entries.forEach(([key, record]) => {
            if (!entityInScope(record, _scope)) return; // ajeno: no es nuestro payload
            const dateKey = record.date || key.split('-').slice(-3).join('-');
            if (!daysToSync[dateKey]) daysToSync[dateKey] = {};
            daysToSync[dateKey][key] = record;
        });

        const totalDays = Object.keys(daysToSync).length;
        let batch = writeBatch(db);
        let operationsCount = 0;

        // 2. Preparar el Batch (Límax 500 operaciones por batch en Firestore)
        for (const [dateKey, dayRecords] of Object.entries(daysToSync)) {
            const docRef = doc(db, 'users', auth.currentUser.uid, 'attendance', dateKey);
            const cleanAttendance = JSON.parse(JSON.stringify(dayRecords));
            
            batch.set(docRef, {
                records: cleanAttendance,
                updatedAt: serverTimestamp(),
                date: dateKey
            }, { merge: true });

            operationsCount++;

            // Si llegamos al límite de 500, enviamos y reiniciamos el batch
            if (operationsCount === 500) {
                console.log('Enviando lote de 500 días a Firestore...');
                await batch.commit();
                batch = writeBatch(db);
                operationsCount = 0;
            }
        }

        // 3. Comprometer el Batch restante
        if (operationsCount > 0) {
            console.log(`Enviando lote final de ${operationsCount} días a Firestore...`);
            await batch.commit();
        }

        console.log('✅ Sincronización masiva (Batch) completada');
        return true;
    }

    /** Recupera un rango inclusivo de asistencia (o todo si no recibe límites). */
    async getAttendanceRange(startDate, endDate) {
        if (!auth.currentUser) return {};

        try {
            let attendanceRef = collection(db, 'users', auth.currentUser.uid, 'attendance');
            const constraints = [];
            if (startDate) constraints.push(where(documentId(), '>=', startDate));
            if (endDate) constraints.push(where(documentId(), '<=', endDate));
            if (constraints.length > 0) attendanceRef = query(attendanceRef, ...constraints);
            const querySnapshot = await (typeof getDocs.withPurpose==='function'?getDocs.withPurpose('attendance-range',attendanceRef):getDocs(attendanceRef));

            const allAttendance = {};
            querySnapshot.forEach(doc => {
                const dateKey = doc.id;
                const dayData = doc.data().records || {};
                Object.entries(dayData).forEach(([key, r]) => {
                    const canonicalKey = `${r.employeeId}-${dateKey}`;
                    allAttendance[canonicalKey] = r;
                });
            });
            
            return allAttendance;
        } catch (error) {
            console.error('❌ Error recuperando historial completo:', error);
            throw error;
        }
    }

    /** Recupera TODOS los registros; usado sólo por restore/operaciones de datos. */
    async getAllAttendance() {
        return this.getAttendanceRange();
    }

    /**
     * 🗑️ Elimina TODOS los datos de la cuenta en la nube (Auditoría C1).
     *
     * Borra:
     *   - El doc espejo users/{uid}/data/current
     *   - Las subcolecciones de entidades: employees, positions, leaders
     *   - La asistencia granular: attendance/{fecha}
     *   - Caja chica: projects, cashPeriods, pettyCash
     *
     * NO borra los snapshots: son la red de seguridad para deshacer
     * exactamente esta clase de operación destructiva. Para limpiarlos
     * existe deleteSnapshotsByType().
     *
     * Los borrados van en lotes de writeBatch (límite Firestore: 500 ops).
     *
     * @returns {Promise<{deleted: number}>} cantidad de docs eliminados
     */
    async deleteCloudData(options = {}) {
        if (!auth.currentUser) return { deleted: 0 };
        const uid = auth.currentUser.uid;

        const ALL_CLOUD_COLLECTIONS = [
            'employees', 'positions', 'leaders', 'attendance',
            'projects', 'cashPeriods', 'pettyCash'
        ];
        // Fase 0.5 (U5): borrado ACOTADO opcional — 'Subir y Reemplazar' pasa
        // sólo el dataset principal (caja chica tiene su propio sync y ese
        // flujo no la re-sube; borrarla sin reemplazo sería pérdida de datos).
        // Sin el parámetro, se borra TODO como siempre ('Borrar Nube'). El
        // filtro contra el listado completo evita que un typo del caller
        // borre colecciones fuera de este contrato (la red de seguridad de
        // respaldos incluida — ver el test "NO toca los snapshots").
        const SUBCOLLECTIONS = (Array.isArray(options.collections) && options.collections.length > 0)
            ? options.collections.filter(c => ALL_CLOUD_COLLECTIONS.includes(c))
            : ALL_CLOUD_COLLECTIONS;

        let deleted = 0;
        try {
            for (const colName of SUBCOLLECTIONS) {
                // 🚦 Invalidar el watermark de subida ANTES de borrar ESTA
                // colección (el tracker es persistente; sin esto la re-subida
                // posterior quedaría filtrada como "ya subido" contra una nube
                // vacía). Por-colección y no upfront: si el borrado aborta en
                // una excepción, las colecciones que nunca se tocaron conservan
                // su watermark. Antes y no después: si el borrado falla a
                // mitad, watermark limpio = re-subida benigna; watermark stale
                // sobre una colección a medio borrar = docs que nunca vuelven.
                if (colName === 'employees') _employeeUploadTracker.reset();
                else if (colName === 'positions') _positionUploadTracker.reset();
                else if (colName === 'leaders') _leaderUploadTracker.reset();

                const colRef = collection(db, 'users', uid, colName);
                const snap = await getDocs(colRef);

                let batch = writeBatch(db);
                let ops = 0;
                for (const docSnap of snap.docs) {
                    batch.delete(docSnap.ref);
                    ops++;
                    deleted++;
                    if (ops === 500) {
                        await batch.commit();
                        batch = writeBatch(db);
                        ops = 0;
                    }
                }
                if (ops > 0) await batch.commit();
            }

            // Doc espejo principal al final: si algo falla antes, el doc
            // sobrevive y la cuenta sigue siendo funcional/reintentable.
            // ⚠️ JD-F13: el doc espejo se borra SIEMPRE, aunque
            // options.collections acote las subcolecciones — contiene settings
            // y los arreglos inline legacy, así que un borrado parcial que lo
            // conservara dejaría datos "fantasma" del dataset viejo. Si algún
            // caller futuro necesita conservarlo, que lo pida explícito.
            await deleteDoc(doc(db, 'users', uid, 'data', 'current'));
            deleted++;

            console.log(`🗑️ deleteCloudData: ${deleted} doc(s) eliminados de la nube`);
            return { deleted };
        } catch (error) {
            console.error('❌ Error en deleteCloudData:', error);
            throw error;
        }
    }

    /**
     * Elimina un snapshot específico
     */
    async deleteSnapshot(snapshotId) {
        if (!auth.currentUser) return;

        try {
            const docRef = doc(db, 'users', auth.currentUser.uid, 'snapshots', snapshotId);
            const docSnap = await getDoc(docRef);
            
            if (docSnap.exists()) {
                const data = docSnap.data();
                // 1. Si está en Storage, borrarlo de allí primero
                if (data.isExternal) {
                    const storageRef = ref(storage, `users/${auth.currentUser.uid}/snapshots/${snapshotId}.json`);
                    try {
                        await deleteObject(storageRef);
                        console.log('🗑️ Archivo de snapshot eliminado de Storage');
                    } catch (e) {
                        console.warn('⚠️ No se pudo eliminar el archivo en Storage:', e);
                    }
                }
                
                // 1b. Trozos hermanos de snapshots enormes
                const chunks = Number(data.chunkCount) || 0;
                for (let i = 0; i < chunks; i++) {
                    try {
                        await deleteDoc(doc(db, 'users', auth.currentUser.uid, 'snapshots', chunkDocId(snapshotId, i)));
                    } catch (e) {
                        console.warn(`⚠️ No se pudo eliminar el trozo ${i} del snapshot:`, e);
                    }
                }

                // 2. Borrar documento de Firestore
                await deleteDoc(docRef);
                console.log(`🗑️ Snapshot ${snapshotId} eliminado de Firestore`);
            }
            return true;
        } catch (error) {
            console.error(`❌ Error eliminando snapshot ${snapshotId}:`, error);
            throw error;
        }
    }

    /**
     * Elimina todos los snapshots de un tipo específico (Limpieza masiva)
     * @param {string} type 'auto' o 'manual'
     */
    async deleteSnapshotsByType(type) {
        if (!auth.currentUser) return;

        try {
            const snapshotsRef = collection(db, 'users', auth.currentUser.uid, 'snapshots');
            const q = query(snapshotsRef, where('metadata.type', '==', type));
            const querySnapshot = await getDocs(q);
            
            const batch = writeBatch(db);
            let count = 0;

            for (const docSnap of querySnapshot.docs) {
                const data = docSnap.data();
                
                // 🛡️ Ignorar protegidos
                if (data.metadata?.isProtected || data.metadata?.type === 'pre-restore') continue;

                // Borrar de Storage si es externo
                if (data.isExternal) {
                    const storageRef = ref(storage, `users/${auth.currentUser.uid}/snapshots/${docSnap.id}.json`);
                    try { await deleteObject(storageRef); } catch (e) {}
                }
                const chunks = Number(data.chunkCount) || 0;
                for (let i = 0; i < chunks; i++) {
                    batch.delete(doc(db, 'users', auth.currentUser.uid, 'snapshots', chunkDocId(docSnap.id, i)));
                }

                batch.delete(docSnap.ref);
                count++;
            }

            if (count > 0) {
                await batch.commit();
                console.log(`🗑️ Historial limpio: ${count} snapshots de tipo ${type} eliminados`);
            }
            return count;
        } catch (error) {
            console.error(`❌ Error en borrado masivo de snapshots (${type}):`, error);
            throw error;
        }
    }

    /**
     * 🧹 M5: Retención de snapshots. Conserva los N más recientes por razón
     * de los snapshots AUTOMÁTICOS y borra el resto (Firestore + Storage).
     * Nunca toca protegidos ni manuales. Best-effort: cualquier fallo se
     * reporta pero no se propaga (no debe romper la creación de snapshots).
     *
     * @param {object} [opts] { keep?: {razón: N}, defaultKeep?: number }
     * @returns {Promise<{pruned: number}>}
     */
    async pruneOldSnapshots(opts = {}) {
        if (!auth.currentUser) return { pruned: 0 };
        try {
            const snapshotsRef = collection(db, 'users', auth.currentUser.uid, 'snapshots');
            // Listamos TODOS (no sólo los 10 de listSnapshots) para decidir bien.
            const qs = await getDocs(query(snapshotsRef, orderBy('metadata.timestamp', 'desc')));
            const all = qs.docs.map(d => {
                const meta = d.data()?.metadata || {};
                return {
                    id: d.id,
                    type: meta.type,
                    reason: meta.reason,
                    timestamp: meta.timestamp,
                    isProtected: !!meta.isProtected
                };
            });

            const ids = selectSnapshotsToPrune(all, opts);
            let pruned = 0;
            for (const id of ids) {
                try {
                    await this.deleteSnapshot(id);
                    pruned++;
                } catch (e) {
                    console.warn(`⚠️ Retención: no se pudo borrar snapshot ${id}:`, e);
                }
            }
            if (pruned > 0) console.log(`🧹 Retención de snapshots: ${pruned} automático(s) antiguo(s) eliminados`);
            return { pruned };
        } catch (error) {
            console.warn('⚠️ pruneOldSnapshots falló (no crítico):', error);
            return { pruned: 0 };
        }
    }
}

export default new FirebaseService();
