// Un rango pedido solo cuenta como disponible después de aplicar su primera lectura del servidor.
export function createAttendanceSubscription({ subscribe, context }) {
    let active;
    const current = entry => active === entry && entry.context === context();

    function stop() {
        const entry = active;
        active = undefined;
        entry?.unsubscribe?.();
    }

    function start({ startDate, endDate, onInitialLoad, onModified, onError }) {
        const key = context();
        if (active?.context === key && active.startDate === startDate && active.endDate === endDate) return;
        stop();
        const entry = { context: key, startDate, endDate, ready: false };
        active = entry;
        const failed = error => {
            if (!current(entry)) return;
            stop();
            onError?.(error);
        };
        try {
            entry.unsubscribe = subscribe({
                startDate, endDate,
                async onInitialLoad(records) {
                    if (!current(entry)) return false;
                    try {
                        const applied = await onInitialLoad(records, () => current(entry));
                        if (current(entry)) {
                            if (applied === true) entry.ready = true;
                            else stop();
                        }
                        return applied === true && current(entry);
                    } catch (error) {
                        failed(error);
                        return false;
                    }
                },
                onModified: (...args) => { if (current(entry)) onModified(...args); },
                onError: failed
            });
            if (active !== entry) entry.unsubscribe?.();
        } catch (error) {
            failed(error);
        }
    }

    return {
        start, stop,
        covers: ({ startDate, endDate }) => Boolean(active?.ready && current(active)
            && active.startDate <= startDate && active.endDate >= endDate)
    };
}
