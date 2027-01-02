import {createPrimaryDeviceAdmission} from 'actual/services/PrimaryDeviceAdmission.js';
import {claimLocalOwnership,clearLocalOwnership} from 'actual/services/LocalDataOwner.js';
import {MainSyncStore} from 'actual/services/MainSyncStore.js';
import FirebaseService from 'actual/services/FirebaseService.js';
import {auth} from '../modules/data/firebase.js';
import {observeFreshPrimaryGenerationControl} from 'actual/services/PrimaryFreshGenerationControl.js';
const owner='A',projectId='demo-sa-primary-generation';
const root='projects/'+projectId+'/databases/(default)/documents/users/'+owner;
const name=root+'/primaryControlV1/control',readTime='2027-01-01T12:00:00.123456Z';
let admission,token,user;
beforeEach(()=>{
 localStorage.clear();user={uid:owner,getIdToken:jest.fn(async()=> 'fixture-token')};auth.currentUser=user;claimLocalOwnership(owner);
 MainSyncStore.bindAuthOwner(()=>auth.currentUser?.uid);expect(MainSyncStore.resumeForOwner(owner)).toBe(true);
 admission=createPrimaryDeviceAdmission({readUser:()=>auth.currentUser,authService:FirebaseService});token=admission.capture();expect(token).toBeTruthy();
});
afterEach(()=>{MainSyncStore.bumpGeneration();auth.currentUser=null;clearLocalOwnership();localStorage.clear();});
const response=(body,extra={})=>({status:200,ok:true,redirected:false,json:async()=>body,...extra});
const run=(fetcher,opts={})=>observeFreshPrimaryGenerationControl({projectId,admission,token,getUser:()=>auth.currentUser,fetcher,...opts});
const fields={active:{stringValue:'g-fictional'},activeKind:{stringValue:'replace'},target:{stringValue:''},
 operation:{stringValue:'op-fictional'},revision:{integerValue:'2'},kind:{stringValue:'replace'},phase:{stringValue:'idle'},
 hash:{stringValue:'a'.repeat(64)},count:{integerValue:'1'},result:{stringValue:'committed'}};
test('fresh observation uses one exact account control batchGet without pinned readTime or cache',async()=>{
 const fetcher=jest.fn(async()=>response([{missing:name,readTime}]));
 expect(await run(fetcher)).toEqual({ok:true,observation:{document:name,readTime,exists:false}});
 expect(fetcher).toHaveBeenCalledTimes(1);const [url,init]=fetcher.mock.calls[0];
 expect(url).toBe('https://firestore.googleapis.com/v1/projects/'+projectId+'/databases/(default)/documents:batchGet');
 expect(init).toMatchObject({method:'POST',cache:'no-store',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
 headers:{Authorization:'Bearer fixture-token','Content-Type':'application/json'}});
 expect(JSON.parse(init.body)).toEqual({documents:[name]});
 expect(user.getIdToken).toHaveBeenCalledTimes(1);
});
test('a new generation is returned as evidence, never permission to write',async()=>{
 const result=await run(async()=>response([{found:{name,fields,createTime:readTime,updateTime:readTime},readTime}]));
 expect(result).toEqual({ok:true,observation:{document:name,readTime,exists:true,data:{active:'g-fictional',activeKind:'replace',
 target:'',operation:'op-fictional',revision:2,kind:'replace',phase:'idle',hash:'a'.repeat(64),count:1,result:'committed'}}});
 expect(result.permission).toBeUndefined();
});
test.each([
 {body:[{missing:name+'/wrong',readTime}]},
 {body:[{missing:name,readTime:'2027-02-30T00:00:00Z'}]},
 {body:[{missing:name,readTime},{missing:name,readTime}]},
 {body:[{found:{name,fields:{...fields,revision:{integerValue:'-2'}},createTime:readTime,updateTime:readTime},readTime}]}
])('malformed or wrong-scope observation is unavailable',async({body})=>{
 expect(await run(async()=>response(body))).toMatchObject({ok:false});
});
test('permission denied, redirect, and 404 cannot masquerade as verified absence',async()=>{
 for(const extra of [{status:403,ok:false},{status:404,ok:false},{redirected:true}]){
   expect(await run(async()=>response([{missing:name,readTime}],extra))).toMatchObject({ok:false});
 }
});
test('wrong user object or admission is refused before any request',async()=>{
 const fetcher=jest.fn();expect(await run(fetcher,{token:{identity:token.identity}})).toMatchObject({ok:false});
 auth.currentUser={...user};expect(await run(fetcher)).toMatchObject({ok:false});expect(fetcher).not.toHaveBeenCalled();
});
test('session change during token or response reads is refused',async()=>{
 const fetcher=jest.fn(async()=>{auth.currentUser={...user};return response([{missing:name,readTime}]);});
 expect(await run(fetcher)).toMatchObject({ok:false,reason:'primary-fresh-context-changed'});
});
test('timeout does not leave a usable late observation or expose response details',async()=>{
 let signal;
 const result=await run(async(_url,init)=>{signal=init.signal;return new Promise(()=>{});},{timeoutMs:8});
 expect(result).toMatchObject({ok:false,reason:'primary-fresh-timeout'});expect(signal.aborted).toBe(true);
 expect(await run(async()=>{throw Error('fictional sensitive transport payload');})).toEqual({ok:false,reason:'primary-fresh-unavailable'});
});

test('a separately provided same-UID user cannot substitute its own token for captured user',async()=>{
 const other={uid:owner,getIdToken:jest.fn(async()=> 'different-fixture-token')},fetcher=jest.fn();
 expect(await run(fetcher,{getUser:()=>other})).toMatchObject({ok:false,reason:'primary-fresh-context-changed'});
 expect(other.getIdToken).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
});
