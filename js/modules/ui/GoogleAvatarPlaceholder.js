// Interior samples of Google's blue account silhouette on a 16×16 grid.
// Ignore edges to tolerate scaling, cropping at the corners and compression.
const SILHOUETTE_SAMPLES = [
    '.......bb.......',
    '.....bbbbbb.....',
    '...bbbbbbbbbb...',
    '..bbbbb..bbbbb..',
    '.bbbbb.ff.bbbbb.',
    '.bbbb.ffff.bbbb.',
    '.bbbb.ffff.bbbb.',
    'bbbbb.ffff.bbbbb',
    'bbbbbb.ff.bbbbbb',
    '.bbbbbbbbbbbbbb.',
    '.bbbb..ff..bbbb.',
    '.bb.ffffffff.bb.',
    '..bffffffffffb..',
    '...ffffffffff...',
    '.....ffffff.....',
    '.......ff.......'
].join('');

export function isGoogleProfileImageHost(hostname) {
    return /^lh[3-6]\.googleusercontent\.com$/u.test(hostname);
}

export function isGoogleBluePlaceholder(image) {
    try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 16;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return false;
        context.drawImage(image, 0, 0, 16, 16);
        const { data } = context.getImageData(0, 0, 16, 16);

        const background = data.slice(4 * (4 * 16 + 3), 4 * (4 * 16 + 3) + 3);
        const foreground = data.slice(4 * (6 * 16 + 7), 4 * (6 * 16 + 7) + 3);
        if (background[0] - foreground[0] < 45
            || background[2] - background[0] < 18
            || foreground[2] - foreground[0] < 45
            || foreground[2] - foreground[1] < 20) return false;

        const agreement = { b: { matches: 0, total: 0 }, f: { matches: 0, total: 0 } };
        for (let i = 0; i < SILHOUETTE_SAMPLES.length; i++) {
            const type = SILHOUETTE_SAMPLES[i];
            if (type === '.') continue;
            const expected = type === 'b' ? background : foreground;
            const offset = i * 4;
            agreement[type].total++;
            if (data[offset + 3] >= 240
                && expected.every((channel, j) => Math.abs(channel - data[offset + j]) <= 18)) {
                agreement[type].matches++;
            }
        }
        return Object.values(agreement).every(({ matches, total }) => matches / total >= 0.9);
    } catch {
        // A photo that cannot be read through canvas remains available to display.
        return false;
    }
}
