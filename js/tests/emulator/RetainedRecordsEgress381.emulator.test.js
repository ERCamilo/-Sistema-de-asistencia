/** SDK/emulator check, synthetic account only; no production connection. */
const fs = require('fs'), path = require('path');
const HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
if (HOST && !/^(localhost|127\.0\.0\.1):\d+$/.test(HOST)) throw Error('Loopback emulator only');
const suite = HOST ? describe : describe.skip;
const PROJECT = 'demo-sa-observed-entities', UID = 'observed-entity-owner';
let sdk, apps;
if (HOST) {
    sdk = require('firebase/firestore');
    apps = require('firebase/app');
    globalThis.__SA_FIRESTORE_SDK__ = sdk;
    sdk.setLogLevel('silent');
}
if (!globalThis.localStorage) {
    const memory = new Map();
    globalThis.localStorage = {
        getItem: key => memory.get(key) ?? null, setItem: (key,val) => memory.set(key,String(val)),
        removeItem: key => memory.delete(key), clear: () => memory.clear()
    };
}
if (!globalThis.window) globalThis.window = globalThis;
let serial = 0;
suite('Previously observed granular IDs, real Firestore transactions', () => {
    let devices;
    async function http(method, route, body) {
        const response = await fetch('http://'+HOST+route,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
        if (!response.ok) throw Error('Emulator HTTP '+response.status+': '+await response.text());
    }
    function client() {
        const app = apps.initializeApp({projectId:PROJECT,apiKey:'synthetic-observed'}, 'observed-'+(++serial));
        const firestore = sdk.getFirestore(app);
        const [host,port] = HOST.split(':');
        sdk.connectFirestoreEmulator(firestore,host,Number(port),{mockUserToken:{sub:UID,user_id:UID}});
        const result = {app,firestore}; devices.push(result);
        return result;
    }
    function repo(client,kind) {
        let fb, repository;
        jest.isolateModules(() => {
            fb = require('../../modules/data/firebase.js');
            if (kind==='employees') repository=require('../../modules/services/EmployeeRepository.js').EmployeeRepository;
            else if (kind==='positions') repository=require('../../modules/services/PositionRepository.js').PositionRepository;
            else repository=require('../../modules/services/LeaderRepository.js').LeaderRepository;
        });
        fb.__useDevice({firestore:client.firestore,uid:UID});
        return repository;
    }
    const ref = (client,kind,id) => sdk.doc(client.firestore,'users',UID,kind,id);
    beforeAll(async () => {
        await http('PUT','/emulator/v1/projects/'+PROJECT+':securityRules',{
            rules:{files:[{name:'firestore.rules',content:fs.readFileSync(path.resolve(__dirname,'../../../firestore.rules'),'utf8')}]}
        });
    });
    beforeEach(async () => {
        devices=[];localStorage.clear();
        await http('DELETE','/emulator/v1/projects/'+PROJECT+'/databases/(default)/documents');
    });
    afterEach(async () => {
        for (const d of devices) { await sdk.terminate(d.firestore);await apps.deleteApp(d.app); }
        localStorage.clear();
    });
    test.each(['employees','positions','leaders'])('%s: downloaded record deleted by second SDK client is not recreated; independent new ID is saved',async kind => {
        const a=client(), b=client();
        const original={id:'retained',name:'Original',updatedAt:100};
        await sdk.setDoc(ref(b,kind,original.id),original);
        const originalRepo=repo(a,kind);
        expect((await originalRepo.loadAll()).map(x=>x.id)).toContain(original.id);
        await sdk.deleteDoc(ref(b,kind,original.id));
        // A new module instance reads the same local provenance storage.
        const reopened=repo(a,kind);
        const result=await reopened.saveMany([original,{id:'new',name:'New',updatedAt:200}],{mergeRemote:true});
        expect(result.written).toBe(1);
        expect(result.failed).toEqual([{id:'retained',code:'failed-precondition',reviewReason:'observed-missing'}]);
        expect(result.saved.map(x=>x.id)).toEqual(['new']);
        expect((await sdk.getDocFromServer(ref(b,kind,'retained'))).exists()).toBe(false);
        expect((await sdk.getDocFromServer(ref(b,kind,'new'))).data().name).toBe('New');
    });
});
