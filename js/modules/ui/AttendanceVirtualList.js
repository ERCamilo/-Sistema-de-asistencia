import { DOMDiff } from '../utils/DOMDiff.js';

const MIN_EMPLOYEES = 240;
const BUFFER_ROWS = 8;
const REFILL_MARGIN = 2;
const GAP = 6;

export function virtualAttendanceEligible({ count, columns, desktop, supported }) {
    return desktop && supported && columns === 2 && count >= MIN_EMPLOYEES;
}

export function virtualAttendanceOffsets(count, heights, estimate) {
    const offsets = [0];
    for (let i = 0; i < count; i++) offsets.push(offsets[i] + (heights.get(i) ?? estimate) + GAP);
    return offsets;
}

export function virtualAttendanceRange(offsets, scrollTop, viewport, buffer = BUFFER_ROWS) {
    const count = offsets.length - 1;
    let first = 0;
    while (first < count - 1 && offsets[first + 1] <= scrollTop) first++;
    let last = first;
    while (last < count && offsets[last] < scrollTop + viewport) last++;
    return { start: Math.max(0, first - buffer), end: Math.min(count, last + buffer), first };
}

function spacer(side, height) {
    return `<div class="att-virtual-spacer" data-virtual-side="${side}" data-height="${Math.max(0, Math.round(height))}" aria-hidden="true"></div>`;
}

function rangeHTML(model, range, offsets) {
    return spacer('top', Math.max(0, offsets[range.start] - GAP))
        + model.renderRows(model.employees.slice(range.start * 2, range.end * 2))
        + spacer('bottom', Math.max(0, offsets.at(-1) - offsets[range.end] - GAP));
}

class AttendanceVirtualList {
    constructor({ onMount = () => {}, onModeChange = () => {} } = {}) {
        this.model = null;
        this.heights = new Map();
        this.range = null;
        this.offsets = [];
        this.full = false;
        this.list = null;
        this.observer = null;
        this.frame = 0;
        this.width = 0;
        this.dirty = true;
        this.estimate = 124;
        this.estimateReady = false;
        this.onMount = onMount;
        this.onModeChange = onModeChange;
        this.onScroll = this.onScroll.bind(this);
        this.onKey = this.onKey.bind(this);
        this.update = this.update.bind(this);
        this.markDirty = this.markDirty.bind(this);
    }

    eligible(input) {
        return virtualAttendanceEligible({
            count: input.employees.length, columns: input.columns,
            desktop: window.matchMedia?.('(min-width: 1024px) and (min-height: 600px)').matches,
            supported: typeof ResizeObserver !== 'undefined' && globalThis.CSS?.supports?.('height', 'attr(data-height px, 0px)')
        });
    }

    prepare(input) {
        const key = JSON.stringify([input.scope, input.date, input.compact, window.innerWidth, input.employees.map(e => e.id)]);
        const same = this.model?.key === key;
        if (!same) {
            this.heights = new Map();
            this.estimate = input.compact ? 66 : 124;
            this.estimateReady = false;
        }
        this.model = { ...input, key, available: this.eligible(input) };
        if (!this.model.available || this.full) return { active: false, available: this.model.available };
        this.offsets = virtualAttendanceOffsets(Math.ceil(input.employees.length / 2), this.heights, this.estimate);
        const existing = document.getElementById('day-view-list');
        const scroll = existing?.scrollTop || 0;
        const viewport = existing?.clientHeight || window.innerHeight;
        const visible = virtualAttendanceRange(this.offsets, scroll, viewport, 0);
        if (!same || !this.range || !existing?.classList.contains('att-virtual-list')
            || visible.start < this.range.start || visible.end > this.range.end) {
            this.range = virtualAttendanceRange(this.offsets, scroll, viewport);
        }
        return { active: true, available: true, html: rangeHTML(this.model, this.range, this.offsets) };
    }

    disconnect() {
        if (this.frame) cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.observer?.disconnect();
        this.observer = null;
        this.list?.removeEventListener('scroll', this.onScroll);
        this.list?.removeEventListener('keydown', this.onKey);
        this.list = null;
    }

    showAll() {
        if (!this.model?.available || this.full) return;
        this.full = true;
        if (this.list?.isConnected) {
            const anchor = this.model.employees[virtualAttendanceRange(this.offsets, this.list.scrollTop, this.list.clientHeight, 0).first * 2];
            const anchorNode = anchor && document.getElementById('emp-row-' + anchor.id);
            const relativeTop = anchorNode ? anchorNode.offsetTop - this.list.scrollTop : null;
            const all = { start: 0, end: Math.ceil(this.model.employees.length / 2) };
            this.patchWindow(all);
            this.list.querySelector('[data-virtual-side="top"]')?.remove();
            this.list.querySelector('[data-virtual-side="bottom"]')?.remove();
            this.list.classList.remove('att-virtual-list');
            if (anchorNode && relativeTop !== null) this.list.scrollTop = anchorNode.offsetTop - relativeTop;
            this.disconnect();
        }
        this.onModeChange();
    }

    toggle() {
        if (!this.full) { this.showAll(); return; }
        this.full = false;
        this.onModeChange();
    }

    onKey(event) {
        if (event.key === 'Tab') this.showAll();
    }

    onScroll() {
        if (!this.list || !this.range || this.full) return;
        const visible = virtualAttendanceRange(this.offsets, this.list.scrollTop, this.list.clientHeight, 0);
        // A thumb drag or End can jump past the entire mounted window.
        // Refill immediately rather than painting a whole empty viewport.
        if (visible.start >= this.range.end || visible.end <= this.range.start) {
            if (this.frame) cancelAnimationFrame(this.frame);
            this.update();
        } else this.schedule();
    }

    schedule() {
        if (!this.frame) this.frame = requestAnimationFrame(this.update);
    }

    markDirty() {
        this.dirty = true;
        this.schedule();
    }

    observeRows() {
        this.observer?.disconnect();
        this.observer?.observe(this.list);
        for (const row of this.list.querySelectorAll(':scope > .employee-row')) this.observer?.observe(row);
    }

    mount() {
        const next = document.getElementById('day-view-list');
        this.disconnect();
        if (!next?.classList.contains('att-virtual-list') || this.full) return;
        this.list = next;
        this.width = this.list.clientWidth;
        this.observer = new ResizeObserver(this.markDirty);
        this.dirty = true;
        this.observeRows();
        this.list.addEventListener('scroll', this.onScroll, { passive: true });
        this.list.addEventListener('keydown', this.onKey);
        this.schedule();
    }

    measure() {
        const rows = Array.from(this.list.querySelectorAll(':scope > .employee-row'));
        if (this.list.clientWidth !== this.width) {
            this.width = this.list.clientWidth;
            this.heights.clear();
            this.estimateReady = false;
        }
        for (let i = 0; i < rows.length; i += 2) {
            const height = Math.max(rows[i].offsetHeight, rows[i + 1]?.offsetHeight || 0);
            if (height > 0) this.heights.set(this.range.start + i / 2, height);
        }
        if (!this.estimateReady && this.heights.size) {
            const values = [...this.heights.values()].sort((a, b) => a - b);
            this.estimate = values[Math.floor(values.length / 2)];
            this.estimateReady = true;
        }
    }

    patchWindow(next) {
        const desired = this.model.employees.slice(next.start * 2, next.end * 2);
        const ids = new Set(desired.map(e => 'emp-row-' + e.id));
        const old = new Map(Array.from(this.list.querySelectorAll(':scope > .employee-row')).map(row => [row.id, row]));
        const focused = document.activeElement?.closest('.employee-row');
        if (focused && this.list.contains(focused) && !ids.has(focused.id)) {
            // A keyboard user's focused control must never disappear. Pointer
            // scrolling can move focus to the stable list region instead.
            if (document.activeElement.matches(':focus-visible')) { this.showAll(); return false; }
            this.list.focus({ preventScroll: true });
        }
        for (const [id, row] of old) if (!ids.has(id)) row.remove();
        const bottom = this.list.querySelector('[data-virtual-side="bottom"]');
        let cursor = this.list.querySelector('[data-virtual-side="top"]').nextElementSibling;
        const missing = desired.filter(emp => !old.has('emp-row-' + emp.id));
        const scratch = document.createElement('div');
        if (missing.length) DOMDiff.apply(scratch, this.model.renderRows(missing));
        const inserted = new Map(Array.from(scratch.children).map(row => [row.id, row]));
        for (const emp of desired) {
            const id = 'emp-row-' + emp.id;
            const row = old.get(id) || inserted.get(id);
            if (row !== cursor) this.list.insertBefore(row, cursor || bottom);
            cursor = row.nextElementSibling;
        }
        this.observeRows();
        this.onMount();
        return true;
    }

    updateSpacer(side, height) {
        const node = this.list.querySelector(`[data-virtual-side="${side}"]`);
        const value = String(Math.max(0, Math.round(height)));
        if (node.dataset.height !== value) node.dataset.height = value;
    }

    update() {
        this.frame = 0;
        if (!this.list?.isConnected || !this.model?.available || this.full) return;
        if (!this.eligible(this.model)) { this.showAll(); return; }
        const scrollTop = this.list.scrollTop;
        const viewport = this.list.clientHeight;
        const visible = virtualAttendanceRange(this.offsets, scrollTop, viewport, 0);
        let top = scrollTop;
        if (this.dirty) {
            this.dirty = false;
            const oldOffset = this.offsets[visible.first];
            this.measure();
            this.offsets = virtualAttendanceOffsets(Math.ceil(this.model.employees.length / 2), this.heights, this.estimate);
            top = Math.max(0, top + this.offsets[visible.first] - oldOffset);
        }
        const now = virtualAttendanceRange(this.offsets, top, viewport, 0);
        const count = this.offsets.length - 1;
        const needsRefill = (this.range.start > 0 && now.start - this.range.start < REFILL_MARGIN)
            || (this.range.end < count && this.range.end - now.end < REFILL_MARGIN);
        if (needsRefill) {
            const next = virtualAttendanceRange(this.offsets, top, viewport);
            if (next.start !== this.range.start || next.end !== this.range.end) {
                if (!this.patchWindow(next)) return;
                this.range = next;
                this.dirty = true;
                this.schedule();
            }
        }
        this.updateSpacer('top', this.offsets[this.range.start] - GAP);
        this.updateSpacer('bottom', this.offsets.at(-1) - this.offsets[this.range.end] - GAP);
        if (Math.abs(this.list.scrollTop - top) > 1) this.list.scrollTop = top;
    }

    isFull() { return this.full; }
}

export function createAttendanceVirtualList(options) {
    return new AttendanceVirtualList(options);
}
