import {sameMigrationCopy} from '../../services/SchemaMigration.js';
import {
    isSamePayrollClosureContent,
    PAYROLL_CLOSURE_STATUS
} from './PayrollClosure.js';

function clone(value) {
    return value === null || value === undefined
        ? value
        : JSON.parse(JSON.stringify(value));
}

export class PayrollClosureConflictError extends Error {
    constructor(existing, incoming) {
        super(`Payroll closure content conflict: ${incoming?.id || existing?.id || 'unknown'}`);
        this.name = 'PayrollClosureConflictError';
        this.existing = clone(existing);
        this.incoming = clone(incoming);
    }
}

/**
 * Shared monotonic merge contract for IndexedDB and Firestore.
 * A closure can advance from closed to voided, but never be revived or have
 * its original audit actor replaced by a retry from another device.
 */
export function resolvePayrollClosureMutation(existing, incoming) {
    if (!existing) return { write: true, value: clone(incoming) };
    if (!isSamePayrollClosureContent(existing, incoming)) {
        throw new PayrollClosureConflictError(existing, incoming);
    }
    if (existing.status === PAYROLL_CLOSURE_STATUS.VOIDED ||
        incoming.status === existing.status) {
        return { write: false, value: clone(existing) };
    }
    return { write: true, value: clone(incoming) };
}

export default resolvePayrollClosureMutation;

// The payload of a payroll bundle is the expected evidence, not the employee
// ID returned by saveMany. Compare only referenced payments, retaining
// unrelated loans and revisions.
const PAYMENT_EVIDENCE_FIELDS=['date','source','payrollIdempotencyKey','payrollClosureId','payrollSettlementBatchId','payrollBatchId','payrollPeriodStart','payrollPeriodEnd','payrollSupersedesClosureId','payrollClosureLinked'];

function evidenceFailure(){
    return Object.assign(Error('No se confirmó el abono exacto de la nómina.'),{code:'failed-precondition'});
}
function evidenceRefs(closure){
    const generated=closure?.paymentRefs??[],linked=closure?.linkedPaymentRefs??[];
    if(!Array.isArray(generated)||!Array.isArray(linked))throw evidenceFailure();
    return [...generated.map(ref=>({...ref,linked:false})),...linked.map(ref=>({...ref,linked:true}))];
}

export function payrollPaymentEvidence(closure,employees){
    const fail=evidenceFailure;
    const evidence=new Map();
    const refs=evidenceRefs(closure);
    if(!Array.isArray(employees))throw fail();
    const seen=new Set();
    for(const ref of refs){
        const id=String(ref?.employeeId??''),loanId=String(ref?.loanId??''),paymentId=String(ref?.paymentId??'');
        const key=JSON.stringify([id,loanId,paymentId]);
        if(!id||!loanId||!paymentId||seen.has(key))throw fail();
        seen.add(key);
        const matches=employees.filter(e=>String(e?.id)===id);
        if(matches.length!==1)throw fail();
        const employee=matches[0],loans=(employee.loans||[]).filter(l=>String(l.id)===loanId);
        const loan=loans[0],payments=(loan?.payments||[]).filter(p=>String(p.id)===paymentId);
        const payment=payments[0];
        if(loans.length!==1||payments.length!==1||typeof payment.amount!=='number'||!Number.isFinite(payment.amount)||
            (ref.amount!=null&&Number(ref.amount)!==payment.amount)||
            (closure.status==='closed'&&payment.voided===true)||
            (ref.linked&&closure.status==='closed'&&(String(payment.payrollClosureId??'')!==String(closure.id)||payment.payrollClosureLinked!==true))||
            (ref.linked&&closure.status==='voided'&&String(payment.payrollClosureId??'')===String(closure.id))||
            (!ref.linked&&closure.status==='closed'&&payment.payrollClosureId!=null&&String(payment.payrollClosureId)!==String(closure.id))||
            (!ref.linked&&closure.loanSettlementBatchId&&closure.status==='closed'&&String(payment.payrollBatchId??'')!==String(closure.loanSettlementBatchId)))throw fail();
        const compact={id:payment.id,amount:payment.amount,voided:!!payment.voided};
        for(const field of [...PAYMENT_EVIDENCE_FIELDS,'payrollChargeKeys']){
            if(payment[field]!==undefined)compact[field]=clone(payment[field]);
        }
        const expected={loanId,paymentId,payment:compact,...(employee.projectId!==undefined?{projectId:employee.projectId}:{})};
        assertPayrollPaymentEvidence(employee,[expected]);
        if(!evidence.has(id))evidence.set(id,[]);
        evidence.get(id).push(expected);
    }
    return evidence;
}

export function assertPayrollPaymentEvidence(employee,expected){
    const fail=()=>Object.assign(Error('Un abono de la nómina tiene una revisión remota incompatible.'),{code:'failed-precondition'});
    if(!Array.isArray(expected)||!expected.length)return;
    if(!employee||Number.isFinite(employee.deletedAt))throw fail();
    for(const ref of expected){
        const loans=(employee.loans||[]).filter(l=>String(l.id)===ref.loanId);
        const loan=loans[0],payments=(loan?.payments||[]).filter(p=>String(p.id)===ref.paymentId);
        const payment=payments[0],original=ref.payment;
        if(loans.length!==1||payments.length!==1||loan?.status==='voided'||loan?.voided===true||loan?.deletionConflict||loan?.contractConflict||
            (employee.deletedItemIds?.loans||[]).map(String).includes(ref.loanId)||
            (ref.projectId!=null&&employee.projectId!==ref.projectId)||
            payment.amount!==original.amount||!!payment.voided!==!!original.voided)throw fail();
        for(const field of PAYMENT_EVIDENCE_FIELDS){
            if((payment[field]??null)!==(original[field]??null))throw fail();
        }
        const chargeKeys=p=>Array.isArray(p.payrollChargeKeys)?[...new Set(p.payrollChargeKeys.map(String))].sort():[];
        if(!sameMigrationCopy(chargeKeys(payment),chargeKeys(original)))throw fail();
    }
}


// Capture only referenced abonos, not whole employee/loan documents or blobs.
// The ordinary exact-evidence builder revalidates the persisted subset on retry.
export function captureRestorePayrollEmployees(closure,employees){
    const result=[];
    for(const [id,refs] of payrollPaymentEvidence(closure,employees)){
        const loans=new Map();
        for(const ref of refs){
            if(!loans.has(ref.loanId))loans.set(ref.loanId,{id:ref.loanId,payments:[]});
            loans.get(ref.loanId).payments.push(ref.payment);
        }
        result.push({id,...(refs[0].projectId!==undefined?{projectId:refs[0].projectId}:{}),loans:[...loans.values()]});
    }
    return result;
}
