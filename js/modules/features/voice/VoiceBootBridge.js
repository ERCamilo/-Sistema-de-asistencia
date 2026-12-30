import { createLazyModule, openLazyModule } from '../../utils/LazyModule.js';

// REQ-R4C-04: retain BottomNav's synchronous checks and cancel a pending
// gesture if the person lifts their finger before the chunk arrives.
export function createVoiceBridge(options, load = () => import('./VoiceRuntimeBundle.js')) {
    const lazy = createLazyModule(async () => (await load()).mountVoiceRuntime(options));
    const current = () => lazy.peek();
    let gesture = 0;
    let preloaded = false;

    function isAvailable() {
        return current()?.main.isAvailable() ?? (options.adapter.isEnabled() && !!options.adapter.getUser());
    }

    function withGesture(action) {
        if (!isAvailable()) return false;
        const id = gesture;
        const runtime = current();
        if (runtime) return action(runtime.main);
        return openLazyModule(lazy, loaded =>
            id === gesture && loaded.main.isAvailable() ? action(loaded.main) : false, 'Voz');
    }

    function cancelPending(method) {
        gesture++;
        return current()?.main[method]();
    }

    function openSettings(initial = 'home') {
        const view = typeof initial === 'string' ? initial : 'home';
        return openLazyModule(lazy, ({ settings }) => settings.run(() => settings.open(view)), 'Configuración de Voz');
    }

    return {
        adapter: options.adapter, current, isAvailable, openSettings,
        refreshStorageStatus: args => current()?.main.refreshStorageStatus(args),
        async openNameEnrollment(employeeId) {
            const enrollment = await openLazyModule(lazy, value => value.nameEnrollment, 'Enseñar nombre por voz');
            try { return await enrollment?.open(employeeId); }
            catch (error) { options.adapter.notify(error.message, 'warning'); }
        },
        preloadIfEnabled() {
            if (!preloaded && isAvailable()) {
                preloaded = true;
                lazy.load().catch(error => console.warn('No se pudo preparar Voz', error));
            }
        },
        warmUp: () => withGesture(main => main.warmUp()),
        releaseWarm: () => cancelPending('releaseWarm'),
        startHold: args => withGesture(main => main.startHold(args)),
        endHold: () => cancelPending('endHold'),
        cancelHold: () => cancelPending('cancelHold'),
        playLoanAudio: (employeeId, requestId) => openLazyModule(lazy,
            ({ main }) => main.run(() => main.playLoanAudio(employeeId, requestId)), 'Audio del préstamo'),
        openAudioStorage: () => openSettings('recordings')
    };
}
