/**
 * Mock for FirebaseService.js
 */
const FirebaseService = {
    saveFullState: jest.fn().mockResolvedValue(undefined),
    loadFullState: jest.fn().mockResolvedValue(null),
    saveDailyAttendance: jest.fn().mockResolvedValue(undefined),
    saveRestoreDaily:jest.fn().mockResolvedValue(undefined),
    saveRestoreSettings:jest.fn().mockResolvedValue(undefined),
    captureEntitySyncContext: jest.fn(()=>({expectedUid:globalThis.currentUser?.uid??null,expectedGeneration:0})),
    isEntitySyncContextCurrent: jest.fn(context=>context?.expectedUid===globalThis.currentUser?.uid),
    saveEntities: jest.fn().mockResolvedValue(undefined),
    saveSettings: jest.fn().mockResolvedValue(undefined),
    getAttendanceRange: jest.fn().mockResolvedValue({}),
    getSettings: jest.fn().mockResolvedValue(null),
    subscribeToSettings: jest.fn().mockReturnValue(() => {}),
    createSnapshot: jest.fn().mockResolvedValue(undefined),
    signIn: jest.fn().mockResolvedValue(null),
    signOut: jest.fn().mockResolvedValue(undefined),
    onAuthStateChanged: jest.fn(),
    listenToAttendance: jest.fn().mockReturnValue(() => {}),
    listenToEmployees: jest.fn().mockReturnValue(() => {}),
    saveAttendanceBatch: jest.fn().mockResolvedValue(undefined),
    deleteCloudData: jest.fn().mockResolvedValue({ deleted: 0 }),
    replaceCloudFull: jest.fn().mockResolvedValue(undefined),
    user: null
};

export default FirebaseService;
