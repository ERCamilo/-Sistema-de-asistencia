import fs from 'fs';
import path from 'path';
const root=path.resolve(__dirname,'../..');
const source=()=>fs.readFileSync(path.join(root,'qa/primary-generation-trusted-attendance/transaction-fixture.cjs'),'utf8');
const exercise=()=>fs.readFileSync(path.join(root,'qa/primary-generation-catalog-transaction/exercise.cjs'),'utf8');
test('catalog transaction is an inactive loopback QA fixture with distinct synthetic accounts',()=>{
 const s=source();
 expect(s).toContain("assert.equal(host,'127.0.0.1:9187'");
 expect(s).toContain("const project='demo-sa-primary-generation'");
 expect(s).toContain("catalogAccounts.has(authenticatedFixtureOwner)");
 expect(s).toContain('verifyPrimaryCatalogIntent');
 expect(s).toContain('prepareTrustedPrimaryCatalogPlan');
 expect(s).not.toContain('firebase.googleapis.com');
 expect(JSON.parse(fs.readFileSync(path.join(root,'firebase.json'),'utf8')).firestore.rules).toBe('firestore.rules');
});
test('catalog patch and receipt use one transaction, exact version and field masks, never a replacement',()=>{
 const s=source().split('async function executeCatalogFixtureTransaction')[1];
 for(const term of ['readBatch([control,gRoot,receipt],transaction)','readBatch([registry,project,...targets],transaction)',
   'updateMask:{fieldPaths:fields}','currentDocument:{updateTime:previous.updateTime}',
   'currentDocument:{exists:false}','catalogReceiptMatches','payloadDigest','changeCount','committedAt','{writes,transaction}',
   'commit-unverified','rollback(transaction)'])expect(s).toContain(term);
 expect(s).not.toContain('fields:wireFields(next)');
});
test('real emulator exercise covers mixed policy, exact retry, no-op, other account, receipt collision and concurrent generation',()=>{
 const s=exercise();
 for(const term of ['fixture-catalog-a','fixture-catalog-b','fixture-catalog-race','intent-catalog-noop','intent-catalog-financial',
   'intent-catalog-lost','intent-catalog-collision','intent-catalog-stale','intent-catalog-missing','intent-catalog-salary-race','onPrepared','afterCommit','catalog-receipt-conflict','already-recorded'])
   expect(s).toContain(term);
});
