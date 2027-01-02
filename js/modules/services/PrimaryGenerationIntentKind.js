// A distinct kind prevents an older legacy dispatcher from interpreting a
// generation-bound payload as a normal daily/mirror/entity write.
export const PRIMARY_GENERATION_INTENT_KIND='primaryGenerationIntentV1';
export const PRIMARY_GENERATION_ORIGINAL_KINDS=Object.freeze([
    'mirror','daily','entities','settings','delete','loanLedger',
    'payrollClosure','payrollRecoveredClosure','payrollClosureBundle'
]);
export function isProtectedPrimaryIntent(row){
    return !!row&&(row.kind===PRIMARY_GENERATION_INTENT_KIND||
        Object.prototype.hasOwnProperty.call(row,'primaryIntent'));
}
export function isKnownPrimaryOriginalKind(kind){return PRIMARY_GENERATION_ORIGINAL_KINDS.includes(kind);}
