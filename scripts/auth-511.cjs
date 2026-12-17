// #511. Run from repo root with a local copy of the four gstatic modules
// in <sdkDir>/<version>/firebase-{app,auth,firestore,storage}.js.
// node scripts/auth-511.cjs <sdkDir> [previousSdkVersion]
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { build } = require('esbuild');
const baseline = process.argv[3] || '10.8.0';
const origin = 'http://127.0.0.1:8123/';
const prefix = 'https://www.gstatic.com/firebasejs/';
const entry = 'js/modules/data/firebase.js';
const version = fs.readFileSync(entry,'utf8').match(/firebasejs\/([\d.]+)\//)[1];

async function run() {
    const {outputFiles} = await build({
        entryPoints:[entry], bundle:true, write:false, format:'esm', external:['https://*'],
        plugins:[{name:'synthetic', setup(b) {
            b.onLoad({filter:/\/config\/Config\.js$/}, () => ({contents:
                "export const firebaseConfig={apiKey:'test',projectId:'demo-auth',authDomain:'demo-auth.invalid',appId:'1:123:web:456',storageBucket:'demo-auth.invalid'}"
            }));
        }}]
    });
    const bundle = outputFiles[0].text;
    const files = new Map();
    for (const v of new Set([baseline,version])) {
        for (const mod of ['app','auth','firestore','storage']) {
            const name = 'firebase-'+mod+'.js';
            assert.ok(bundle.includes(prefix+version+'/'+name),name);
            files.set(prefix+v+'/'+name,fs.readFileSync(path.join(process.argv[2],v,name)));
        }
    }
    const browser = await puppeteer.launch({executablePath:process.env.CHROME_BIN || '/snap/bin/chromium',headless:true});
    let failed = 0;
    try {
        for (const migrate of new Set([false,baseline!==version])) {
            for (const fault of ['UNAVAILABLE','QUOTA_EXCEEDED','OFFLINE','USER_DISABLED','TOKEN_EXPIRED']) {
                const ctx = await browser.createBrowserContext();
                try {
                    const page = await ctx.newPage();
                    page.setDefaultTimeout(6500);
                    let sdk = migrate ? baseline : version, broken = false, hits = 0;
                    const errors = [];
                    page.on('pageerror',e=>errors.push(e.message));
                    await page.setRequestInterception(true);
                    const user = {localId:'synthetic',email:'test@example.invalid',emailVerified:true};
                    const now = Math.floor(Date.now()/1000);
                    const idToken = [{alg:'none'},{sub:user.localId,user_id:user.localId,iat:now,exp:now+3600}]
                        .map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.')+'.test';
                    page.on('request',req=>{
                        const url = req.url();
                        const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'POST,GET,OPTIONS','Cache-Control':'no-store'};
                        const js = body=>req.respond({contentType:'application/javascript',headers,body});
                        if (url===origin) return req.respond({contentType:'text/html',headers,body:
                            `<script type="module">
                            import {auth,db,storage,googleProvider,onAuthStateChanged,signOut} from '/sa.js';
                            import {signInWithEmailAndPassword} from '${prefix}${sdk}/firebase-auth.js';
                            if(!db || !storage || !googleProvider) throw Error('SDK init');
                            window.login=()=>signInWithEmailAndPassword(auth,'test@example.invalid','test-only').then(()=>true);
                            window.logout=()=>signOut(auth);
                            onAuthStateChanged(auth,u=>window.uid=u?.uid || null);
                            </script>`});
                        if (url===origin+'sa.js') return js(bundle.replaceAll(prefix+version+'/',prefix+sdk+'/'));
                        if (files.has(url)) return js(files.get(url));
                        if (!url.startsWith('https://identitytoolkit.googleapis.com/')) return req.abort();
                        if (req.method()==='OPTIONS') return req.respond({status:204,headers});
                        let status=200, body={};
                        if(url.includes('signInWithPassword')) body={...user,idToken,refreshToken:'fake',expiresIn:'3600'};
                        else if(url.includes('accounts:lookup')) {
                            body={users:[user]};
                            if(broken) {
                                hits++;
                                if(fault==='OFFLINE') return req.abort('internetdisconnected');
                                status=({UNAVAILABLE:503,QUOTA_EXCEEDED:429})[fault] || 400;
                                body={error:{code:status,message:fault}};
                            }
                        } else if(url.includes('recaptchaConfig')) body={recaptchaEnforcementState:[]};
                        else return req.abort();
                        return req.respond({status,headers,contentType:'application/json',body:JSON.stringify(body)});
                    });
                    async function read() {
                        await page.goto(origin);
                        await page.waitForFunction(()=>window.uid!==undefined);
                        return page.evaluate(()=>window.uid);
                    }
                    assert.equal(await read(),null);
                    await page.evaluate(()=>window.login());
                    await page.waitForFunction(()=>window.uid==='synthetic');
                    sdk=version;
                    broken=true;
                    const interrupted=await read();
                    broken=false;
                    const recovered=await read();
                    assert.ok(hits>0);
                    assert.deepEqual(errors,[]);
                    const expected=['USER_DISABLED','TOKEN_EXPIRED'].includes(fault)?null:user.localId;
                    assert.deepEqual([interrupted,recovered],[expected,expected]);
                    if (expected) {
                        await page.evaluate(() => window.logout());
                        assert.equal(await read(), null);
                    }
                    console.log('PASS',migrate?'upgrade':'same',version,fault);
                } catch (error) {
                    console.error('FAIL',migrate?'upgrade':'same',version,fault,error.message);
                    failed++;
                } finally { await ctx.close(); }
            }
        }
    } finally { await browser.close(); }
    assert.equal(failed,0);
}
run().catch(e=>{console.error(e);process.exitCode=1;});
