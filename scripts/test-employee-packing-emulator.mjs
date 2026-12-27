/**
 * Real Firestore emulator only. Run against an isolated demo project with
 * firestore.rules from this checkout. No SDK credentials or production API.
 */
import assert from 'node:assert/strict';
import { packEmployeeFingerprints, unpackEmployeeFingerprints, EMPLOYEE_PACKING_REVISION } from '../js/modules/services/EmployeeFingerprintCodec.js';
import { estimatePayrollClosureBytes } from '../js/modules/features/payroll/PayrollClosureSize.js';

const host = process.env.FIRESTORE_EMULATOR_HOST || '';
assert.match(host, /^127\.0\.0\.1:\d+$/, 'requires an explicitly isolated loopback emulator');
const project = 'demo-sa-employee-packing-v2';
const uid = 'synthetic-owner';
const base = 'http://' + host + '/v1/projects/' + project + '/databases/(default)/documents';
const b64 = x => Buffer.from(JSON.stringify(x)).toString('base64url');
function token(user) {
    const now = Math.floor(Date.now() / 1000);
    return b64({ alg: 'none', typ: 'JWT' }) + '.' +
        b64({ iss: 'https://securetoken.google.com/' + project, aud: project, iat: now,
            exp: now + 3600, sub: user, user_id: user, firebase: { sign_in_provider: 'custom' } }) + '.';
}
function encode(v) {
    if (v === null) return { nullValue: null };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === 'string') return { stringValue: v };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
    return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, value]) => [k, encode(value)])) } };
}
function decode(v) {
    if ('nullValue' in v) return null;
    if ('booleanValue' in v) return v.booleanValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return v.doubleValue;
    if ('stringValue' in v) return v.stringValue;
    if ('arrayValue' in v) return (v.arrayValue.values || []).map(decode);
    return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, value]) => [k, decode(value)]));
}
async function req(method, path, body, user = uid) {
    const r = await fetch(base + path, { method, headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + token(user)
    }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
}
const patch = (path, data, user=uid) => req('PATCH', '/' + path, { fields: encode(data).mapValue.fields }, user);
const get = (path,user=uid) => req('GET', '/' + path, undefined,user);
const del = path => req('DELETE', '/' + path);
function check(label, result, expected) {
    assert.equal(result.status, expected, label + ': ' + JSON.stringify(result.body).slice(0, 300));
    console.log('PASS ' + label + ' → ' + expected);
}
const epath = 'users/' + uid + '/employees/';
const packedPath = epath + 'large';
const permitPath = 'users/' + uid + '/employeePackingDeletePermits/large';
const fullPath = path => 'projects/' + project + '/databases/(default)/documents/' + path;
const previews = ['A','B','C'].map(id => JSON.stringify({ id, projectId:'fake-project', rows:[{ note:('ñ'+id).repeat(30000) }] }));
const e = { id:'large', number:'999', projectId:'fake-project', name:'Fictitious',
    loans:[{ id:'loan', payments:Array.from({length:19},(_,i)=>({ id:'p'+i, amount:100+i, voided:false,
        payrollPreviewFingerprint:previews[i%3] })) }] };

const probe = await get('users/' + uid + '/employeePackingGuards/v2');
check('new-rules sentinel owner read (nonexistent)', probe, 404);
check('other account sentinel read denied', await get('users/' + uid + '/employeePackingGuards/v2','other-user'), 403);
check('legacy raw overflow', await patch(epath+'large-raw', e), 400);

const compact = packEmployeeFingerprints(e,{enabled:true});
console.log('Actual tested sizes (JSON estimates)',estimatePayrollClosureBytes(e),estimatePayrollClosureBytes(compact));
check('old experimental client cannot create packed doc without revision', await patch(packedPath,compact),403);
const first={...compact,[EMPLOYEE_PACKING_REVISION]:1};
check('new packed create',await patch(packedPath,first),200);
const received=await get(packedPath);
check('read packed record',received,200);
assert.deepEqual(unpackEmployeeFingerprints(decode({mapValue:{fields:received.body.fields}})),e);
console.log('PASS exact roundtrip of every field');
check('cross-account data read rejected',await get(packedPath,'other-user'),403);

const maliciouslyIncomplete={...e,loans:[{id:'loan',payments:[{id:'p0',amount:100}]}]};
check('legacy full replacement rejected',await patch(packedPath,maliciouslyIncomplete),403);
check('legacy revision preserved but loan change rejected',await patch(packedPath,{...maliciouslyIncomplete,[EMPLOYEE_PACKING_REVISION]:1}),403);
check('legacy scalar update preserves loans and pool',await patch(packedPath,{...first,name:'Updated scalar'}),200);
const next={...first,name:'Updated scalar',loans:structuredClone(first.loans),[EMPLOYEE_PACKING_REVISION]:2};
next.loans[0].payments[0].amount=101;
check('modern revision increment with actual loan edit',await patch(packedPath,next),200);
check('stale revision rejected',await patch(packedPath,first),403);
check('legacy hard delete rejected',await del(packedPath),403);
check('standalone deletion permit denied',await patch(permitPath,{revision:2,issuedAt:0}),403);

const authorized = await req('POST',':commit',{writes:[
    {update:{name:fullPath(permitPath),fields:{revision:{integerValue:'2'}}},
        updateTransforms:[{fieldPath:'issuedAt',setToServerValue:'REQUEST_TIME'}]},
    {delete:fullPath(packedPath)}
]});
check('protected hard delete in same commit as fresh permit',authorized,200);
check('employee is deleted',await get(packedPath),404);

// A stored permit from a deletion cannot authorize any later request.
check('recreate synthetic packed employee',await patch(packedPath,first),200);
check('old client cannot reuse historic permit',await del(packedPath),403);

const ordinary={id:'ordinary',number:'001',loans:[]};
check('ordinary legacy raw employee write unchanged',await patch(epath+'ordinary',ordinary),200);
check('ordinary legacy raw employee deletion unchanged',await del(epath+'ordinary'),200);
console.log('ALL FIRESTORE GUARD CHECKS PASSED');

