import { verifyLocalWipeClient,localWipeFailureMessage } from '../modules/services/LocalWipeClientAdmission.js';
class Port { postMessage(data){queueMicrotask(()=>this.peer.onmessage?.({data}));} close(){} }
class Channel {constructor(){this.port1=new Port();this.port2=new Port();this.port1.peer=this.port2;this.port2.peer=this.port1;}}
function fixture(reply){const controller={postMessage:jest.fn((value,ports)=>{ports[0].postMessage(reply);})};return {serviceWorker:{controller},Channel,expectedVersion:'1.7.261'};}
test('current controlled single-page app receives proof',async()=>{const f=fixture({ok:true,protocol:1,version:'1.7.261',clientCount:1});expect(await verifyLocalWipeClient(f)).toMatchObject({ok:true,controller:f.serviceWorker.controller});});
test.each([{ok:false,reason:'other-clients'},{ok:false,reason:'worker-version'},{ok:true,protocol:0,version:'1.7.261',clientCount:1},{ok:true,protocol:1,version:'1.7.260',clientCount:1},{ok:true,protocol:1,version:'1.7.261',clientCount:2}])('refuses missing or incompatible proof %j',async reply=>{expect((await verifyLocalWipeClient(fixture(reply))).ok).toBe(false);});
test('no controlling worker fails closed and advice differs from busy/other pages',async()=>{
 expect(await verifyLocalWipeClient({serviceWorker:{},Channel})).toEqual({ok:false,reason:'worker-unavailable'});
 const msg=(step,error)=>localWipeFailureMessage({errors:[{step,error}]});
 expect(msg('wipe-lock','unavailable')).toMatch(/navegador actualizado/);expect(msg('wipe-client','other-clients')).toMatch(/demás pestañas/);
 expect(msg('wipe-client','worker-version')).toMatch(/actualiza|Actualiza/);expect(msg('wipe-context','stale')).toMatch(/vuelve a confirmar/);
});
