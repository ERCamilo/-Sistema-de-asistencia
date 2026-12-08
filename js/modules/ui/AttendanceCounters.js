const animations = new WeakMap();

function counterNodes(id) {
    return Array.from(document.getElementById(id)?.querySelectorAll('[data-att-counter]') ?? []);
}

export function readCounters(id) {
    return counterNodes(id).map(node => node.textContent);
}

function animateCounter(node, previous) {
    cancelAnimationFrame(animations.get(node));
    const target = node.textContent;
    const from = Number.parseFloat(previous);
    const to = Number.parseFloat(target);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return;
    const suffix = target.replace(/^[-\d.]+/, '');
    const precision = target.match(/\.(\d+)/)?.[1].length ?? 0;
    const start = performance.now();

    node.textContent = previous;
    const frame = (now) => {
        if (!node.isConnected) return;
        const elapsed = Math.min(1, (now - start) / 850);
        const eased = 1 - Math.pow(1 - elapsed, 3);
        node.textContent = elapsed === 1 ? target : (from + (to - from) * eased).toFixed(precision) + suffix;
        if (elapsed < 1) animations.set(node, requestAnimationFrame(frame));
    };
    animations.set(node, requestAnimationFrame(frame));
}

export function runCounters(id, previous) {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    counterNodes(id).forEach((node, index) => animateCounter(node, previous[index]));
}
