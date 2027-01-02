import fs from 'fs';
import path from 'path';
const root=path.resolve(__dirname,'../..');
const snapshot=()=>fs.readFileSync(path.join(root,'qa/primary-generation-trusted-attendance/transaction-fixture.cjs'),'utf8');
test('trusted transaction exercise is explicitly loopback QA, not production configuration or browser runtime',()=>{
 const source=snapshot();
 expect(source).toContain("assert.equal(host,'127.0.0.1:9187'");
 expect(source).toContain("const project='demo-sa-primary-generation'");
 expect(source).toContain('verifyPrimaryAttendanceIntent');
 expect(source).toContain('prepareTrustedPrimaryAttendancePlan');
 expect(JSON.parse(fs.readFileSync(path.join(root,'firebase.json'),'utf8')).firestore.rules).toBe('firestore.rules');
});
test('fixture uses a single transaction token for server reads, atomic day/receipt commit and rollback, never fallback writer',()=>{
 const source=snapshot();
 for(const term of [':beginTransaction',':batchGet',':commit',':rollback','{documents,transaction}',
     'currentDocument:{exists:false}','payloadDigest','updatedAt','committedAt','commit-unverified','validateDayHeader','attendance-header-review']){
    expect(source).toContain(term);
 }
 expect(source).not.toContain('firebase.googleapis.com');
});
