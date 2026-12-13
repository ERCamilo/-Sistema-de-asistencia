// 🛡️ Sistema de Resiliencia Alpha Refactorizer (First Responder)
window.onerror = function(message, source, lineno, colno, error) {
    const errorMsg = `🚨 Error de Sistema: ${message} (${lineno}:${colno})`;
    console.error(errorMsg, error);

    // Intentar usar el sistema de notificaciones si está disponible
    if (window.Notification && typeof window.Notification.error === 'function') {
        window.Notification.error(errorMsg, 0);
    } else {
        // REQ-R1B-06: Fallback DOM puro (sin innerHTML, sin onclick inline, cero imports externos)
        const showFallback = () => {
            const existing = document.getElementById('critical-system-error');
            if (existing) existing.remove();
            const errorDiv = document.createElement('div');
            errorDiv.id = 'critical-system-error';
            errorDiv.setAttribute('role', 'alert');
            errorDiv.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);width:90%;max-width:500px;background:#ef4444;color:white;padding:20px;border-radius:12px;z-index:10001;font-family:var(--font-sans,system-ui),sans-serif;box-shadow:0 10px 15px -3px rgba(0,0,0,0.2);display:flex;flex-direction:column;gap:8px;';

            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:12px;';
            const icon = document.createElement('span');
            icon.style.fontSize = '24px';
            icon.textContent = '🚨';
            const col = document.createElement('div');
            col.style.flex = '1';
            const title = document.createElement('strong');
            title.style.cssText = 'display:block;margin-bottom:2px;';
            title.textContent = 'Error Crítico del Sistema';
            const detail = document.createElement('span');
            detail.style.cssText = 'font-size:13px;opacity:0.9;';
            detail.textContent = errorMsg;

            col.append(title, detail);
            row.append(icon, col);

            const reloadBtn = document.createElement('button');
            reloadBtn.type = 'button';
            reloadBtn.style.cssText = 'margin-top:10px;background:rgba(255,255,255,0.2);border:none;color:white;padding:8px;border-radius:6px;cursor:pointer;font-weight:600;font-size:12px;';
            reloadBtn.textContent = 'Reiniciar Aplicación';
            reloadBtn.addEventListener('click', () => location.reload());

            errorDiv.append(row, reloadBtn);
            document.body.appendChild(errorDiv);
        };
        if (document.body) showFallback();
        else window.addEventListener('DOMContentLoaded', showFallback);
    }
};
window.onunhandledrejection = function(event) {
    const errorMsg = `🚨 Error de Promesa: ${event.reason?.message || event.reason}`;
    console.error(errorMsg);
    if (window.Notification && typeof window.Notification.error === 'function') {
        window.Notification.error(errorMsg, 0);
    }
};
