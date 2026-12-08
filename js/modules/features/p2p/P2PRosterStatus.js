// REQ-R4B-02: light header state and pending counters.
import { miniEmployeeIntakeStore } from './MiniEmployeeIntakeStore.js';
import { groupIntakeEntries, intakeGroupKey } from './MiniEmployeeIntakeGroups.js';
import { getP2PPresenceManager } from './P2PPresenceManager.js';

const store = () => window.SaMiniP2P.makeIdentityStore('sa', 'SA - Oficina');
let hooks = {};
export function setRosterStatusHooks(options) {
    hooks = options;
}
const isSaP2PChannelLive = () => hooks.isSaP2PChannelLive?.() === true;
export const onRosterIntakeReceived = () => hooks.onIntakeReceived?.();

export async function getPendingP2PReviewCount(peerId = null) {
  let personal=0;
  // Every pending proposal is one notification: the groups are inside it.
  try { personal=groupIntakeEntries(await miniEmployeeIntakeStore.list()).filter(g=>!peerId||g.key===intakeGroupKey({peerId})).length?1:0; } catch (_) {}
  try {
    const provider = window.getSaP2PPendingReviewCount;
    if (typeof provider !== 'function') return personal;
    const value = await provider(peerId);
    return personal+(Number.isSafeInteger(value) && value > 0 ? value : 0);
  } catch (_) {
    return personal;
  }
}

function saP2PHeaderIndicatorEl() {
  try { return document.getElementById('header-p2p-indicator'); }
  catch (_) { return null; }
}

function updateBadge(button, selector, count, visible, label) {
  const badge = button.querySelector?.(selector);
  if (!badge) return;
  badge.hidden = !visible;
  badge.textContent = !visible ? '' : count > 99 ? '99+' : String(count);
  if (visible) badge.setAttribute('aria-label', `${count} ${label}`);
}

export async function refreshSaP2PHeaderIndicator() {
  const button = saP2PHeaderIndicatorEl();
  if (!button) return 'missing';
  let peers = [];
  try { peers = (await store().listPeers()).filter(peer => peer?.peerApp === 'mini'); }
  catch (_) { peers = []; }

  const presenceMgr = typeof window !== 'undefined' ? (window.p2pPresenceManager || getP2PPresenceManager()) : getP2PPresenceManager();
  const onlinePeers = presenceMgr ? presenceMgr.getOnlinePeers(peers) : [];
  const onlineCount = onlinePeers.length;
  const isTransferring = (presenceMgr && typeof presenceMgr.isAnyTransferring === 'function') ? presenceMgr.isAnyTransferring() : false;

  let stateName = 'unlinked';
  if (peers.length > 0) {
    if (isTransferring) {
      stateName = 'transferring';
    } else if (onlineCount > 0 || isSaP2PChannelLive()) {
      stateName = 'connected';
    } else {
      stateName = 'disconnected';
    }
  }

  const pending = await getPendingP2PReviewCount();

  button.setAttribute('data-p2p-state', stateName);

  updateBadge(button, '[data-p2p-header-badge]', pending, pending > 0, 'revisiones pendientes');
  updateBadge(button, '[data-p2p-online-badge]', onlineCount, onlineCount > 1, 'dispositivos conectados');

  let stateLabel = 'no vinculado';
  if (stateName === 'transferring') {
    stateLabel = 'transfiriendo';
  } else if (stateName === 'connected') {
    stateLabel = onlineCount > 1 ? `${onlineCount} dispositivos conectados` : 'conectado';
  } else if (stateName === 'disconnected') {
    stateLabel = 'vinculado, sin conexión activa';
  }

  const pendingLabel = pending > 0 ? `. ${pending} pendiente${pending === 1 ? '' : 's'}` : '';
  button.setAttribute('aria-label', `Mini ${stateLabel}${pendingLabel}. Abrir Transferencias`);
  button.setAttribute('title', `Mini ${stateLabel}${pendingLabel}`);
  return stateName;
}

export function scheduleSaP2PHeaderRefresh() {
  try { Promise.resolve().then(() => refreshSaP2PHeaderIndicator()).catch(() => {}); }
  catch (_) {}
}
