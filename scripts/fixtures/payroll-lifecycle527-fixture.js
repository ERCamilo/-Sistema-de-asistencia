export function employees(project = 'fiction-work') {
    return Array.from({length: 8}, (_, i) => ({
        id: 'fiction-employee-' + i, number: String(i+1), name: 'Ficticia ' + i, projectId: project,
        loans: [{ id: 'loan-' + i, projectId: project, concept: 'Botas', principal: 100, total: 100,
            status: 'active', installmentMode: 'lump', payments: [], startDate: '2026-08-01', createdAt: 1 }]
    }));
}
export function rows(people, { bonus = 0, amount = 100 } = {}) {
    return people.map((e,i) => ({ id:i+1, nombre:e.name, monto:1100+bonus-amount, _brutoOriginal:1100,
        _bonuses:bonus, _deductions:0, _loans:amount, _employeeId:e.id, _employeeName:e.name,
        _employeePosition:'Operador', _number:e.number, _loanDetails:[{loanId:e.loans[0].id, concept:'Botas',
            installmentMode:'single', balance:100, selectedAmount:amount, selectedCharges:[{kind:'lump', amount:100, dueDate:'2026-08-01'}]}] }));
}
