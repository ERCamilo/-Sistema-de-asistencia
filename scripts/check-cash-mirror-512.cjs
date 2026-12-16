const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const {transformSync} = require('esbuild');

const src = readFileSync('supabase/functions/petty-cash-movement/index.ts','utf8');
const {code} = transformSync(src,{loader:'ts',format:'cjs'});
function fixture(rpc) {
    let handle;
    const createClient=()=>({rpc});
    vm.runInNewContext(code,{
        Deno:{serve:fn=>{handle=fn;},env:{get:()=>'test'}},
        exports:{},require:()=>({createClient}),Response,
        fetch:async()=>({ok:true,json:async()=>({users:[{localId:'owner'}]})})
    });
    return (updatedAt,amount=250,action='upsert',id='m1')=>handle(new Request('http://localhost/',{method:'POST',
        body:JSON.stringify({idToken:'synthetic',action,movement:{id,updatedAt,amount,createdAt:updatedAt,
            type:'gasto',periodId:'p',projectId:'project',recordNumber:1}})}));
}
test('una baja envía dueño y versión y no acredita un conflicto',async()=>{
    const run=fixture(async(name,{item,removing})=>{
        assert.equal(name,'apply_cash_movement');
        assert.equal(removing,true);
        assert.equal(item.firebase_uid,'owner');
        assert.equal(item.source_updated_at,new Date(100).toISOString());
        return {data:'superseded'};
    });
    assert.equal((await run(100,250,'delete')).status,409);
    assert.equal((await run(null,250,'delete')).status,409);
});
test('solo una aplicación o repetición confirmada retira la tarea',async()=>{
    for(const outcome of ['applied','already-applied','conflict','superseded']){
        const res=await fixture(async()=>({data:outcome}))(300);
        assert.equal(res.ok,['applied','already-applied'].includes(outcome));
        assert.equal((await res.json()).outcome,outcome);
    }
});

// Opt-in, only a disposable cluster on a Unix socket. No Supabase credentials.
if(process.env.SA_TEST_PG_SOCKET) test('PostgreSQL aislado, dos clientes y comprobantes',async()=>{
    const {Pool}=require('pg');
    const host=process.env.SA_TEST_PG_SOCKET;
    assert.match(host,/^\/tmp\/sa512pg-[a-zA-Z0-9]+$/);
    const pool=new Pool({host,user:'postgres',database:'postgres'});
    const query=(...args)=>pool.query(...args);
    const migration=name=>readFileSync('supabase/migrations/'+name+'.sql','utf8');
    try{
        assert.equal((await query("select to_regclass('public.petty_cash_movements') as existing")).rows[0].existing,null);
        await query('create role anon; create role authenticated; create role service_role bypassrls;');
        await query(migration('20260729094737_create_petty_cash_receipts').split('insert into storage')[0]);
        await query(migration('20260729105450_allow_pdf_petty_cash_receipts').split('update storage')[0]);
        await query(migration('20260729144300_create_petty_cash_movement_mirror'));
        await query(migration('20260929000117_petty_cash_receipt_soft_delete'));
        const migrationSQL=migration('202612160001_cash_revision_guard');
        await query(migrationSQL.replace('commit;', 'rollback;'));
        assert.equal((await query("select to_regclass('public.cash_delete_fences') as existing")).rows[0].existing,null);
        await query(migrationSQL);
        await query(migrationSQL);
        assert.equal((await query("select has_function_privilege('anon','public.apply_cash_movement(jsonb,boolean)','execute') as ok")).rows[0].ok,false);
        const run=fixture(async(name,{item,removing})=>{
            const client=await pool.connect();
            try {
                await client.query('begin');
                await client.query('set local role service_role');
                const result=await client.query('select public.apply_cash_movement($1,$2) as outcome',[item,removing]);
                await client.query('commit');
                return {data:result.rows[0].outcome};
            } finally {client.release(true);}
        });
        const row=async()=> (await query("select * from petty_cash_movements where transaction_id='m1'")).rows[0];
        assert.equal((await run(300)).status,200);
        assert.equal((await run(200,100)).status,409);
        assert.equal(Number((await row()).amount),250);
        assert.equal((await run(300,100)).status,409);
        assert.equal((await (await run(300)).json()).outcome,'already-applied');
        assert.equal((await run(300,250,'delete')).status,200);
        assert.equal((await run(200,100)).status,409);
        assert.ok((await row()).deleted_at);
        await Promise.all([run(500,450),run(400,100)]);
        assert.equal(Number((await row()).amount),450);
        assert.equal((await run(400,250,'delete')).status,409);
        assert.equal((await row()).deleted_at,null);
        await Promise.all([run(600,250,'delete'),run(600,250)]);
        assert.ok((await row()).deleted_at);
        await run(300,250,'delete','missing');
        assert.equal((await run(100,100,'upsert','missing')).status,409);
        const photo=(path,ms)=>query("insert into petty_cash_receipts(firebase_uid,transaction_id,storage_path,mime_type,confirmed_at) values('owner','m1',$1,'image/jpeg',to_timestamp($2)) on conflict(firebase_uid,transaction_id) do update set storage_path=excluded.storage_path,confirmed_at=excluded.confirmed_at,uploaded_at=excluded.uploaded_at",[path,ms]);
        await photo('one',100);
        await photo('two',300);
        await assert.rejects(photo('late',200),/SUPERSEDED/);
        assert.equal((await query('select storage_path from petty_cash_receipts')).rows[0].storage_path,'two');
        assert.equal((await query('select storage_path from petty_cash_receipt_versions')).rows[0].storage_path,'one');
    } finally {await pool.end();}
});

test('el comprobante archivado se recupera por cuenta y ruta exactas, sin sobrescribir el archivo', async()=>{
    const dir='supabase/functions/petty-cash-receipt/';
    const actions={};
    vm.runInNewContext(transformSync(readFileSync(dir+'receipt-actions.js','utf8'),{format:'cjs'}).code,{module:actions});
    let handle;
    const objects=new Map(),rows=new Map();
    const storage={from:()=>({
        upload:async(path,data,options)=>{
            assert.equal(options.upsert,false);
            if(objects.has(path)) return {error:new Error('exists')};
            objects.set(path,data);return {};
        },
        download:async path=>({data:new Blob([objects.get(path)])}),
        createSignedUrl:async path=>({data:{signedUrl:'signed/'+path}})
    })};
    const client={storage,from(table){
        const filters={};
        let row;
        const api={
            upsert:r=>{row=r;return api;},select:()=>api,
            eq:(key,value)=>{filters[key]=value;return api;},
            single:async()=>{rows.set(row.storage_path,row);return {data:row};},
            maybeSingle:async()=>{
                const candidates=[...rows.values()].reverse();
                if(table.endsWith('_versions'))assert.ok(filters.storage_path);
                return {data:candidates.find(r=>Object.entries(filters).every(([k,v])=>r[k]===v))};
            }
        };
        return api;
    }};
    const source=readFileSync(dir+'index.ts','utf8');
    vm.runInNewContext(transformSync(source,{loader:'ts',format:'cjs'}).code,{
        Deno:{serve:fn=>{handle=fn;},env:{get:()=>'test'}},atob,crypto:require('node:crypto').webcrypto,
        require:id=>id.endsWith('receipt-actions.js')?actions.exports:{createClient:()=>client},
        Response,fetch:async()=>({ok:true,json:async()=>({users:[{localId:'owner'}]})})
    });
    const call=(token,action='upload',tail=0)=>handle(new Request('http://localhost/',{
        method:'POST',body:JSON.stringify({action,txId:'m1',idToken:'test',uploadToken:token,
            userConfirmedAt:100,mimeType:'image/jpeg',fileBase64:Buffer.from([255,216,255,tail]).toString('base64')})}));
    assert.equal((await call('old')).status,200);
    assert.equal((await call('old')).status,200);
    assert.equal((await call('old','upload',1)).status,409);
    assert.equal((await call('new','upload',2)).status,200);
    const response=await (await call('old','lookup')).json();
    assert.equal(response.archived,true);
    assert.equal(response.signedUrl,'signed/owner/m1/old');
});
