import cash from '../modules/features/pettycash/PettyCashStore.js';
import { PettyCashRepository } from '../modules/services/PettyCashRepository.js';
import { saveOutcomeNotifier } from '../modules/services/SaveOutcomeNotifier.js';
import { MainSyncStore as queue } from '../modules/services/MainSyncStore.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import db from '../modules/services/IndexedDBService.js';
import { auth } from '../modules/data/firebase.js';
beforeEach(()=>{
  jest.clearAllMocks();localStorage.clear();
  auth.currentUser=globalThis.currentUser={uid:'A'};
  claimLocalOwnership('A');queue.bindAuthOwner(()=>auth.currentUser?.uid);queue.resumeForOwner('A');
});
afterEach(()=>{cash.cancelScheduledFlush();queue.pauseForAuthChange();jest.restoreAllMocks();});
test('P0-11: cash ack must not report complete when the durable task cannot be retired',async()=>{
  const row={key:1,id:'m1',ownerUid:'A',operationId:'op1',receiptId:'receipt1',op:'save',col:'movements',data:{id:'m1',amount:250},status:'pending'};
  db.getAll.mockImplementation(async name=>name==='pettyCashOutbox'?[row]:[]);
  db.delete.mockRejectedValue(new Error('transaction aborted'));
  const send=jest.spyOn(PettyCashRepository.movements,'saveOne').mockResolvedValue(undefined);
  const feedback=jest.spyOn(saveOutcomeNotifier,'recordCloudResult');
  await cash.flush();
  expect(send).toHaveBeenCalled();
  expect(feedback).not.toHaveBeenCalledWith(true,expect.objectContaining({operationId:'op1'}));
});

test('un reintento solo de caja puede terminar con éxito',()=>{
  const {retryFeedback}=require('../modules/services/SaveOutcomeNotifier.js');
  const report={verified:true,confirmed:0,pending:0,unassigned:0,failed:0,channels:{cash:1,replicas:1}};
  expect(retryFeedback(report)).toMatchObject({complete:true,message:expect.stringContaining('Caja: 1')});
  expect(retryFeedback({...report,pending:1}).complete).toBe(false);
});
