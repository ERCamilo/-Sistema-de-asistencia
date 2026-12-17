import { escapeAttr, escapeHTML } from '../utils/Sanitize.js';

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
        photoURL: user.photoURL?.trim() || google?.photoURL?.trim() || ''
    };
}

export function renderAccountAvatar(user, { initials, photoURL }, placementClass) {
    const imageFingerprint = JSON.stringify(['account-photo', user.uid || user.email, photoURL]);
    const avatarFingerprint = escapeAttr(JSON.stringify(['account-avatar', imageFingerprint, initials]));
    return `<span class="${placementClass} account-avatar" aria-hidden="true" data-memo-f="${avatarFingerprint}">
        ${photoURL ? `<img class="account-avatar-photo" data-memo-f="${escapeAttr(imageFingerprint)}" src="${escapeAttr(photoURL)}" alt=""
            referrerpolicy="no-referrer" decoding="async" onload="this.setAttribute('data-photo-loaded','')" onerror="this.remove()">` : ''}
        <span class="account-avatar-initials">${escapeHTML(initials)}</span>
    </span>`;
}
