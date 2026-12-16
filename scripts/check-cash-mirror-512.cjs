const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const {transformSync} = require('esbuild');

// La función real se ejecuta con transporte local y un sustituto de PostgREST.
const src = readFileSync('supabase/functions/petty-cash-movement/index.ts','utf8');
const {code} = transformSync(src,{loader:'ts',format:'cjs'});
function fixture() {
    let handle;
    const filters = [];
    const query = {
        update:()=>query,
        eq:(name,value)=>{filters.push([name,value]);return query;},
        lte:(name,value)=>{filters.push([name,value]);return query;},
        is:(name,value)=>{filters.push([name,value]);return {error:null};}
    };
    const createClient=()=>({from:()=>query});
    vm.runInNewContext(code,{
        Deno:{serve:fn=>{handle=fn;},env:{get:()=>'test'}},
        exports:{},require:()=>({createClient}),Response,
        fetch:async()=>({ok:true,json:async()=>({users:[{localId:'owner'}]})})
    });
    const run=updatedAt=>handle(new Request('http://localhost/',{method:'POST',
        body:JSON.stringify({idToken:'synthetic',action:'delete',movement:{id:'m1',updatedAt}})}));
    return {filters,query,run};
}
test('el espejo exige cuenta, movimiento, límite de revisión y fila activa en la misma baja',async()=>{
    const {filters,run}=fixture();
    assert.equal((await run(100)).status,200);
    assert.deepEqual(filters,[['firebase_uid','owner'],['transaction_id','m1'],
        ['source_updated_at',new Date(100).toISOString()],['deleted_at',null]]);
});
test('el espejo rechaza una baja sin revisión',async()=>{
    const {filters,run}=fixture();
    assert.equal((await run(null)).status,409);
    assert.deepEqual(filters,[]);
});
