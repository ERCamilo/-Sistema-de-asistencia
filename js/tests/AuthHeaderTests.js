/**
 * 🧪 AuthHeaderTests — badge, avatar y login realineados a su propósito.
 *
 * Feedback del usuario (2026-07-11): el badge se desvió de su idea original.
 * Debía ser SOLO una notificación de estado que, al tocarla, sincroniza
 * (flechitas girando → ✓/✗). En cambio hacía DOS cosas de un toque: abría el
 * Centro de Sincronización (CS) Y, por otra delegación, reanudaba/reintentaba.
 * Además el avatar de la derecha no tenía función, y sin sesión no había forma
 * clara de loguearse.
 *
 * Modelo nuevo (decidido con el usuario, opción B):
 *  - Sin sesión: el badge DESAPARECE; en su lugar un botón "Iniciar sesión"
 *    que abre un modal explicativo (por qué conviene la nube).
 *  - Con sesión: el badge es puro estado; al tocarlo → Sincronizar ahora (una
 *    sola función, sin modal). El avatar es la puerta al CS.
 *  - Cerrar sesión vive DENTRO del CS (acción rara → no al frente).
 */

import fs from 'fs';
import path from 'path';
import { accountShortcuts } from '../modules/ui/HeaderMenus.js';
import { Header } from '../modules/ui/Header.js';

const read = (rel) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
const APP_SRC = read('../app.js');
const HEADER_SRC = read('../modules/ui/Header.js');

function renderHeader() {
    return Header({ companyName: 'Test', activeTab: 'attendance' });
}

testRunner.addSuite('AuthHeader — badge: una sola función, oculto sin sesión', {

    'el badge del header solo se muestra con sesión iniciada'() {
        // renderSyncStatusBadgeForHeader devuelve '' si no hay currentUser.
        const idx = APP_SRC.indexOf('renderSyncStatusBadgeForHeader = ');
        const body = APP_SRC.slice(idx, idx + 900);
        testRunner.assert(/if\s*\(\s*!window\.currentUser\s*\)\s*return\s*''/.test(body) ||
            /!window\.currentUser[\s\S]{0,40}return ''/.test(body),
            'sin sesión el badge no se renderiza (lo reemplaza el botón Iniciar sesión)');
    },

    'al tocar el badge se Sincroniza ahora (una sola función, sin abrir modal)'() {
        const idx = APP_SRC.indexOf('renderSyncStatusBadgeForHeader = ');
        const body = APP_SRC.slice(idx, idx + 1500);
        testRunner.assert(/data-app-fn="syncFirebaseNow"/.test(body),
            'el badge debe disparar syncFirebaseNow (girar → ✓/✗)');
        testRunner.assert(!/data-app-fn="openSyncCenterModal"/.test(body),
            'el badge ya NO debe abrir el CS (eso lo hace el avatar)');
    },

    'app.js ya NO pasa onPausedClick/onErrorClick al badge (fin del doble comportamiento)'() {
        const idx = APP_SRC.indexOf('attachLiveBadge({');
        const body = APP_SRC.slice(idx, idx + 1400);
        testRunner.assert(!/onPausedClick\s*:/.test(body),
            'sin onPausedClick: la reanudación se maneja desde el toggle del CS');
        testRunner.assert(!/onErrorClick\s*:/.test(body),
            'sin onErrorClick: reintentar se hace desde el CS');
    }

});

testRunner.addSuite('AuthHeader — avatar abre el CS; login sin sesión', {

    'con sesión, el avatar es un botón que abre el CS'() {
        // Simulamos sesión.
        global.window = global.window || {};
        const prev = global.window.currentUser;
        global.window.currentUser = { displayName: 'Erlin Camilo', email: 'e@x.com' };
        try {
            const html = renderHeader();
            testRunner.assert(/data-app-fn="openSyncCenterModal"/.test(html),
                'el avatar debe abrir el Centro de Sincronización');
            testRunner.assert(/header-user-pill|header-account-btn/.test(html),
                'el avatar/pill del usuario debe seguir presente');
        } finally { global.window.currentUser = prev; }
    },

    'la foto de Google y las iniciales se incluyen en el botón de cuenta'() {
        global.window = global.window || {};
        const prev = global.window.currentUser;
        global.window.currentUser = {
            displayName: 'Erlin Camilo',
            email: 'e@x.com',
            photoURL: 'https://lh3.googleusercontent.com/photo.jpg'
        };
        try {
            const html = renderHeader();
            testRunner.assert(/class="header-user-avatar account-avatar"/.test(html),
                'el círculo del avatar debe envolver foto e iniciales');
            testRunner.assert(/class="account-avatar-photo"/.test(html),
                'debe renderizar la foto recibida desde Google');
            testRunner.assert(/account-avatar-initials[^>]*>EC</.test(html),
                'las iniciales se conservan junto a la foto');
            testRunner.assert(html.includes('crossorigin="anonymous"'),
                'las fotos de Google deben permitir comprobar si son la silueta genérica');
        } finally { global.window.currentUser = prev; }
    },

    'conserva las iniciales si la cuenta no tiene foto principal, como en Mini'() {
        global.window = global.window || {};
        const prev = global.window.currentUser;
        global.window.currentUser = {
            displayName: 'Erlin Camilo',
            email: 'e@x.com',
            photoURL: null,
            providerData: [{ providerId: 'google.com', photoURL: 'https://lh3.googleusercontent.com/provider-photo.jpg' }]
        };
        try {
            const html = renderHeader();
            testRunner.assert(!html.includes('provider-photo.jpg'),
                'solo se considera photoURL de la cuenta');
            testRunner.assert(/account-avatar-initials[^>]*>EC</.test(html));
        } finally { global.window.currentUser = prev; }
    },

    'omite el avatar generado por Google cuando no hay una foto personalizada'() {
        const previous = window.currentUser;
        window.currentUser = {
            displayName: 'Ana Pérez',
            photoURL: 'https://lh3.googleusercontent.com/a/generated-avatar-fixture=s96-c',
            providerData: [{ providerId: 'google.com', photoURL: 'https://ssl.gstatic.com/accounts/ui/avatar_2x.png' }]
        };
        try {
            const html = renderHeader();
            testRunner.assert(/account-avatar-initials[^>]*>AP</.test(html));
            testRunner.assert(!html.includes('account-avatar-photo'));
        } finally { window.currentUser = previous; }
    },

    'sin sesión, aparece el botón Iniciar sesión que abre el modal de login'() {
        global.window = global.window || {};
        const prev = global.window.currentUser;
        global.window.currentUser = null;
        try {
            const html = renderHeader();
            testRunner.assert(/Iniciar sesión/i.test(html),
                'sin sesión debe verse el botón Iniciar sesión');
            testRunner.assert(/data-app-fn="openLoginModal"/.test(html),
                'ese botón debe abrir el modal de login explicativo');
        } finally { global.window.currentUser = prev; }
    }

});

testRunner.addSuite('Header — acciones compactas', {

    'Notas sale del encabezado y vive dentro del menú de cuenta'() {
        const html = renderHeader();
        testRunner.assert(!/data-header-action="open-notes-center"/.test(html),
            'el encabezado no debe conservar el botón independiente de Notas');
        const idx = APP_SRC.indexOf('function SyncCenterModal');
        const body = APP_SRC.slice(idx, idx + 7000);
        testRunner.assert(/syncCenterOpenNotes/.test(body),
            'el Centro de Sincronización debe ofrecer la acción Notas');
        testRunner.assert(/window\.syncCenterOpenNotes\s*=/.test(APP_SRC),
            'la acción debe cerrar el popup de cuenta antes de abrir Notas');
    },

    'Exportar conserva su acción y usa un SVG de compartir'() {
        const html = accountShortcuts();
        testRunner.assert(!renderHeader().includes('data-header-action="export-data"'), 'Exportar sale de la barra');
        testRunner.assert(/data-header-action="export-data"/.test(html),
            'la exportación sigue disponible en Cuenta');
        testRunner.assert(/<svg class="header-export-icon"/.test(html),
            'el botón debe usar un SVG propio');
        testRunner.assert(/M12 3v12/.test(html),
            'el SVG representa una flecha saliendo del contenedor');
        testRunner.assert(!/icons\.get\('download'/.test(HEADER_SRC),
            'no debe depender del icono de descarga del set configurable');
    }

});

testRunner.addSuite('AuthHeader — modal de login explicativo y logout en el CS', {

    'existe openLoginModal y un modal de login registrado'() {
        testRunner.assert(/window\.openLoginModal\s*=/.test(APP_SRC),
            'debe existir el handler openLoginModal');
        testRunner.assert(/'login'\s*:\s*\(\)\s*=>/.test(APP_SRC),
            'el registro de modales debe incluir la clave login');
    },

    'el modal de login explica el beneficio y ofrece iniciar sesión con Google'() {
        const idx = APP_SRC.indexOf('function buildLoginModalHTML');
        testRunner.assert(idx !== -1, 'debe existir buildLoginModalHTML');
        const body = APP_SRC.slice(idx, idx + 1800);
        testRunner.assert(/respaldo|sincroniz|nube|dispositivo/i.test(body),
            'debe explicar el beneficio (respaldo/sincronización)');
        testRunner.assert(/loginWithGoogle/.test(body),
            'debe ofrecer iniciar sesión con Google');
    },

    'el CS incluye Cerrar sesión'() {
        const idx = APP_SRC.indexOf('function SyncCenterModal');
        const body = APP_SRC.slice(idx, idx + 7000);
        testRunner.assert(/syncCenterLogout/.test(body), 'el CS debe ofrecer cerrar sesión');
        testRunner.assert(/window\.syncCenterLogout\s*=/.test(APP_SRC),
            'debe existir el handler de logout del CS');
    },

    'el botón de login usa el diseño oficial de Google (logo G de 4 colores)'() {
        const idx = APP_SRC.indexOf('function buildLoginModalHTML');
        const body = APP_SRC.slice(idx, idx + 2500);
        testRunner.assert(/google-signin-btn/.test(body),
            'debe usar la clase del botón oficial de Google');
        // El logo G oficial trae los 4 colores de marca.
        testRunner.assert(/#4285F4/i.test(body) && /#34A853/i.test(body) &&
            /#FBBC05/i.test(body) && /#EA4335/i.test(body),
            'el logo debe ser el G oficial de 4 colores (SVG inline)');
        testRunner.assert(/data-app-fn="loginWithGoogle"/.test(body),
            'el botón debe disparar el login con Google');
    },

    'al loguearse, onAuthStateChanged cierra el modal de login y vuelve a la app'() {
        const idx = APP_SRC.indexOf('onAuthStateChanged(async (user)');
        testRunner.assert(idx !== -1, 'debe existir el handler de auth');
        const end = APP_SRC.indexOf('// A0.5 G2–G5:', idx);
        testRunner.assert(end !== -1, 'debe existir el anchor estable previo al bloque A0.5');
        const body = APP_SRC.slice(idx, end);
        testRunner.assert(/modalType\s*===\s*'login'/.test(body),
            'debe detectar el modal de login abierto al loguearse');
        testRunner.assert(/showModal\s*=\s*false/.test(body),
            'debe cerrar el modal para mostrar la app de vuelta');
        testRunner.assert(/modalType\s*=\s*null/.test(body),
            'debe limpiar el tipo del modal después de cerrar el login');
    }

});
