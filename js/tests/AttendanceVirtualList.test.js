import { virtualAttendanceEligible, virtualAttendanceOffsets, virtualAttendanceRange } from '../modules/ui/AttendanceVirtualList.js';

describe('S9 adaptive window', () => {
    test('only large two-column desktop lists with supported CSS are eligible', () => {
        const base = { count: 560, columns: 2, desktop: true, supported: true };
        expect(virtualAttendanceEligible(base)).toBe(true);
        for (const count of [239, 240, 241]) {
            expect(virtualAttendanceEligible({ ...base, count })).toBe(count >= 240);
        }
        for (const override of [{ count: 140 }, { columns: 1 }, { desktop: false }, { supported: false }]) {
            expect(virtualAttendanceEligible({ ...base, ...override })).toBe(false);
        }
    });

    test('measures variable heights, preserves logical coordinates and includes last group', () => {
        const offsets = virtualAttendanceOffsets(280, new Map([[0, 120], [1, 90], [279, 160]]), 100);
        expect(offsets.slice(0, 4)).toEqual([0, 126, 222, 328]);
        const start = virtualAttendanceRange(offsets, 0, 700);
        expect(start.start).toBe(0);
        expect(start.end).toBeLessThan(20);
        const tail = virtualAttendanceRange(offsets, offsets.at(-1) - 700, 700);
        expect(tail.end).toBe(280);
        expect(tail.start).toBeGreaterThan(250);
    });

    test('a large jump and partial final pair never omit viewport groups', () => {
        const offsets = virtualAttendanceOffsets(Math.ceil(561 / 2), new Map([[100, 500]]), 90);
        const target = offsets[100] + 240;
        const visible = virtualAttendanceRange(offsets, target, 800, 0);
        const window = virtualAttendanceRange(offsets, target, 800);
        expect(visible.first).toBe(100);
        expect(window.start).toBeLessThanOrEqual(visible.start);
        expect(window.end).toBeGreaterThanOrEqual(visible.end);
        expect(virtualAttendanceRange(offsets, 1e9, 800).end).toBe(281);
    });
});
