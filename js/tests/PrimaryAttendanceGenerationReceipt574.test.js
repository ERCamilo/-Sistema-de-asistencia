import fs from 'fs';
import path from 'path';
const {buildProposedRules:base}=require('../../qa/primary-generation-server-barrier/build-proposed-rules.cjs');
const {buildAttendanceReceiptProposal}=require('../../qa/primary-generation-attendance-receipt/build-proposed-rules.cjs');
const source=fs.readFileSync(path.resolve(__dirname,'../../firestore.rules'),'utf8');
test('proposal extends the reviewed legacy freeze without changing existing protected paths',()=>{
 const prior=base(source),proposal=buildAttendanceReceiptProposal(source);
 const boundary='    match /{document=**} {';
 expect(proposal.slice(0,proposal.indexOf('    // S.3E.2'))).toBe(prior.slice(0,prior.indexOf(boundary)));
 expect(proposal).toContain('match /users/{userId}/primaryGenerationsV1/{generation}/attendance/{dayKey}');
 expect(proposal).toContain('match /users/{userId}/primaryIntentReceiptsV1/{intentId}');
 expect(proposal).toContain('allow update, delete: if false;');
 expect(proposal).not.toContain('/primaryGenerationsV1/{generation}/employees');
 expect(JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../firebase.json'),'utf8')).firestore.rules).toBe('firestore.rules');
});
test('versioned day writes require stable generation and a new paired global receipt; receipt must match the resulting day',()=>{
 const proposal=buildAttendanceReceiptProposal(source);
 for(const check of ['before == after','before.active == generation',"before.phase == 'idle'",
   '!exists(receiptPath)','existsAfter(receiptPath)','dayAfter.updatedAt == request.time',
   'marker.payloadDigest == receipt.payloadDigest','receipt.committedAt == request.time',
   'receipt.intentId == intentId','marker.intentId == receipt.intentId','reservation.revision == before.revision']){
   expect(proposal).toContain(check);
 }
});
test('unreviewed source does not generate either freeze or attendance rules',()=>{
 expect(()=>buildAttendanceReceiptProposal(source+'\n// unreviewed')).toThrow();
});

test('fragment insertion preserves regex end anchors literally and does not duplicate the default block',()=>{
 const proposal=buildAttendanceReceiptProposal(source);
 const fragment=fs.readFileSync(path.resolve(__dirname,'../../qa/primary-generation-attendance-receipt/attendance.fragment.rules'),'utf8');
 expect(proposal).toContain(fragment);
 expect(proposal.split('    match /{document=**} {')).toHaveLength(2);
});

test('unreviewed fragment semantics are not silently included in the proposal',()=>{
 const fragment=fs.readFileSync(path.resolve(__dirname,'../../qa/primary-generation-attendance-receipt/attendance.fragment.rules'),'utf8');
 expect(()=>buildAttendanceReceiptProposal(source,{fragment:fragment+'\n// unreviewed'})).toThrow(/review/);
});
