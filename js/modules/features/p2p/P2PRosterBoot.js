// REQ-R4B-02: register header and presence without loading the transfer UI.
import { createLazyModule, openLazyModule } from '../../utils/LazyModule.js';
import { eventBus } from '../../core/Events.js';
import { getP2PPresenceManager } from './P2PPresenceManager.js';
import { onRosterIntakeReceived, refreshSaP2PHeaderIndicator, scheduleSaP2PHeaderRefresh } from './P2PRosterStatus.js';

const roster = createLazyModule(() => import('./P2PRosterUI.js'));
let registered = false;

export function registerP2PRosterGlobals() {
    window.openP2PRosterTransfer = () => openLazyModule(roster, ui => ui.openP2PRosterTransfer(), 'Transferencias');
    window.closeP2PRosterTransfer = () => roster.peek()?.closeP2PRosterTransfer();
    window.refreshSaP2PHeaderIndicator = refreshSaP2PHeaderIndicator;
    if (registered) return;
    registered = true;
    eventBus.on('mini-employee-intake:received', () => {
        scheduleSaP2PHeaderRefresh();
        window.showNotification?.('Personal recibido de Mini. Puedes revisarlo en Conexiones.', 'info');
        onRosterIntakeReceived();
    });
    eventBus.on('mini-employee-intake:accepted', scheduleSaP2PHeaderRefresh);
    eventBus.on('render:complete', scheduleSaP2PHeaderRefresh);
    const presence = getP2PPresenceManager();
    presence.start();
    presence.on('change', scheduleSaP2PHeaderRefresh);
    scheduleSaP2PHeaderRefresh();
}
