// Real SDK and rules, isolated loopback project only. Never uses production.
const fs=require('fs'),path=require('path');
const HOST=process.env.FIRESTORE_EMULATOR_HOST||'';
const PROJECT='demo-sa-partial-entity-397';
const OWNER='fixture-owner',OTHER='fixture-other';
const suite=HOST?describe:describe.skip;
let sdk,apps;
if(HOST){
    if(!/^(127\.0\.0\.1|localhost):\d+$/.test(HOST))throw Error('Loopback emulator required');
    sdk=require('firebase/firestore');apps=require('firebase/app');
    globalThis.__SA_FIRESTORE_SDK__=sdk;sdk.setLogLevel('silent');
}
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
let serial=0;
suite('F02.4d: real Firestore transaction fence and account rules',()=>{
    let clients;
    async function request(method,route,body){
        const res=await fetch('http://'+HOST+route,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
        if(!res.ok)throw Error('Emulator HTTP '+res.status+' '+await res.text());
    }
    function client(uid=OWNER){
        const app=apps.initializeApp({projectId:PROJECT,apiKey:'synthetic-key'},'entity-audit-'+ ++serial);
        const firestore=sdk.getFirestore(app);
        const [host,port]=HOST.split(':');
        sdk.connectFirestoreEmulator(firestore,host,Number(port),{mockUserToken:{sub:uid,user_id:uid}});
        let m;
        jest.isolateModules(()=>{
            m={fb:require('../../modules/data/firebase.js'),
                employees:require('../../modules/services/EmployeeRepository.js').EmployeeRepository,
                positions:require('../../modules/services/PositionRepository.js').PositionRepository,
                leaders:require('../../modules/services/LeaderRepository.js').LeaderRepository};
        });
        m.fb.__useDevice({firestore,uid});
        const c={app,firestore,...m};clients.push(c);return c;
    }
    const ref=(c,kind,uid=OWNER)=>sdk.doc(c.firestore,'users',uid,kind,'e1');
    const value=(name,updatedAt=1000)=>({id:'e1',name,updatedAt});
    beforeAll(async()=>request('PUT','/emulator/v1/projects/'+PROJECT+':securityRules',{rules:{files:[{name:'firestore.rules',content:fs.readFileSync(path.resolve(__dirname,'../../../firestore.rules'),'utf8')}]}}));
    beforeEach(async()=>{clients=[];await request('DELETE','/emulator/v1/projects/'+PROJECT+'/databases/(default)/documents');});
    afterEach(async()=>{for(const c of clients){await sdk.terminate(c.firestore);await apps.deleteApp(c.app);}});
    test.each(['employees','positions','leaders'])('%s: losing fence after transaction read prevents write',async kind=>{
        const a=client(),b=client();
        await sdk.setDoc(ref(b,kind),value('original'));
        const reached=deferred(),release=deferred();
        let current=true;
        a.fb.__hooks.afterTransactionGet=async()=>{reached.resolve();await release.promise;};
        const pending=a[kind].saveMany([value('edited',2000)],{mergeRemote:true,ensureCurrent:async()=>current,suppressSyncStatus:true});
        try{await Promise.race([reached.promise,pending]);current=false;}
        finally{release.resolve();}
        expect(await pending).toMatchObject({written:0,saved:[],failed:[{id:'e1',code:'aborted'}]});
        expect((await sdk.getDocFromServer(ref(b,kind))).data().name).toBe('original');
    });
    test.each(['positions','leaders'])('%s: stale edit cannot overwrite a newer remote document',async kind=>{
        const a=client(),b=client();
        await sdk.setDoc(ref(b,kind),value('newer',2000));
        const result=await a[kind].saveMany([value('older')],{mergeRemote:true});
        expect(result).toMatchObject({written:0,failed:[{id:'e1',code:'failed-precondition',reviewReason:'remote-newer'}]});
        expect((await sdk.getDocFromServer(ref(b,kind))).data().name).toBe('newer');
        expect(await a[kind].saveMany([value('valid',3000)],{mergeRemote:true})).toMatchObject({written:1,failed:[]});
        expect((await sdk.getDocFromServer(ref(b,kind))).data().name).toBe('valid');
    });
    test('account changes after read: original and new account remain unchanged',async()=>{
        const a=client(),b=client(),other=client(OTHER);
        await sdk.setDoc(ref(b,'employees'),value('original'));
        await sdk.setDoc(ref(other,'employees',OTHER),value('other'));
        const reached=deferred(),release=deferred();
        a.fb.__hooks.afterTransactionGet=async()=>{reached.resolve();await release.promise;};
        const pending=a.employees.saveMany([value('edited',2000)],{mergeRemote:true});
        try{await Promise.race([reached.promise,pending]);a.fb.__useDevice({firestore:other.firestore,uid:OTHER});}
        finally{release.resolve();}
        expect(await pending).toMatchObject({written:0,failed:[{id:'e1',code:'unauthenticated'}]});
        expect((await sdk.getDocFromServer(ref(b,'employees'))).data().name).toBe('original');
        expect((await sdk.getDocFromServer(ref(other,'employees',OTHER))).data().name).toBe('other');
    });
    test('transaction retry rechecks fence before committing an obsolete attempt',async()=>{
        const a=client(),b=client();
        await sdk.setDoc(ref(b,'positions'),value('original'));
        const reached=deferred(),release=deferred();
        let current=true,attempts=0;
        a.fb.__hooks.afterTransactionGet=async({attempt})=>{
            attempts=attempt;
            if(attempt===1){reached.resolve();await release.promise;}
            else current=false;
        };
        const pending=a.positions.saveMany([value('local',3000)],{mergeRemote:true,ensureCurrent:async()=>current,suppressSyncStatus:true});
        try{
            await Promise.race([reached.promise,pending]);
            await sdk.setDoc(ref(b,'positions'),value('peer',2000));
        }finally{release.resolve();}
        expect(await pending).toMatchObject({written:0,failed:[{id:'e1',code:'aborted'}]});
        expect(attempts).toBeGreaterThan(1);
        expect((await sdk.getDocFromServer(ref(b,'positions'))).data().name).toBe('peer');
    });
    test('cross-account write denied by real rules',async()=>{
        const a=client(),b=client(OTHER);
        await sdk.setDoc(ref(a,'employees'),value('protected'));
        await expect(sdk.setDoc(ref(b,'employees'),value('wrong'))).rejects.toMatchObject({code:'permission-denied'});
        expect((await sdk.getDocFromServer(ref(a,'employees'))).data().name).toBe('protected');
    });
});
