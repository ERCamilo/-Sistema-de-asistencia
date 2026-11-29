/** SDK/emulator check, synthetic account only; no production connection. */
const fs = require('fs'), path = require('path');
const HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
if (!/^(localhost|127\.0\.0\.1):\d+$/.test(HOST)) throw Error('A dedicated loopback emulator is required');
const suite = HOST ? describe : describe.skip;
const PROJECT = 'demo-sa-deletion-acceptance', UID = 'deletion-acceptance-owner';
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
suite('C8: old client cannot defeat deletion protection', () => {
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
    const ref = (client,kind,id) => sdk.doc(client.firestore,'users',UID,kind,id);
    beforeAll(async () => {
        await http('PUT','/emulator/v1/projects/'+PROJECT+':securityRules',{
            rules:{files:[{name:'firestore.rules',content:fs.readFileSync(path.resolve(__dirname,'../../firestore.rules'),'utf8')}]}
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
    test.each(['employees','positions','leaders'])('C8 %s: old client direct write cannot erase deletion marker', async kind => {
        const a=client(), b=client();
        const marker={id:'retained',name:'Original',updatedAt:200,deletedAt:200,active:false};
        await sdk.setDoc(ref(a,kind,'retained'),marker);
        // No current repository guard: models a legacy SDK client.
        try {
            await sdk.setDoc(ref(b,kind,'retained'),{id:'retained',name:'Old copy',updatedAt:900,active:true});
        } catch (err) { expect(err.code).toBe('permission-denied'); }
        const remote=await sdk.getDocFromServer(ref(a,kind,'retained'));
        expect(remote.exists()).toBe(true);
        expect(remote.data().deletedAt).toBe(200);
    });
    test.each(['employees','positions','leaders'])('C8 %s: old client cannot physically remove deletion evidence', async kind => {
        const a=client(), b=client();
        await sdk.setDoc(ref(a,kind,'retained'),{id:'retained',updatedAt:200,deletedAt:200,active:false});
        try { await sdk.deleteDoc(ref(b,kind,'retained')); }
        catch(err) { expect(err.code).toBe('permission-denied'); }
        const remote=await sdk.getDocFromServer(ref(a,kind,'retained'));
        expect(remote.exists()).toBe(true);
        expect(remote.data().deletedAt).toBe(200);
    });
});
