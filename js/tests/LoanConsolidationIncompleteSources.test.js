import { LoanAccountDetail } from '../modules/features/loans/LoanAccountView.js';
import { createLoan, consolidateLoans } from '../modules/features/loans/LoansService.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { undoConsolidation, previewUndoConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { prepareLoanEmployees } from '../modules/features/loans/LoanPortfolio.js';

function fixture() {
    const emp={id:'e',name:'Empleado de prueba',loans:[]};
    const a=createLoan(emp,{principal:1000,interestRate:0,startDate:'2026-08-02'});
    const b=createLoan(emp,{principal:500,interestRate:0,startDate:'2026-08-03'});
    const { consolidatedLoan:c }=consolidateLoans(emp,{loanIds:[a.id,b.id],installmentCount:1,interestRate:0,startDate:'2026-08-10'});
    return {emp,a,b,c};
}

test.each([
    ['falta una fuente', ({emp,b})=>{emp.loans=emp.loans.filter(l=>l.id!==b.id);}],
    ['faltan ambas fuentes', ({emp,c})=>{emp.loans=[c];}],
    ['ID de fuente repetido', ({c,a})=>{c.consolidatedFromLoanIds=[a.id,a.id];}],
    ['dos préstamos con el mismo ID', ({emp,b})=>{emp.loans.push({...b});}],
    ['referencia al propio consolidado', ({c,a})=>{c.consolidatedFromLoanIds=[a.id,c.id];}]
])('%s: no se separa el grupo ni se altera el saldo',(_label, damage)=>{
    const f=fixture(); damage(f);
    const before=JSON.stringify(f.emp);
    const balance=getAccountSummary(f.emp).balance;
    expect(()=>previewUndoConsolidation(f.emp,f.c.id)).toThrow(/origen.*incomplet|incomplet.*origen/i);
    expect(()=>undoConsolidation(f.emp,f.c.id,{at:Date.now()+1000})).toThrow(/origen.*incomplet|incomplet.*origen/i);
    expect(JSON.stringify(f.emp)).toBe(before);
    expect(getAccountSummary(f.emp).balance).toBe(balance);
});

test('la cartera no proyecta una separación parcial; mantiene el saldo y muestra revisión',()=>{
    const {emp,b}=fixture();
    emp.loans=emp.loans.filter(l=>l.id!==b.id);
    const before=JSON.stringify(emp), balance=getAccountSummary(emp).balance;
    const projected=prepareLoanEmployees([emp]);
    expect(projected.reviewCount).toBe(1);
    expect(getAccountSummary(projected.employees[0]).balance).toBe(balance);
    expect(JSON.stringify(emp)).toBe(before);
});

test('grupo completo se separa sin cambiar el total',()=>{
    const {emp,c}=fixture();
    const balance=getAccountSummary(emp).balance;
    undoConsolidation(emp,c.id,{at:Date.now()+1000});
    expect(getAccountSummary(emp).balance).toBe(balance);
});

test('al abrir un grupo incompleto se ve el motivo y no la acción de deshacer',()=>{
    const {emp,b}=fixture();
    emp.loans=emp.loans.filter(l=>l.id!==b.id);
    const html=LoanAccountDetail(emp);
    expect(html).toContain('préstamos de origen incompletos');
    expect(html).not.toContain('data-arg="unconsolidate"');
});

test('al llegar la fuente ausente se vuelve a permitir la separación y el caché se actualiza',()=>{
    const {emp,b,c}=fixture();
    emp.loans=emp.loans.filter(l=>l.id!==b.id);
    expect(prepareLoanEmployees([emp]).reviewCount).toBe(1);
    emp.loans.push(b);
    expect(prepareLoanEmployees([emp]).reviewCount||0).toBe(0);
    expect(LoanAccountDetail(emp)).toContain('data-arg="unconsolidate"');
    const balance=getAccountSummary(emp).balance;
    undoConsolidation(emp,c.id,{at:Date.now()+1000});
    expect(getAccountSummary(emp).balance).toBe(balance);
});
