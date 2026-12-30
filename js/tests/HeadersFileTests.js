/**
 * 🧪 HeadersFileTests (hardening 2026-06-12)
 *
 * Cloudflare Pages serves a `_headers` file at the repo root to attach
 * security headers to every response. Without it the app ships no
 * X-Frame-Options (clickjacking), no X-Content-Type-Options (MIME sniffing),
 * a permissive Referrer-Policy, and an open Permissions-Policy.
 *
 * Fix: version a `_headers` file with a default-deny security posture and
 * keep it under test so it can never silently disappear or drift.
 *
 * Note: geolocation is denied; camera and microphone are permitted for the
 * app's own origin only (in-app receipt camera via getUserMedia, voice MVP).
 */

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => {
    try { return fs.readFileSync(path.resolve(ROOT, rel), 'utf8'); } catch { return null; }
};

testRunner.addSuite("Security headers — _headers en Cloudflare Pages", {

    "existe _headers en la raíz del repo"() {
        const src = read('_headers');
        testRunner.assert(!!src, 'debe existir _headers versionado en la raíz del repo');
    },

    "aplica a todas las rutas con el glob /*"() {
        const src = read('_headers') || '';
        testRunner.assert(/^\s*\/\*\s*$/m.test(src),
            'debe haber una sección /* que cubra todas las respuestas');
    },

    "niega framing y MIME sniffing"() {
        const src = read('_headers') || '';
        testRunner.assert(/X-Frame-Options:\s*DENY/i.test(src),
            'X-Frame-Options: DENY contra clickjacking');
        testRunner.assert(/X-Content-Type-Options:\s*nosniff/i.test(src),
            'X-Content-Type-Options: nosniff contra MIME sniffing');
    },

    "fija una Referrer-Policy estricta"() {
        const src = read('_headers') || '';
        testRunner.assert(/Referrer-Policy:\s*strict-origin-when-cross-origin/i.test(src),
            'Referrer-Policy: strict-origin-when-cross-origin');
    },

    "restringe Permissions-Policy (cámara, micrófono, geolocalización)"() {
        // Solo la línea del header: los comentarios de _headers no cuentan.
        const src = ((read('_headers') || '').match(/^\s*Permissions-Policy:.*$/mi) || [''])[0];
        testRunner.assert(/Permissions-Policy:/i.test(src),
            'debe declarar una Permissions-Policy');
        testRunner.assert(/camera=\(self\)/i.test(src), 'camera solo para el origen propio (cámara de facturas)');
        testRunner.assert(/microphone=\(self\)/i.test(src), 'microphone solo para el origen propio');
        testRunner.assert(/nfc=\(self\)/i.test(src), 'NFC solo para el origen propio (prueba de compatibilidad)');
        testRunner.assert(/geolocation=\(\)/i.test(src), 'geolocation deshabilitada por defecto');
    }

});

// REQ-R2D-02 / REQ-R2D-03: ambas políticas deben existir bajo el bloque global.
function readGlobalHeaders() {
    return (read('_headers') || '').match(/^\/\*[ \t]*\r?$\n((?:[ \t]+[^\n]+\n?)+)/m)?.[1] ?? '';
}

function readEnforcingCsp() {
    return readGlobalHeaders().match(/^[ \t]+Content-Security-Policy:[ \t]*(.+)$/im)?.[1] ?? '';
}

function readReportOnlyCsp() {
    return readGlobalHeaders().match(/^[ \t]+Content-Security-Policy-Report-Only:[ \t]*(.+)$/im)?.[1] ?? '';
}

function readDirectives(policy) {
    return Object.fromEntries(policy.split(';').filter(part => part.trim()).map(part => {
        const [key, ...values] = part.trim().split(/\s+/);
        return [key, values];
    }));
}

testRunner.addSuite("Security headers — Content-Security-Policy", {

    "declara exactamente una cabecera de cada tipo bajo /*"() {
        const entries = readGlobalHeaders().match(/^[ \t]+Content-Security-Policy(?:-Report-Only)?:/gim) || [];
        expect(entries).toHaveLength(2);
        expect(readEnforcingCsp()).not.toBe('');
        expect(readReportOnlyCsp()).not.toBe('');
    },

    "enforcing exige scripts externos y conserva los estilos actuales"() {
        const policy = readDirectives(readEnforcingCsp());
        expect(policy['script-src']).toContain("'self'");
        expect(policy['script-src']).not.toContain("'unsafe-inline'");
        expect(policy['script-src']).not.toContain("'unsafe-eval'");
        expect(policy['style-src']).toContain("'unsafe-inline'");
        expect(policy['connect-src'].some(source => source.startsWith('http://'))).toBe(false);
        expect(read('_headers')).not.toContain('100.91.16.14');
    },

    "report-only replica enforcing con una restricción adicional de estilos"() {
        const enforcing = readDirectives(readEnforcingCsp());
        const report = readDirectives(readReportOnlyCsp());
        expect(report['script-src']).not.toContain("'unsafe-inline'");
        expect(report['script-src']).not.toContain("'unsafe-eval'");
        expect(report['style-src']).not.toContain("'unsafe-inline'");
        expect(report).toEqual({
            ...enforcing,
            'style-src': enforcing['style-src'].filter(source => source !== "'unsafe-inline'"),
        });
    },

    "fija un default-src restrictivo a 'self'"() {
        testRunner.assert(/default-src\s+'self'/i.test(readEnforcingCsp()),
            "default-src 'self' como base por defecto");
    },

    "bloquea plugins, base-uri y framing externo"() {
        const csp = readEnforcingCsp();
        testRunner.assert(/object-src\s+'none'/i.test(csp), "object-src 'none' (sin Flash/applets)");
        testRunner.assert(/base-uri\s+'self'/i.test(csp), "base-uri 'self' (anti base-tag hijack)");
        testRunner.assert(/frame-ancestors\s+'none'/i.test(csp), "frame-ancestors 'none' (anti-clickjacking)");
    },

    "permite los orígenes de Firebase y los CDNs de scripts"() {
        const csp = readEnforcingCsp();
        testRunner.assert(/script-src[^;]*gstatic\.com/i.test(csp), 'script-src debe permitir el SDK de Firebase (gstatic)');
        testRunner.assert(/script-src[^;]*cdn\.jsdelivr\.net/i.test(csp), 'script-src debe permitir jsdelivr (iconos)');
    },

    "permite conectar a Firebase, clima y el webhook de OCR"() {
        const csp = readEnforcingCsp();
        testRunner.assert(/connect-src[^;]*googleapis\.com/i.test(csp), 'connect-src debe permitir Firestore/Storage/Auth (googleapis)');
        testRunner.assert(/connect-src[^;]*api\.weatherapi\.com/i.test(csp), 'connect-src debe permitir weatherapi');
        testRunner.assert(/connect-src[^;]*n8n\.erlin\.do/i.test(csp), 'connect-src debe permitir el webhook de caja chica (n8n)');
    },

    "permite la señalización WebRTC P2P"() {
        testRunner.assert(/connect-src[^;]*wss:\/\/p2p\.erlin\.do/i.test(readEnforcingCsp()),
            'connect-src debe permitir wss://p2p.erlin.do');
    },

    "permite la foto de Google en imágenes y en fetch del Service Worker"() {
        const directives = readEnforcingCsp().split(';').map(value => value.trim().split(/\s+/));
        for (const name of ['img-src', 'connect-src']) {
            const directive = directives.find(parts => parts[0] === name) || [];
            testRunner.assert(directive.includes('https://lh3.googleusercontent.com'),
                `${name} debe permitir el origen exacto de la foto de Google`);
        }
    },

    "permite el espejo de caja chica en Supabase y el beacon de analytics"() {
        const csp = readEnforcingCsp();
        testRunner.assert(/img-src[^;]*https:\/\/\*\.supabase\.co/i.test(csp),
            'img-src debe permitir las previsualizaciones firmadas de comprobantes (*.supabase.co)');
        testRunner.assert(/connect-src[^;]*supabase\.co/i.test(csp),
            'connect-src debe permitir el mirror de caja chica (*.supabase.co)');
        testRunner.assert(/script-src[^;]*static\.cloudflareinsights\.com/i.test(csp),
            'script-src debe permitir el beacon auto-inyectado de Cloudflare Web Analytics');
        testRunner.assert(/connect-src[^;]*static\.cloudflareinsights\.com/i.test(csp),
            'connect-src debe permitir el reporte del beacon de Cloudflare');
    },

    "permite el popup de inicio de sesión de Google"() {
        const csp = readEnforcingCsp();
        testRunner.assert(/frame-src[^;]*accounts\.google\.com/i.test(csp), 'frame-src debe permitir accounts.google.com (signInWithPopup)');
        testRunner.assert(/frame-src[^;]*firebaseapp\.com/i.test(csp), 'frame-src debe permitir el authDomain (*.firebaseapp.com)');
    }

});
