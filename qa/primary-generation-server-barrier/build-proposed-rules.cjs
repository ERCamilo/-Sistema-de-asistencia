/**
 * OFFLINE proposed-rule generator for the isolated S.3E fixture.
 * Starting from the exact active source rules prevents accidentally
 * dropping packing, closure-claim or ownership constraints. No deployment.
 */
const fs=require('node:fs'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
// Pin the entire reviewed rules source, including helper semantics and
// grant conditions. Updating this requires independent review and emulator.
const reviewedSourceSha256='6290d3df363d0e972b6b76b4b84313fe7c3b28865eaa7792fc74eb9f25a93875';
const protectedCounts=Object.freeze({
 payrollClosures:3,payrollClosureClaims:2,data:1,employeePackingDeletePermits:2,
 employees:3,positions:1,leaders:1,attendance:1,projects:1,
 projectRegistryV1:1,projectsV1:1,projectAliasesV1:1
});
const protectedCollections=Object.freeze(Object.keys(protectedCounts));
const independent=['snapshots','cashPeriods','pettyCash','employeePackingGuards'];
const fail=reason=>{throw new Error('Proposed primary generation rules: '+reason);};
function buildProposedRules(source){
 if(typeof source!=='string'||source.includes('legacyPrimaryUnfenced')||source.includes('primaryControlV1/control'))
   fail('unexpected starting source');
 if(createHash('sha256').update(source).digest('hex')!==reviewedSourceSha256)
   fail('active rules source changed; independent review required before regenerating');
 // Require every account-specific match to be reviewed explicitly. New
 // paths or an additive account-wide match must not escape this fence.
 const all=[...source.matchAll(/^\s*match \/users\/[^\n]+/gm)];
 const direct=[...source.matchAll(/^    match \/users\/\{userId\}\/([A-Za-z0-9]+)\/\{[A-Za-z][A-Za-z0-9]*\} \{/gm)].map(m=>m[1]);
 const expected=[...protectedCollections,...independent];
 if(all.length!==expected.length||direct.length!==expected.length||
    new Set(direct).size!==expected.length||expected.some(name=>!direct.includes(name)))
   fail('new or unclassified account path; review required');
 const defaults=[...source.matchAll(/^    match \/\{document=\*\*\} \{\n      allow read, write: if false;\n    \}/gm)];
 if(defaults.length!==1||[...source.matchAll(/^\s*match /gm)].length!==expected.length+2)
   fail('unexpected overlapping path or default grant');
 let next=source;
 for(const collection of protectedCollections){
    const pattern=new RegExp('^    match /users/\\{userId\\}/'+collection+'/\\{[^}]+\\} \\{[\\s\\S]*?^    \\}','gm');
    const blocks=[...next.matchAll(pattern)];
    if(blocks.length!==1)fail('missing or repeated '+collection);
    const original=blocks[0][0];
    let changes=0;
    // Preserve the exact old read and write clauses; add only the new
    // predicate to the existing owner condition for every write grant.
    const guarded=original.replace(/allow read, write: if isAccountOwner\(userId\);/g,()=>{
      changes++;
      return 'allow read: if isAccountOwner(userId);\n      allow write: if isAccountOwner(userId) && legacyPrimaryUnfenced(userId);';
    }).replace(/(allow (?:create(?:, update)?|update|delete): if isAccountOwner\(userId\))/g,grant=>{
      changes++;return grant+' && legacyPrimaryUnfenced(userId)';
    });
    if(changes!==protectedCounts[collection])fail('write permission shape changed for '+collection);
    for(const rule of guarded.matchAll(/allow ([^:]+): if ([\s\S]*?);/g)){
      if(/\b(?:write|create|update|delete)\b/.test(rule[1])&&rule[2]!=='false'&&
          !rule[2].startsWith('isAccountOwner(userId) && legacyPrimaryUnfenced(userId)'))
        fail('unguarded write in '+collection);
    }
    next=next.replace(original,guarded);
 }
 const boundary=defaults[0][0];
 const addition=`    // Proposed: a control document freezes legacy primary writes at
    // commit time, including delayed older clients and financial links.
    // Control creation and all generation-aware writes are deliberately
    // not granted to browser clients by this isolated candidate.
    function legacyPrimaryUnfenced(userId) {
      let control = /databases/$(database)/documents/users/$(userId)/primaryControlV1/control;
      return !exists(control) && !existsAfter(control);
    }
    match /users/{userId}/primaryControlV1/control {
      allow get: if isAccountOwner(userId);
      allow list, create, update, delete: if false;
    }

`;
 return '// PROPOSED EMULATOR ONLY — NOT ACTIVE FIREBASE DEPLOYMENT RULES\n'+next.replace(boundary,addition+boundary);
}
module.exports={buildProposedRules,protectedCollections};
if(require.main===module){
 const output=process.argv[2];
 if(!output||path.basename(output)!=='firestore.proposed.rules')fail('output must be named firestore.proposed.rules in an isolated directory');
 const source=path.resolve(__dirname,'../../firestore.rules');
 const destination=path.resolve(output);
 const tmp=destination+'.tmp-'+randomUUID();
 const proposal=buildProposedRules(fs.readFileSync(source,'utf8'));
 let created=false,fd;
 // Refuse path confusion and replace by rename, never follow an existing
 // proposed-output symlink or hardlink into the active rules source.
 try{
   fd=fs.openSync(tmp,'wx');created=true;
   fs.writeFileSync(fd,proposal);fs.closeSync(fd);fd=undefined;
   fs.renameSync(tmp,destination);created=false;
 }finally{
   if(fd!==undefined)fs.closeSync(fd);
   if(created)fs.unlinkSync(tmp);
 }
 console.log('Proposed emulator rules generated; active firestore.rules unchanged.');
}
