import { createLoan, consolidateLoans, getBalance, getPayrollDeductionOptions, recordPayment, refinanceLoan, voidPayment, voidRefinancing, writeOffLoan } from '../modules/features/loans/LoansService.js';
import { closeLoanWithReason, editLoan, getAccountSummary, voidAccountMovement } from '../modules/features/loans/LoanAccount.js';
import { prepareLoanEmployees } from '../modules/features/loans/LoanPortfolio.js';
import { undoConsolidation, restoreConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch, listPayrollLoanSettlementBatches, undoPayrollLoanSettlementBatch } from '../modules/features/payroll/PayrollLoanSettlement.js';
import { buildPayrollClosure, buildPayrollClosureSnapshot } from '../modules/features/payroll/PayrollClosure.js';
function make(nested=false) {
 const emp = {id:'emp-7',number:'7',name:'Ana',loans:[],updatedAt:1};
 const a=createLoan(emp,{principal:1000,interestRate:10,startDate:'2026-08-02'});a.createdAt=1;
 const b=createLoan(emp,{principal:500,interestRate:0,startDate:'2026-08-05'});b.createdAt=2;
 const {consolidatedLoan:inner}=consolidateLoans(emp,{loanIds:[a.id,b.id],installmentCount:1,interestRate:5,startDate:'2026-08-10'});
 const d=nested?createLoan(emp,{principal:800,interestRate:0,startDate:'2026-08-12'}):null;
 const c=nested?consolidateLoans(emp,{loanIds:[inner.id,d.id],installmentCount:1,interestRate:0,startDate:'2026-08-15'}).consolidatedLoan:inner;
 const selectedCharges=getPayrollDeductionOptions(c,'2026-08-23').slice(0,1);
 const amount=selectedCharges.reduce((t,x)=>t+x.amount,0);
 const rows=[{id:7,nombre:'Ana (Ref #7)',monto:5000-amount,_brutoOriginal:5000,_bonuses:0,_deductions:0,_loans:amount,_employeeId:emp.id,_employeeName:'Ana',_number:'7',_invalidLoanNet:false,_loanDetails:[{loanId:c.id,concept:c.concept,balance:getBalance(c),selectedAmount:amount,selectedCharges}]}];
 const periodStart='2026-08-01',periodEnd='2026-08-23';
 const batch=buildPayrollLoanSettlementBatch({employees:[emp],periodStart,periodEnd,createdAt:100000,recordedBy:'op',rows});
 const options={projectId:'missing',periodStart,periodEnd,rows,closedAt:100100,loanSettlementBatchId:batch.id,paymentRefs:batch.paymentRefs};
 const closure=buildPayrollClosure({...options,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(options))});
 batch.closureId=closure.id;
 applyPayrollLoanSettlementBatch([emp],batch,{now:100100});
 return {emp,a,b,c,inner,d,closure,batch,amount};
}

import mergeEmployees from '../modules/services/EmployeeMerge.js';

const clone=x=>JSON.parse(JSON.stringify(x));
function withTime(at,fn){const spy=jest.spyOn(Date,'now').mockReturnValue(at);try{return fn();}finally{spy.mockRestore();}}
function summarize(emp,batchId){
 const batch=listPayrollLoanSettlementBatches([emp],{batchId})[0];
 const payments=emp.loans.flatMap(l=>l.payments||[]);
 return {balance:getAccountSummary(emp).balance,batchVoid:batch?.voided,activeConverted:payments.filter(p=>p.origin==='conversion'&&!p.voided).reduce((t,p)=>t+p.amount,0),activeOriginal:payments.filter(p=>p.payrollBatchId===batchId&&!p.voided).reduce((t,p)=>t+p.amount,0),paymentCount:payments.length};
}
test('M01 control — two offline devices undo the same consolidation, merge both ways',()=>{
 const {emp,c,batch,amount}=withTime(100000,()=>make());const a=clone(emp),b=clone(emp);
 withTime(200000,()=>undoConsolidation(a,c.id,{at:200000}));
 withTime(300000,()=>undoConsolidation(b,c.id,{at:300000}));
 for(const merged of [mergeEmployees(a,b),mergeEmployees(b,a)]){
  expect(summarize(merged,batch.id)).toMatchObject({balance:0,batchVoid:false,activeConverted:amount,activeOriginal:0,paymentCount:3});
 }
});
test.each([[200000,300000],[300000,200000]])('M02/M03 — consolidation undo time %s, independent payroll cancellation time %s; merge in both directions', (undoAt,voidAt)=>{
 const {emp,c,batch,amount}=withTime(100000,()=>make());const a=clone(emp),b=clone(emp);
 withTime(undoAt,()=>undoConsolidation(a,c.id,{at:undoAt}));
 withTime(voidAt,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:voidAt}));
 expect(summarize(a,batch.id)).toMatchObject({balance:0,batchVoid:false,activeConverted:amount});
 expect(summarize(b,batch.id)).toMatchObject({balance:amount,batchVoid:true,activeConverted:0});
 const sa=JSON.stringify(a),sb=JSON.stringify(b);
 // The hotfix intentionally refuses an ambiguous cross-device financial
 // merge; a later reconciliation workflow can resolve it explicitly.
 for(const [left,right] of [[a,b],[b,a],[clone(a),clone(b)]]) {
  let error;
  try { mergeEmployees(left,right); } catch(e) { error=e; }
  expect(error).toMatchObject({code:'failed-precondition',reason:'payroll-consolidation-conflict'});
 }
 expect(JSON.stringify(a)).toBe(sa);expect(JSON.stringify(b)).toBe(sb);
});

test('una copia sin cambios acepta una separación seguida de la anulación de nómina', () => {
    const { emp, c, batch, amount } = withTime(100000, () => make());
    const untouched = clone(emp);
    withTime(200000, () => undoConsolidation(emp, c.id, { at: 200000 }));
    withTime(300000, () => undoPayrollLoanSettlementBatch([emp], batch.id, { now: 300000 }));
    for (const merged of [mergeEmployees(emp, untouched), mergeEmployees(untouched, emp)]) {
        expect(summarize(merged, batch.id)).toMatchObject({ balance: amount, batchVoid: true });
    }
});

test.each([300000, 400000])('otra separación a las %i no revive una nómina anulada', time => {
    const { emp, c, batch } = withTime(100000, () => make());
    const other = clone(emp);
    withTime(200000, () => undoConsolidation(emp, c.id, { at: 200000 }));
    withTime(300000, () => undoPayrollLoanSettlementBatch([emp], batch.id, { now: 300000 }));
    withTime(time, () => undoConsolidation(other, c.id, { at: time }));
    for (const pair of [[emp, other], [other, emp]]) {
        expect(() => mergeEmployees(...pair)).toThrow(/Conflicto de nómina/);
    }
});

function manualPair(interestRate = 0) {
    const emp = { id: 'emp-10', loans: [] };
    const { a, c } = withTime(100000, () => {
        const a = createLoan(emp, { principal: 1000, interestRate: 0, startDate: '2026-08-02' });
        const b = createLoan(emp, { principal: 500, interestRate: 0, startDate: '2026-08-05' });
        const { consolidatedLoan: c } = consolidateLoans(emp, {
            loanIds: [a.id, b.id], installmentCount: 3, interestRate, startDate: '2026-08-10'
        });
        return { a, c };
    });
    return { emp, a, c };
}

test.each([250000, 350000])('restaurar no puede borrar la anulación de una parte manual (%i)', time => {
    const { emp, a, c } = manualPair();
    withTime(120000, () => recordPayment(emp, c.id, { amount: 300, date: '2026-08-21' }));
    withTime(200000, () => undoConsolidation(emp, c.id, { at: 200000 }));
    const restored = clone(emp);
    withTime(300000, () => restoreConsolidation(restored, c.id, { at: 300000 }));
    voidAccountMovement(emp, { loanId: a.id, paymentId: a.payments[0].id }, { at: time });
    expect(getAccountSummary(emp).balance).toBe(1500);
    expect(getAccountSummary(restored).balance).toBe(1200);
    for (const pair of [[emp, restored], [restored, emp]]) {
        expect(() => mergeEmployees(...pair)).toThrow(/Conflicto de nómina/);
    }
});

test.each([150000, 250000])('anular el abono manual al mismo tiempo que se separa no duplica deuda (%i)', time => {
    const { emp, c } = manualPair();
    withTime(120000, () => recordPayment(emp, c.id, { amount: 300, date: '2026-08-21' }));
    const separated = clone(emp);
    withTime(200000, () => undoConsolidation(separated, c.id, { at: 200000 }));
    withTime(time, () => voidPayment(emp, c.id, c.payments[0].id));
    expect(getAccountSummary(emp).balance).toBe(1500);
    for (const pair of [[emp, separated], [separated, emp]]) {
        expect(() => mergeEmployees(...pair)).toThrow(/Conflicto de nómina/);
    }
});

test.each([0, 300])('restaurar y cobrar después se sincroniza con la separación anterior (abonado %i)', amount => {
    const { emp, c } = manualPair();
    if (amount) withTime(120000, () => recordPayment(emp, c.id, { amount, date: '2026-08-21' }));
    withTime(200000, () => undoConsolidation(emp, c.id, { at: 200000 }));
    const separated = clone(emp);
    withTime(300000, () => restoreConsolidation(emp, c.id, { at: 300000 }));
    withTime(310000, () => recordPayment(emp, c.id, { amount: 200, date: '2026-08-22' }));
    for (const pair of [[emp, separated], [separated, emp]]) {
        expect(getAccountSummary(mergeEmployees(...pair)).balance).toBe(1300 - amount);
    }
});

test.each([[150000, 'manual'], [250000, 'manual'], [150000, 'payroll'], [250000, 'payroll']])(
    'separar y cobrar en el conjunto desde otro dispositivo (%i, %s) exige conciliar', (time, source) => {
        const { emp, c } = manualPair();
        const separated = clone(emp);
        withTime(200000, () => undoConsolidation(separated, c.id, { at: 200000 }));
        withTime(time, () => {
            if (source === 'manual') {
                recordPayment(emp, c.id, { amount: 500, date: '2026-08-22', recordedAt: time });
            } else {
                chargeFirstInstallment(emp, c, time);
            }
        });
        expect(getAccountSummary(emp).balance).toBe(1000);
        for (const pair of [[emp, separated], [separated, emp]]) {
            expect(() => mergeEmployees(...pair)).toThrow(/Conflicto de nómina/);
        }
    }
);

test.each([[250000, 'pago'], [350000, 'pago'], [250000, 'perdón'], [350000, 'perdón']])(
    'restaurar en otro dispositivo no debe ocultar un cambio (%i, %s)', (time, action) => {
        const { emp, a, c } = manualPair();
        const untouched = clone(emp);
        withTime(200000, () => undoConsolidation(emp, c.id, { at: 200000 }));
        const restored = clone(emp);
        withTime(300000, () => restoreConsolidation(restored, c.id, { at: 300000 }));
        if (action === 'pago') withTime(time, () => recordPayment(emp, a.id, { amount: 300, date: '2026-08-22', recordedAt: time }));
        else closeLoanWithReason(emp, a.id, { reason: 'forgiven', at: time });
        expect(getAccountSummary(mergeEmployees(untouched, emp)).balance).toBe(action === 'pago' ? 1200 : 500);
        for (const pair of [[emp, restored], [restored, emp]]) {
            expect(() => mergeEmployees(...pair)).toThrow(/Conflicto de nómina/);
        }
    }
);

function chargeFirstInstallment(emp, c, time) {
    const selectedCharges = getPayrollDeductionOptions(c, '2026-08-23').slice(0, 1);
    const batch = buildPayrollLoanSettlementBatch({
        employees: [emp], periodStart: '2026-08-01', periodEnd: '2026-08-23', createdAt: time,
        rows: [{ _employeeId: emp.id, _loans: 500, monto: 1500, _brutoOriginal: 2000,
            _loanDetails: [{ loanId: c.id, balance: 1500, selectedAmount: 500, selectedCharges }] }]
    });
    withTime(time, () => applyPayrollLoanSettlementBatch([emp], batch, { now: time }));
    return batch;
}

test('rechaza anular la nómina si sus abonos se incorporaron a una deuda nueva', () => {
    const { emp, a, c } = manualPair();
    const batch = chargeFirstInstallment(emp, c, 120000);
    undoConsolidation(emp, c.id, { at: 200000 });
    consolidateLoans(emp, { loanIds: [a.id, emp.loans[1].id], installmentCount: 1, interestRate: 0, startDate: '2026-08-25' });
    expect(getAccountSummary(emp).balance).toBe(1000);
    const before = JSON.stringify(emp);
    expect(() => undoPayrollLoanSettlementBatch([emp], batch.id, { now: 300000 })).toThrow(/consolida/i);
    expect(JSON.stringify(emp)).toBe(before);
});

function expectConflictBothWays(first, second) {
    const before = JSON.stringify([first, second]);
    for (const pair of [[first, second], [second, first]]) {
        expect(() => mergeEmployees(...pair)).toThrow(expect.objectContaining({ reason: 'payroll-consolidation-conflict' }));
    }
    expect(JSON.stringify([first, second])).toBe(before);
}

test.each([200000, 250000])('editar la fecha del conjunto al separarlo no duplica la deuda (%i)', at => {
    const { emp, c } = manualPair();
    chargeFirstInstallment(emp, c, 120000);
    const other = clone(emp);
    undoConsolidation(emp, c.id, { at: 200000 });
    editLoan(other, c.id, { dueDate: '2026-09-08' }, { reason: 'ajustar fecha', at });
    expect([emp, other].map(e => getAccountSummary(e).balance)).toEqual([1000, 1000]);
    expectConflictBothWays(emp, other);
});

test.each(['concepto', 'baja'])('restaurar no puede absorber una edición de origen (%s)', kind => {
    const { emp, a, c } = manualPair();
    undoConsolidation(emp, c.id, { at: 200000 });
    const other = clone(emp);
    restoreConsolidation(other, c.id, { at: 300000 });
    if (kind === 'concepto') editLoan(emp, a.id, { concept: 'Equipo' }, { reason: 'corregir', at: 350000 });
    else withTime(350000, () => writeOffLoan(emp, a.id));
    expectConflictBothWays(emp, other);
});

test.each([250000, 350000])('anular y volver a juntar en equipos distintos exige conciliar (%i)', at => {
    const { emp, a, c } = manualPair();
    const batch = chargeFirstInstallment(emp, c, 120000);
    undoConsolidation(emp, c.id, { at: 200000 });
    const other = clone(emp);
    withTime(at, () => consolidateLoans(other, {
        loanIds: [a.id, emp.loans[1].id], installmentCount: 1, interestRate: 0, startDate: '2026-08-25'
    }));
    expect(getAccountSummary(mergeEmployees(emp, other)).balance).toBe(1000);
    withTime(300000, () => undoPayrollLoanSettlementBatch([emp], batch.id, { now: 300000 }));
    expect(getAccountSummary(emp).balance).toBe(1500);
    expectConflictBothWays(emp, other);
});

test.each([false, true])('el ajuste de una cuota bloquea su anulación doble (separada %p)', split => {
    const { emp, a, c } = manualPair();
    const batch = chargeFirstInstallment(emp, c, Date.parse('2026-08-24T12:00Z'));
    if (split) undoConsolidation(emp, c.id, { at: Date.parse('2026-08-25T12:00Z') });
    const loan = split ? a : c;
    voidAccountMovement(emp, { loanId: loan.id, paymentId: loan.payments[0].id },
        { at: Date.parse('2026-08-26T12:00Z'), mode: 'adjust', date: '2026-08-26', reason: 'corregir' });
    expect(getAccountSummary(emp).balance).toBe(1500);
    const before = JSON.stringify(emp);
    expect(() => undoPayrollLoanSettlementBatch([emp], batch.id, { now: Date.parse('2026-08-27T12:00Z') })).toThrow(/ajuste/i);
    expect(JSON.stringify(emp)).toBe(before);
    recordPayment(emp, loan.id, { amount: 500, date: '2026-08-29' });
    expect(getAccountSummary(emp).balance).toBe(1000);
});

test('un ajuste no se pierde al separar ni al consultar la cartera', () => {
    const { emp, c } = manualPair();
    chargeFirstInstallment(emp, c, Date.parse('2026-08-24T12:00Z'));
    voidAccountMovement(emp, { loanId: c.id, paymentId: c.payments[0].id },
        { at: Date.parse('2026-08-26T12:00Z'), mode: 'adjust', date: '2026-08-26', reason: 'corregir' });
    expect(getAccountSummary(emp).balance).toBe(1500);
    const before = JSON.stringify(emp);
    expect(() => undoConsolidation(emp, c.id, { at: Date.parse('2026-08-27T12:00Z') })).toThrow(/ajuste/i);
    expect(prepareLoanEmployees([emp]).employees.map(e => getAccountSummary(e).balance)).toEqual([1500]);
    expect(JSON.stringify(emp)).toBe(before);
});

test.each(['faltante', 'repetido'])('un identificador %s no impide consultar las otras cuentas', damage => {
    const { emp, c } = manualPair();
    const other = manualPair().emp;
    other.id = 'otro';
    const p = recordPayment(emp, c.id, { amount: 100, date: '2026-08-21' });
    if (damage === 'faltante') delete p.id;
    else recordPayment(emp, c.id, { amount: 100, date: '2026-08-22' }).id = p.id;
    const before = JSON.stringify([emp, other]);
    const view = prepareLoanEmployees([emp, other]);
    expect(view.employees.map(e => getAccountSummary(e).balance)).toEqual([damage === 'faltante' ? 1400 : 1300, 1500]);
    expect(view.reviewCount).toBe(1);
    expect(() => undoConsolidation(emp, c.id)).toThrow(/identificadores/);
    expect(JSON.stringify([emp, other])).toBe(before);
});

test.each([false, true])('dos repartos de pagos diferentes no se suman por partes (nómina compartida %p)', shared => {
    const { emp, c } = manualPair();
    if (shared) chargeFirstInstallment(emp, c, Date.parse('2026-08-24T12:00Z'));
    const other = clone(emp);
    if (!shared) chargeFirstInstallment(other, other.loans[2], Date.parse('2026-08-24T12:00Z'));
    withTime(Date.parse('2026-08-25T12:00Z'), () => recordPayment(emp, c.id, { amount: 800, date: '2026-08-21' }));
    undoConsolidation(emp, c.id, { at: Date.parse('2026-08-26T12:00Z') });
    undoConsolidation(other, c.id, { at: Date.parse('2026-08-27T12:00Z') });
    expect([emp, other].map(e => getAccountSummary(e).balance)).toEqual([shared ? 200 : 700, 1000]);
    expectConflictBothWays(emp, other);
});

test('restaurar en un dispositivo no revive un cobro que otro anuló', () => {
    const { emp, c } = manualPair();
    const batch = chargeFirstInstallment(emp, c, 120000);
    const other = clone(emp);
    undoConsolidation(emp, c.id, { at: 200000 });
    withTime(250000, () => undoPayrollLoanSettlementBatch([other], batch.id, { now: 250000 }));
    restoreConsolidation(emp, c.id, { at: 300000 });
    expect(summarize(other, batch.id)).toMatchObject({ balance: 1500, batchVoid: true });
    expectConflictBothWays(emp, other);
    const after = clone(emp);
    withTime(350000, () => undoPayrollLoanSettlementBatch([after], batch.id, { now: 350000 }));
    for (const merged of [mergeEmployees(emp, after), mergeEmployees(after, emp)]) {
        expect(summarize(merged, batch.id)).toMatchObject({ balance: 1500, batchVoid: true });
    }
});

test('la restauración en otro equipo no recupera los intereses ya anulados', () => {
    const { emp, c, a } = manualPair(10);
    undoConsolidation(emp, c.id, { at: 200000 });
    const other = clone(emp);
    withTime(250000, () => voidAccountMovement(emp, { accountTxId: a.refinancings[0].accountTxId }, { at: 250000 }));
    restoreConsolidation(other, c.id, { at: 300000 });
    expect([emp, other].map(e => getAccountSummary(e).balance)).toEqual([1500, 1650]);
    expectConflictBothWays(emp, other);
});

test('dos separaciones no pueden discrepar sobre la anulación de un abono manual', () => {
    const { emp, c } = manualPair();
    const payment = withTime(120000, () => recordPayment(emp, c.id, { amount: 500, date: '2026-08-21' }));
    const other = clone(emp);
    undoConsolidation(emp, c.id, { at: 200000 });
    withTime(250000, () => voidPayment(other, c.id, payment.id));
    undoConsolidation(other, c.id, { at: 300000 });
    expect([emp, other].map(e => getAccountSummary(e).balance)).toEqual([1000, 1500]);
    expectConflictBothWays(emp, other);
});

test('anular la nómina no vuelve a cobrar un saldo perdonado tras la separación', () => {
    const { emp, a, c } = manualPair();
    const batch = chargeFirstInstallment(emp, c, 120000);
    undoConsolidation(emp, c.id, { at: 200000 });
    closeLoanWithReason(emp, a.id, { reason: 'forgiven', at: 250000 });
    expect(getAccountSummary(emp).balance).toBe(500);
    const before = JSON.stringify(emp);
    expect(() => undoPayrollLoanSettlementBatch([emp], batch.id, { now: 300000 })).toThrow(/cierre|cerrado/i);
    expect(JSON.stringify(emp)).toBe(before);
});

test('una parte sobrante sin abono original impide certificar o anular la nómina', () => {
    const { emp, a, c } = manualPair();
    const batch = chargeFirstInstallment(emp, c, 120000);
    undoConsolidation(emp, c.id, { at: 200000 });
    const part = clone(a.payments[0]);
    part.id = 'parte-huerfana';
    part.amount = 20;
    part.convertedFrom.paymentId = 'no-existe';
    a.payments.push(part);
    const before = JSON.stringify(emp);
    expect(listPayrollLoanSettlementBatches([emp], { batchId: batch.id })[0].incomplete).toBe(true);
    expect(() => undoPayrollLoanSettlementBatch([emp], batch.id, { now: 300000 })).toThrow(/linaje|parte/i);
    expect(JSON.stringify(emp)).toBe(before);
});

test.each([[false, 250000], [true, 250000], [false, 110000], [true, 110000]])(
    'una cuota absorbida por un nuevo contrato no se anula en silencio (separada %p, reloj %i)', (split, clock) => {
    const { emp, a, c } = manualPair();
    const batch = chargeFirstInstallment(emp, c, 120000);
    if (split) undoConsolidation(emp, c.id, { at: 200000 });
    const loan = split ? a : c;
    const contract = withTime(clock, () => refinanceLoan(emp, loan.id, {
        date: '2026-08-26', interestRate: 10, basis: 'balance', installmentCount: 2
    }));
    expect(getAccountSummary(emp).balance).toBe(split ? 1050 : 1100);
    const before = JSON.stringify(emp);
    expect(() => undoPayrollLoanSettlementBatch([emp], batch.id, { now: 300000 })).toThrow(/refinanci/i);
    expect(JSON.stringify(emp)).toBe(before);
    voidRefinancing(emp, loan.id, contract.id);
    expect(undoPayrollLoanSettlementBatch([emp], batch.id, { now: 400000 }).voidedCount).toBe(1);
    expect(getAccountSummary(emp).balance).toBe(1500);
});

test('la cuota cobrada después del nuevo contrato aún se puede anular', () => {
    const { emp, c } = manualPair();
    withTime(110000, () => recordPayment(emp, c.id, { amount: 300, date: '2026-08-15' }));
    withTime(120000, () => refinanceLoan(emp, c.id, {
        date: '2026-08-16', basis: 'balance', interestRate: 10, installmentCount: 2
    }));
    const selectedCharges = getPayrollDeductionOptions(c, '2026-08-31').slice(0, 1);
    const batch = buildPayrollLoanSettlementBatch({
        employees: [emp], periodStart: '2026-08-16', periodEnd: '2026-08-31', createdAt: 150000,
        rows: [{ _employeeId: emp.id, _loans: 660, monto: 1340, _brutoOriginal: 2000,
            _loanDetails: [{ loanId: c.id, balance: 1320, selectedAmount: 660, selectedCharges }] }]
    });
    applyPayrollLoanSettlementBatch([emp], batch, { now: 150000 });
    expect(getBalance(c)).toBe(660);
    expect(undoPayrollLoanSettlementBatch([emp], batch.id, { now: 200000 }).voidedCount).toBe(1);
    expect(getBalance(c)).toBe(1320);
});

test.each(['perdón', 'interés', 'baja'])('otra separación respeta la decisión anterior (%s)', action => {
    const { emp, a, c } = manualPair(action === 'interés' ? 10 : 0);
    const other = clone(emp);
    undoConsolidation(emp, c.id, { at: 200000 });
    if (action === 'interés') {
        withTime(250000, () => voidAccountMovement(emp, { accountTxId: a.refinancings[0].accountTxId }, { at: 250000 }));
    } else if (action === 'baja') withTime(250000, () => writeOffLoan(emp, a.id));
    else closeLoanWithReason(emp, a.id, { reason: 'forgiven', at: 250000 });
    undoConsolidation(other, c.id, { at: 300000 });
    expect(getAccountSummary(emp).balance).toBe(action === 'interés' ? 1500 : 500);
    expectConflictBothWays(emp, other);
});

function mergeWithAnotherEmployee(local, incoming) {
    const { mergeIncomingEmployees, resetIncomingMergeBaseline } = require('../modules/services/EmployeesIncomingMerge.js');
    resetIncomingMergeBaseline();
    try {
        const next = { id: 'otro', name: 'Nuevo', loans: [] };
        const merged = mergeIncomingEmployees([local], [incoming, next]);
        expect(merged).toContainEqual(next);
        return merged.find(e => e.id === local.id);
    } finally { resetIncomingMergeBaseline(); }
}

test.each([0, 500])('una segunda separación equivalente deja sincronizar a todos (abono %i)', amount => {
    const { emp, c } = manualPair();
    if (amount) withTime(120000, () => recordPayment(emp, c.id, { amount, date: '2026-08-21' }));
    undoConsolidation(emp, c.id, { at: 200000 });
    const stale = clone(emp);
    restoreConsolidation(emp, c.id, { at: 300000 });
    undoConsolidation(emp, c.id, { at: 400000 });
    for (const pair of [[emp, stale], [stale, emp]]) {
        const merged = mergeWithAnotherEmployee(...pair);
        expect(getAccountSummary(merged).balance).toBe(1500 - amount);
        expect(merged.loans.flatMap(l => l.payments).filter(p => !p.voided)).toHaveLength(amount ? 1 : 0);
    }
});

test.each([[null], [{}]])('una entrada ausente no bloquea la actualización del resto (%j)', bad => {
    const valid = { id: 'válido', payments: [] };
    const damaged = { id: 'antiguo', loans: bad === null ? [null, valid] : bad };
    const other = { id: 'antiguo', loans: [valid] };
    for (const pair of [[damaged, other], [other, damaged]]) {
        const merged = mergeWithAnotherEmployee(...pair);
        expect(merged.loans.map(l => l.id)).toEqual(['válido']);
    }
});

test.each(['perdón', 'baja', 'interés'])('restaurar no puede deshacer una decisión en otro dispositivo (%s)', action => {
    const { emp, c } = manualPair();
    if (action === 'perdón') chargeFirstInstallment(emp, c, 120000);
    const refi = action === 'interés' && withTime(130000, () => refinanceLoan(emp, c.id, {
        interestRate: 10, date: '2026-08-20'
    }));
    const other = clone(emp);
    undoConsolidation(emp, c.id, { at: 200000 });
    if (action === 'perdón') closeLoanWithReason(other, c.id, { reason: 'forgiven', at: 250000 });
    if (action === 'baja') withTime(250000, () => writeOffLoan(other, c.id));
    if (refi) withTime(250000, () => voidRefinancing(other, c.id, refi.id));
    restoreConsolidation(emp, c.id, { at: 300000 });
    expect(getAccountSummary(other).balance).toBe(refi ? 1500 : 0);
    expectConflictBothWays(emp, other);
});

test.each(['nómina', 'manual', 'interés'])('un ciclo posterior comprobado incorpora el movimiento nuevo (%s)', action => {
    const { emp, c } = manualPair();
    undoConsolidation(emp, c.id, { at: 200000 });
    const stale = clone(emp);
    restoreConsolidation(emp, c.id, { at: 300000 });
    const batch = action === 'nómina' && chargeFirstInstallment(emp, c, 320000);
    if (action === 'manual') withTime(320000, () => recordPayment(emp, c.id, { amount: 500, date: '2026-08-22' }));
    if (action === 'interés') withTime(320000, () => refinanceLoan(emp, c.id, { interestRate: 10, date: '2026-08-22' }));
    undoConsolidation(emp, c.id, { at: 400000 });
    for (const pair of [[emp, stale], [stale, emp]]) {
        // The merge can share untouched payment records with its inputs.
        // Each direction must start before the other one's cancellation.
        const merged = mergeWithAnotherEmployee(...clone(pair));
        expect(getAccountSummary(merged).balance).toBe(action === 'interés' ? 1650 : 1000);
        if (batch) {
            expect(listPayrollLoanSettlementBatches([merged], { batchId: batch.id })[0].incomplete).toBe(false);
            expect(undoPayrollLoanSettlementBatch([merged], batch.id).voidedCount).toBe(1);
            expect(getAccountSummary(merged).balance).toBe(1500);
        }
    }
});

test('la segunda separación no autoriza borrar movimientos independientes en los orígenes', () => {
    const { emp, a, c } = manualPair();
    undoConsolidation(emp, c.id, { at: 200000 });
    const other = clone(emp);
    restoreConsolidation(emp, c.id, { at: 300000 });
    chargeFirstInstallment(emp, c, 320000);
    undoConsolidation(emp, c.id, { at: 400000 });
    withTime(350000, () => recordPayment(other, a.id, { amount: 800, date: '2026-08-20' }));
    expectConflictBothWays(emp, other);
});

test('una segunda separación con anulación se sincroniza con la restauración anterior intacta', () => {
    const { emp, c, batch, amount } = withTime(100000, () => make());
    withTime(120000, () => undoConsolidation(emp, c.id, { at: 120000 }));
    withTime(130000, () => restoreConsolidation(emp, c.id, { at: 130000 }));
    const stale = clone(emp);
    withTime(140000, () => undoConsolidation(emp, c.id, { at: 140000 }));
    withTime(150000, () => undoPayrollLoanSettlementBatch([emp], batch.id, { now: 150000 }));
    for (const pair of [[emp, stale], [stale, emp]]) {
        expect(summarize(mergeEmployees(...pair), batch.id)).toMatchObject({ balance: amount, batchVoid: true });
    }
});

test.each(['faltantes', 'duplicados'])('separar con identificadores %s no pierde un abono', damage => {
    const { emp, c } = manualPair();
    withTime(120000, () => recordPayment(emp, c.id, { amount: 300, date: '2026-08-22' }));
    withTime(130000, () => recordPayment(emp, c.id, { amount: 150, date: '2026-08-23' }));
    if (damage === 'faltantes') c.payments.forEach(p => { delete p.id; });
    else c.payments[1].id = c.payments[0].id;
    expect(getAccountSummary(emp).balance).toBe(1050);
    const before = JSON.stringify(emp);
    expect(() => undoConsolidation(emp, c.id, { at: 200000 })).toThrow(/identifica/i);
    expect(JSON.stringify(emp)).toBe(before);
});

test.each([[200000, false], [200001, false], [200000, true], [200001, true]])(
    'un desfase de reloj (%i, nómina %p) no mezcla la deuda y sus partes', (time, payroll) => {
        const { emp, c } = manualPair();
        if (payroll) chargeFirstInstallment(emp, c, time);
        else withTime(time, () => recordPayment(emp, c.id, { amount: 300, date: '2026-08-21' }));
        const stale = clone(emp);
        withTime(200000, () => undoConsolidation(emp, c.id, { at: 200000 }));
        for (const copy of [emp, stale]) expect(getAccountSummary(copy).balance).toBe(payroll ? 1000 : 1200);
        for (const pair of [[emp, stale], [stale, emp]]) {
            expect(() => mergeEmployees(...pair)).toThrow(/Conflicto de nómina/);
        }
    }
);

test('abonos manuales antiguos sin identificador conservan sus importes al sincronizar', () => {
    const emp = { id: 'e', loans: [{ id: 'a', payments: [{ amount: 100 }, { amount: 150 }] }] };
    const merged = mergeEmployees(emp, clone(emp));
    expect(merged.loans[0].payments.map(p => p.amount)).toEqual([100, 150]);
});

test('M04 causal sequence: restore then cancel and merge a stale converted copy',()=>{
 const {emp,c,batch,amount}=withTime(100000,()=>make());
 withTime(200000,()=>undoConsolidation(emp,c.id,{at:200000}));
 const stale=clone(emp);
 withTime(250000,()=>restoreConsolidation(emp,c.id,{at:250000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([emp],batch.id,{now:300000}));
 for(const merged of [mergeEmployees(emp,stale),mergeEmployees(stale,emp)]) {
  expect(summarize(merged,batch.id)).toMatchObject({balance:amount,batchVoid:true,activeConverted:0,activeOriginal:0});
 }
});

test('M05 transaction rejects a conflicting loan before any Firestore write', async ()=>{
 const {auth,runTransaction,setDoc}=require('../modules/data/firebase.js');
 const {EmployeeRepository}=require('../modules/services/EmployeeRepository.js');
 const {emp,c,batch}=withTime(100000,()=>make());const a=clone(emp),b=clone(emp);
 withTime(200000,()=>undoConsolidation(a,c.id,{at:200000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:300000}));
 const tx={get:jest.fn().mockResolvedValue({exists:()=>true,data:()=>b}),set:jest.fn()};
 const previousUser=auth.currentUser;auth.currentUser={uid:'synthetic'};
 runTransaction.mockImplementation(async(_db,operation)=>operation(tx));setDoc.mockClear();
 try {
  await expect(EmployeeRepository.saveOne(a,{mergeRemote:true})).rejects.toMatchObject({reason:'payroll-consolidation-conflict'});
  expect(tx.set).not.toHaveBeenCalled();expect(setDoc).not.toHaveBeenCalled();
 } finally {auth.currentUser=previousUser;}
});
test('M06 live sync notifies the conflict once, does not publish a partially merged state',()=>{
 const {EmployeesLiveSync}=require('../modules/services/EmployeesLiveSync.js');
 const {mergeIncomingEmployees,resetIncomingMergeBaseline}=require('../modules/services/EmployeesIncomingMerge.js');
 const {emp,c,batch}=withTime(100000,()=>make());const a=clone(emp),b=clone(emp);
 withTime(200000,()=>undoConsolidation(a,c.id,{at:200000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:300000}));
 let cb, state=[a];const notify=jest.fn();const save=JSON.stringify(state);
 EmployeesLiveSync.stop();resetIncomingMergeBaseline();
 try {
  EmployeesLiveSync.start({subscribe:fn=>{cb=fn;return ()=>{};},onApply:incoming=>{state=mergeIncomingEmployees(state,incoming);},onConflict:notify});
  cb([b]);cb([b]);
  expect(JSON.stringify(state)).toBe(save);expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0][0]).toMatchObject({reason:'payroll-consolidation-conflict'});
 } finally {EmployeesLiveSync.stop();resetIncomingMergeBaseline();}
});
