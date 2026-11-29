import { auth, db, collection, doc, getDocFromServer, getDocs, query, where } from '../../data/firebase.js';
import { state } from '../../core/AppState.js';
import { indexedDBService } from '../../services/IndexedDBService.js';
import { mergeAttendanceRecords } from '../attendance/AttendanceMerge.js';
import { entityInScope } from '../projects/EntityProjectScope.js';
import { summarizeCashDay, summarizeWorkDay } from './DailyLogModel.js';

export async function readDailyAttendance(context) {
    const { uid, day, scope, isCurrent } = context;
    const local = Object.fromEntries((state.attendanceByDate?.[day] || []).flatMap(entry => {
        const key = typeof entry === 'string' ? entry : entry?.key;
        return key && state.attendance[key] ? [[key, state.attendance[key]]] : [];
    }));
    try {
        for (const row of await indexedDBService.getAttendanceByDateRange(day, day)) {
            if (row.key && !local[row.key]) local[row.key] = row;
        }
    } catch (_) { /* The live state and cloud are still useful. */ }
    if (!isCurrent()) return null;
    // The date index may still be rebuilding when a mark was just changed.
    for (const [key, row] of Object.entries(state.attendance || {})) {
        if (row.date === day) local[key] = row;
    }
    let source = 'partial';
    let records = local;
    if (auth.currentUser?.uid === uid && navigator.onLine !== false) {
        try {
            const snapshot = await getDocFromServer(doc(db,'users',uid,'attendance',day));
            if (!isCurrent()) return null;
            const remote = snapshot.data()?.records || {};
            records = mergeAttendanceRecords(local, remote);
            const hasLocalChanges = Object.entries(local).some(([key,row]) =>
                entityInScope(row, scope) && (row.present || row.deletedAt != null) &&
                (!remote[key] || (row.updatedAt || 0) > (remote[key].updatedAt || 0)));
            source = hasLocalChanges ? 'partial' : 'confirmed';
        } catch (_) { /* Keep and label the device's records. */ }
    }
    return { source, ...summarizeWorkDay(Object.values(records), state.positions || [], day, scope) };
}

export async function readDailyCash({ uid, projectId, day, isCurrent }) {
    // Cash collections are owner-only in Firebase. No query for guest mode.
    if (auth.currentUser?.uid !== uid) return {source:'forbidden'};
    if (navigator.onLine === false) return {source:'unavailable'};
    const read = name => collection(db, 'users', uid, name);
    const [cash, periods, movements] = await Promise.all([
        getDocs(read('projects')),
        getDocs(read('cashPeriods')),
        getDocs(query(read('pettyCash'), where('date','==',day)))
    ]);
    if (!isCurrent() || [cash, periods, movements].some(snap => snap.metadata.fromCache)) return {source:'unavailable'};
    const rows = snap => snap.docs.map(item => ({...item.data(), id:item.id}));
    return { source:'confirmed', ...summarizeCashDay({ cajas:rows(cash), periods:rows(periods), movements:rows(movements), projectId, day }) };
}
