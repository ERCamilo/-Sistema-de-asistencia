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
