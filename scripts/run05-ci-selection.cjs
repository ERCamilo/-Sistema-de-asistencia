const { execFileSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');

const suites = {
    stability: 'scripts/check-run05-attendance.cjs',
    virtual: 'scripts/check-run05-virtual.cjs',
    review: 'scripts/check-run05-review.cjs'
};

function isUnrelated(file) {
    return (file.endsWith('.md') && /^(docs\/|openspec\/|README\.md$)/.test(file))
        || /^js\/tests\/.*\.(?:test|spec)\.[cm]?js$/.test(file)
        || file.startsWith('supabase/functions/');
}

function selectSuites(files) {
    const suitesByScript = new Map(Object.entries(suites).map(([suite, file]) => [file, suite]));
    const selected = Object.fromEntries(Object.keys(suites).map(suite => [suite, false]));
    for (const file of files) {
        const suite = suitesByScript.get(file);
        if (suite) selected[suite] = true;
        else if (!isUnrelated(file)) return allSuites();
    }
    return selected;
}

function allSuites() {
    return Object.fromEntries(Object.keys(suites).map(suite => [suite, true]));
}

function selectionForEvent({ GITHUB_EVENT_NAME, RUN05_BASE, RUN05_HEAD }, diff = execFileSync) {
    if (GITHUB_EVENT_NAME !== 'pull_request') return allSuites();
    if (![RUN05_BASE, RUN05_HEAD].every(sha => /^[a-f0-9]{40}$/i.test(sha))) return allSuites();

    try {
        const changes = diff('git', [
            'diff', '--no-renames', '--name-only', '-z', RUN05_BASE + '...' + RUN05_HEAD, '--'
        ], { encoding: 'utf8' });
        return selectSuites(changes.split('\0').filter(Boolean));
    } catch (error) {
        console.warn('Run 5: no se pudo determinar el diff del PR. Se ejecutarán las tres pruebas.', error.message);
        return allSuites();
    }
}

if (require.main === module) {
    const selection = selectionForEvent(process.env);
    const output = Object.entries(selection).map(([suite, run]) => suite + '=' + run).join('\n') + '\n';
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
    console.log(output.trimEnd());
}

module.exports = { selectSuites, selectionForEvent };
