import fs from 'fs';
import path from 'path';
const {buildProposedRules,protectedCollections}=require('../../qa/primary-generation-server-barrier/build-proposed-rules.cjs');
const source=fs.readFileSync(path.resolve(__dirname,'../../firestore.rules'),'utf8');
const config=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../firebase.json'),'utf8'));
const block=(rules,name)=>rules.match(new RegExp('^    match /users/\\{userId\\}/'+name+'/\\{[^}]+\\} \\{[\\s\\S]*?^    \\}','m'))?.[0];
test('proposal is deterministic and never replaces the active Firebase rules file',()=>{
 const a=buildProposedRules(source),b=buildProposedRules(source);
 expect(a).toBe(b);expect(a).not.toBe(source);
 expect(config.firestore.rules).toBe('firestore.rules');
 expect(source).not.toContain('legacyPrimaryUnfenced');
 expect(a).toContain('!exists(control) && !existsAfter(control)');
 expect(a).toMatch(/match \/users\/\{userId\}\/primaryControlV1\/control \{[\s\S]*?allow get: if isAccountOwner\(userId\);[\s\S]*?allow list, create, update, delete: if false;/);
});
test('every existing primary or linked payroll write permission retains original checks and the generation barrier',()=>{
 const candidate=buildProposedRules(source);
 for(const collection of protectedCollections){
   const original=block(source,collection),changed=block(candidate,collection);
   expect(original).toBeTruthy();expect(changed).toBeTruthy();
   for(const rule of changed.matchAll(/allow ([^:]+): if ([\s\S]*?);/g)){
      if(/\b(?:write|create|update|delete)\b/.test(rule[1])&&rule[2]!=='false')
        expect(rule[2]).toContain('isAccountOwner(userId) && legacyPrimaryUnfenced(userId)');
   }
   for(const helper of (original.match(/\b(?:isAllowedClosureUpdate|isShapedClosure|isLegacyVariant|isValidClosureClaim|employeePackingUpdateAllowed|employeePackingDeleteAllowed|validEmployeePackingDeletePermit)\(/g)||[])){
      expect(changed).toContain(helper);
   }
 }
});
test('independent cash and snapshot rules remain unchanged and default denial remains',()=>{
 const candidate=buildProposedRules(source);
 for(const c of ['cashPeriods','pettyCash','snapshots','employeePackingGuards'])
   expect(block(candidate,c)).toBe(block(source,c));
 expect(candidate).toContain('match /{document=**} {\n      allow read, write: if false;');
});
test('unclassified future user collection or unexpected write grant stops the builder',()=>{
 const unexpected=source.replace('    match /{document=**} {','    match /users/{userId}/unexpected/{documentId} {\n      allow read, write: if isAccountOwner(userId);\n    }\n    match /{document=**} {');
 expect(()=>buildProposedRules(unexpected)).toThrow();
 const changed=source.replace('allow create: if isAccountOwner(userId) &&\n        isShapedClosure','allow create: if true &&\n        isShapedClosure');
 expect(()=>buildProposedRules(changed)).toThrow();
});

test('an unreviewed change to helper semantics or a grant condition is refused even with the same recognized paths and counts',()=>{
 const helperChanged=source.replace("nonEmptyString(data.fingerprint)","nonEmptyString(data.fingerprint) && data.fingerprint.size() > 2");
 const grantChanged=source.replace("allow delete: if isAccountOwner(userId);","allow delete: if isAccountOwner(userId) && request.auth.uid.size() > 0;");
 expect(helperChanged).not.toBe(source);expect(grantChanged).not.toBe(source);
 expect(()=>buildProposedRules(helperChanged)).toThrow(/review/);
 expect(()=>buildProposedRules(grantChanged)).toThrow(/review/);
});
