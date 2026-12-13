// REQ-R3C-01: same-origin styles for on-demand UI.
const features = new Map([
    ['diagnostics', 'diagnostics.css'], ['profile', 'profile.css'],
    ['onboarding', 'onboarding.css'], ['mini-import', 'mini-import.css'],
    ['projects-p2p', 'projects-p2p.css'], ['personnel', 'personnel.css'],
    ['payroll', 'payroll.css'], ['loans', 'loans.css'], ['settings', 'settings.css'],
    ['voice-notes', 'voice-notes.css'], ['pettycash', 'pettycash.css']
]);
const order = [...features.keys()];
const requested = new Map();

function insertStylesheet(doc, link, feature) {
    const later = [...doc.head.querySelectorAll('link[data-lazy-css]')].find(other =>
        order.indexOf(other.dataset.lazyCss) > order.indexOf(feature)
    );
    doc.head.insertBefore(link, later ?? null);
}

export function ensureCss(feature) {
    const filename = features.get(feature);
    const doc = globalThis.document;
    const core = doc?.querySelector('link[rel="stylesheet"][href$="/app-core.css"]');
    if (!filename || !core) return Promise.resolve(false);

    const href = new URL('features/' + filename, core.href);
    if (href.origin !== doc.location.origin) return Promise.resolve(false);
    if (requested.has(feature)) return requested.get(feature);

    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = href.href;
    link.dataset.lazyCss = feature;
    const loading = new Promise(resolve => {
        link.addEventListener('load', () => resolve(true), { once: true });
        link.addEventListener('error', () => {
            requested.delete(feature);
            link.remove();
            resolve(false);
        }, { once: true });
    });
    requested.set(feature, loading);
    insertStylesheet(doc, link, feature);
    return loading;
}
