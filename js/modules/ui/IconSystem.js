/**
 * Sistema centralizado de iconos.
 * Soporta múltiples librerías: Unicode Emojis, Lucide, Phosphor, Heroicons, Tabler, Bootstrap Icons
 *
 * CDNs requeridos (agregar al HTML según la librería que puedes usar):
 *
 * Lucide:
 *   <script src="https://unpkg.com/lucide@latest"></script>
 *
 * Phosphor:
 *   <script src="https://unpkg.com/@phosphor-icons/web"></script>
 *
 * Heroicons (vía SVG sprite — se usa fetch inline):
 *   No requiere CDN, los SVGs se insertan directamente.
 *
 * Tabler:
 *   <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont/dist/tabler-icons.min.css">
 *
 * Bootstrap Icons:
 *   <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
 */

class IconSystem {
    constructor() {
        // Sets disponibles
        this.availableSets = ['unicode', 'lucide', 'phosphor', 'tabler', 'bootstrap'];
        this.currentSet = this.availableSets[0];
        this._loadedSets = { unicode: true };
        this._loadingSets = {};

        this.assetRegistry = {
            lucide: [
                {
                    type: 'script',
                    url: 'https://unpkg.com/lucide@latest',
                    isLoaded: () => typeof window !== 'undefined' && !!window.lucide
                }
            ],
            phosphor: [
                {
                    type: 'script',
                    url: 'https://unpkg.com/@phosphor-icons/web',
                    isLoaded: () => typeof window !== 'undefined' && !!window.PhosphorIcons
                }
            ],
            tabler: [
                {
                    type: 'style',
                    url: 'https://cdn.jsdelivr.net/npm/@tabler/icons-webfont/dist/tabler-icons.min.css'
                }
            ],
            bootstrap: [
                {
                    type: 'style',
                    url: 'https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css'
                }
            ]
        };

        /**
         * Registro central de iconos.
         * Cada entrada tiene el nombre lógico como clave, y los nombres
         * específicos de cada librería como valores.
         */
        this.registry = {
            // ── UI Core ────────────────────────────────────────────────
            'menu': { unicode: '☰', lucide: 'menu', phosphor: 'list', tabler: 'menu-2', bootstrap: 'list' },
            'close': { unicode: '✕', lucide: 'x', phosphor: 'x', tabler: 'x', bootstrap: 'x-lg' },
            'search': { unicode: '🔍', lucide: 'search', phosphor: 'magnifying-glass', tabler: 'search', bootstrap: 'search' },
            'settings': { unicode: '⚙️', lucide: 'settings', phosphor: 'gear', tabler: 'settings', bootstrap: 'gear' },
            'bell': { unicode: '🔔', lucide: 'bell', phosphor: 'bell', tabler: 'bell', bootstrap: 'bell' },
            'home': { unicode: '🏠', lucide: 'home', phosphor: 'house', tabler: 'home', bootstrap: 'house' },
            'sidebar': { unicode: '▤', lucide: 'panel-left', phosphor: 'sidebar', tabler: 'layout-sidebar', bootstrap: 'layout-sidebar' },
            'grid': { unicode: '⊞', lucide: 'grid', phosphor: 'grid-four', tabler: 'layout-grid', bootstrap: 'grid' },

            // ── Navegación / Tabs ──────────────────────────────────────
            'attendance': { unicode: '📋', lucide: 'clipboard-list', phosphor: 'clipboard-text', tabler: 'clipboard-list', bootstrap: 'clipboard-check' },
            'personnel': { unicode: '👥', lucide: 'users', phosphor: 'users', tabler: 'users', bootstrap: 'people' },
            'reports': { unicode: '📊', lucide: 'bar-chart-2', phosphor: 'chart-bar', tabler: 'chart-bar', bootstrap: 'bar-chart' },
            'analytics': { unicode: '📈', lucide: 'line-chart', phosphor: 'chart-line-up', tabler: 'chart-arrows', bootstrap: 'graph-up-arrow' },
            'payroll': { unicode: '💰', lucide: 'dollar-sign', phosphor: 'currency-dollar', tabler: 'currency-dollar', bootstrap: 'currency-dollar' },
            'dollar': { unicode: '💵', lucide: 'dollar-sign', phosphor: 'currency-dollar-simple', tabler: 'currency-dollar', bootstrap: 'currency-dollar' },

            // ── Estados y validaciones ────────────────────────────────
            'check': { unicode: '✅', lucide: 'check-circle', phosphor: 'check-circle', tabler: 'circle-check', bootstrap: 'check-circle' },
            'x-circle': { unicode: '❌', lucide: 'x-circle', phosphor: 'x-circle', tabler: 'circle-x', bootstrap: 'x-circle' },
            'alert': { unicode: '⚠️', lucide: 'alert-triangle', phosphor: 'warning', tabler: 'alert-triangle', bootstrap: 'exclamation-triangle' },
            'info': { unicode: '💡', lucide: 'info', phosphor: 'info', tabler: 'info-circle', bootstrap: 'info-circle' },
            'help': { unicode: '❓', lucide: 'help-circle', phosphor: 'question', tabler: 'help-circle', bootstrap: 'question-circle' },

            // ── Acciones CRUD ─────────────────────────────────────────
            'add': { unicode: '➕', lucide: 'plus', phosphor: 'plus', tabler: 'plus', bootstrap: 'plus-lg' },
            'subtract': { unicode: '−', lucide: 'minus', phosphor: 'minus', tabler: 'minus', bootstrap: 'dash-lg' },
            'edit': { unicode: '✏️', lucide: 'edit-2', phosphor: 'pencil-simple', tabler: 'edit', bootstrap: 'pencil' },
            'delete': { unicode: '🗑️', lucide: 'trash-2', phosphor: 'trash', tabler: 'trash', bootstrap: 'trash' },
            'save': { unicode: '💾', lucide: 'save', phosphor: 'floppy-disk', tabler: 'device-floppy', bootstrap: 'floppy' },
            'copy': { unicode: '📋', lucide: 'copy', phosphor: 'copy', tabler: 'copy', bootstrap: 'copy' },
            'cut': { unicode: '✂️', lucide: 'scissors', phosphor: 'scissors', tabler: 'cut', bootstrap: 'scissors' },
            'paste': { unicode: '📌', lucide: 'clipboard', phosphor: 'clipboard', tabler: 'clipboard', bootstrap: 'clipboard' },
            'share': { unicode: '🔗', lucide: 'share-2', phosphor: 'share-network', tabler: 'share', bootstrap: 'share' },
            'export': { unicode: '📤', lucide: 'log-out', phosphor: 'export', tabler: 'file-export', bootstrap: 'box-arrow-up-right' },
            'import': { unicode: '📥', lucide: 'log-in', phosphor: 'import', tabler: 'file-import', bootstrap: 'box-arrow-in-down' },
            'filter': { unicode: '🔽', lucide: 'filter', phosphor: 'funnel', tabler: 'filter', bootstrap: 'funnel' },
            'sort': { unicode: '↕️', lucide: 'arrow-up-down', phosphor: 'arrows-down-up', tabler: 'arrows-sort', bootstrap: 'arrow-down-up' },

            // ── Sync y Nube ───────────────────────────────────────────
            'cloud': { unicode: '☁️', lucide: 'cloud', phosphor: 'cloud', tabler: 'cloud', bootstrap: 'cloud' },
            'upload': { unicode: '📤', lucide: 'upload-cloud', phosphor: 'cloud-arrow-up', tabler: 'cloud-upload', bootstrap: 'cloud-upload' },
            'download': { unicode: '📥', lucide: 'download-cloud', phosphor: 'cloud-arrow-down', tabler: 'cloud-download', bootstrap: 'cloud-download' },
            'sync': { unicode: '🔄', lucide: 'refresh-cw', phosphor: 'arrows-clockwise', tabler: 'refresh', bootstrap: 'arrow-repeat' },
            'cloud-off': { unicode: '☁️❌', lucide: 'cloud-off', phosphor: 'cloud-slash', tabler: 'cloud-off', bootstrap: 'cloud-slash' },

            // ── Datos y Tiempo ────────────────────────────────────────
            'calendar': { unicode: '📅', lucide: 'calendar', phosphor: 'calendar', tabler: 'calendar', bootstrap: 'calendar' },
            'clock': { unicode: '⏰', lucide: 'clock', phosphor: 'clock', tabler: 'clock', bootstrap: 'clock' },
            'timer': { unicode: '⏱️', lucide: 'timer', phosphor: 'timer', tabler: 'clock-play', bootstrap: 'stopwatch' },
            'play': { unicode: '▶️', lucide: 'play', phosphor: 'play', tabler: 'player-play', bootstrap: 'play' },
            'pause': { unicode: '⏸️', lucide: 'pause', phosphor: 'pause', tabler: 'player-pause', bootstrap: 'pause' },
            'date-left': { unicode: '◀', lucide: 'chevron-left', phosphor: 'caret-left', tabler: 'chevron-left', bootstrap: 'chevron-left' },
            'date-right': { unicode: '▶', lucide: 'chevron-right', phosphor: 'caret-right', tabler: 'chevron-right', bootstrap: 'chevron-right' },
            'arrow-left': { unicode: '←', lucide: 'arrow-left', phosphor: 'arrow-left', tabler: 'arrow-left', bootstrap: 'arrow-left' },
            'chevron-left': { unicode: '◀', lucide: 'chevron-left', phosphor: 'caret-left', tabler: 'chevron-left', bootstrap: 'chevron-left' },
            'chevron-right': { unicode: '▶', lucide: 'chevron-right', phosphor: 'caret-right', tabler: 'chevron-right', bootstrap: 'chevron-right' },
            'map-pin': { unicode: '📍', lucide: 'map-pin', phosphor: 'map-pin', tabler: 'map-pin', bootstrap: 'geo-alt' },
            'chart-line': { unicode: '📈', lucide: 'line-chart', phosphor: 'chart-line', tabler: 'chart-line', bootstrap: 'graph-up' },
            'chart-pie': { unicode: '🥧', lucide: 'pie-chart', phosphor: 'chart-pie', tabler: 'chart-pie', bootstrap: 'pie-chart' },
            'table': { unicode: '📋', lucide: 'table', phosphor: 'table', tabler: 'table', bootstrap: 'table' },
            'database': { unicode: '🗄️', lucide: 'database', phosphor: 'database', tabler: 'database', bootstrap: 'database' },

            // ── Archivos y Documentos ─────────────────────────────────
            'file': { unicode: '📄', lucide: 'file', phosphor: 'file', tabler: 'file', bootstrap: 'file-earmark' },
            'file-text': { unicode: '📝', lucide: 'file-text', phosphor: 'file-text', tabler: 'file-text', bootstrap: 'file-earmark-text' },
            'file-pdf': { unicode: '📑', lucide: 'file-type', phosphor: 'file-pdf', tabler: 'file-type-pdf', bootstrap: 'file-earmark-pdf' },
            'folder': { unicode: '📁', lucide: 'folder', phosphor: 'folder', tabler: 'folder', bootstrap: 'folder' },
            'folder-open': { unicode: '📂', lucide: 'folder-open', phosphor: 'folder-open', tabler: 'folder-open', bootstrap: 'folder2-open' },
            'camera': { unicode: '📷', lucide: 'camera', phosphor: 'camera', tabler: 'camera', bootstrap: 'camera' },
            'image': { unicode: '🖼️', lucide: 'image', phosphor: 'image', tabler: 'photo', bootstrap: 'image' },
            'link': { unicode: '🔗', lucide: 'link', phosphor: 'link', tabler: 'link', bootstrap: 'link' },
            'attachment': { unicode: '📎', lucide: 'paperclip', phosphor: 'paperclip', tabler: 'paperclip', bootstrap: 'paperclip' },
            'print': { unicode: '🖨️', lucide: 'printer', phosphor: 'printer', tabler: 'printer', bootstrap: 'printer' },

            // ── Comunicación ──────────────────────────────────────────
            'mail': { unicode: '📧', lucide: 'mail', phosphor: 'envelope', tabler: 'mail', bootstrap: 'envelope' },
            'mail-open': { unicode: '📨', lucide: 'mail-open', phosphor: 'envelope-open', tabler: 'mail-opened', bootstrap: 'envelope-open' },
            'message': { unicode: '💬', lucide: 'message-circle', phosphor: 'chat-circle', tabler: 'message-circle', bootstrap: 'chat' },
            'phone': { unicode: '📞', lucide: 'phone', phosphor: 'phone', tabler: 'phone', bootstrap: 'telephone' },
            'video': { unicode: '📹', lucide: 'video', phosphor: 'video-camera', tabler: 'video', bootstrap: 'camera-video' },

            // ── Usuario y Seguridad ───────────────────────────────────
            'user': { unicode: '👤', lucide: 'user', phosphor: 'user', tabler: 'user', bootstrap: 'person' },
            'user-plus': { unicode: '👤➕', lucide: 'user-plus', phosphor: 'user-plus', tabler: 'user-plus', bootstrap: 'person-plus' },
            'user-check': { unicode: '👤✅', lucide: 'user-check', phosphor: 'user-check', tabler: 'user-check', bootstrap: 'person-check' },
            'key': { unicode: '🔑', lucide: 'key', phosphor: 'key', tabler: 'key', bootstrap: 'key' },
            'lock': { unicode: '🔒', lucide: 'lock', phosphor: 'lock', tabler: 'lock', bootstrap: 'lock' },
            'unlock': { unicode: '🔓', lucide: 'unlock', phosphor: 'lock-open', tabler: 'lock-open', bootstrap: 'unlock' },
            'shield': { unicode: '🛡️', lucide: 'shield', phosphor: 'shield', tabler: 'shield', bootstrap: 'shield' },
            'eye': { unicode: '👁️', lucide: 'eye', phosphor: 'eye', tabler: 'eye', bootstrap: 'eye' },
            'eye-off': { unicode: '🙈', lucide: 'eye-off', phosphor: 'eye-slash', tabler: 'eye-off', bootstrap: 'eye-slash' },
            'fingerprint': { unicode: '🔏', lucide: 'fingerprint', phosphor: 'fingerprint', tabler: 'fingerprint', bootstrap: 'fingerprint' },

            // ── Dispositivos ──────────────────────────────────────────
            'smartphone': { unicode: '📱', lucide: 'smartphone', phosphor: 'device-mobile', tabler: 'device-mobile', bootstrap: 'phone' },
            'tablet': { unicode: '📲', lucide: 'tablet', phosphor: 'device-tablet', tabler: 'device-tablet', bootstrap: 'tablet' },
            'laptop': { unicode: '💻', lucide: 'laptop', phosphor: 'laptop', tabler: 'device-laptop', bootstrap: 'laptop' },
            'monitor': { unicode: '🖥️', lucide: 'monitor', phosphor: 'monitor', tabler: 'device-desktop', bootstrap: 'display' },
            'wifi': { unicode: '📶', lucide: 'wifi', phosphor: 'wifi-high', tabler: 'wifi', bootstrap: 'wifi' },
            'bluetooth': { unicode: '🔵', lucide: 'bluetooth', phosphor: 'bluetooth', tabler: 'bluetooth', bootstrap: 'bluetooth' },

            // ── Misceláneos ───────────────────────────────────────────
            'palette': { unicode: '🎨', lucide: 'palette', phosphor: 'palette', tabler: 'palette', bootstrap: 'palette' },
            'zap': { unicode: '⚡', lucide: 'zap', phosphor: 'lightning', tabler: 'bolt', bootstrap: 'lightning' },
            'moon': { unicode: '🌙', lucide: 'moon', phosphor: 'moon', tabler: 'moon', bootstrap: 'moon' },
            'sun': { unicode: '☀️', lucide: 'sun', phosphor: 'sun', tabler: 'sun', bootstrap: 'sun' },
            'chevron-down': { unicode: '▼', lucide: 'chevron-down', phosphor: 'caret-down', tabler: 'chevron-down', bootstrap: 'chevron-down' },
            'chevron-up': { unicode: '▲', lucide: 'chevron-up', phosphor: 'caret-up', tabler: 'chevron-up', bootstrap: 'chevron-up' },
            'target': { unicode: '🎯', lucide: 'target', phosphor: 'target', tabler: 'target', bootstrap: 'bullseye' },
            'rocket': { unicode: '🚀', lucide: 'rocket', phosphor: 'rocket', tabler: 'rocket', bootstrap: 'rocket' },
            'gamepad': { unicode: '🎮', lucide: 'gamepad-2', phosphor: 'game-controller', tabler: 'device-gamepad', bootstrap: 'controller' },
            'star': { unicode: '⭐', lucide: 'star', phosphor: 'star', tabler: 'star', bootstrap: 'star' },
            'heart': { unicode: '❤️', lucide: 'heart', phosphor: 'heart', tabler: 'heart', bootstrap: 'heart' },
            'bookmark': { unicode: '🔖', lucide: 'bookmark', phosphor: 'bookmark', tabler: 'bookmark', bootstrap: 'bookmark' },
            'tag': { unicode: '🏷️', lucide: 'tag', phosphor: 'tag', tabler: 'tag', bootstrap: 'tag' },
            'flag': { unicode: '🚩', lucide: 'flag', phosphor: 'flag', tabler: 'flag', bootstrap: 'flag' },
            'pin': { unicode: '📌', lucide: 'pin', phosphor: 'push-pin', tabler: 'pin', bootstrap: 'pin-angle' },
            'trending-up': { unicode: '📈', lucide: 'trending-up', phosphor: 'trend-up', tabler: 'trending-up', bootstrap: 'graph-up-arrow' },
            'trending-down': { unicode: '📉', lucide: 'trending-down', phosphor: 'trend-down', tabler: 'trending-down', bootstrap: 'graph-down-arrow' },
            'refresh': { unicode: '🔁', lucide: 'rotate-ccw', phosphor: 'arrow-counter-clockwise', tabler: 'refresh', bootstrap: 'arrow-counterclockwise' },
            'logout': { unicode: '🚪', lucide: 'log-out', phosphor: 'sign-out', tabler: 'logout', bootstrap: 'box-arrow-right' },
            'login': { unicode: '🔐', lucide: 'log-in', phosphor: 'sign-in', tabler: 'login', bootstrap: 'box-arrow-in-right' },
            'external-link': { unicode: '↗️', lucide: 'external-link', phosphor: 'arrow-square-out', tabler: 'external-link', bootstrap: 'box-arrow-up-right' },
            'layers': { unicode: '🗂️', lucide: 'layers', phosphor: 'stack', tabler: 'layers-subtract', bootstrap: 'layers' },
            'package': { unicode: '📦', lucide: 'package', phosphor: 'package', tabler: 'package', bootstrap: 'box' },
            'briefcase': { unicode: '💼', lucide: 'briefcase', phosphor: 'briefcase', tabler: 'briefcase', bootstrap: 'briefcase' },
            'code': { unicode: '👨‍💻', lucide: 'code', phosphor: 'code', tabler: 'code', bootstrap: 'code-slash' },
            'terminal': { unicode: '🖥️', lucide: 'terminal', phosphor: 'terminal-window', tabler: 'terminal', bootstrap: 'terminal' },
            'bug': { unicode: '🐛', lucide: 'bug', phosphor: 'bug', tabler: 'bug', bootstrap: 'bug' },
            'activity': { unicode: '📡', lucide: 'activity', phosphor: 'activity', tabler: 'activity', bootstrap: 'activity' },
            'calendar-check': { unicode: '📅✅', lucide: 'calendar-check', phosphor: 'calendar-check', tabler: 'calendar-check', bootstrap: 'calendar-check' },
            'calendar-off': { unicode: '📅❌', lucide: 'calendar-off', phosphor: 'calendar-off', tabler: 'calendar-off', bootstrap: 'calendar-x' },
            'palmtree': { unicode: '🌴', lucide: 'palm-tree', phosphor: 'palm-tree', tabler: 'tree-palm', bootstrap: 'brightness-high' },
            'splitx': {
                customSvg: (options) => {
                    const size = options.size || 16;
                    const cls = options.class ? ` ${options.class}` : '';
                    const style = options.style ? ` style="${options.style}"` : ' style="vertical-align:-2px;margin-right:2px;"';
                    return `<svg class="icon-splitx${cls}" width="${size}" height="${size}" viewBox="0 0 100 100" fill="none"${style}><defs><linearGradient id="topCyanBlue" x1="85" y1="12" x2="15" y2="55" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#22d3ee"/><stop offset="35%" stop-color="#0ea5e9"/><stop offset="100%" stop-color="#2563eb"/></linearGradient><linearGradient id="botIndigoViolet" x1="45" y1="45" x2="85" y2="88" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#6366f1"/><stop offset="60%" stop-color="#8b5cf6"/><stop offset="100%" stop-color="#a855f7"/></linearGradient></defs><path d="M 72 24 C 72 17.5 66.5 12 59.5 12 L 28 12 C 16.5 12 8 20.5 8 32 L 8 34 C 8 42.5 13 49 19.5 53 L 42.5 68.5 C 44.5 69.8 47.5 69.5 49 67.5 L 56.5 57.5 C 58 55.5 57.5 52.5 55.5 51 L 34.5 37 C 31 34.5 33 28 37.5 28 L 59.5 28 C 66.5 28 72 24 72 24 Z" fill="url(#topCyanBlue)"/><path d="M 28 76 C 28 82.5 33.5 88 40.5 88 L 72 88 C 83.5 88 92 79.5 92 68 L 92 66 C 92 57.5 87 51 80.5 47 L 57.5 31.5 C 55.5 30.2 52.5 30.5 51 32.5 L 43.5 42.5 C 42 44.5 42.5 47.5 44.5 49 L 65.5 63 C 69 65.5 67 72 62.5 72 L 40.5 72 C 33.5 72 28 76 28 76 Z" fill="url(#botIndigoViolet)"/></svg>`;
                },
                unicode: '⚡',
                lucide: 'external-link',
                phosphor: 'arrow-square-out',
                tabler: 'external-link',
                bootstrap: 'box-arrow-up-right'
            }
        };
    }

    init(savedSet) {
        if (savedSet && this.availableSets.includes(savedSet)) {
            this.currentSet = savedSet;
        }
        this._ensureSetAssets(this.currentSet).then(() => this._postRenderInit());
    }

    _postRenderInit() {
        if (this.currentSet === 'lucide' && window.lucide) {
            setTimeout(() => window.lucide.createIcons(), 100);
        }
        if (this.currentSet === 'phosphor' && window.PhosphorIcons) {
            setTimeout(() => window.PhosphorIcons.createIcons?.(), 100);
        }
    }

    setSet(setName) {
        if (this.availableSets.includes(setName)) {
            this.currentSet = setName;
            this._ensureSetAssets(setName).then(() => this._postRenderInit());
            return true;
        }
        return false;
    }

    /**
     * Renderizar un icono según el set activo
     * @param {string} name     - Nombre lógico del icono (ej. 'calendar')
     * @param {object} options  - Opciones adicionales
     */
    get(name, options = {}) {
        const iconDef = this.registry[name];

        if (!iconDef) {
            console.warn(`Icon "${name}" not found in registry.`);
            return '';
        }

        if (iconDef.customSvg) {
            return typeof iconDef.customSvg === 'function' ? iconDef.customSvg(options) : iconDef.customSvg;
        }

        const cls = options.class ? ` ${options.class}` : '';
        const style = options.style ? ` style="${options.style}"` : '';

        switch (this.currentSet) {
            case 'unicode':
                return `<span class="icon-unicode${cls}"${style}>${iconDef.unicode}</span>`;

            case 'lucide': {
                const iconName = iconDef.lucide;
                // ⚡ Optimización Alpha: Generar SVG inline si está disponible para evitar parpadeos
                if (window.lucide && window.lucide.icons && window.lucide.icons[iconName]) {
                    const size = options.size || 18;
                    const strokeWidth = options.strokeWidth || 2;
                    return window.lucide.icons[iconName].toSvg({
                        class: `icon-lucide${cls}`,
                        style: options.style || '',
                        width: size,
                        height: size,
                        'stroke-width': strokeWidth
                    });
                }
                const size = options.size ? `width="${options.size}" height="${options.size}"` : 'width="18" height="18"';
                const stroke = options.strokeWidth ? `stroke-width="${options.strokeWidth}"` : 'stroke-width="2"';
                return `<i data-lucide="${iconName}" class="icon-lucide${cls}"${style} ${size} ${stroke}></i>`;
            }

            case 'phosphor':
                return `<i class="ph ph-${iconDef.phosphor}${cls}"${style}></i>`;

            case 'tabler':
                return `<i class="ti ti-${iconDef.tabler}${cls}"${style}></i>`;

            case 'bootstrap':
                return `<i class="bi bi-${iconDef.bootstrap}${cls}"${style}></i>`;

            default:
                return '';
        }
    }

    getPhosphor(name, weight = 'regular', options = {}) {
        const iconDef = this.registry[name];
        if (!iconDef) return '';
        const cls = options.class ? ` ${options.class}` : '';
        const style = options.style ? ` style="${options.style}"` : '';
        const weightClass = weight !== 'regular' ? ` ph-${weight}` : '';
        return `<i class="ph ph-${iconDef.phosphor}${weightClass}${cls}"${style}></i>`;
    }

    refresh() {
        if (this.currentSet === 'lucide' && window.lucide) {
            window.lucide.createIcons();
        }
    }

    /**
     * Obtener la lista de todos los iconos registrados
     */
    getAvailableIcons() {
        return Object.keys(this.registry);
    }

    /**
     * Obtener los sets de iconos disponibles
     */
    getAvailableSets() {
        return [...this.availableSets];
    }

    /**
     * Verificar si un icono existe en el registro
     * @param {string} name
     */
    has(name) {
        return name in this.registry;
    }

    /**
     * Agregar o sobreescribir un icono en el registro
     * @param {string} name  - Nombre lógico
     * @param {object} defs  - Definiciones por librería
     */
    register(name, defs) {
        this.registry[name] = { ...this.registry[name], ...defs };
    }

    _ensureSetAssets(setName) {
        if (this._loadedSets[setName]) return Promise.resolve(true);
        if (this._loadingSets[setName]) return this._loadingSets[setName];
        const assets = this.assetRegistry[setName] || [];
        if (assets.length === 0) return Promise.resolve(true);
        this._loadingSets[setName] = Promise.all(assets.map(asset => this._loadAsset(asset))).then(() => {
            this._loadedSets[setName] = true;
            delete this._loadingSets[setName];
            return true;
        });
        return this._loadingSets[setName];
    }

    _loadAsset(asset) {
        if (asset.isLoaded && asset.isLoaded()) return Promise.resolve(true);
        const type = asset.type === 'style' ? 'link' : 'script';
        const attr = asset.type === 'style' ? 'href' : 'src';
        return new Promise((resolve) => {
            const el = document.createElement(type);
            if (type === 'link') el.rel = 'stylesheet';
            el[attr] = asset.url;
            el.onload = () => resolve(true);
            el.onerror = () => resolve(false);
            document.head.appendChild(el);
        });
    }
}

const icons = new IconSystem();
export default icons;
window.icons = icons;

// Iconos de interfaz que deben ser SVG locales con cualquier tema de iconos.
const shellPaths = {
    edit: 'M12 20H4v-8L16 3l5 5-9 12 M14 5l5 5',
    lock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',
    camera: 'M3 7h5l2-3h4l2 3h5v14H3z M12 10a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
    image: 'M3 3h18v18H3z M3 17l5-5 4 4 3-3 6 6 M16 7h.01',
    'folder-open': 'M3 6h7l2 2h9v3H5l-2 9z M5 11h18l-3 9H3',
    download: 'M12 3v12 M8 11l4 4 4-4 M4 16v5h16v-5',

    attendance: 'M9 4H5v17h14V4h-4 M9 2h6v5H9z M8 11h8 M8 15h8',
    personnel: 'M15 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2 M17 15a5 5 0 0 1 4 5 M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M17 4a4 4 0 0 1 0 7',
    user: 'M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2 M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
    key: 'M14 3a5 5 0 1 1-3 9L4 19H2v-3l8-8a5 5 0 0 1 4-5z M16 8h.01',
    briefcase: 'M3 7h18v13H3z M8 7V4h8v3 M3 12h18 M10 12v3h4v-3',
    calculator: 'M5 3h14v18H5z M8 7h8 M8 11h1 M15 11h1 M8 15h1 M15 15h1 M8 18h1 M15 18h1',
    dollar: 'M12 2v20 M17 6H9a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H6',
    'credit-card': 'M3 5h18v14H3z M3 9h18 M7 15h4',
    history: 'M3 12a9 9 0 1 1 2 6 M3 5v7h7 M12 7v5l3 2',
    reports: 'M3 3v18h18 M7 16v-4 M12 16V8 M17 16V5',
    settings: 'M4 6h16 M4 12h16 M4 18h16 M8 4v4 M16 10v4 M10 16v4',
    calendar: 'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16',
    save: 'M4 3h13l3 3v15H4z M8 3v6h8V3 M8 21v-8h8v8',
    chevron: 'm9 18 6-6-6-6',
    menu: 'M4 6h16 M4 12h16 M4 18h16',
    'chevron-left': 'm15 18-6-6 6-6',
    'chevron-right': 'm9 18 6-6-6-6',
    palmtree: 'M12 22V10 M12 10C11 5 7 3 3 8c5-1 7 1 9 2 M12 10c1-5 5-7 9-2-5-1-7 1-9 2 M12 10c3 0 6 2 7 6',
    target: 'M12 2v4 M12 18v4 M2 12h4 M18 12h4 M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M12 11v2',
    filter: 'M3 4h18l-7 8v6l-4 2v-8z',
    close: 'm6 6 12 12 M6 18 18 6',
    check: 'm5 12 4 4L19 6',
    delete: 'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
    import: 'M12 3v12 M8 11l4 4 4-4 M4 15v6h16v-6',
    alert: 'M12 3 2 21h20z M12 9v5 M12 17h.01',
    file: 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h8',
    search: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12z M14.5 14.5 20 20',
    clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
    bolt: 'm13 2-9 12h7l-1 8 10-12h-7z',
    repeat: 'M3 10V7h17 M17 4l3 3-3 3 M21 14v3H4 M7 14l-3 3 3 3'
};

export function shellIcon(name, { size = 18 } = {}) {
    if (!Object.hasOwn(shellPaths, name)) return '';
    const dimension = Number.isFinite(size) ? size : 18;
    return `<svg width="${dimension}" height="${dimension}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${shellPaths[name]}"/></svg>`;
}
