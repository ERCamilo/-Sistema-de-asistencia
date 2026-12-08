import { createVoiceBridge } from '../modules/features/voice/VoiceBootBridge.js';

function makeBridge(build = value => Promise.resolve({ mountVoiceRuntime: () => value })) {
    const main = {
        isAvailable: jest.fn(() => true), startHold: jest.fn(() => true), endHold: jest.fn(),
        cancelHold: jest.fn(), warmUp: jest.fn(), releaseWarm: jest.fn()
    };
    const settings = { run: action => action(), open: jest.fn() };
    const load = jest.fn(() => build({ main, settings }));
    const adapter = { isEnabled: jest.fn(() => true), getUser: () => ({ uid: 'demo' }) };
    const bridge = createVoiceBridge({ adapter }, load);
    return { bridge, load, main, settings, adapter };
}

test('REQ-R4C-04: la disponibilidad es síncrona y las entradas comparten la inicialización', async () => {
    const { bridge, load, main, settings, adapter } = makeBridge();
    adapter.isEnabled.mockReturnValue(false);
    expect(bridge.isAvailable()).toBe(false);
    bridge.preloadIfEnabled();
    expect(load).not.toHaveBeenCalled();
    await Promise.all([bridge.openSettings(), bridge.openAudioStorage()]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(settings.open.mock.calls).toEqual([['home'], ['recordings']]);
    bridge.endHold();
    expect(main.endHold).toHaveBeenCalled();
});

test('REQ-R4C-04: soltar antes de cargar no inicia la grabación tarde', async () => {
    let finish;
    const { bridge, main, load } = makeBridge(value => new Promise(resolve => {
        finish = () => resolve({ mountVoiceRuntime: () => value });
    }));
    const pending = bridge.startHold({ toggle: false });
    await Promise.resolve();
    bridge.endHold();
    finish();
    expect(await pending).toBe(false);
    expect(main.startHold).not.toHaveBeenCalled();
    expect(bridge.startHold({ toggle: true })).toBe(true);
    expect(main.startHold).toHaveBeenCalledWith({ toggle: true });
    expect(load).toHaveBeenCalledTimes(1);
});
