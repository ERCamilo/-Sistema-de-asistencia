const { selectSuites, selectionForEvent } = require('../../scripts/run05-ci-selection.cjs');

const all = { stability: true, virtual: true, review: true };
const none = { stability: false, virtual: false, review: false };
const pullRequest = { GITHUB_EVENT_NAME: 'pull_request', RUN05_BASE: 'a'.repeat(40), RUN05_HEAD: 'b'.repeat(40) };

test('omits Chromium when a PR changes only documentation, unit tests or server functions', () => {
    expect(selectSuites([
        'docs/auditoria-ui/LIBRO-DE-DESARROLLO.md',
        'js/tests/PayrollTotals.test.js',
        'supabase/functions/importer/index.ts'
    ])).toEqual(none);
});

test.each([
    ['attendance', 'stability'], ['virtual', 'virtual'], ['review', 'review']
])('runs only the affected suite for check-run05-%s.cjs', (script, suite) => {
    expect(selectSuites(['README.md', 'scripts/check-run05-' + script + '.cjs']))
        .toEqual({ ...none, [suite]: true });
});

test.each([
    'js/app.js', 'js/modules/services/AttendanceRangeLoader.js', 'css/attendance_ui.css',
    'design.md', 'package-lock.json', '.github/workflows/test.yml', 'scripts/shared-browser.cjs'
])('runs all three suites when %s changes', file => {
    expect(selectSuites([file])).toEqual(all);
});

test('uses the complete PR diff and keeps both paths of renames eligible', () => {
    const diff = jest.fn(() => 'docs/Shift notes.md\0js/modules/ui/AttendanceUI.js\0');
    expect(selectionForEvent(pullRequest, diff)).toEqual(all);
    expect(diff).toHaveBeenCalledWith('git', [
        'diff', '--no-renames', '--name-only', '-z', pullRequest.RUN05_BASE + '...' + pullRequest.RUN05_HEAD, '--'
    ], { encoding: 'utf8' });
});

test('runs all three on pushes and on a missing or unavailable PR diff', () => {
    const diff = jest.fn(() => { throw new Error('missing object'); });
    expect(selectionForEvent({ GITHUB_EVENT_NAME: 'push' }, diff)).toEqual(all);
    expect(selectionForEvent({ GITHUB_EVENT_NAME: 'pull_request' }, diff)).toEqual(all);
    expect(diff).not.toHaveBeenCalled();
    expect(selectionForEvent(pullRequest, diff)).toEqual(all);
});
