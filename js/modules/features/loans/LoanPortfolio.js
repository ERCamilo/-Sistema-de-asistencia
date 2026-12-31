import { loanDataKey } from './LoanDataKey.js';
import { readLoanEmployee } from './LoanChronology.js';
import { isFinancialLoan, isPayrollLoanPayment } from './LoanReadPolicy.js';
/**
 * 📒 LoanPortfolio — cifras de la pantalla principal de Préstamos.
 *
 * Todo sale de reproducir cada préstamo (LoanTimeline: interés primero).
 * Los préstamos anulados son errores de registro y no entran en ninguna cifra.
 *
 *   Por cobrar     saldo de los préstamos abiertos (capital + interés; el
 *                  interés pendiente se reparte en inicial / refinanciamientos
 *                  de forma estimada: los abonos cubren primero el más viejo).
 *   Interés ganado interés cobrado, de un total = cobrado + interés por cobrar.
 *   Cobrado        todo lo abonado (capital + interés + pagado de más).
 *   Prestado       capital entregado; % que ya se devolvió.
 *
 * prepareLoanEmployees() lee los datos como si ya se hubieran deshecho las
 * consolidaciones y completado los datos viejos (sobre una copia), para que la
 * pantalla no muestre «Prestado» inflado ni préstamos sin nómina de cobro
 * mientras alguien no aplique esos pasos de verdad.
 */

import { LOAN_STATUS, round2, getActiveLoanTerms } from './LoansService.js';
import { replayLoan, buildTimeline } from './LoanTimeline.js';
import { getAccountSummary } from './LoanAccount.js';
import { findConsolidations, undoConsolidation, consolidationUndoOrder, consolidationReviewReason } from './LoanConsolidationUndo.js';
import { planLoanBackfill, applyLoanBackfill } from './LoanDataBackfill.js';

const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const counts = isFinancialLoan;

let _cache = { key: null, value: null };

/** Firma de los datos de préstamos: cualquier abono, refinanciamiento o cambio la cambia (para cachés). */
export function loanDataSignature(employees = []) {
    return loanDataKey(employees);
}

/** Copia de los empleados con consolidaciones deshechas y datos completados (solo para mostrar). */
export function prepareLoanEmployees(employees = [], payPeriod = null) {
    const key = JSON.stringify([payPeriod, loanDataSignature(employees)]);
    if (_cache.key === key) return _cache.value;
    const needsUndo = employees.some(emp => findConsolidations(emp).length);
    const needsFill = planLoanBackfill(employees, payPeriod).total > 0;
    if (!needsUndo && !needsFill) {
        const value = { employees: employees.map(readLoanEmployee), virtual: false };
        _cache = { key, value };
        return value;
    }
    const copy = JSON.parse(JSON.stringify(employees));
    let reviewCount = 0;
    for (const emp of copy) {
        // If a group cannot be split safely, show it as a single loan.
        // Leave its closed sources out of this view to avoid counting them twice.
        const grouped = new Set();
        for (const { loan, sources } of consolidationUndoOrder(emp)) {
            const nested = grouped.has(loan);
            if (nested || consolidationReviewReason(loan, emp.loans)) {
                if (!nested) reviewCount++;
                for (const source of sources) {
                    if (String(source.consolidatedIntoLoanId) === String(loan.id)) grouped.add(source);
                }
                continue;
            }
            undoConsolidation(emp, loan.id, { at: 0, projectScope: { enabled: false } });
        }
        if (grouped.size) emp.loans = emp.loans.filter(loan => !grouped.has(loan));
    }
    applyLoanBackfill(copy, payPeriod, { at: 0 });
    const value = { employees: copy.map(readLoanEmployee), virtual: true, undone: needsUndo, filled: needsFill, reviewCount };
    _cache = { key, value };
    return value;
}

function initialInterest(loan) {
    const terms = getActiveLoanTerms({ ...loan, refinancings: [] });
    return terms.interestIncluded ? 0 : round2(terms.principal * terms.interestRate / 100);
}

/**
 * Resumen de cartera.
 * @returns {{ porCobrar, quienDebeMas, interesGanado, cobrado, prestado }}
 */
export function computePortfolioSummary(employees = []) {
    let capital = 0, interest = 0, refiPending = 0, loansOpen = 0, people = 0;
    let lent = 0, capitalBack = 0, interestBack = 0, interestTotal = 0, refiTotal = 0, paidAll = 0, excess = 0, forgiven = 0;
    let collectedInit = 0, forgivenInterest = 0, viaPayroll = 0, viaDirect = 0, loansCounted = 0, voidedCount = 0, voidedAmount = 0;
    let inactiveDebt = 0, inactivePeople = 0;
    let firstPayment = null;
    const ranking = [];
    const undatedClosures = [];
    const unexplainedClosures = [];
    for (const rawEmployee of employees) {
        const emp = readLoanEmployee(rawEmployee);
        const summary = getAccountSummary(emp);
        if (summary.balance > 0.004) {
            people++;
            loansOpen += summary.count;
            capital += summary.capital;
            interest += summary.interest;
            let empRefi = 0;
            for (const item of summary.loans) {
                const refi = (item.loan.refinancings || []).filter(r => !r.voided).reduce((t, r) => t + Number(r.interestAmount || 0), 0);
                const pend = Math.min(item.interest, Math.max(0, refi));
                refiPending += pend;
                empRefi += pend;
            }
            if (emp.active === false) { inactiveDebt += summary.balance; inactivePeople++; }
            ranking.push({ emp, balance: summary.balance, capital: summary.capital, interest: round2(summary.interest - empRefi), refi: round2(empRefi), active: emp.active !== false });
        }
        for (const loan of emp.loans || []) {
            if (!counts(loan)) {
                // Un consolidado deshecho no es un error de registro: sus préstamos ya cuentan por separado.
                if (loan.consolidationUndone) continue;
                voidedCount++;
                voidedAmount += Number(getActiveLoanTerms({ ...loan, refinancings: [] }).principal || 0);
                continue;
            }
            loansCounted++;
            lent += Number(getActiveLoanTerms({ ...loan, refinancings: [] }).principal || 0);
            const initInt = initialInterest(loan);
            interestTotal += initInt;
            let loanInterestBack = 0;
            for (const p of loan.payments || []) {
                if (p.voided || p.adjustment) continue;
                const viaNomina = isPayrollLoanPayment(p);
                if (viaNomina) viaPayroll += Number(p.amount || 0); else viaDirect += Number(p.amount || 0);
            }
            for (const r of loan.refinancings || []) if (!r.voided) { interestTotal += Number(r.interestAmount || 0); refiTotal += Number(r.interestAmount || 0); }
            const replay = replayLoan(loan);
            if (replay.closure?.undated) undatedClosures.push({ employeeId: emp.id, loanId: loan.id, number: loan.number });
            if (replay.closure && !loan.closure?.reason) unexplainedClosures.push({
                employeeId: emp.id, loanId: loan.id, number: loan.number,
                amount: round2(replay.closure.capital + replay.closure.interest)
            });
            capitalBack += replay.collected.capital;
            interestBack += replay.collected.interest;
            loanInterestBack = replay.collected.interest;
            excess += replay.credit;
            paidAll += (loan.payments || []).filter(p=>!p.voided).reduce((t,p)=>t+Number(p.amount||0),0);
            if (replay.closure) {
                forgiven += replay.closure.capital;
                forgivenInterest += replay.closure.interest;
            }
            for (const step of replay.steps) if (step.kind === 'payment' && (!firstPayment || step.date < firstPayment)) firstPayment=step.date;
            // Estimado: los abonos cubren primero el interés inicial y después el de refinanciamientos.
            collectedInit += Math.min(Math.max(0, loanInterestBack), initInt);
        }
    }
    ranking.sort((a, b) => b.balance - a.balance);
    const balance = round2(capital + interest);
    return {
        undatedClosures,
        unexplainedClosures,
        porCobrar: {
            total: balance, capital: round2(capital), interest: round2(interest),
            interestInitial: round2(interest - refiPending), interestRefi: round2(refiPending),
            people, loans: loansOpen, inactive: round2(inactiveDebt), inactivePeople
        },
        quienDebeMas: ranking.slice(0, 5),
        // «de $X en total» = cobrado + por cobrar (lo perdonado y lo cubierto con pagos de más no entra).
        interesGanado: {
            collected: round2(interestBack), total: round2(interestBack + interest), generated: round2(interestTotal), fromRefi: round2(refiTotal),
            collectedInit: round2(collectedInit), collectedRefi: round2(interestBack - collectedInit), forgiven: round2(forgivenInterest)
        },
        cobrado: {
            total: round2(paidAll), capital: round2(capitalBack), interest: round2(interestBack), excess: round2(excess), since: firstPayment,
            payroll: round2(viaPayroll), direct: round2(viaDirect)
        },
        prestado: {
            total: round2(lent), returned: round2(capitalBack), pctReturned: lent > 0 ? capitalBack / lent : 0, forgiven: round2(forgiven),
            loans: loansCounted, voided: voidedCount, voidedAmount: round2(voidedAmount)
        }
    };
}

/** Cambio mensual; puede reutilizar la línea de tiempo financiera de la pantalla. */
export function computeMonthChange(employees = [], today, timeline = null) {
    timeline ||= buildTimeline(employees.flatMap(emp => (emp.loans || []).map(loan => ({ employeeId: emp.id, loan }))), { financialOnly: true });
    const monthStart = `${today.slice(0, 7)}-01`;
    const before = timeline.days.filter(d => d.date < monthStart).at(-1)?.result || 0;
    const now = timeline.days.filter(d => d.date <= today).at(-1)?.result || 0;
    return { month: MONTHS_LONG[Number(today.slice(5, 7)) - 1], from: round2(before), to: round2(now), change: round2(now - before) };
}
