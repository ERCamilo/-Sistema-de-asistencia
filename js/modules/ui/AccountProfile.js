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

function getProfilePhoto(url) {
    if (!url) return '';
    try {
        const { protocol, hostname, pathname } = new URL(url);
        if (protocol !== 'https:') return '';
        // Google Accounts serves its generated avatars under /a/. Custom
        // profile photos normally use /a-/ or another profile photo path.
        if (isGoogleProfileImageHost(hostname) && pathname.startsWith('/a/')) return '';
        if ((hostname === 'ssl.gstatic.com' || hostname === 'www.gstatic.com')
            && /^\/(?:accounts\/ui\/avatar(?:_2x)?|images\/branding\/product\/[1-4]x\/avatar_circle_[a-z_]+_\d+dp)\.png$/u.test(pathname)) return '';
        return url;
    } catch {
        return '';
    }
}

// Google may supply profile fields only in the linked provider record.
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
        photoURL: getProfilePhoto(user.photoURL?.trim()) || getProfilePhoto(google?.photoURL?.trim())
    };
}

export function renderAccountAvatar(user, profile, placementClass) {
    const { initials } = profile;
    const photoURL = prefersAccountInitials() ? '' : profile.photoURL;
    const inspectPhoto = photoURL && isGoogleProfileImageHost(new URL(photoURL).hostname);
    const imageFingerprint = JSON.stringify(['account-photo', user.uid || user.email, photoURL]);
    const avatarFingerprint = escapeAttr(JSON.stringify(['account-avatar', imageFingerprint, initials]));
    return `<span class="${placementClass} account-avatar" aria-hidden="true" data-memo-f="${avatarFingerprint}">
        ${photoURL ? `<img class="account-avatar-photo" ${inspectPhoto ? 'crossorigin="anonymous"' : ''} data-memo-f="${escapeAttr(imageFingerprint)}" src="${escapeAttr(photoURL)}" alt=""
            referrerpolicy="no-referrer" decoding="async">` : ''}
        <span class="account-avatar-initials">${escapeHTML(initials)}</span>
    </span>`;
}


// Image load and error do not bubble, so listen in capture for both account views.
function handleAccountPhoto(event) {
    const image = event.target;
    if (!image.classList?.contains('account-avatar-photo')) return;
    if (event.type === 'error') {
        // If Google withholds CORS, try the ordinary image request once.
        // A real profile photo must still work when its pixels cannot be read.
        if (image.hasAttribute('crossorigin')) image.removeAttribute('crossorigin');
        else image.remove();
        return;
    }
    if (image.hasAttribute('crossorigin') && isGoogleBluePlaceholder(image)) image.remove();
    else image.setAttribute('data-photo-loaded', '');
}

if (typeof document !== 'undefined') {
    document.addEventListener('load', handleAccountPhoto, true);
    document.addEventListener('error', handleAccountPhoto, true);
}
