import { patchPositions, patchDays, proposal, patchSummary } from './RevisionesPanels.js';
import { updateReviewDecisions } from '../../features/attendance/RevisionesImportService.js';
import { batchRows, canConfirm, daysOf, groupPositions } from '../../features/attendance/RevisionesWorkspace.js';
import { formatDay, employeeName } from './RevisionesViewUtils.js';

const actions = { local: 'Conservar SA', pending: 'Dejar pendiente', remote: 'Usar Revisiones', manual: 'Editar asistencia' };

export class RevisionesWorkspaceController {
    constructor(owner) {
        this.owner = owner;
        this.view = 'list';
        this.byDay = false;
        this.groups = [];
        this.days = [];
        this.search = '';
        this.marked = new Set();
        this.mode = 'pending';
        this.history = [];
        this.redo = [];
    }

    get needsDate() {
        return (this.byDay || this.view === 'days') && !this.owner.confirmed.size;
    }

    refresh() {
        const s = this.owner;
        this.days = daysOf(s.rows);
        this.dayMap = new Map(this.days.map(day => [day.date, day]));
        this.groups = groupPositions(s.plan, s.choices, s.local);
        this.groupMap = new Map(this.groups.map(g => [g.employeeId, g]));
        this.group = this.groupMap.get(this.person) || this.groups[0];
        if (this.person !== this.group?.employeeId) this.marked.clear();
        this.person = this.group?.employeeId;
        if (!this.group && this.view === 'positions') this.view = 'list';
        for (const date of s.confirmed) {
            if (!this.days.some(d => d.date === date && canConfirm(d))) s.confirmed.delete(date);
        }
    }

    start() {
        const group = this.groups.find(g => g.pending >= 2);
        if (group) this.selectPerson(group.employeeId, false);
    }

    selectPerson(id, render = true) {
        this.person = id;
        this.group = this.groups.find(g => g.employeeId === id);
        this.view = 'positions';
        this.clearBatch();
        if (render) this.owner._showEmployee();
    }

    clearBatch() {
        this.marked.clear();
        this.mode = 'pending';
        this.proposal = null;
    }

    navigate(view, filter = '', date = '', inspect = '') {
        const s = this.owner;
        s.cloudAction = null;
        this.view = view;
        this.clearBatch();
        this.inspect = inspect;
        s.query = '';
        s.filter = filter;
        s.dateFilter = date;
        s.page = 0;
        s.preview = s.included = false;
        s._render();
    }

    commit(label, changes, confirmed = null, focusKey) {
        const s = this.owner;
        const entries = [];
        const dates = new Set(confirmed ?? s.confirmed);
        for (const [key, choice] of changes) {
            const prev = s.choices.get(key) || null;
            if (JSON.stringify(choice) === JSON.stringify(prev)) continue;
            entries.push({ key, prev, choice });
            dates.delete(key.slice(-10));
        }
        if (!entries.length && !confirmed) return s._render(focusKey, true);
        const action = { label, entries, before: [...s.confirmed], after: [...dates] };
        this.redo = [];
        this.history.push(action);
        if (this.history.length > 100) this.history.shift();
        this.execute(action, false, focusKey);
    }

    execute(action, revert, focusKey) {
        const s = this.owner;
        for (const { key, prev, choice } of action.entries) {
            const value = revert ? prev : choice;
            if (value) s.choices.set(key, value);
            else s.choices.delete(key);
        }
        s.confirmed = new Set(revert ? action.before : action.after);
        const changed = action.entries.map(({ key }) => [key, s.choices.get(key)]);
        const updates = updateReviewDecisions(s.plan, changed, s.response.saProjectId);
        const count = group => group === 'toApply' ? 'ready' : group;
        for (const { item, group } of updates) {
            const row = s.rowByItem.get(item);
            const day = this.dayMap.get(item.date);
            day[count(row.group)]--;
            day[count(group)]++;
            row.group = group;
        }
        // Las fichas y fechas son estables mientras no cambie la consulta.
        const partial = { review: updates.map(u => u.item), conflicts: updates.filter(u => u.group === 'conflicts').map(u => u.item) };
        for (const patch of groupPositions(partial, s.choices, s.local)) {
            const group = this.groupMap.get(patch.employeeId);
            for (const row of patch.rows) {
                const current = group.rows.find(r => r.item === row.item);
                group.pending += Number(row.unresolved) - Number(current.unresolved);
                Object.assign(current, row);
            }
        }
        for (const date of s.confirmed) if (!canConfirm(this.dayMap.get(date))) s.confirmed.delete(date);
        this.clearBatch();
        s.persist();
        if (!patchPositions(s, changed) && !patchDays(s) && !s._patchList(updates)) s._render(focusKey, true);
    }

    choose(key, choice) {
        const item = this.owner.plan.review.find(i => i.key === key);
        if (!item) return;
        const label = choice ? actions[choice.action] : 'Quitar decisión';
        this.commit(label + ' · ' + employeeName(item) + ' · ' + formatDay(item.date), [[key, choice]], null, key);
    }

    propose(label, changes, ask = true) {
        if (!changes.length) return;
        if (!ask) return this.commit(label, changes);
        this.proposal = { label, changes };
        const root = this.owner.modal.element;
        const footer = root.querySelector('.rv-footer');
        this.trigger = document.activeElement;
        root.querySelector('.modal-body').setAttribute('inert', '');
        footer.classList.add('rv-proposal');
        footer.innerHTML = String(proposal(this.proposal));
        footer.querySelector('[data-cancel-batch]').focus({ preventScroll:true });
    }

    closeProposal() {
        const root = this.owner.modal.element;
        root.querySelector('.modal-body').removeAttribute('inert');
        root.querySelector('.rv-footer').classList.remove('rv-proposal');
        this.proposal = null;
        patchSummary(this.owner);
        this.trigger?.focus({ preventScroll:true });
        this.trigger = null;
    }

    batch(btn) {
        const { group, marked, mode } = this;
        const targets = batchRows(group, marked, mode);
        const name = group.employee.name;
        if (btn.hasAttribute('data-clear-employee')) {
            const rows = group.rows.filter(r => r.choice && (!marked.size || marked.has(r.item.key)));
            return this.propose('Desmarcar · ' + name, rows.map(r => [r.item.key, null]));
        }
        if (btn.hasAttribute('data-hints')) {
            const rows = targets.filter(r => r.suggestion);
            return this.propose('Aceptar sugerencias · ' + name, rows.map(r =>
                [r.item.key, { action: 'remote', positionId: r.suggestion.positionId }]), false);
        }
        const job = group.jobs.find(j => String(j.id) === btn.dataset.batch);
        if (!job) return;
        const changes = targets.map(r => [r.item.key, { action: 'remote', positionId: String(job.id) }]);
        this.propose('Asignar ' + job.name + ' · ' + name, changes,
            targets.some(r => !r.eligible || this.owner.confirmed.has(r.item.date)));
    }

    cell(btn) {
        const row = this.group.rows.find(r => r.item.key === btn.dataset.cell);
        if (!row || row.review) return;
        const { key, jobs, date } = row.item;
        const job = jobs.find(j => String(j.id) === btn.dataset.job);
        if (!job) return;
        const undo = btn.getAttribute('aria-pressed') === 'true' && row.item.record.positionHours.length === 1;
        const choice = undo ? null : { action: 'remote', positionId: String(job.id) };
        const label = (undo ? 'Desmarcar' : 'Asignar ' + job.name) + ' · ' + employeeName(row.item) + ' · ' + formatDay(date);
        if (row.item.manual || row.choice?.parts?.length > 1 || this.owner.confirmed.has(date)) {
            return this.propose(label, [[key, choice]]);
        }
        this.commit(label, [[key, choice]], null, key);
    }

    confirm(date) {
        const confirmed = new Set(this.owner.confirmed);
        const undo = confirmed.has(date);
        if (!date) {
            for (const day of this.days.filter(canConfirm)) confirmed.add(day.date);
        } else if (undo) confirmed.delete(date);
        else if (this.days.some(d => d.date === date && canConfirm(d))) confirmed.add(date);
        else return;
        this.byDay = true;
        this.commit(date ? (undo ? 'Reabrir ' : 'Confirmar ') + formatDay(date) : 'Confirmar días resueltos', [], confirmed);
    }

    mark(control) {
        const key = control.dataset.mark;
        if (control.checked) this.marked.add(key);
        else this.marked.delete(key);
        patchPositions(this.owner, []);
    }

    handle(btn) {
        const s = this.owner, d = btn.dataset;
        if (d.rvView) this.navigate(d.rvView);
        else if ('allReady' in d && !s.confirmed.size) {
            this.byDay = false;
            this.navigate('list', 'toApply');
        } else if (d.person) this.selectPerson(d.person);
        else if ('nextEmployee' in d) {
            const index = this.groups.indexOf(this.group);
            const next = [...this.groups.slice(index + 1), ...this.groups.slice(0, index)].find(g => g.pending);
            this.search = '';
            if (next) this.selectPerson(next.employeeId);
        } else if (d.inspect) this.navigate('list', '', '', d.inspect);
        else if (d.dayReview) this.navigate('list', '', d.dayReview);
        else if ('confirmDay' in d) this.confirm(d.confirmDay);
        else if (d.scope || 'resetMarks' in d) {
            this.marked.clear();
            this.mode = d.scope || 'pending';
            patchPositions(s, []);
        } else if (d.cell) this.cell(btn);
        else if (d.batch || 'clearEmployee' in d || 'hints' in d) this.batch(btn);
        else if ('cancelBatch' in d) {
            this.closeProposal();
        } else if ('acceptBatch' in d && this.proposal) {
            const { label, changes } = this.proposal;
            this.closeProposal();
            this.commit(label, changes);
        } else if ('undoReview' in d && this.history.length) {
            const step = this.history.pop();
            this.redo.push(step);
            this.execute(step, true);
        } else if ('redoReview' in d && this.redo.length) {
            const step = this.redo.pop();
            this.history.push(step);
            this.execute(step, false);
        } else return false;
        return true;
    }
}
