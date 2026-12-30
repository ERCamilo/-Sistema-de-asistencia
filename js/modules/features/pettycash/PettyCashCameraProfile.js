/**
 * Versiones de la cámara de facturas.
 *
 * - 2.0: la de siempre. Es la cámara por defecto de Caja chica (se puede apagar en
 *   Configuración → Pruebas para usar la cámara del teléfono).
 * - 2.1: prueba en Configuración → Pruebas. Foto limitada por megapíxeles en lugar del lado
 *   largo (las facturas largas y angostas conservan su ancho), WebP algo más comprimido para
 *   que pese lo mismo, recorte con menos fondo, más ancho para el lector y la factura larga,
 *   video de más resolución (iPhone), enfoque y luz en el punto tocado, y revisión rápida con
 *   botones de fecha, total y NCF.
 *
 * Los módulos de foto, recorte, enderezado y unión usan por defecto los valores de la 2.0;
 * la 2.1 los cambia pasando estas opciones.
 *
 * Probado en js/tests/PettyCashCameraProfile.test.js.
 */
const freeze = (profile) => Object.freeze(Object.fromEntries(Object.entries(profile)
    .map(([k, v]) => [k, v && typeof v === 'object' ? Object.freeze(v) : v])));

export const CAMERA_V2 = freeze({
    version: '2.0',
    photo: { maxLongSide: 3000, maxPixels: Infinity, quality: 0.9 },
    paperMargin: 0.06,
    straightenMargin: 0.05,
    stitchWidth: 1600,
    video: { width: 1920, height: 1440 },
    ocrMaxWidth: 2400,
    preview: { maxDim: 480, quality: 0.5, webp: false },
    focusAtPoint: false,
    quickReview: false
});

export const CAMERA_V21 = freeze({
    version: '2.1',
    photo: { maxLongSide: 4096, maxPixels: 8_400_000, quality: 0.86 },
    paperMargin: 0.03,
    straightenMargin: 0.025,
    stitchWidth: 1800,
    video: { width: 2560, height: 1920 },
    ocrMaxWidth: 2800,
    preview: { maxDim: 720, quality: 0.7, webp: true },
    focusAtPoint: true,
    quickReview: true
});

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/**
 * Presets de calidad y recorte para fotos de facturas (configuración manual en Ajustes → Pruebas).
 * Anclados al promedio real de Supabase (~850 KB en WebP con V2) para estimaciones realistas.
 */
export const CAMERA_PRESETS = freeze({
    maxima: {
        id: 'maxima',
        label: 'Máxima',
        desc: 'Máximo detalle para impresión o zoom fino.',
        quality: 0.92,
        maxLongSide: 3200,
        paperMargin: 0.06,
        straightenMargin: 0.05
    },
    buena: {
        id: 'buena',
        label: 'Buena',
        desc: 'Equilibrio entre nitidez y peso (similar a V2.1).',
        quality: 0.86,
        maxLongSide: 2600,
        paperMargin: 0.04,
        straightenMargin: 0.03
    },
    normal: {
        id: 'normal',
        label: 'Normal',
        desc: 'Recomendada: texto nítido para OCR con mucho menos peso.',
        quality: 0.80,
        maxLongSide: 2000,
        paperMargin: 0.03,
        straightenMargin: 0.025
    },
    eco: {
        id: 'eco',
        label: 'Eco / Low',
        desc: 'Máximo ahorro de espacio y datos móviles.',
        quality: 0.72,
        maxLongSide: 1600,
        paperMargin: 0.02,
        straightenMargin: 0.02
    }
});

const isFiniteNum = (val) => typeof val !== 'boolean' && (typeof val === 'number' || (typeof val === 'string' && val.trim() !== '')) && Number.isFinite(Number(val));

/**
 * Estima el peso aproximado por foto (WebP), cuántas caben en 100 MB y cuántos meses
 * durarían a un ritmo dado (por defecto 55 fotos/mes).
 */
export function estimateCameraStorage({
    quality = 0.86,
    maxLongSide = 2600,
    paperMargin = 0.04,
    photosPerMonth = 55,
    quotaMb = 100
} = {}) {
    const q = clamp(isFiniteNum(quality) ? Number(quality) : 0.86, 0.5, 0.96);
    const side = clamp(isFiniteNum(maxLongSide) ? Number(maxLongSide) : 2600, 1200, 4096);
    const margin = clamp(isFiniteNum(paperMargin) ? Number(paperMargin) : 0.04, 0.01, 0.10);
    const rateRaw = isFiniteNum(photosPerMonth) ? Number(photosPerMonth) : 55;
    const rate = rateRaw > 0 ? rateRaw : 55;
    const quotaRaw = isFiniteNum(quotaMb) ? Number(quotaMb) : 100;
    const quota = quotaRaw > 0 ? quotaRaw : 100;
    const qFactor = Math.pow(q / 0.90, 1.9);
    const sFactor = Math.pow(Math.min(side, 3200) / 3000, 1.15);
    const mFactor = 0.78 + (margin / 0.06) * 0.22;
    const kbPerPhoto = Math.max(80, Math.round(850 * qFactor * sFactor * mFactor));
    const photosPer100Mb = Math.max(1, Math.floor((100 * 1024) / kbPerPhoto));
    const photosPer1Gb = Math.max(1, Math.floor((1024 * 1024) / kbPerPhoto));
    const monthsInQuota = Math.round((((quota * 1024) / kbPerPhoto) / rate) * 10) / 10;
    const monthsIn1Gb = Math.round((photosPer1Gb / rate) * 10) / 10;
    return { kbPerPhoto, photosPer100Mb, photosPer1Gb, monthsInQuota, monthsIn1Gb, photosPerMonth: rate };
}

const isNumericSetting = isFiniteNum;

/** Versión de la cámara según los ajustes: la 2.1 solo con su interruptor de Pruebas. */
export function cameraProfile(settings) {
    const base = settings?.receiptCamera21 === true ? CAMERA_V21 : CAMERA_V2;
    const presetKey = settings?.receiptCameraPreset;
    const preset = typeof presetKey === 'string' && Object.hasOwn(CAMERA_PRESETS, presetKey) ? CAMERA_PRESETS[presetKey] : null;
    const hasQuality = isNumericSetting(settings?.receiptCameraQuality);
    const hasMargin = isNumericSetting(settings?.receiptCameraCropMargin);
    const hasSide = isNumericSetting(settings?.receiptCameraMaxLongSide);
    if (!preset && !hasQuality && !hasMargin && !hasSide) return base;
    const quality = hasQuality ? clamp(Number(settings.receiptCameraQuality), 0.50, 0.96) : (preset ? preset.quality : base.photo.quality);
    const maxLongSide = hasSide ? Math.round(clamp(Number(settings.receiptCameraMaxLongSide), 1200, 4096)) : (preset ? preset.maxLongSide : base.photo.maxLongSide);
    const paperMargin = hasMargin ? clamp(Number(settings.receiptCameraCropMargin), 0.01, 0.10) : (preset ? preset.paperMargin : base.paperMargin);
    const straightenMargin = hasMargin ? clamp(+(paperMargin * 0.85).toFixed(3), 0.01, 0.08) : (preset ? preset.straightenMargin : base.straightenMargin);
    return freeze({
        ...base,
        photo: { ...base.photo, quality, maxLongSide },
        paperMargin,
        straightenMargin
    });
}

/** La cámara de la app está activa salvo que la persona la haya apagado. */
export function receiptCameraEnabled(settings) {
    return settings?.newReceiptCamera !== false;
}

/** Modo normal con confirmación antes de enviar a escanear (activo por defecto para cuidar cuota y recorte). */
export function receiptCameraConfirmEnabled(settings) {
    return settings?.receiptCameraConfirm !== false;
}
