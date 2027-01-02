import {isProtectedPrimaryIntent} from './PrimaryGenerationIntentKind.js';
import {auth, db, doc, runTransaction, serverTimestamp} from '../data/firebase.js';
import {getDeviceId} from '../config/Config.js';
import {peekEntityScope} from '../features/projects/EntityProjectScope.js';
import indexedDBService from './IndexedDBService.js';
import {MainSyncStore} from './MainSyncStore.js';
import {ownerStamp} from './OutboxOwner.js';
import {isDetachedRestoreSyncBlocked} from './DetachedRestoreGuard.js';
import {isFullImportIsolationInProgress, isProjectRepairIsolationInProgress,
    isDataOperationInProgress, isLocalDataWipeInProgress} from './PersistenceService.js';
import {isSyncPaused} from './SyncPauseService.js';

const OUTBOX = 'mainSyncOutbox';

export function legacySession(confirm, busy) {
    const user = auth.currentUser;
    const uid = user?.uid;
    const {projectId} = peekEntityScope();
    const current = MainSyncStore.captureSession();
    function valid() {
        const scope = peekEntityScope();
        return !!uid && user === auth.currentUser && uid === ownerStamp().ownerUid && current()
            && scope.enabled && scope.projectId === projectId && typeof projectId === 'string'
            && !!projectId && !projectId.includes('/') && navigator.onLine !== false
            && !busy() && !isSyncPaused() && !isDetachedRestoreSyncBlocked()
            && !isFullImportIsolationInProgress() && !isProjectRepairIsolationInProgress()
            && !isDataOperationInProgress() && !isLocalDataWipeInProgress();
    }
    return {
        uid, projectId, valid,
        async list() {
            const project = await indexedDBService.get('projects',projectId);
            if (!valid() || project?.status !== 'active' || project.mergedIntoId || project.deletionRequestedAt != null || project.deletedAt != null || project.deleted) return [];
            return (await indexedDBService.getAll(OUTBOX)).filter(row=>!isProtectedPrimaryIntent(row));
        },
        local: key => indexedDBService.get('attendance',key),
        confirm: info => confirm({...info,account:user.email || uid}),
        transaction(fn, day, ids) {
            const ref = (collection,id) => doc(db,'users',uid,collection,id);
            const dayRef = ref('attendance',day);
            return runTransaction(db, async tx => {
                if (!valid()) return 'stale';
                const project = await tx.get(ref('projectsV1',projectId));
                if (!valid() || !project.exists()) return 'blocked';
                const people = new Map();
                for (const id of ids) {
                    if (!valid()) return 'stale';
                    const snap = await tx.get(ref('employees',id));
                    if (!snap.exists()) return 'blocked';
                    people.set(id,{id,...snap.data()});
                }
                if (!valid()) return 'stale';
                const snap = await tx.get(dayRef);
                return fn({
                    project:{id:projectId,...project.data()},
                    employee:id => people.get(id),
                    cloud:snap.exists() ? snap.data() : {records:{}},
                    write:records => tx.set(dayRef,{
                        records, date:day, updatedAt:serverTimestamp(), deviceId:getDeviceId()
                    },{merge:true})
                });
            });
        },
        async finish(check,key) {
            const saved = await indexedDBService.atomicMutate(OUTBOX,key,row =>
                !isProtectedPrimaryIntent(row)&&check(row) ? {write:true,value:{...row,status:'reconciled',reconciledAt:Date.now()}}
                    : {write:false,value:null});
            if (saved) window.dispatchEvent(new Event('sa:outbox-change'));
            return !!saved;
        }
    };
}
