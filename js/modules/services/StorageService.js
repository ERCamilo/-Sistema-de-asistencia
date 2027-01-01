import {isLocalWipeGenerationStale, isCloudDownloadStale, ownsActiveLocalWipe, currentLocalWipeRevision, localWipeRevisionForPage, localStorageKeyForRevision, clearLocalStorageRevision, tagLocalFallback, decodeLocalFallback} from './CrossTabDatasetGuard.js';
import icons from '../ui/IconSystem.js';
import { Notification } from '../components/Notification.js';

export class StorageService {
    constructor(storageKey = 'asistencia-data') {
        this.storageKey = storageKey;
        this.isAvailable = this.checkAvailability();
    }

    // Verificar si localStorage está disponible
    checkAvailability() {
        try {
            const test = '__storage_test__';
            localStorage.setItem(test, test);
            localStorage.removeItem(test);
            return true;
        } catch (e) {
            console.warn('localStorage no disponible:', e);
            return false;
        }
    }

    // Guardar datos completos
    // L6: los logs verbosos (tamaños, key, verificación) van DETRÁS de
    // window.debug — en producción exponían tamaños de datos en máquinas
    // compartidas y ensuciaban la consola. Los errores se siguen reportando.
    save(data) {
        if(isLocalWipeGenerationStale()||isCloudDownloadStale())return false;
        if (!this.isAvailable) {
            console.error(`${icons.get('info')} LocalStorage NO disponible`);
            if (window.debug) window.debug.warn(`${icons.get('info')} LocalStorage no disponible - datos no guardados`);
            return false;
        }

        try {
            const revision=localWipeRevisionForPage();
            const key=localStorageKeyForRevision(this.storageKey,revision);
            const serialized = tagLocalFallback(JSON.stringify(data),revision);
            // Serialization can be slow or invoke a getter: a different tab
            // may have completed reset while it ran. Recheck before writing.
            if(isLocalWipeGenerationStale()||isCloudDownloadStale()||currentLocalWipeRevision()!==revision)return false;
            localStorage.setItem(key, serialized);
            if(isLocalWipeGenerationStale()||isCloudDownloadStale())return false;

            // Verificar que se guardó
            const verification = localStorage.getItem(key);
            if (!verification) {
                console.error(`${icons.get('info')} Verificación falló: No se encontraron datos`);
            }

            if (window.debug) {
                window.debug.log(`${icons.get('info')} Datos guardados en localStorage (${serialized.length} bytes, key: ${key})`);
            }
            return true;
        } catch (e) {
            console.error(`${icons.get('info')} Error al guardar en localStorage:`, e);
            if (window.debug) window.debug.error(`${icons.get('info')} Error al guardar en localStorage:`, e);
            Notification.error(e?.name === 'QuotaExceededError'
                ? 'Almacenamiento local lleno. El guardado no se confirmó; conserva la aplicación abierta y descarga un respaldo.'
                : 'Error al guardar datos', 5000);
            return false;
        }
    }

    // Cargar datos
    load() {
        if (!this.isAvailable) {
            if (window.debug) window.debug.warn(`${icons.get('info')} LocalStorage no disponible`);
            return null;
        }

        try {
            if(isLocalWipeGenerationStale()||isCloudDownloadStale())return null;
            const serialized = localStorage.getItem(localStorageKeyForRevision(this.storageKey));
            if (!serialized) return null;

            const data = decodeLocalFallback(serialized);
            if(data===null)return null;
            if (window.debug) window.debug.log(`${icons.get('info')} Datos cargados desde localStorage`);
            return data;
        } catch (e) {
            if (window.debug) window.debug.error(`${icons.get('info')} Error al cargar desde localStorage:`, e);
            return null;
        }
    }

    // Limpiar datos
    clear({explicitLocalWipe=false,cloudDownloadToken}={}) {
        if(isLocalWipeGenerationStale()&&!(explicitLocalWipe&&ownsActiveLocalWipe()))return false;
        if (!this.isAvailable) return false;

        try {
            const cleared=clearLocalStorageRevision(this.storageKey,{explicitLocalWipe,cloudDownloadToken});
            if (window.debug) window.debug.log(`${icons.get('info')} Datos eliminados de localStorage`);
            return cleared;
        } catch (e) {
            if (window.debug) window.debug.error(`${icons.get('info')} Error al eliminar de localStorage:`, e);
            return false;
        }
    }

    // Exportar a JSON
    export() {
        const data = this.load();
        if (!data) return null;

        const blob = new Blob([JSON.stringify(data, null, 2)], {
            type: 'application/json'
        });
        return URL.createObjectURL(blob);
    }

    // Importar desde JSON
    import(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();

            reader.onload = (e) => {
                try {
                    const data = JSON.parse(e.target.result);
                    if(!this.save(data))throw Error('No se pudo confirmar la importación local. Recarga y vuelve a intentarlo.');
                    resolve(data);
                } catch (error) {
                    reject(error);
                }
            };

            reader.onerror = () => reject(reader.error);
            reader.readAsText(file);
        });
    }

    // Obtener tamaño de datos
    getSize() {
        if (!this.isAvailable) return 0;

        if(isLocalWipeGenerationStale()||isCloudDownloadStale())return 0;
        const data = localStorage.getItem(localStorageKeyForRevision(this.storageKey));
        return data ? new Blob([data]).size : 0;
    }

    // Formatear tamaño
    getFormattedSize() {
        const bytes = this.getSize();
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
    }
}
export const storageService = new StorageService();
export default storageService;
