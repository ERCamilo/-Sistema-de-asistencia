// REQ-R3C-01 / REQ-R3C-04: same-origin, idempotent deferred styles.
let ensureCss;

const core = (href = '/nested/css/app-core.css') => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.append(link);
};

beforeEach(() => {
    jest.isolateModules(() => {
        ({ ensureCss } = require('../modules/utils/LazyCss.js'));
    });
});
afterEach(() => { document.head.replaceChildren(); });

test('skips source HTML, unknown entries and cross-origin cores', async () => {
    await expect(ensureCss('payroll')).resolves.toBe(false);
    core('https://other.invalid/css/app-core.css');
    await expect(ensureCss('payroll')).resolves.toBe(false);
    document.head.replaceChildren();
    core();
    await expect(ensureCss('../bad')).resolves.toBe(false);
    expect(document.head.querySelector('[data-lazy-css]')).toBeNull();
});

test('shares one pending request and keeps nested deployment paths and stable order', async () => {
    core();
    const first = ensureCss('settings');
    expect(ensureCss('settings')).toBe(first);
    const earlier = ensureCss('personnel');
    const links = [...document.head.querySelectorAll('[data-lazy-css]')];
    expect(links.map(link => new URL(link.href).pathname)).toEqual([
        '/nested/css/features/personnel.css', '/nested/css/features/settings.css'
    ]);
    links.forEach(link => link.dispatchEvent(new Event('load')));
    await expect(first).resolves.toBe(true);
    await expect(earlier).resolves.toBe(true);
});

test('an offline or network error resolves safely and a later entry retries', async () => {
    core();
    const pending = ensureCss('loans');
    const link = document.head.querySelector('[data-lazy-css="loans"]');
    link.dispatchEvent(new Event('error'));
    await expect(pending).resolves.toBe(false);
    expect(link.isConnected).toBe(false);
    const retry = ensureCss('loans');
    document.head.querySelector('[data-lazy-css="loans"]').dispatchEvent(new Event('load'));
    await expect(retry).resolves.toBe(true);
});
