import { escapeAttr, escapeHTML } from '../utils/Sanitize.js';
import { isGoogleBluePlaceholder, isGoogleProfileImageHost } from './GoogleAvatarPlaceholder.js';

const INITIALS_PREFERENCE = 'sa.accountAvatarInitials.v1';
let initialsForSession;

export function prefersAccountInitials() {
    if (initialsForSession !== undefined) return initialsForSession;
    try { return localStorage.getItem(INITIALS_PREFERENCE) === '1'; }
    catch { return false; }
}

export function setAccountInitialsPreference(value) {
    try {
        if (value) localStorage.setItem(INITIALS_PREFERENCE, '1');
        else localStorage.removeItem(INITIALS_PREFERENCE);
        initialsForSession = undefined;
    } catch {
        initialsForSession = value;
    }
}

function getProfilePhoto(value) {
    if (typeof value !== 'string' || !value || value.length > 2048) return '';
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || !isGoogleProfileImageHost(url.hostname) || url.username || url.password) return '';
        // The /a/ route is used for generated Google Accounts avatars.
        return url.pathname.startsWith('/a/') ? '' : url.href;
    } catch {
        return '';
    }
}

// Use the primary account photo, as in Mini. Linked profiles can still supply the name and email.
export function getAccountProfile(user) {
    const google = user.providerData?.find(provider => provider?.providerId === 'google.com');
    const name = user.displayName?.trim() || google?.displayName?.trim();
    const email = user.email?.trim() || google?.email?.trim() || '';
    const displayName = name || email || 'Usuario';
    const words = (name || email.split('@')[0] || 'Usuario').split(/[\s._-]+/u).filter(Boolean);
    const initials = words.slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase() || 'U';
    return {
        displayName,
        email,
        initials,
        photoURL: getProfilePhoto(user.photoURL)
    };
}

export function renderAccountAvatar(user, profile, placementClass) {
    const { initials } = profile;
    const photoURL = prefersAccountInitials() ? '' : profile.photoURL;
    const imageFingerprint = JSON.stringify(['account-photo', user.uid || user.email, photoURL]);
    const avatarFingerprint = escapeAttr(JSON.stringify(['account-avatar', imageFingerprint, initials]));
    return `<span class="${placementClass} account-avatar" aria-hidden="true" data-memo-f="${avatarFingerprint}">
        ${photoURL ? `<img class="account-avatar-photo" crossorigin="anonymous" data-memo-f="${escapeAttr(imageFingerprint)}" src="${escapeAttr(photoURL)}" alt=""
            referrerpolicy="no-referrer" decoding="async">` : ''}
        <span class="account-avatar-initials">${escapeHTML(initials)}</span>
    </span>`;
}

// Image load and error do not bubble, so listen in capture for both account views.
function handleAccountPhoto(event) {
    const image = event.target;
    if (!image.classList?.contains('account-avatar-photo')) return;
    // Keep the initials until the Google photo has loaded and been checked.
    if (event.type === 'load' && isGoogleBluePlaceholder(image) === false) {
        image.setAttribute('data-photo-loaded', '');
    } else {
        image.remove();
    }
}

if (typeof document !== 'undefined') {
    document.addEventListener('load', handleAccountPhoto, true);
    document.addEventListener('error', handleAccountPhoto, true);
}
