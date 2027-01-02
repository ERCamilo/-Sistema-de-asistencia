/** QA-only extension of the exact independently reviewed server freeze. */
const fs=require('node:fs'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const {buildProposedRules}=require('../primary-generation-server-barrier/build-proposed-rules.cjs');
const reviewedFreezeSha='481db7ea7e7cce885a1d397c91eed9602bd2e4410bae7813478e5754579380c9';
const reviewedFragmentSha='823e6228c4cb53beeb03fbb8ccd1a7614b28c8e0f125d66cf0efc44d53776c4f';
function buildAttendanceReceiptProposal(source,{fragment=fs.readFileSync(path.join(__dirname,'attendance.fragment.rules'),'utf8')}={}){
 const prior=buildProposedRules(source);
 if(createHash('sha256').update(prior).digest('hex')!==reviewedFreezeSha)
   throw Error('Proposed freeze changed; independent review required');
 const boundary='    match /{document=**} {';
 if(prior.split(boundary).length!==2)throw Error('Missing exact default denial');
 if(typeof fragment!=='string'||createHash('sha256').update(fragment).digest('hex')!==reviewedFragmentSha)
   throw Error('Attendance rule fragment changed; independent review required');
 // Function replacement preserves literal dollar signs in Rules regexes.
 return prior.replace(boundary,()=>fragment+'\n'+boundary);
}
module.exports={buildAttendanceReceiptProposal};
if(require.main===module){
 const output=process.argv[2];
 if(!output||path.basename(output)!=='firestore.proposed.rules')throw Error('Isolated firestore.proposed.rules output required');
 const proposal=buildAttendanceReceiptProposal(fs.readFileSync(path.resolve(__dirname,'../../firestore.rules'),'utf8'));
 const destination=path.resolve(output),tmp=destination+'.tmp-'+randomUUID();
 let created=false,fd;
 try{
   fd=fs.openSync(tmp,'wx');created=true;
   fs.writeFileSync(fd,proposal);fs.closeSync(fd);fd=undefined;
   fs.renameSync(tmp,destination);created=false;
 }finally{
   if(fd!==undefined)fs.closeSync(fd);
   if(created)fs.unlinkSync(tmp);
 }
 console.log('Attendance/receipt QA proposal generated, active rules untouched.');
}
