import { auth } from '../modules/data/firebase.js';
import {adoptCloudOperationEpoch,readCloudOperationRecovery,beginCloudOperationRecovery,advanceCloudOperationRecovery,finishCloudOperationRecovery} from '../modules/services/CloudOperationRecovery.js';
import {isSyncPaused,isDownloadPaused,resumeCloudUpload,resumeCloudDownload} from '../modules/services/SyncPauseService.js';
beforeEach(()=>{localStorage.clear();adoptCloudOperationEpoch('fixture-A',null);adoptCloudOperationEpoch('fixture-B',null);auth.currentUser={uid:'fixture-A'};});
afterEach(()=>{localStorage.clear();auth.currentUser=null;jest.restoreAllMocks();});
test('account-scoped recovery preserves phase and protected snapshot through module reload',()=>{
 const first=beginCloudOperationRecovery('fixture-A',{kind:'replace',snapshotId:'snapshot-fixture'});
 const next=advanceCloudOperationRecovery('fixture-A',first,'upload-history');
 let fresh;
 jest.isolateModules(()=>{fresh=require('../modules/services/CloudOperationRecovery.js');});
 expect(fresh.readCloudOperationRecovery('fixture-A')).toMatchObject({...next,status:'pending'});
 expect(fresh.readCloudOperationRecovery('fixture-B')).toBeNull();
 expect(fresh.finishCloudOperationRecovery('fixture-A',first)).toBe(false);
 expect(fresh.readCloudOperationRecovery('fixture-A')).toMatchObject({stage:'upload-history'});
 expect(fresh.finishCloudOperationRecovery('fixture-B',next)).toBe(false);
 expect(fresh.finishCloudOperationRecovery('fixture-A',next)).toBe(true);
 expect(fresh.readCloudOperationRecovery('fixture-A')).toBeNull();
});
test('durable recovery state blocks ordinary cloud upload and download for just that account',async()=>{
 const record=beginCloudOperationRecovery('fixture-A',{kind:'replace',snapshotId:'snapshot-fixture'});
 expect(isSyncPaused()).toBe(true);expect(isDownloadPaused()).toBe(true);
 expect(await resumeCloudUpload()).toBe(false);expect(await resumeCloudDownload()).toBe(false);
 expect(readCloudOperationRecovery('fixture-A')).toMatchObject({id:record.id});
 auth.currentUser={uid:'fixture-B'};
 expect(isSyncPaused()).toBe(false);expect(isDownloadPaused()).toBe(false);
 auth.currentUser={uid:'fixture-A'};
 expect(isSyncPaused()).toBe(true);expect(isDownloadPaused()).toBe(true);
});
test('ordinary explicit pause is preserved after recovery is closed',()=>{
 localStorage.setItem('asistencia_cloud_upload_paused','true');
 const record=beginCloudOperationRecovery('fixture-A',{kind:'erase'});
 expect(finishCloudOperationRecovery('fixture-A',record)).toBe(true);
 expect(isSyncPaused()).toBe(true);
});
