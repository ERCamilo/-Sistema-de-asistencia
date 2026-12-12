// Shared guard for local deletion and offline merge. A voided payment is
// still audit evidence. Scheduled installments alone are not a payment.
export function hasLoanFinancialHistory(loan,employee=null){
    if(!loan)return false;
    return ['payments','refinancings','edits','closureHistory','consolidatedFromLoanIds'].some(key=>
        Array.isArray(loan[key])&&loan[key].length>0)||
        !!(loan.closure||loan.consolidatedIntoLoanId||loan.deletionConflict||loan.contractConflict)||
        (employee?.loans||[]).some(other=>other.consolidatedIntoLoanId===loan.id||
            (other.consolidatedFromLoanIds||[]).includes(loan.id));
}

export function assertLoanDeletionAllowed(loan,employee){
    if(hasLoanFinancialHistory(loan,employee)){
        throw Object.assign(Error('Este préstamo conserva historial financiero. No se puede eliminar; revisa sus abonos y relaciones antes de resolverlo.'),{code:'failed-precondition'});
    }
}

export function assertLoanContractResolved(loan){
    if(loan?.contractConflict)throw Object.assign(Error('El contrato del préstamo está pendiente de revisión. No se puede modificar ni cobrar hasta resolverlo.'),{code:'failed-precondition'});
}
