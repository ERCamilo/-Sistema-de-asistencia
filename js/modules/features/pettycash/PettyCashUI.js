import { ensureCss } from '../../utils/LazyCss.js';
import { createLazyModule, createLazyView, openLazyModule } from '../../utils/LazyModule.js';
import './PettyCashDomActions.js';
import { getProjectReconciliationSnapshot } from '../projects/ProjectReconciliationStatus.js';
/**
 * PettyCashUI — pantalla de Caja Chica (Fase 1, integración Paso 4 · opción C).
 *
 * State PLANO: { projects[], periods[], movements[] } (per-doc, enlazado por
 * projectId/periodId). La vista anidada se compone con selectores puros.
 *
 * Persistencia (opción C):
 *   - localStorage como caché local (offline básico, sin tocar el schema de
 *     IndexedDB todavía).
 *   - Firestore vía PettyCashRepository en cada cambio (si hay sesión).
 *   - PettyCashLiveSync aplica cambios remotos (multi-dispositivo).
 * La migración a stores propios de IndexedDB (opción A) queda para después.
 */

import { state, stateManager } from '../../core/AppState.js';
import { saveApplicationData } from '../../services/PersistenceService.js';
import icons, { shellIcon } from '../../ui/IconSystem.js';
import { Modal } from '../../components/Modal.js';
import { html } from '../../utils/SafeHtml.js';

function _safeReceiptUrl(raw) {
    const s = String(raw ?? '').trim();
    return /^(https?:\/\/|blob:|data:image\/(?:png|jpeg|jpg|webp|gif);base64,)/i.test(s) ? s : '';
}
import {
    resumenPeriodo, round2,
    periodsOfProject, movementsOfPeriod, saldoProyectoFlat
} from './PettyCashCalc.js';
import { PettyCashRepository } from '../../services/PettyCashRepository.js';
import { cameraItemData } from './PettyCashCameraData.js';
import { cameraProfile, receiptCameraEnabled, receiptCameraConfirmEnabled } from './PettyCashCameraProfile.js';
import { PettyCashLiveSyncCoordinator, createPettyCashLiveSyncCoordinator } from '../../services/PettyCashLiveSyncCoordinator.js';
import { createPettyCashLiveSync } from '../../services/PettyCashLiveSync.js';
import { indexedDBService } from '../../services/IndexedDBService.js';
import { PettyCashStore } from './PettyCashStore.js';
import {
    createReceiptPreview,
    prepareReceiptForOcr,
    cloneOriginalReceipt,
    blobToDataUrl,
    isPdfReceipt,
    receiptMimeType,
    requestPersistentReceiptStorage
} from './PettyCashPhoto.js';
import {
    normalizeReceiptOcr,
    applyReceiptOcrToMovement,
    applyReceiptOcrToForm,
    requestReceiptOcr,
    receiptRetryState
} from './PettyCashReceiptOCR.js';
import { createReceiptQueueProcessor } from './PettyCashReceiptProcessor.js';
import { createCameraDiagnostics } from './PettyCashCameraDiagnostics.js';
import { receiptReviewState, checkReceipt, fixesFor, parseMoneyInput } from './PettyCashReceiptChecks.js';
import { isMissingReceipt, movementReviewState, reviewFilterCounts, needsAttention } from './PettyCashReceiptReview.js';
import { receiptFileName, downloadReceipt, shareReceipt } from './PettyCashReceiptShare.js';
import { isValidBox } from './PettyCashBoxMath.js';
import { resolveReceiptOriginal } from './PettyCashReceiptSource.js';
import { receiptDate } from './PettyCashDates.js';
import { rescanSummary } from './PettyCashRescan.js';
import { attachBoxEditor } from './PettyCashBoxEditor.js';
import { createStraightenFlow } from './PettyCashStraightenFlow.js';
import { boxesForDisplay, applyStagedBoxes } from './PettyCashCorners.js';
import { attachPhotoViewer } from './PettyCashPhotoViewer.js';
import { receiptEditorHTML, editorViewState, EDITOR_FIELDS } from './PettyCashReceiptEditor.js';
import { defaultEditorUi, editorUiAction, readEditorDraft, draftSignature, fitEditorScreen } from './PettyCashEditorUi.js';
import { projectFiscal, projectFiscalFormHTML, readProjectFiscalForm } from './PettyCashProjectFiscal.js';
import {
    isReceiptReadyForBackup,
    uploadReceiptBackup,
    lookupReceiptBackup,
    isReceiptBackupVerified,
    receiptUploadToken
} from './PettyCashReceiptBackup.js';
import {
    cancelReceiptRemoteDelete,
    drainReceiptRemoteDeletes,
    enqueueReceiptRemoteDelete,
    listReceiptRemoteDeletes,
    receiptDeleteTransport
} from './PettyCashReceiptRemoteDelete.js';
import { isDetachedRestoreSyncBlocked } from '../../services/DetachedRestoreGuard.js';
import { financialStamp, canDrainOwner, captureOutboxDataset } from '../../services/OutboxOwner.js';
import { getLocalOwnerUid } from '../../services/LocalDataOwner.js';
import {
    formatPettyCashDate,
    isEmptyReceiptPlaceholder,
    isReceiptJobIncomplete,
    summarizeReceiptBatch
} from './PettyCashPresentation.js';
import { buildPeriodSheets, buildComprobanteTableSummary, COMPROBANTES_HEADER, DAY_SECTION_PALETTE } from './PettyCashExport.js';
import {
    allocatePettyCashRecordNumber,
    normalizePettyCashRecordNumbers
} from './PettyCashRecordNumber.js';
import {
    normalizePettyCashMovementSort,
    sortPettyCashMovements
} from './PettyCashMovementSort.js';
import { detectPettyCashDuplicates } from './PettyCashDuplicateDetection.js';
import {
    filterPettyCashMovements
} from './PettyCashMovementSearch.js';
import {
    DEFAULT_PETTY_CASH_PAGE_SIZE,
    paginatePettyCashMovements
} from './PettyCashMovementPagination.js';
import { APP_CONFIG } from '../../config/Config.js';
import { auth } from '../../data/firebase.js';
import { ensureExcelJSLoaded } from '../../utils/LazyExcelJS.js';
import { isProjectsEnabled } from '../../config/FeatureFlags.js';
import {
    OFFICIAL_LINK_KEY,
    getOfficialProjectId,
    resolveBirthOfficialId
} from './PettyCashOfficialLink.js';
import { projectContext, peekEntityScope } from '../projects/ProjectContext.js';
import { filterCajasByObra, pickCajaForObra, cajaObraRelation } from './PettyCashObraFilter.js';
import { defaultProjectService } from '../projects/DefaultProject.js';

// REQ-R4C-03: sync and coverage are independent of the full-screen renderer and camera.
const receiptCameraModule = createLazyModule(() => import('./PettyCashCamera.js'));
const pettyCashScreen = createLazyModule(() => import('./PettyCashScreen.js'));
export const loadPettyCashScreen = () => pettyCashScreen.load();
const renderPettyCashScreen = createLazyView({
    lazy: pettyCashScreen,
    view: (module, options) => module.screenHTML(options),
    rerender: () => window.render?.(), title: 'Caja Chica', retry: 'retryPettyCashScreen'
});

const SEL_KEY = '_pettycash_sel_v1'; // solo la selección de UI (los datos van a IndexedDB)
const CATEGORIAS = ['Materiales', 'Transporte', 'Comida', 'Herramientas', 'Mano de obra', 'Combustible', 'Otros'];
export const PETTY_CASH_IDENTITY_NORMALIZATION_SOURCE = 'identity-normalization';

// ── state ─────────────────────────────────────────────────────────────
// Los DATOS (projects/periods/movements) viven en IndexedDB (vía PettyCashStore)
// y se cargan async a state.pettyCash en el arranque. localStorage solo guarda
// la selección de UI (proyecto/periodo activos), que es chica y desechable.
function _base() {
    return {
        projects: [],
        periods: [],
        movements: [],
        selectedProjectId: null,
        selectedPeriodId: null,
        movementSortBy: 'recordNumber',
        movementSortDirection: 'desc',
        movementSearchQuery: '',
        movementVisibleCount: DEFAULT_PETTY_CASH_PAGE_SIZE,
        reviewFirst: true,
        screenFilter: 'todos',
        receiptSourcePickerOpen: false,
        form: null,
        periodForm: null,
        editMov: null
    };
}
function _loadSelection() {
    try { return JSON.parse(localStorage.getItem(SEL_KEY)) || {}; } catch { return {}; }
}
function pc() {
    if (!state.pettyCash) {
        const sel = _loadSelection();
        const sort = normalizePettyCashMovementSort({
            field: sel.movementSortBy,
            direction: sel.movementSortDirection
        });
        state.pettyCash = {
            ..._base(),
            selectedProjectId: sel.selectedProjectId || null,
            selectedPeriodId: sel.selectedPeriodId || null,
            movementSortBy: sort.field,
            movementSortDirection: sort.direction,
            reviewFirst: sel.reviewFirst !== false
        };
    }
    return state.pettyCash;
}
// Persistir SOLO la selección (los datos se guardan por item en PettyCashStore).
function persist() {
    try {
        const d = pc();
        localStorage.setItem(SEL_KEY, JSON.stringify({
            selectedProjectId: d.selectedProjectId,
            selectedPeriodId: d.selectedPeriodId,
            movementSortBy: d.movementSortBy,
            movementSortDirection: d.movementSortDirection,
            reviewFirst: d.reviewFirst !== false
        }));
    } catch { /* noop */ }
}

// ── persistencia durable: IndexedDB local + outbox + Firestore ────────
// `announce` (opcional): etiqueta para el toast HONESTO del resultado —
// verde si llegó a la nube, amarillo si quedó solo local, rojo si ni local.
const saveProject = (p, announce, source = 'manual') =>
    PettyCashStore.save('projects', p, { announce, source });
const savePeriod = (p, announce, source = 'manual') =>
    PettyCashStore.save('periods', p, { announce, source });
const saveMovement = (m, announce, source = 'manual', extra = {}) =>
    PettyCashStore.save('movements', m, { announce, source, ...extra });
const saveProjectLocal = (p, source = 'unspecified') =>
    PettyCashStore.saveLocal('projects', p, { source });
const saveMovementLocal = (m, source = 'unspecified') =>
    PettyCashStore.saveLocal('movements', m, { source });
const removeProjectDoc = (id, announce, source = 'manual') =>
    PettyCashStore.remove('projects', id, { announce, source });
const removePeriodDoc = (id, announce, source = 'manual') =>
    PettyCashStore.remove('periods', id, { announce, source });
const removeMovementDoc = (id, announce, source = 'manual') =>
    PettyCashStore.remove('movements', id, { announce, source });

async function assignNewMovementIdentity(movement, period, createdAt = Date.now(), options = {}) {
    const d = pc();
    const project = d.projects.find((item) => item.id === period?.projectId);
    if (!project) throw new Error('No se encontró el proyecto del movimiento.');
    movement.createdAt = Number(createdAt) || Date.now();
    movement.recordNumber = allocatePettyCashRecordNumber(project, d.movements, movement.createdAt);
    if (options.localOnly) {
        await saveProjectLocal(project, options.source);
    } else {
        await saveProject(project, null, options.source || 'manual');
    }
    return movement;
}

export async function normalizeMovementIdentity(d = pc(), persistence = {}) {
    const persistProject = persistence.saveProject || saveProject;
    const persistMovement = persistence.saveMovement || saveMovement;
    const { changedProjects, changedMovements } = normalizePettyCashRecordNumbers(
        d.projects,
        d.movements
    );
    await Promise.all([
        ...changedProjects.map((project) => persistProject(
            project,
            null,
            PETTY_CASH_IDENTITY_NORMALIZATION_SOURCE
        )),
        ...changedMovements.map((movement) => persistMovement(
            movement,
            null,
            PETTY_CASH_IDENTITY_NORMALIZATION_SOURCE
        ))
    ]);
    return { changedProjects, changedMovements };
}

export async function prepareReceiptCapture(file) {
    const isPdf = isPdfReceipt(file);
    const originalBlob = cloneOriginalReceipt(file);
    if (!originalBlob) throw new Error('Comprobante inválido.');
    await requestPersistentReceiptStorage();
    // Versión de la cámara (2.0 por defecto, 2.1 en Pruebas): tamaño de la vista previa y de lo que lee el lector.
    const profile = cameraProfile(state.settings);
    const preview = await createReceiptPreview(file, { preview: profile.preview, ocrMaxWidth: profile.ocrMaxWidth });
    const prepared = preview.processingDataUrl
        ? {
            fileDataUrl: preview.processingDataUrl,
            mimeType: 'image/jpeg',
            fileName: file?.name || 'factura.jpg'
        }
        : await prepareReceiptForOcr(file, { maxWidth: profile.ocrMaxWidth });
    return {
        originalBlob,
        processingDataUrl: prepared.fileDataUrl,
        processingMimeType: prepared.mimeType,
        previewDataUrl: preview.previewDataUrl,
        originalName: file?.name || null,
        originalType: receiptMimeType(file) || originalBlob.type || null,
        originalSize: Number(file?.size) || Number(originalBlob.size) || 0,
        originalLastModified: Number(file?.lastModified) || null,
        receiptKind: isPdf ? 'pdf' : 'image',
        pageCount: preview.pageCount,
        ocrMaxWidth: profile.ocrMaxWidth
    };
}

async function saveLocalReceiptCapture(txId, capture, metadata = {}) {
    // M3: un comprobante nuevo para este movimiento anula su borrado remoto pendiente.
    await cancelReceiptRemoteDelete({ db: indexedDBService, txId })
        .catch((error) => console.warn('receipt remote delete cancel', error));
    return indexedDBService.saveReceiptOriginal(
        txId,
        capture.originalBlob,
        capture.previewDataUrl,
        {
            originalName: capture.originalName,
            originalType: capture.originalType,
            originalSize: capture.originalSize,
            originalLastModified: capture.originalLastModified,
            receiptKind: capture.receiptKind,
            pageCount: capture.pageCount,
            ...(capture.ocrMaxWidth ? { ocrMaxWidth: capture.ocrMaxWidth } : {}),
            ...metadata
        }
    );
}

async function enqueueReceiptFile(file, period) {
    if (!file || !period) throw new Error('No hay una factura o periodo válido.');
    const capture = await prepareReceiptCapture(file);
    const now = Date.now();
    const movement = {
        id: uid('mov'),
        periodId: period.id,
        projectId: period.projectId,
        type: 'gasto',
        amount: 0,
        date: today(),
        hasReceipt: true,
        receiptStatus: 'local',
        receiptStorage: 'local-only',
        receiptKind: capture.receiptKind,
        receiptMimeType: capture.originalType,
        receiptPageCount: capture.pageCount,
        reviewPending: true,
        localDraft: true,
        createdBy: 'app',
        updatedAt: now
    };
    await assignNewMovementIdentity(movement, period, now, {
        localOnly: true,
        source: 'receipt-queue'
    });
    await saveLocalReceiptCapture(movement.id, capture, {
        periodId: period.id,
        projectId: period.projectId,
        queueStatus: 'queued',
        ocrStatus: 'pending'
    });
    pc().movements.push(movement);
    await saveMovementLocal(movement, 'receipt-queue');
    return { movement, capture };
}

let _receiptQueueProcessor = null;
let _receiptQueueFollowUpTimer = null;

function scheduleReceiptQueueFollowUp() {
    if (_receiptQueueFollowUpTimer !== null) return;
    _receiptQueueFollowUpTimer = setTimeout(() => {
        _receiptQueueFollowUpTimer = null;
        const processor = getReceiptQueueProcessor();
        if (processor.isRunning()) {
            scheduleReceiptQueueFollowUp();
            return;
        }
        pc().receiptQueueRequested = false;
        processPendingReceiptJobs().catch((error) => {
            console.warn('receipt queue follow-up', error);
        });
    }, 250);
}

async function refreshReceiptQueueSummary() {
    try {
        const jobs = await indexedDBService.listReceiptJobs();
        const counts = {
            active: 0,
            paused: 0,
            review: 0,
            drafts: 0
        };
        jobs.forEach((job) => {
            if (job.queueStatus === 'draft') counts.drafts++;
            else if (job.queueStatus === 'paused') counts.paused++;
            else if (job.queueStatus === 'awaiting-review') counts.review++;
            else if (['queued', 'retry-wait', 'waiting-network', 'waiting-session', 'processing'].includes(job.queueStatus)) counts.active++;
        });
        const d = pc();
        d.receiptQueueSummary = counts;
        d.receiptQueueHiddenIds = jobs
            .filter(isReceiptJobIncomplete)
            .map((job) => job.txId);

        const batchProgress = summarizeReceiptBatch(d.receiptBatchProgress, jobs);
        if (batchProgress) {
            d.batchStatus = batchProgress.label;
            if (batchProgress.finished && batchProgress.failedToSave === 0) {
                d.receiptBatchProgress = null;
                d.batchStatus = null;
            }
        }
        window.render?.();
        return counts;
    } catch (error) {
        console.warn('receipt queue summary', error);
        return { active: 0, paused: 0, review: 0, drafts: 0 };
    }
}

function getReceiptQueueProcessor() {
    if (_receiptQueueProcessor) return _receiptQueueProcessor;
    _receiptQueueProcessor = createReceiptQueueProcessor({
        receiptStore: indexedDBService,
        getMovement: (id) => pc().movements.find((movement) => movement.id === id),
        saveMovement: (movement) => saveMovementLocal(movement, 'receipt-ocr'),
        getIdToken: async () => auth?.currentUser?.getIdToken(),
        getOcrUrl: () => APP_CONFIG?.OCR_WEBHOOK_URL,
        allowedCategories: CATEGORIAS,
        onProgress: refreshReceiptQueueSummary
    });
    return _receiptQueueProcessor;
}

export async function processPendingReceiptJobs(options = {}) {
    const d = pc();
    const processor = getReceiptQueueProcessor();
    if (processor.isRunning()) {
        d.receiptQueueRequested = true;
        scheduleReceiptQueueFollowUp();
        return { running: true, processed: 0, failed: 0, skipped: 0 };
    }
    d.receiptQueueRunning = true;
    window.render?.();
    try {
        return await processor.process(options);
    } finally {
        d.receiptQueueRunning = false;
        await refreshReceiptQueueSummary();
        if (d.receiptQueueRequested) {
            scheduleReceiptQueueFollowUp();
        }
    }
}

async function recoverLocalReceiptDrafts() {
    const d = pc();
    const jobs = await indexedDBService.listReceiptJobs([
        'draft',
        'queued',
        'retry-wait',
        'waiting-network',
        'waiting-session',
        'processing'
    ]).catch(() => []);
    if (!jobs.length) return 0;
    const periodById = new Map(d.periods.map((period) => [period.id, period]));
    let recovered = 0;

    for (const job of jobs) {
        const existing = d.movements.find((movement) => movement.id === job.txId);
        if (existing) {
            if (job.queueStatus === 'draft' || job.queueStatus === 'processing') {
                await indexedDBService.updateReceiptJob(job.txId, {
                    queueStatus: 'queued',
                    ocrStatus: job.ocrStatus === 'extracted' ? 'extracted' : 'pending'
                });
            }
            recovered++;
            continue;
        }
        const period = periodById.get(job.periodId);
        if (!period) continue;
        const captured = Number(job.createdAt) ? new Date(Number(job.createdAt)) : new Date();
        const now = Date.now();
        const movement = {
            id: job.txId,
            periodId: period.id,
            projectId: job.projectId || period.projectId,
            type: 'gasto',
            amount: 0,
            date: captured.toISOString().slice(0, 10),
            hasReceipt: true,
            receiptStatus: 'local',
            receiptStorage: 'local-only',
            reviewPending: true,
            localDraft: true,
            recoveredFromReceipt: true,
            createdBy: 'app',
            updatedAt: now
        };
        await assignNewMovementIdentity(movement, period, Number(job.createdAt) || now, {
            localOnly: true,
            source: 'receipt-queue'
        });
        d.movements.push(movement);
        await saveMovementLocal(movement, 'receipt-queue');
        await indexedDBService.updateReceiptJob(job.txId, {
            queueStatus: 'queued',
            ocrStatus: 'pending',
            recoveredAt: Date.now()
        });
        recovered++;
    }
    return recovered;
}

function dedupById(arr) {
    return arr ? [...new Map(arr.map(i => [i.id, i])).values()] : [];
}

// ── helpers varios ────────────────────────────────────────────────────
function uid(prefix) { return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }
function today() { return new Date().toISOString().slice(0, 10); }
function rd(n) { return 'RD$ ' + (Number(n) || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function currentProject() {
    const d = pc();
    return d.projects.find(p => p.id === d.selectedProjectId) || null;
}
function currentPeriod() {
    const d = pc();
    return d.periods.find(p => p.id === d.selectedPeriodId) || null;
}

/** Hay un periodo abierto donde una foto de factura se puede guardar (pcCameraBatchPhoto). */
export function canCapturePettyCashReceipt() {
    const period = currentPeriod();
    return !!period && period.status !== 'cerrada';
}

export function getPettyCashCatalogState() {
    const d = pc();
    const hasOpenPeriod = (d.periods || []).some((p) => p && p.status !== 'cerrada');
    const hasProjects = (d.projects || []).length > 0;
    const remoteSynced = Boolean(_remoteCatalogSynced.projects && _remoteCatalogSynced.periods);
    let status = 'empty';
    if (hasOpenPeriod) {
        status = 'ready';
    } else if (auth?.currentUser && !_remoteCatalogSynced.periods) {
        status = (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'offline' : 'loading';
    }
    return { status, hasOpenPeriod, hasProjects, remoteSynced };
}

export function getPettyCashBackupCoverage() {
    const d = pc();
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const liveActive = PettyCashLiveSyncCoordinator.role() !== 'inactive';
    const catalogSynced = liveActive && !offline && Boolean(_remoteCatalogSynced.projects && _remoteCatalogSynced.periods);
    const allPeriodIds = [...new Set(
        (d.periods || []).filter((p) => p?.id).map((p) => String(p.id))
    )];
    const coveredPeriodIds = allPeriodIds.filter((id) => _remoteVerifiedMovementPeriods.has(id));
    const missingPeriodIds = allPeriodIds.filter((id) => !_remoteVerifiedMovementPeriods.has(id));
    const allMovementsSynced = catalogSynced && missingPeriodIds.length === 0;
    const mode = allMovementsSynced
        ? 'verified-complete'
        : (catalogSynced ? 'partial-remote' : 'local-only');
    const isLocalEmpty = (d.projects || []).length === 0 &&
        (d.periods || []).length === 0 &&
        (d.movements || []).length === 0;
    return {
        mode,
        remoteSynced: allMovementsSynced,
        catalogSynced,
        liveActive,
        coveredPeriodIds,
        missingPeriodIds,
        missingPeriodCount: missingPeriodIds.length,
        offline,
        loadedClosedPeriods: [..._remoteLoadedMovementPeriods],
        isLocalEmpty,
        uid: auth?.currentUser?.uid || null
    };
}

export function pettyCashVoiceContext() {
    const d = pc();
    return {
        projects: d.projects,
        periods: d.periods.filter(p => p.status !== 'cerrada'),
        selectedPeriodId: d.selectedPeriodId,
        categories: CATEGORIAS,
        catalogStatus: getPettyCashCatalogState().status
    };
}
export async function scanPettyCashDraftReceipt(form) {
    const capture = form.photoCapture;
    const user = auth?.currentUser;
    if (!capture || !user) throw Error('Adjunta una foto e inicia sesión para leerla.');
    const data = await requestReceiptOcr({ url: APP_CONFIG.OCR_WEBHOOK_URL, idToken: await user.getIdToken(), fileDataUrl: capture.processingDataUrl, mimeType: capture.processingMimeType, fileName: capture.originalName });
    return normalizeReceiptOcr(data, CATEGORIAS);
}
export function openPettyCashVoiceMovement(movement) {
    const d = pc();
    d.selectedProjectId = movement.projectId; d.selectedPeriodId = movement.periodId; d.editMov = movement.id;
    clearStagedEdit(d);          // lo que estaba en espera era de otro gasto
    persist(); refreshLiveMovementScope(); window.changeTab?.('pettycash');
}
export async function discardPettyCashVoiceDraft(form) {
    if (!form?.photoDataUrl || pc().movements.some(movement => movement.id === form.id)) return;
    await indexedDBService.deleteReceipt(form.id);
}

/**
 * Estado de cada foto de la cámara nueva (PettyCashCamera): lectura en la
 * cola + revisiones locales del gasto leído (PettyCashReceiptChecks).
 * @returns {Promise<Map<string, {state, issues, data}>>}
 */
/**
 * Corrige un gasto desde la vista previa de la cámara: aplica `patch` (p. ej.
 * usar el ITBIS calculado) o guarda `accept` (el código del aviso que se dio
 * por bueno, para que no vuelva a salir). Un borrador de la cola se guarda solo
 * local, igual que al leerlo; uno ya confirmado se guarda normal.
 */
export async function applyReceiptFix(id, { patch = null, accept = null } = {}, {
    save = (mov, { local }) => (local ? saveMovementLocal(mov, 'receipt-fix') : saveMovement(mov, null, 'receipt-fix'))
} = {}) {
    const mov = pc().movements.find(m => m.id === id);
    if (!mov) return false;
    if (patch) Object.assign(mov, patch);
    if (accept) {
        const accepted = Array.isArray(mov.reviewAccepted) ? mov.reviewAccepted : [];
        if (!accepted.includes(accept)) mov.reviewAccepted = [...accepted, accept];
    }
    mov.updatedAt = Date.now();
    await save(mov, { local: !!mov.localDraft });
    return true;
}

/**
 * "Volver a leer" desde la vista previa de la cámara: la misma foto vuelve a
 * la cola del lector. Se borran los recuadros y los avisos aceptados de la
 * lectura anterior, porque la nueva puede traer otros datos. Necesita la foto
 * original guardada en este teléfono.
 */
export async function rereadReceipt(id, {
    getJob = (txId) => indexedDBService.getReceipt(txId),
    updateJob = (txId, patch) => indexedDBService.updateReceiptJob(txId, patch),
    save = (mov) => (mov.localDraft ? saveMovementLocal(mov, 'receipt-reread') : saveMovement(mov, null, 'receipt-reread')),
    process = (options) => processPendingReceiptJobs(options)
} = {}) {
    const mov = pc().movements.find(m => m.id === id);
    if (!mov) return false;
    const job = await Promise.resolve().then(() => getJob(id)).catch(() => null);
    if (!job?.originalBlob) return false;
    delete mov.ocrBoxes;
    delete mov.reviewAccepted;
    mov.updatedAt = Date.now();
    await save(mov);
    await updateJob(id, { queueStatus: 'queued', ocrStatus: 'pending', attempts: 0, nextRetryAt: null, lastError: null });
    Promise.resolve(process({ txIds: [id] })).catch((error) => console.warn('reread receipt', error));
    return true;
}

/** Proyecto de caja chica de un gasto (o del periodo actual). */
function projectOfMovement(movement, period) {
    const id = movement?.projectId || period?.projectId;
    return pc().projects.find(p => p.id === id) || null;
}

export async function cameraItemsState(ids = [], { listJobs = () => indexedDBService.listReceiptJobs() } = {}) {
    const jobs = await listJobs();
    const byId = new Map((jobs || []).map(job => [job.txId, job]));
    const d = pc();
    const period = currentPeriod();
    const periodMovements = d.movements.filter(m => m.periodId === period?.id);
    return new Map(ids.map((id) => {
        const movement = d.movements.find(m => m.id === id) || null;
        const job = byId.get(id) || (movement && Number(movement.amount) ? { ocrStatus: 'extracted' } : {});
        const review = receiptReviewState(job, movement, { period, movements: periodMovements, ...projectFiscal(projectOfMovement(movement, period)) });
        const data = cameraItemData(movement, { money: rd });
        return [id, { ...review, data }];
    }));
}

function pickWithSystemCamera() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.addEventListener('change', () => window.pcCameraBatchPhoto?.(input), { once: true });
    input.click();
}

let _receiptCamera = null;
let _cameraDiagnostics = null;
const cameraDiagnostics = () => (_cameraDiagnostics ||= createCameraDiagnostics());

/** Configuración → Tests → "Copiar": el diagnóstico de la cámara (solo números) al portapapeles. */
export async function copyCameraDiagnostics({ clipboard = globalThis.navigator?.clipboard } = {}) {
    const text = createCameraDiagnostics().exportText();
    try {
        await clipboard.writeText(text);
        return true;
    } catch (_) {
        // Sin portapapeles (permiso o navegador): se descarga como archivo.
        try {
            const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
            const a = Object.assign(document.createElement('a'), { href: url, download: 'diagnostico-camara.json' });
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (_) { /* nada más que hacer */ }
        return false;
    }
}

function receiptCamera(createReceiptCamera) {
    if (_receiptCamera) return _receiptCamera;
    _receiptCamera = createReceiptCamera({
        capture: async (file) => {
            const period = currentPeriod();
            if (!period || period.status === 'cerrada') throw new Error('no hay un periodo abierto');
            const { movement, capture } = await enqueueReceiptFile(file, period);
            await refreshReceiptQueueSummary();
            processPendingReceiptJobs({ txIds: [movement.id] })
                .catch((error) => console.warn('camera OCR queue', error));
            return { id: movement.id, previewUrl: capture.previewDataUrl };
        },
        getItemsState: (ids) => cameraItemsState(ids),
        profile: () => cameraProfile(state.settings),
        autoCrop: () => state.settings?.receiptAutoCrop === true,
        straighten: () => state.settings?.receiptStraighten === true,
        confirmBeforeSend: () => receiptCameraConfirmEnabled(state.settings),
        onConfirmChange: (next) => {
            try {
                stateManager.batchSetState(() => {
                    if (!state.settings) state.settings = {};
                    state.settings.receiptCameraConfirm = !!next;
                    state.settings.updatedAt = Date.now();
                    state.settings._isDirty = true;
                });
                Promise.resolve(saveApplicationData?.()).catch((error) => console.warn('camera confirm save', error));
            } catch (error) {
                console.warn('camera confirm change', error);
            }
        },
        onFix: (id, fix) => applyReceiptFix(id, fix),
        onRescan: (id) => rereadReceipt(id),
        diag: cameraDiagnostics(),
        onReview: (id) => window.pcOpenMovement?.(id),
        onDelete: async (id) => {
            const before = pc().movements.length;
            await window.pcDeleteMovement?.(id);
            return pc().movements.length < before;
        },
        onFinish: () => {
            refreshReceiptQueueSummary();
            processPendingReceiptJobs().catch((error) => console.warn('camera finish', error));
            window.render?.();
        },
        notify: (message, type) => window.showNotification?.(message, type),
        fallbackPick: pickWithSystemCamera,
        periodLabel: () => {
            const period = currentPeriod();
            const project = pc().projects.find(p => p.id === period?.projectId);
            return [project?.name, period?.label || period?.name].filter(Boolean).join(' · ');
        }
    });
    return _receiptCamera;
}

/** Abre la cámara nueva (prueba en Configuración → Tests). */
export function openReceiptCamera() {
    ensureCss('pettycash');
    if (!canCapturePettyCashReceipt()) {
        window.showNotification?.('Abre o elige un periodo de caja chica para agregar facturas.', 'info');
        return;
    }
    return openLazyModule(receiptCameraModule, ({ createReceiptCamera }) => {
        if (canCapturePettyCashReceipt()) return receiptCamera(createReceiptCamera).open();
    }, 'Cámara de facturas');
}

// ══ carga local (IndexedDB) — corre al arrancar, con o sin sesión ═════════
let _pcLocalLoadPromise = null;
let _liveMovementPeriodIds = [];
let _liveSyncRequested = false;
let _idleStopTimer = null;
const IDLE_STOP_GRACE_MS = 90_000;
const _remoteLoadedMovementPeriods = new Set();
const _remoteVerifiedMovementPeriods = new Set();
const _inFlightHistoricalLoads = new Map();
const _remoteCatalogSynced = { projects: false, periods: false };
let _syncEpoch = 0;
const _movementCoordinator = createPettyCashLiveSyncCoordinator({
    liveSync: createPettyCashLiveSync()
});

function isSyncSessionCurrent(expectedUid, epoch) {
    return Boolean(expectedUid)
        && _syncEpoch === epoch
        && auth?.currentUser?.uid === expectedUid
        && !isDetachedRestoreSyncBlocked();
}

function isConfirmedServerMeta(meta) {
    if (!meta || typeof meta !== 'object') return false;
    if (meta.authoritative === false) return false;
    if (typeof meta.fromCache !== 'boolean') return false;
    return !meta.fromCache && !meta.hasPendingWrites;
}

function invalidateLiveVerification() {
    _remoteCatalogSynced.projects = false;
    _remoteCatalogSynced.periods = false;
    _remoteVerifiedMovementPeriods.clear();
}

function resolveActivePeriod(periods = pc().periods) {
    const d = pc();
    const list = Array.isArray(periods) ? periods : [];
    if (d.selectedPeriodId) {
        const selected = list.find((period) => String(period?.id) === String(d.selectedPeriodId));
        if (selected) return selected;
    }
    const obra = _obraScope();
    const projectId = d.selectedProjectId || (d.projects.length ? pickCajaForObra(d.projects, null, obra) : null);
    if (!projectId) return null;
    const pers = periodsOfProject(list, projectId);
    return pers[0] || null;
}

function activeMovementPeriodIds(periods = pc().periods) {
    const period = resolveActivePeriod(periods);
    if (!period?.id || period.status === 'cerrada') return [];
    return [String(period.id)];
}

function sameIds(left, right) {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}

function movementSyncConfig(periodIds, expectedUid = auth?.currentUser?.uid || null, epoch = _syncEpoch) {
    const scopeIds = [...periodIds];
    const isCurrent = () => isSyncSessionCurrent(expectedUid, epoch);
    let lastAppliedConfirmed = false;
    let applySeq = 0;
    return {
        scopeKey: scopeIds.join('|'),
        subscribe: (cb) => PettyCashRepository.movements.subscribeForPeriods(scopeIds, cb),
        onApply: async (list, meta) => {
            if (!isCurrent()) return;
            const confirmed = isConfirmedServerMeta(meta);
            if (meta?.metadataOnly) {
                if (!confirmed || lastAppliedConfirmed) return;
            }
            const seq = ++applySeq;
            const isStillCurrent = () => isCurrent() && seq === applySeq;
            const merged = await PettyCashStore.applyRemote(
                'movements',
                dedupById(list),
                {
                    periodIds: scopeIds,
                    fromCache: Boolean(meta?.fromCache),
                    hasPendingWrites: Boolean(meta?.hasPendingWrites),
                    retainLocal: !confirmed,
                    expectedUid,
                    isCurrent: isStillCurrent
                }
            );
            if (merged === null || !isStillCurrent()) return;
            lastAppliedConfirmed = confirmed;
            if (confirmed) scopeIds.forEach((id) => _remoteVerifiedMovementPeriods.add(id));
            pc().movements = dedupById(merged);
            await normalizeMovementIdentity(pc());
            window.render?.();
        }
    };
}

function syncActivePeriodClosure() {
    const active = resolveActivePeriod(pc().periods);
    if (active?.id && active.status === 'cerrada') {
        loadHistoricalPeriodMovements(active.id)
            .catch((error) => console.warn('petty cash history load', error));
    }
}

function refreshLiveMovementScope() {
    const expectedUid = auth?.currentUser?.uid || null;
    if (
        !expectedUid ||
        isDetachedRestoreSyncBlocked() ||
        PettyCashLiveSyncCoordinator.role() === 'inactive' ||
        PettyCashLiveSyncCoordinator.uid?.() !== expectedUid
    ) {
        return false;
    }
    const nextIds = activeMovementPeriodIds();
    const movementActive = _movementCoordinator.role() !== 'inactive';
    const expectedMoveKey = nextIds.length ? `${expectedUid}:period:${nextIds[0]}` : null;
    if (
        sameIds(nextIds, _liveMovementPeriodIds) &&
        ((nextIds.length === 0 && !movementActive) || (nextIds.length > 0 && _movementCoordinator.uid?.() === expectedMoveKey))
    ) {
        return false;
    }
    _liveMovementPeriodIds = nextIds;
    if (nextIds.length === 0) {
        _movementCoordinator.stop().catch(() => undefined);
        return true;
    }
    _movementCoordinator.start({
        uid: expectedMoveKey,
        config: {
            movements: movementSyncConfig(nextIds, expectedUid, _syncEpoch)
        }
    }).catch((error) => console.warn('petty cash movement scope sync', error));
    return true;
}

async function loadHistoricalPeriodMovements(periodId, { force = false } = {}) {
    const cleanId = String(periodId || '').trim();
    const expectedUid = auth?.currentUser?.uid || null;
    const epoch = _syncEpoch;
    const isCurrent = () => isSyncSessionCurrent(expectedUid, epoch);
    if (
        !cleanId ||
        !isCurrent() ||
        (!force && _remoteLoadedMovementPeriods.has(cleanId))
    ) return;
    const period = pc().periods.find((item) => String(item.id) === cleanId);
    if (!period || period.status !== 'cerrada') return;
    if (!force && _inFlightHistoricalLoads.has(cleanId)) {
        return _inFlightHistoricalLoads.get(cleanId);
    }
    const task = (async () => {
        let list;
        try {
            list = await PettyCashRepository.movements.loadForPeriod(cleanId);
        } catch (error) {
            console.warn('petty cash history load failed (preserving local cache):', error);
            return;
        }
        if (!Array.isArray(list) || !isCurrent()) return;
        const meta = list._snapshotMeta || null;
        const confirmed = isConfirmedServerMeta(meta);
        const merged = await PettyCashStore.applyRemote(
            'movements',
            dedupById(list),
            {
                periodIds: [cleanId],
                fromCache: Boolean(meta?.fromCache),
                hasPendingWrites: Boolean(meta?.hasPendingWrites),
                retainLocal: !confirmed,
                expectedUid,
                isCurrent
            }
        );
        if (merged === null || !isCurrent()) return;
        pc().movements = dedupById(merged);
        if (confirmed) {
            _remoteLoadedMovementPeriods.add(cleanId);
            _remoteVerifiedMovementPeriods.add(cleanId);
        }
        await normalizeMovementIdentity(pc());
        window.render?.();
    })();
    _inFlightHistoricalLoads.set(cleanId, task);
    try {
        await task;
    } finally {
        if (_inFlightHistoricalLoads.get(cleanId) === task) {
            _inFlightHistoricalLoads.delete(cleanId);
        }
    }
}

export function cancelPettyCashIdleStop() {
    if (_idleStopTimer !== null) {
        clearTimeout(_idleStopTimer);
        _idleStopTimer = null;
    }
}

export function schedulePettyCashIdleStop(delayMs = IDLE_STOP_GRACE_MS) {
    cancelPettyCashIdleStop();
    _liveSyncRequested = false;
    if (PettyCashLiveSyncCoordinator.role() === 'inactive' && _movementCoordinator.role() === 'inactive') return;
    _idleStopTimer = setTimeout(() => {
        _idleStopTimer = null;
        const hidden = typeof document !== 'undefined' && document.hidden === true;
        if (!hidden && state.activeTab === 'pettycash') return;
        _syncEpoch += 1;
        _liveSyncRequested = false;
        _liveMovementPeriodIds = [];
        invalidateLiveVerification();
        PettyCashLiveSyncCoordinator.stop().catch(() => undefined);
        _movementCoordinator.stop().catch(() => undefined);
    }, Math.max(0, Number(delayMs) || 0));
}

export async function activatePettyCashSync() {
    _liveSyncRequested = true;
    cancelPettyCashIdleStop();
    return startPettyCashSync();
}

/**
 * Carga bajo demanda el catálogo y todos los periodos de Caja Chica que aún
 * no estén verificados desde servidor en este dispositivo, para completar un
 * respaldo sin tener que abrir cada periodo manualmente.
 * Respeta sesión, `expectedUid`, epoch y `DetachedRestoreGuard`.
 */
export async function syncAllPettyCashForBackup({ onProgress = null, timeoutMs = 15000 } = {}) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, reason: 'offline', coverage: getPettyCashBackupCoverage(), loadedPeriods: 0, failedPeriods: [] };
    }
    const expectedUid = auth?.currentUser?.uid || null;
    if (!expectedUid) {
        return { ok: false, reason: 'no-session', coverage: getPettyCashBackupCoverage(), loadedPeriods: 0, failedPeriods: [] };
    }
    if (isDetachedRestoreSyncBlocked()) {
        return { ok: false, reason: 'detached-restore-blocked', coverage: getPettyCashBackupCoverage(), loadedPeriods: 0, failedPeriods: [] };
    }

    await activatePettyCashSync();
    const epoch = _syncEpoch;
    const isCurrent = () => isSyncSessionCurrent(expectedUid, epoch);

    const deadline = Date.now() + Math.max(500, Number(timeoutMs) || 15000);
    while (isCurrent() && !(_remoteCatalogSynced.projects && _remoteCatalogSynced.periods) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (!isCurrent()) {
        return { ok: false, reason: 'session-changed', coverage: getPettyCashBackupCoverage(), loadedPeriods: 0, failedPeriods: [] };
    }
    if (!(_remoteCatalogSynced.projects && _remoteCatalogSynced.periods)) {
        return { ok: false, reason: 'catalog-timeout', coverage: getPettyCashBackupCoverage(), loadedPeriods: 0, failedPeriods: [] };
    }

    const initialCoverage = getPettyCashBackupCoverage();
    const missingIds = [...initialCoverage.missingPeriodIds];
    let loadedPeriods = 0;
    const failedPeriods = [];

    for (let i = 0; i < missingIds.length; i += 1) {
        if (!isCurrent()) {
            return { ok: false, reason: 'session-changed', coverage: getPettyCashBackupCoverage(), loadedPeriods, failedPeriods };
        }
        const cleanId = String(missingIds[i]).trim();
        onProgress?.({ current: i + 1, total: missingIds.length, periodId: cleanId });
        try {
            const list = await PettyCashRepository.movements.loadForPeriod(cleanId);
            if (!Array.isArray(list) || !isCurrent()) {
                failedPeriods.push(cleanId);
                continue;
            }
            const meta = list._snapshotMeta || null;
            const confirmed = isConfirmedServerMeta(meta);
            const merged = await PettyCashStore.applyRemote(
                'movements',
                dedupById(list),
                {
                    periodIds: [cleanId],
                    fromCache: Boolean(meta?.fromCache),
                    hasPendingWrites: Boolean(meta?.hasPendingWrites),
                    retainLocal: !confirmed,
                    expectedUid,
                    isCurrent
                }
            );
            if (merged === null || !isCurrent()) {
                failedPeriods.push(cleanId);
                continue;
            }
            pc().movements = dedupById(merged);
            if (confirmed) {
                _remoteLoadedMovementPeriods.add(cleanId);
                _remoteVerifiedMovementPeriods.add(cleanId);
                loadedPeriods += 1;
            } else {
                failedPeriods.push(cleanId);
            }
        } catch (error) {
            console.warn('petty cash backup sync period failed:', cleanId, error);
            failedPeriods.push(cleanId);
        }
    }

    if (loadedPeriods > 0) {
        await normalizeMovementIdentity(pc());
        window.render?.();
    }

    const finalCoverage = getPettyCashBackupCoverage();
    return {
        ok: finalCoverage.mode === 'verified-complete',
        reason: finalCoverage.mode === 'verified-complete' ? null : (failedPeriods.length > 0 ? 'period-errors' : 'incomplete'),
        coverage: finalCoverage,
        loadedPeriods,
        failedPeriods
    };
}

export async function loadPettyCashLocal() {
    if (_pcLocalLoadPromise) return _pcLocalLoadPromise;
    _pcLocalLoadPromise = (async () => {
        const d = pc();
        try {
            await PettyCashStore.migrateFromLocalStorage();
            const local = await PettyCashStore.loadLocal();
            d.projects = dedupById(local.projects);
            d.periods = dedupById(local.periods);
            d.movements = dedupById(local.movements);
            await normalizeMovementIdentity(d);
            await recoverLocalReceiptDrafts();
            await refreshReceiptQueueSummary();
            window.render?.();
        } catch (e) {
            console.warn('⚠️ loadPettyCashLocal:', e);
        }
    })();
    return _pcLocalLoadPromise;
}

// ══ carga inicial + live sync diferido (llamado desde app.js tras login) ═
export async function startPettyCashSync() {
    await loadPettyCashLocal();          // primero lo local (offline-safe)
    const expectedUid = auth?.currentUser?.uid || null;
    if (!expectedUid) return;

    // Drenar trabajo pendiente local aunque el módulo no se abra (0 lecturas
    // remotas ni getIdToken si no hay pendientes en IndexedDB).
    if (await PettyCashStore.hasPendingOutbox(expectedUid)) {
        PettyCashStore.flush();          // empujar cambios pendientes (offline → nube)
    }
    if (await PettyCashStore.hasPendingMirror(expectedUid)) {
        PettyCashStore.flushMirror();    // espejo secundario; nunca bloquea Firebase
    }

    // Reanudar OCR local, subidas y borrados pendientes de comprobantes.
    processPendingReceiptJobs().catch((e) => console.warn('receipt queue startup', e));
    uploadPendingReceipts();
    drainPendingReceiptDeletes();

    // Fase A (#415): evitar suscripciones y lecturas automáticas de Caja Chica
    // cuando el usuario no ha entrado al módulo ni lo ha solicitado.
    if (isDetachedRestoreSyncBlocked()) return;
    const forceLive = _liveSyncRequested;
    const hidden = typeof document !== 'undefined' && document.hidden === true;
    if (hidden || (!forceLive && state.activeTab !== 'pettycash')) return;
    if (auth?.currentUser?.uid !== expectedUid) return;
    cancelPettyCashIdleStop();

    // Si ya estamos activos para este UID (p. ej. retorno dentro de la ventana
    // de gracia o navegación desde voz), solo refrescar el período activo.
    if (
        PettyCashLiveSyncCoordinator.role() !== 'inactive' &&
        PettyCashLiveSyncCoordinator.uid?.() === expectedUid
    ) {
        refreshLiveMovementScope();
        syncActivePeriodClosure();
        return;
    }

    const epoch = ++_syncEpoch;
    const isCurrent = () => isSyncSessionCurrent(expectedUid, epoch);
    let projectsLastConfirmed = false;
    let projectsApplySeq = 0;
    let periodsLastConfirmed = false;
    let periodsApplySeq = 0;

    // onSnapshot entrega el estado inicial de cada colección. Usarlo como
    // carga remota evita pagar primero getDocs() y volver a leer exactamente
    // los mismos documentos al abrir los listeners.
    // projects + periods comparten lease por UID; movements usa coordinador por
    // período activo (SUS2 Opción B1) para no bloquear pestañas en períodos distintos.
    await PettyCashLiveSyncCoordinator.start({
        uid: expectedUid,
        config: {
            projects: {
                subscribe: (cb) => PettyCashRepository.projects.subscribe(cb),
                onApply: async (list, meta) => {
                    if (!isCurrent()) return;
                    const confirmed = isConfirmedServerMeta(meta);
                    if (meta?.metadataOnly) {
                        if (!confirmed || projectsLastConfirmed) return;
                    }
                    const seq = ++projectsApplySeq;
                    const isStillCurrent = () => isCurrent() && seq === projectsApplySeq;
                    const merged = await PettyCashStore.applyRemote('projects', dedupById(list), {
                        fromCache: Boolean(meta?.fromCache),
                        hasPendingWrites: Boolean(meta?.hasPendingWrites),
                        retainLocal: !confirmed,
                        expectedUid,
                        isCurrent: isStillCurrent
                    });
                    if (merged === null || !isStillCurrent()) return;
                    projectsLastConfirmed = confirmed;
                    if (confirmed) _remoteCatalogSynced.projects = true;
                    pc().projects = dedupById(merged);
                    refreshLiveMovementScope();
                    syncActivePeriodClosure();
                    window.render?.();
                }
            },
            periods: {
                subscribe: (cb) => PettyCashRepository.periods.subscribe(cb),
                onApply: async (list, meta) => {
                    if (!isCurrent()) return;
                    const confirmed = isConfirmedServerMeta(meta);
                    if (meta?.metadataOnly) {
                        if (!confirmed || periodsLastConfirmed) return;
                    }
                    const seq = ++periodsApplySeq;
                    const isStillCurrent = () => isCurrent() && seq === periodsApplySeq;
                    const merged = await PettyCashStore.applyRemote('periods', dedupById(list), {
                        fromCache: Boolean(meta?.fromCache),
                        hasPendingWrites: Boolean(meta?.hasPendingWrites),
                        retainLocal: !confirmed,
                        expectedUid,
                        isCurrent: isStillCurrent
                    });
                    if (merged === null || !isStillCurrent()) return;
                    periodsLastConfirmed = confirmed;
                    if (confirmed) _remoteCatalogSynced.periods = true;
                    pc().periods = dedupById(merged);
                    refreshLiveMovementScope();
                    syncActivePeriodClosure();
                    window.render?.();
                }
            }
        }
    });
    if (!isCurrent()) return;
    refreshLiveMovementScope();
    syncActivePeriodClosure();
}

function receiptOcrMetadata(movement) {
    if (!movement) return {};
    const fields = [
        'rncEmisor', 'ncf', 'cliente', 'rncCliente', 'subtotal', 'itbis',
        'descuento', 'propina', 'exento', 'itbisIncluido',
        'total', 'fechaEmision', 'fechaVencimiento', 'notas', 'items'
    ];
    return fields.reduce((result, field) => {
        if (movement[field] !== undefined && movement[field] !== null) {
            result[field] = movement[field];
        }
        return result;
    }, {});
}

// Respalda en Supabase (vía n8n) únicamente originales ya confirmados por el
// usuario. El Blob local se conserva; los reintentos son idempotentes por txId.
let _uploadingReceipts = false;
export async function uploadPendingReceipts(report = null) {
    // Serializar también la escritura de la referencia remota entre pestañas.
    if (globalThis.navigator?.locks?.request) {
        const same = captureOutboxDataset();
        return navigator.locks.request('sa-receipt-uploads', () => same() && uploadConfirmedReceipts(report));
    }
    return uploadConfirmedReceipts(report);
}

async function uploadConfirmedReceipts(report) {
    if (_uploadingReceipts) return;
    const url = APP_CONFIG && APP_CONFIG.RECEIPT_UPLOAD_URL;
    const user = auth && auth.currentUser;
    if (!url || !user || !canDrainOwner()) return;
    const current = captureOutboxDataset();
    if (isDetachedRestoreSyncBlocked()) return;
    let pend = [];
    try {
        const confirmed = await indexedDBService.listReceiptJobs(['confirmed']);
        pend = confirmed.filter(rec => rec.ownerUid === user.uid && isReceiptReadyForBackup(rec));
    } catch { return; }
    if (!pend || !pend.length) return;
    const expectedUid = user.uid;
    _uploadingReceipts = true;
    try {
        const idToken = await user.getIdToken();
        if (!current() || !canDrainOwner() || auth?.currentUser?.uid !== expectedUid) return;
        for (const rec of pend) {
            const expected = {ownerUid:expectedUid,originalId:rec.originalId,
                userConfirmedAt:rec.userConfirmedAt,token:receiptUploadToken(rec),
                valid:()=>current() && canDrainOwner() && auth?.currentUser?.uid === expectedUid};
            if (!current() || !canDrainOwner() || auth?.currentUser?.uid !== expectedUid) return;
            try {
                const movement = pc().movements.find(m => m.id === rec.txId);
                const fileDataUrl = await blobToDataUrl(rec.originalBlob);
                if (!current() || !canDrainOwner() || auth?.currentUser?.uid !== expectedUid) return;
                const started = await indexedDBService.updateReceiptJob(rec.txId, {
                    uploadStatus: 'uploading', uploadLastError: null
                },expected);
                if (!started) continue;
                if (!current() || !canDrainOwner() || auth?.currentUser?.uid !== expectedUid) return;
                const data = await uploadReceiptBackup({
                    url,
                    idToken,
                    txId: rec.txId,
                    uploadToken: receiptUploadToken(rec),
                    fileDataUrl,
                    mimeType: rec.originalType || rec.originalBlob?.type || 'image/jpeg',
                    originalName: rec.originalName || null,
                    pageCount: rec.pageCount || null,
                    projectId: rec.projectId || movement?.projectId || null,
                    periodId: rec.periodId || movement?.periodId || null,
                    userConfirmedAt: rec.userConfirmedAt,
                    ocr: receiptOcrMetadata(movement),
                    movement: movement || {}
                });
                const remote = await lookupReceiptBackup({
                    url,
                    idToken,
                    txId: rec.txId
                });
                if (!current() || !canDrainOwner() || auth?.currentUser?.uid !== expectedUid) return;
                if (!isReceiptBackupVerified(remote, rec.txId, data, expected)) {
                    throw new Error('El respaldo remoto no pudo verificarse.');
                }
                const remotePath = remote.receipt.storage_path;
                // Versión del servidor: el borrado remoto solo afecta a esta versión.
                const remoteVersion = data.receipt?.uploaded_at || remote.receipt?.uploaded_at || null;
                const verifiedAt = Date.now();
                const finalized = await indexedDBService.finalizeReceiptBackup(rec.txId, {
                    expected, remotePath,
                    remoteVersion,
                    remoteUploadToken: receiptUploadToken(rec),
                    remoteUploadedAt: verifiedAt,
                    remoteVerifiedAt: verifiedAt,
                    uploadLastError: null
                });
                if (!expected.valid() || finalized === false) continue;
                if (finalized === null) {
                    // El comprobante local ya no existe (movimiento borrado a mitad
                    // de la subida): pedir el borrado lógico de lo que se acaba de subir.
                    await enqueueReceiptRemoteDelete({
                        db: indexedDBService,
                        txId: rec.txId,
                        receipt: { uploadStatus: 'uploaded', remoteVersion },
                        ownerUid: user.uid
                    });
                    continue;
                }
                if (report && typeof report.receipts === 'number') report.receipts++;
                // El movimiento pudo borrarse mientras se subía: no resucitarlo.
                const liveMovement = pc().movements.find(m => m.id === rec.txId) || null;
                if (liveMovement && liveMovement === movement) {
                    const saved = await saveMovement({...liveMovement,receiptStatus:'uploaded',
                        receiptStorage:'supabase',receiptUrl:remotePath,updatedAt:verifiedAt},
                        null,'receipt-backup',{receiptToken:expected.token});
                    if (!expected.valid() || saved?.localOk === false) continue;
                    liveMovement.receiptStatus = 'uploaded';
                    liveMovement.receiptStorage = 'supabase';
                    liveMovement.receiptUrl = remotePath;
                    liveMovement.updatedAt = verifiedAt;
                }
            } catch (e) {
                if (!current() || !canDrainOwner() || auth?.currentUser?.uid !== expectedUid) return;
                console.warn('⚠️ uploadPendingReceipts(' + rec.txId + '):', e);
                const attempts = (Number(rec.uploadAttempts) || 0) + 1;
                await indexedDBService.updateReceiptJob(rec.txId, {
                    uploadStatus: 'retry-wait',
                    uploadAttempts: attempts,
                    uploadLastError: e.message || 'Error de respaldo',
                    nextUploadRetryAt: Date.now() + Math.min(60 * 60 * 1000, 15_000 * (2 ** Math.min(attempts, 6)))
                },expected).catch(() => null);
            }
        }
        persist(); window.render?.();
    } finally {
        _uploadingReceipts = false;
        window.dispatchEvent(new Event('sa:outbox-change'));
    }
    drainPendingReceiptDeletes();
}

// M3: borra el comprobante local y encola el borrado lógico de su respaldo.
async function discardMovementReceipt(txId) {
    let receipt = null;
    try { receipt = await indexedDBService.getReceipt(txId); } catch { receipt = null; }
    try {
        await enqueueReceiptRemoteDelete({
            db: indexedDBService,
            txId,
            receipt,
            // Sin sesión: la cuenta dueña de los datos de este dispositivo (la
            // que subió el comprobante). Nunca se envía con otra cuenta.
            ownerUid: auth?.currentUser?.uid || getLocalOwnerUid() || null
        });
    } catch (error) {
        console.warn('receipt remote delete enqueue', error);
    }
    await indexedDBService.deleteReceipt(txId);
}

let _drainingReceiptDeletes = false;
export async function drainPendingReceiptDeletes() {
    if (_drainingReceiptDeletes) return null;
    const url = APP_CONFIG && APP_CONFIG.RECEIPT_UPLOAD_URL;
    const user = auth && auth.currentUser;
    if (!url || !user || typeof user.getIdToken !== 'function') return null;
    if (isDetachedRestoreSyncBlocked()) return null;
    _drainingReceiptDeletes = true;
    try {
        const queued = await listReceiptRemoteDeletes(indexedDBService).catch(() => []);
        const now = Date.now();
        const hasPending = queued.some((entry) =>
            entry?.status === 'pending' &&
            entry?.ownerUid === user.uid &&
            Number(entry?.nextRetryAt || 0) <= now
        );
        if (!hasPending) return null;
        const idToken = await user.getIdToken();
        return await drainReceiptRemoteDeletes({
            db: indexedDBService,
            uid: user.uid,
            ...receiptDeleteTransport({ url, idToken, lookupReceipt: lookupReceiptBackup })
        });
    } catch (error) {
        console.warn('receipt remote delete drain', error);
        return null;
    } finally {
        _drainingReceiptDeletes = false;
    }
}

// ══ render ═════════════════════════════════════════════════════════════
/** Obra activa y obras conocidas, solo con Projects ON. */
function _obraScope() {
    if (!isProjectsEnabled()) return { obraId: null, knownObraIds: [], obras: [] };
    const scope = peekEntityScope();
    const snapshot = getProjectReconciliationSnapshot();
    const obras = Array.isArray(snapshot?.projects) ? snapshot.projects : [];
    return {
        obraId: scope?.enabled && scope?.projectId ? scope.projectId : null,
        knownObraIds: obras.map(obra => obra.id),
        obras
    };
}

export function PettyCashTab() {
    const d = pc();
    const prevProjectId = d.selectedProjectId;
    const prevPeriodId = d.selectedPeriodId;
    const obra = _obraScope();
    // Al cambiar de obra (o al abrir), la caja seleccionada pasa a una de la
    // obra activa si la que estaba es de otra obra.
    if (d.lastObraId !== obra.obraId) {
        d.lastObraId = obra.obraId;
        const next = pickCajaForObra(d.projects, d.selectedProjectId, obra);
        if (next !== d.selectedProjectId) {
            d.selectedProjectId = next;
            d.selectedPeriodId = null;
            d.movementSearchQuery = '';
            if (d.screenFilter === 'respaldo') d.screenFilter = 'todos';
            persist();
        }
    }
    // Auto-seleccionar el primer proyecto/periodo si no hay nada seleccionado
    // (en un dispositivo nuevo selectedProjectId viene null aunque haya datos).
    if (!d.selectedProjectId && d.projects.length) {
        d.selectedProjectId = pickCajaForObra(d.projects, null, obra);
    }
    if (d.selectedProjectId && !d.selectedPeriodId) {
        const pers = periodsOfProject(d.periods, d.selectedProjectId);
        if (pers.length) d.selectedPeriodId = pers[0].id;
    }
    if (
        (d.selectedProjectId !== prevProjectId || d.selectedPeriodId !== prevPeriodId) &&
        PettyCashLiveSyncCoordinator.role() !== 'inactive'
    ) {
        refreshLiveMovementScope();
        syncActivePeriodClosure();
    }
    const proj = currentProject();
    // REQ-R7A-01: preferencias antiguas no eligen una segunda vista.
    const top = `<div class="pcn-page-title">${shellIcon('dollar', { size: 20 })} Caja Chica</div>${_receiptQueueBanner(d)}${_compactTopbar(d, obra, proj)}`;
    const period = proj ? currentPeriod() : null;
    const inner = period
        ? _periodPanel(period, top)
        : `${top}${proj ? '<div class="pcn-empty" data-pcn-empty><div>Selecciona o crea un periodo de caja para empezar a registrar movimientos.</div><button type="button" class="pcn-cta" data-app-fn="pcNewPeriod">+ Crear periodo</button></div>' : _emptyProjects(obra)}`;
    return `<div class="pc-wrap pcn-wrap">${inner}</div>`;
}

function _receiptQueueBanner(d) {
    const summary = d.receiptQueueSummary || {};
    const pending = Number(summary.active) || 0;
    const paused = Number(summary.paused) || 0;
    if (!pending && !paused) return '';
    const running = !!d.receiptQueueRunning;
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const tone = paused ? 'bad' : (offline ? 'warn' : 'normal');
    const label = [
        pending ? `${pending} pendiente${pending === 1 ? '' : 's'}` : '',
        paused ? `${paused} pausada${paused === 1 ? '' : 's'}` : ''
    ].filter(Boolean).join(' · ');
    return `<div class="pcn-queue-banner" data-tone="${tone}">
        <div>
            <div class="pcn-queue-title">Facturas por procesar</div>
            <div class="pcn-small-muted">${esc(label)}${offline ? ' · Sin conexión' : ''}</div>
        </div>
        <button type="button" data-app-fn="pcContinueReceiptQueue" ${running || offline ? 'disabled' : ''}
            class="pcn-queue-continue">
            ${running ? 'Procesando…' : 'Continuar pendientes'}
        </button>
    </div>`;
}

function _cameraBatchModal(session) {
    if (!session?.active) return '';
    const count = Number(session.count) || 0;
    return `
    <div role="dialog" aria-modal="true" aria-labelledby="pc-camera-batch-title"
        class="pcn-dialog-overlay">
        <div class="pcn-batch-dialog">
            <div class="pcn-dialog-head">
                <div id="pc-camera-batch-title" class="pcn-dialog-title">Facturas desde la cámara</div>
                <div class="pcn-dialog-sub">Cada foto se guarda completa en este dispositivo antes de continuar.</div>
            </div>
            <div class="pcn-dialog-body">
                ${session.lastPreviewDataUrl
                    ? `<img src="${esc(_safeReceiptUrl(session.lastPreviewDataUrl))}" alt="Última factura capturada" class="pcn-batch-preview">`
                    : '<div class="pcn-batch-empty">Sin capturas todavía</div>'}
                <div aria-live="polite" class="pcn-batch-count">
                    <span class="pcn-batch-label">Guardadas localmente</span>
                    <strong class="pcn-batch-number">${count}</strong>
                </div>
            </div>
            <div class="pcn-batch-actions">
                <button type="button" data-app-fn="pcFinishCameraBatch"
                    class="pcn-secondary-action">Terminar</button>
                <label class="pcn-primary-action">
                    ${shellIcon('camera', { size: 17 })} Otra foto
                    <input type="file" accept="image/*" capture="environment" data-ui-change="pcCameraBatchPhoto" class="pcn-file-input">
                </label>
            </div>
        </div>
    </div>`;
}

function _receiptSourcePickerModal(open) {
    if (!open) return '';
    return `
    <div role="dialog" aria-modal="true" aria-labelledby="pc-receipt-source-title"
        class="pcn-dialog-overlay">
        <div class="pcn-source-dialog">
            <div class="pcn-source-head">
                <div>
                    <div id="pc-receipt-source-title" class="pcn-dialog-title">Agregar comprobantes</div>
                    <div class="pcn-dialog-sub">Selecciona imágenes de la galería o documentos guardados en el dispositivo.</div>
                </div>
                <button type="button" data-app-fn="pcCloseReceiptSourcePicker" aria-label="Cerrar selector de comprobantes"
                    class="pcn-dialog-close">${shellIcon('close')}</button>
            </div>
            <div class="pcn-source-grid">
                <label class="pcn-source-primary">
                    ${shellIcon('image', { size: 28 })}
                    <span>Galería</span>
                    <small class="pcn-source-caption">Fotos e imágenes</small>
                    <input type="file" accept="image/*" multiple data-ui-change="pcBatchPhotos" class="pcn-file-input">
                </label>
                <label class="pcn-source-secondary">
                    ${shellIcon('folder-open', { size: 28 })}
                    <span>Archivos / PDF</span>
                    <small class="pcn-source-caption-muted">Imágenes y documentos</small>
                    <input type="file" accept="image/*,application/pdf" multiple data-ui-change="pcBatchPhotos" class="pcn-file-input">
                </label>
            </div>
        </div>
    </div>`;
}

// ── pantalla nueva: barra superior de una línea (caja, periodo y acciones) ──
function _compactTopbar(d, obra, proj) {
    const view = filterCajasByObra(d.projects, { ...obra, showAll: !!d.showAllObras, selectedId: d.selectedProjectId });
    const obraName = (id) => obra.obras.find((item) => item.id === id)?.name || 'otra obra';
    const suffix = (p) => {
        if (!view.scoped) return '';
        const relation = cajaObraRelation(p, obra.obraId, obra.knownObraIds);
        if (relation === 'orphan') return ' (sin obra)';
        return relation === 'other' ? ` (${obraName(getOfficialProjectId(p))})` : '';
    };
    const projectOptions = view.visible.map((p) => `<option value="${p.id}" ${p.id === d.selectedProjectId ? 'selected' : ''}>${esc(p.name + suffix(p))}</option>`).join('');
    const period = proj ? currentPeriod() : null;
    const periods = proj ? periodsOfProject(d.periods, proj.id) : [];
    const periodOptions = periods.map((p) => `<option value="${p.id}" ${period && p.id === period.id ? 'selected' : ''}>${esc(p.label)}${p.status === 'cerrada' ? ' (cerrado)' : ''}</option>`).join('');
    const scopeLink = view.scoped && view.hiddenCount > 0
        ? `<button type="button" class="pcn-link" data-app-fn="pcToggleAllObras" data-petty-obra-filter>${d.showAllObras
            ? `Ver solo las cajas de ${esc(obraName(obra.obraId))}`
            : `Ver cajas de todas las obras (${view.hiddenCount} más)`}</button>` : '';
    const iconBtn = (fn, title, svg) => `<button type="button" class="pcn-icon-btn pcn-icon-btn--sm" data-app-fn="${fn}" title="${title}" aria-label="${title}">${svg}</button>`;
    const svgEdit = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    const svgFiscal = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M8 7h8M8 11h8M8 15h5"/></svg>';
    const svgTrash = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>';
    return `<div class="pcn-topbar" data-pcn-topbar>
        <select class="pcn-select" data-ui-change="pcSelectProject" aria-label="Caja chica">
            <option value="">— Selecciona un proyecto —</option>${projectOptions}
        </select>
        ${proj ? `<select class="pcn-select pcn-select--period" data-pcn-period data-ui-change="pcSelectPeriod" aria-label="Periodo">${periodOptions}</select>
        <button type="button" class="pcn-link" data-app-fn="pcNewPeriod">+ Periodo</button>
        ${iconBtn('pcEditProject', 'Renombrar proyecto', shellIcon('edit'))}${iconBtn('pcEditProjectFiscal', 'Datos fiscales del proyecto', shellIcon('file'))}${iconBtn('pcDeleteProject', 'Eliminar proyecto', shellIcon('delete'))}` : ''}
        <button type="button" class="pcn-link" data-app-fn="pcNewProject">+ Proyecto</button>
        ${scopeLink}
        ${_officialLinkDiagnostic(d, proj)}
    </div>`;
}

// F1.7 (DEP-SA-001): diagnóstico visible mínimo del vínculo oficial.
// Sólo con Projects ON; nunca filtra ni altera selección — las filas
// huérfanas y el historial se conservan y sólo se anuncian.
function _officialLinkDiagnostic(d, proj) {
    if (!isProjectsEnabled()) return '';
    const projects = Array.isArray(d?.projects) ? d.projects : [];
    if (!projects.length) return '';
    const snapshot = getProjectReconciliationSnapshot();
    const known = snapshot.projects || [];
    const valid = record => {
        const link = getOfficialProjectId(record);
        return link && (!snapshot.enabled || known.some(project => project.id === link));
    };
    if (proj && valid(proj)) {
        const link = getOfficialProjectId(proj);
        const name = known.find(project => project.id === link)?.name || 'Obra vinculada';
        return '<div data-petty-official-link="' + esc(link) + '" class="r07-recon-hint">Obra: ' + esc(name) + '</div>';
    }
    const count = proj ? 1 : projects.filter(record => !valid(record)).length;
    if (!count) return '';
    return '<div data-petty-official-orphan class="r07-recon-section-head">'
        + '<span>' + (count === 1 ? 'Caja sin obra asignada' : count + ' cajas sin obra asignada') + '</span>'
        + '<button type="button" class="btn-secondary" data-app-fn="openProjectReconciliation">Asignar obra</button></div>';
}

function _emptyProjects(obra = {}) {
    const elsewhere = obra.obraId && pc().projects.length > 0;
    return `<div class="pcn-empty-projects">
        <div class="pcn-empty-icon">${shellIcon('briefcase', { size: 48 })}</div>
        <p>${elsewhere ? 'Esta obra todavía no tiene caja chica. Crea una con «+ Proyecto».' : 'Crea tu primer proyecto/obra para empezar.'}</p>
    </div>`;
}

function _periodPanel(period, top = '') {
    const d = pc();
    const movs = movementsOfPeriod(d.movements, period.id);
    const duplicateFindings = detectPettyCashDuplicates(d.movements, d.periods);
    const duplicatesByMovement = new Map(
        duplicateFindings.map((finding) => [finding.movementId, finding])
    );
    const activeMovementBatchIds = [
        ...(d.receiptBatchProgress?.queuedIds || []),
        ...(d.cameraBatchSession?.queuedIds || [])
    ];
    const hiddenReceiptIds = new Set(d.receiptQueueHiddenIds || []);
    const visibleMovs = movs.filter((movement) =>
        !hiddenReceiptIds.has(movement.id) || !isEmptyReceiptPlaceholder(movement)
    );
    const editMov = d.editMov ? movs.find(m => m.id === d.editMov) : null;
    return _periodPanelNew(period, { movs, visibleMovs, duplicatesByMovement, activeMovementBatchIds, summary: resumenPeriodo(movs), cerrada: period.status === 'cerrada', editMov, top });
}

// ── pantalla nueva: saldo, estados y editor lateral (Caja chica renovada) ──
/** Movimientos de un periodo ordenados como la lista, cada uno con su estado derivado. */
function _periodStates(period) {
    const d = pc();
    const movs = movementsOfPeriod(d.movements, period.id);
    const hidden = new Set(d.receiptQueueHiddenIds || []);
    const visible = movs.filter((movement) => !hidden.has(movement.id) || !isEmptyReceiptPlaceholder(movement));
    const project = d.projects.find((item) => item.id === period.projectId);
    const context = { period, movements: movs, ...projectFiscal(project) };
    return { movs, visible, context, keyOf: (movement) => movementReviewState(movement, context).key };
}
/** Ids de los registros que piden atención, en el orden de la lista. */
function attentionQueueIds(period) {
    if (!period) return [];
    const d = pc();
    const { visible, keyOf } = _periodStates(period);
    const batchIds = [...(d.receiptBatchProgress?.queuedIds || []), ...(d.cameraBatchSession?.queuedIds || [])];
    return sortPettyCashMovements(visible, { field: d.movementSortBy, direction: d.movementSortDirection }, { activeBatchIds: batchIds })
        .filter((movement) => needsAttention(keyOf(movement))).map((movement) => movement.id);
}

function _periodHeaderHTML(period, cerrada) {
    return `<div class="pcn-period-head">
        <div>
            <div class="pcn-period-title">
                ${esc(period.label)} ${cerrada ? `<span class="pcn-closed-label">${shellIcon('lock', { size: 14 })} cerrada</span>` : ''}
                <button type="button" data-app-fn="pcEditPeriod" title="Editar nombre / fechas" aria-label="Editar nombre / fechas" class="pcn-period-icon">${shellIcon('edit')}</button>
                <button type="button" data-app-fn="pcDeletePeriod" title="Eliminar periodo" aria-label="Eliminar periodo" class="pcn-period-icon">${shellIcon('delete')}</button>
            </div>
            <div class="pcn-period-dates">${shellIcon('calendar', { size: 14 })} Apertura: ${esc(formatPettyCashDate(period.openingDate))} · Cierre: ${esc(formatPettyCashDate(period.closingDate))}</div>
        </div>
    </div>`;
}

function _periodFooterHTML(cerrada) {
    return `<div class="pcn-period-footer">
        <button type="button" data-app-fn="pcExportExcel" class="pcn-export-action">${shellIcon('download')} Excel</button>
        ${cerrada ? '' : `<button type="button" data-app-fn="pcClosePeriod" class="pcn-close-period">${shellIcon('lock')} Cerrar periodo</button>`}
    </div>`;
}

// REQ-R7A-02: pendientes explícitos del período siguen disponibles durante una búsqueda.
function pendingOutsideSearch(visible, searched, filter, query, sort, activeMovementBatchIds, toItem, limit) {
    if (!query.trim() || filter !== 'todos') return { items: [], total: 0, hasMore: false };
    const matched = new Set(searched.map(m => m.id));
    const pending = visible.filter(m => m.reviewPending === true && !matched.has(m.id));
    const sorted = sortPettyCashMovements(pending, sort, { activeBatchIds: activeMovementBatchIds });
    const page = paginatePettyCashMovements(sorted, limit);
    return { items: page.items.map(toItem), total: page.total, hasMore: page.hasMore };
}

function _periodPanelNew(period, { movs, visibleMovs, duplicatesByMovement, activeMovementBatchIds, summary, cerrada, editMov, top = '' }) {
    const d = pc();
    const query = String(d.movementSearchQuery || '').slice(0, 120);
    const searched = filterPettyCashMovements(visibleMovs, query);
    const project = d.projects.find((item) => item.id === period.projectId);
    const context = { period, movements: movs, ...projectFiscal(project) };
    const sort = { field: d.movementSortBy, direction: d.movementSortDirection };
    const sorted = sortPettyCashMovements(searched, sort, { activeBatchIds: activeMovementBatchIds });
    const toItem = movement => ({ movement, key: movementReviewState(movement, context).key, duplicate: duplicatesByMovement.get(movement.id) || null });
    const all = sorted.map(toItem);
    const counts = reviewFilterCounts(all);
    const filter = Object.prototype.hasOwnProperty.call(counts, d.screenFilter) ? d.screenFilter : 'todos';
    const filtered = filter === 'todos' ? all : all.filter((item) => item.key === filter);
    const byId = new Map(filtered.map((item) => [item.movement.id, item]));
    const page = paginatePettyCashMovements(filtered.map((item) => item.movement), d.movementVisibleCount);
    const outside = pendingOutsideSearch(visibleMovs, searched, filter, query, sort, activeMovementBatchIds, toItem, d.movementVisibleCount);
    const before = [
        d.batchStatus ? `<div class="pcn-batch-status">${shellIcon('clock')} ${esc(d.batchStatus)}</div>` : '',
        _receiptSourcePickerModal(d.receiptSourcePickerOpen),
        _cameraBatchModal(d.cameraBatchSession),
        d.periodForm ? _periodEditForm(period) : '',
        cerrada && period.efectivoContado !== undefined && period.efectivoContado !== null ? _conciliacionBlock(period) : '',
        d.form && !cerrada ? _movementForm(d.form) : ''
    ].join('');
    return renderPettyCashScreen({
        period: { label: period.label, cerrada },
        summary: { ...summary, projectTotal: periodsOfProject(d.periods, period.projectId).length > 1 ? saldoProyectoFlat(d.movements, period.projectId) : null },
        cameraMode: receiptCameraEnabled(state.settings) ? 'camera' : 'native',
        items: page.items.map((movement) => byId.get(movement.id)),
        outside,
        counts, filter, reviewFirst: d.reviewFirst !== false,
        selectedId: editMov?.id || null,
        editing: !!editMov,
        editorHTML: editMov ? _newMovementEditor(editMov, cerrada) : '',
        slots: {
            top: `${top}${_periodHeaderHTML(period, cerrada)}`,
            before,
            search: _movementSearchControl(query),
            sort: `${_duplicateSummary(searched, duplicatesByMovement)}${_movementSortControls(d, filtered.length, visibleMovs.length)}`,
            after: _periodFooterHTML(cerrada)
        },
        hasMore: page.hasMore,
        moreLabel: `Mostrar 50 más · ${page.visible} de ${page.total}`
        });
}

function _conciliacionBlock(period) {
    const dif = Number(period.diferencia || 0);
    const estado = dif === 0 ? { t: 'Cuadra', tone: 'good' } : dif > 0 ? { t: 'Sobra', tone: 'warn' } : { t: 'Falta', tone: 'bad' };
    return `<div class="pcn-reconcile">
        <div><div class="pcn-reconcile-label">Efectivo contado</div><div class="pcn-reconcile-value">${rd(period.efectivoContado)}</div></div>
        <div><div class="pcn-reconcile-label">Saldo calculado</div><div class="pcn-reconcile-value">${rd(period.saldoFinal)}</div></div>
        <div><div class="pcn-reconcile-label-tone" data-tone="${estado.tone}">Diferencia · ${estado.t}</div><div class="pcn-reconcile-value-tone" data-tone="${estado.tone}">${rd(dif)}</div></div>
    </div>`;
}

function _periodEditForm(period) {
    return `
    <div class="pcn-period-form">
        <div class="pcn-form-title">${shellIcon('edit')} Editar periodo</div>
        <div class="pcn-form-grid">
            <label class="pcn-form-wide-label">Nombre / etiqueta
                <input id="pc-per-label" type="text" value="${esc(period.label)}" class="pcn-form-input">
            </label>
            <label class="pcn-form-label">Fecha de apertura
                <input id="pc-per-open" type="date" value="${esc(period.openingDate || today())}" class="pcn-form-input">
            </label>
            <label class="pcn-form-label">Fecha de cierre
                <input id="pc-per-close" type="date" value="${esc(period.closingDate || '')}" class="pcn-form-input">
            </label>
        </div>
        <div class="pcn-form-actions">
            <button type="button" data-app-fn="pcCancelPeriodEdit" class="pcn-form-cancel">Cancelar</button>
            <button type="button" data-app-fn="pcSavePeriodEdit" class="pcn-form-save">Guardar</button>
        </div>
    </div>`;
}

function _movementForm(form) {
    const isGasto = form.type === 'gasto';
    return `
    <div class="pcn-movement-form">
        <div class="pcn-form-title">${isGasto ? '− Nuevo gasto' : '+ Nueva reposición'}</div>
        <div class="pcn-form-grid">
            <label class="pcn-form-label">Monto (RD$)
                <input id="pc-amount" type="number" inputmode="decimal" step="0.01" min="0" value="${form.amount || ''}" class="pcn-form-input">
            </label>
            <label class="pcn-form-label">Fecha
                <input id="pc-date" type="date" value="${form.date || today()}" class="pcn-form-input">
            </label>
            ${isGasto ? `
            <label class="pcn-form-label">Tienda / proveedor
                <input id="pc-tienda" type="text" value="${esc(form.paidTo || '')}" class="pcn-form-input">
            </label>
            <label class="pcn-form-label">Categoría
                <select id="pc-cat" class="pcn-form-input">${CATEGORIAS.map(c => `<option ${form.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
            </label>
            <label class="pcn-form-wide-label">Descripción
                <input id="pc-desc" type="text" value="${esc(form.description || '')}" class="pcn-form-input">
            </label>
            <label class="pcn-form-check">
                <input id="pc-receipt" type="checkbox" ${form.hasReceipt ? 'checked' : ''}> Tiene comprobante (foto o PDF)
            </label>
            <div class="pcn-form-wide">
                <label class="pcn-receipt-label">Comprobante de la factura</label>
                ${(form.photoPreviewDataUrl || form.photoDataUrl)
                    ? `<div class="pcn-photo-row">
                        <img src="${esc(_safeReceiptUrl(form.photoPreviewDataUrl || form.photoDataUrl))}" alt="Vista previa del comprobante" class="pcn-photo-preview">
                        <button type="button" data-app-fn="pcScanReceipt" class="pcn-scan-action">${shellIcon('bolt')} Escanear con IA</button>
                        <button type="button" data-app-fn="pcRemovePhotoNew" class="pcn-remove-photo">Quitar</button>
                        ${form.scanStatus ? `<span class="pcn-small-muted" role="status">${esc(form.scanStatus)}</span>` : ''}
                       </div>`
                    : `<div class="pcn-photo-actions">
                        <label class="pcn-photo-picker">
                            ${shellIcon('camera', { size: 16 })} Tomar foto
                            <input type="file" accept="image/*" capture="environment" data-ui-change="pcPhotoNew" class="pcn-file-input">
                        </label>
                        <label class="pcn-photo-picker">
                            ${shellIcon('image', { size: 16 })} Elegir imagen o PDF
                            <input type="file" accept="image/*,application/pdf" data-ui-change="pcPhotoNew" class="pcn-file-input">
                        </label>
                       </div>`}
            </div>` : `
            <label class="pcn-form-wide-label">Nota (opcional)
                <input id="pc-desc" type="text" value="${esc(form.description || '')}" class="pcn-form-input">
            </label>`}
        </div>
        <div class="pcn-form-actions">
            <button type="button" data-app-fn="pcCancelForm" class="pcn-form-cancel">Cancelar</button>
            <button type="button" data-app-fn="pcSaveMovement" class="pcn-form-save">Guardar</button>
        </div>
    </div>`;
}

// ── editor definitivo de factura ──
function editorUi() { const d = pc(); return (d._editorUi ||= defaultEditorUi()); }
function editorContext(mov) {
    const d = pc();
    const period = d.periods.find((item) => item.id === mov.periodId) || currentPeriod();
    return {
        period,
        movements: d.movements.filter((item) => item.periodId === mov.periodId),
        ...projectFiscal(projectOfMovement(mov, period))
    };
}
function editingMovement() {
    const d = pc();
    return Array.isArray(d?.movements) ? (d.movements.find((item) => item.id === d.editMov) || null) : null;
}
let editorPhotoSelectionGeneration = 0;
let editorSourceGeneration = 0;
function releaseEditorSource() {
    editorSourceGeneration += 1;
    const d = pc();
    if (d._editSource?.objectUrl) { try { URL.revokeObjectURL(d._editSource.url); } catch { /* noop */ } }
    d._editSource = undefined;
    d._editSourceError = null;
}
/** Foto del gasto para el editor: copia local, respaldo en la nube o vista previa. */
async function loadEditorSource(movId) {
    const d = pc();
    const generation = ++editorSourceGeneration;
    let source = null;
    let sourceError = null;
    try {
        const rec = await Promise.resolve(indexedDBService.getReceipt(movId)).catch(() => null);
        const mime = rec?.originalType || rec?.originalBlob?.type || null;
        if (rec?.originalBlob) {
            source = { url: URL.createObjectURL(rec.originalBlob), mime, preview: rec.previewDataUrl || null, objectUrl: true };
        } else if (auth?.currentUser && APP_CONFIG?.RECEIPT_UPLOAD_URL) {
            try {
                const idToken = await auth.currentUser.getIdToken();
                const remote = await lookupReceiptBackup({ url: APP_CONFIG.RECEIPT_UPLOAD_URL, idToken, txId: movId });
                if (remote.signedUrl) source = { url: remote.signedUrl, mime: remote.receipt?.mime_type || mime, preview: rec?.previewDataUrl || null };
                else sourceError = 'not-found';
            } catch (err) {
                const msg = String(err?.message || err || '');
                const status = Number(err?.status || 0);
                if (status === 401 || /INVALID_FIREBASE_TOKEN|MISSING_ID_TOKEN/i.test(msg)) sourceError = 'unauthorized';
                else if (status === 404 || /RECEIPT_NOT_FOUND|RECEIPT_DELETED/i.test(msg)) sourceError = 'not-found';
                else sourceError = 'network';
                console.warn('[PettyCash] loadEditorSource backup lookup failed:', movId, sourceError, msg);
            }
        } else if (!auth?.currentUser) {
            sourceError = 'no-session';
        }
        if (!source && (rec?.dataUrl || rec?.previewDataUrl)) {
            // Con la miniatura (480 px) la foto se ve borrosa: se avisa en lugar de dejar que parezca un fallo.
            source = { url: rec.dataUrl || rec.previewDataUrl, mime: 'image/jpeg', preview: rec.previewDataUrl || null, reduced: !rec.dataUrl };
            sourceError = null;
        }
    } catch (err) {
        source = null;
        sourceError = 'network';
        console.warn('[PettyCash] loadEditorSource failed:', movId, err);
    }
    if (state.pettyCash !== d || d.editMov !== movId || generation !== editorSourceGeneration) {
        if (source?.objectUrl) { try { URL.revokeObjectURL(source.url); } catch { /* noop */ } }
        return;
    }
    // Si mientras tanto se dejó una foto enderezada en espera, esa es la que se ve: la original no la pisa.
    if (d._editSource?.staged) {
        if (source?.objectUrl) { try { URL.revokeObjectURL(source.url); } catch { /* noop */ } }
        return;
    }
    d._editSource = source;
    d._editSourceError = source ? null : sourceError;
    repaintEditor();
}
/** Abre el editor de un gasto: pantalla en su estado inicial y la foto cargándose. */
function clearStagedEdit(d) {
    editorPhotoSelectionGeneration += 1;
    d._editPhoto = null; d._editPhotoCapture = null; d._editPhotoFor = null; d._editBoxes = null;
}
function openEditorState(movId) {
    const d = pc();
    releaseEditorSource();
    clearStagedEdit(d);
    d._editorUi = defaultEditorUi();
    d._rescanResult = null;
    if (movId) loadEditorSource(movId);
}
// REQ-R7A-03: el foco se transfiere después de que el render aplique el destino.
let editorFocusRequest = null;
function applyEditorFocus() {
    const request = editorFocusRequest;
    if (!request) return;
    const side = document.querySelector('[data-pcn-side]');
    let target;
    if (request.open) {
        if (side?.dataset.pcnSide !== String(request.id)) return;
        target = side.querySelector('.pcn-head [data-app-fn="pcCancelMovementEdit"]');
    } else {
        if (side) return;
        target = [...document.querySelectorAll('[data-app-fn="pcOpenMovement"]')].find(el => el.dataset.arg === String(request.id))
            || document.querySelector('.petty-cash-search-input');
    }
    if (!target) return;
    const active = document.activeElement;
    if (request.applied && active !== document.body && active !== target) {
        editorFocusRequest = null;
        return;
    }
    request.target = target;
    request.applied = true;
    if (active !== target) target.focus({ preventScroll: true });
}
function requestEditorFocus(id, open) {
    editorFocusRequest = { id, open, applied: false };
    applyEditorFocus(); // también soporta render síncrono.
}
if (typeof document !== 'undefined') document.addEventListener('focusin', event => {
    if (editorFocusRequest?.applied && event.target !== editorFocusRequest.target) editorFocusRequest = null;
});
eventBus.on('render:complete', ({ activeTab } = {}) => {
    const request = editorFocusRequest;
    if (!request) return;
    const selected = state.pettyCash?.editMov;
    if (activeTab !== 'pettycash' || (request.open ? selected !== request.id : !!selected)) editorFocusRequest = null;
    else applyEditorFocus();
});

/** Repinta; el visor de la foto acerca solo al recuadro del dato activo (PettyCashPhotoViewer). */
function repaintEditor() {
    window.render?.();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { fitEditorScreen(); });
    if (!_editorResizeBound && typeof window.addEventListener === 'function') {
        _editorResizeBound = true;
        window.addEventListener('resize', () => fitEditorScreen());
    }
}
let _editorResizeBound = false;
let _boxEditorDetach = null;
let _photoViewer = null;
let _straightenFlow = null;
const EDITOR_BOX_KEYS = new Set(['rncEmisor', 'ncf', 'date', 'subtotal', 'itbis', 'total', 'paidTo', 'cliente', 'rncCliente', 'descuento', 'propina', 'exento']);
function closeEditorState() {
    releaseEditorSource();
    clearStagedEdit(pc());
    pc()._editBoxes = null;
    pc()._editPhotoFor = null;
    pc()._editorUi = null;
    pc()._rescanResult = null;
}
/** Foto que ve el editor: la enderezada en espera (grande), si no la nueva elegida (miniatura), si no la guardada. */
function editorPhotoSource(d) {
    if (d._editSource?.staged) return d._editSource;
    return d._editPhoto ? { url: d._editPhoto, mime: 'image/jpeg' } : d._editSource;
}
function _newMovementEditor(mov, cerrada) {
    const d = pc();
    return receiptEditorHTML(boxesForDisplay(mov, d._editBoxes), {
        cerrada,
        context: editorContext(mov),
        ui: editorUi(),
        source: editorPhotoSource(d),
        sourceError: d._editSourceError || null,
        showConfidence: state.settings?.pettyCashReadConfidence === true,
        rescan: { busy: !!d._rescanStatus, result: d._rescanResult || null },
        queue: (() => {
            const period = d.periods.find((item) => item.id === mov.periodId);
            const ids = attentionQueueIds(period);
            return { pos: ids.indexOf(mov.id), total: ids.length };
        })()
    });
}

function _movementSearchControl(query) {
    return `<div class="pc-search-bar"><div class="pcn-search-field">
        <span aria-hidden="true" class="pcn-search-icon">
            ${shellIcon('search', { size: 17 })}
        </span>
        <input type="search" value="${esc(query)}"
            class="employee-search-input petty-cash-search-input pcn-search-input"
            aria-label="Buscar movimientos del periodo"
            placeholder="Buscar por número, proveedor, NCF, fecha o monto..."
            data-ui-input="pcSetMovementSearch"
            data-query="${!!query}">
        ${query ? `<button type="button" data-app-fn="pcClearMovementSearch" aria-label="Limpiar búsqueda"
            class="pcn-search-clear">${shellIcon('close')}</button>` : ''}
    </div>

    </div>`;
}

function _movementSortControls(d, count, totalCount = count) {
    const sort = normalizePettyCashMovementSort({
        field: d.movementSortBy,
        direction: d.movementSortDirection
    });
    const directionLabel = sort.direction === 'desc'
        ? (sort.field === 'amount' ? 'Mayor primero' : 'Más reciente')
        : (sort.field === 'amount' ? 'Menor primero' : 'Más antiguo');
    const arrowPath = sort.direction === 'desc'
        ? 'M12 4v14m0 0 5-5m-5 5-5-5'
        : 'M12 20V6m0 0 5 5m-5-5-5 5';
    return `<div class="pcn-sort-row">
        <div class="pcn-sort-count">${count === totalCount ? count : `${count} de ${totalCount}`} registro${totalCount === 1 ? '' : 's'}</div>
        <div class="pcn-sort-controls">
            <label class="pcn-sort-label">
                ORDENAR
                <select aria-label="Ordenar registros" data-ui-change="pcSetMovementSort"
                    class="pcn-sort-select">
                    <option value="recordNumber" ${sort.field === 'recordNumber' ? 'selected' : ''}>Número de registro</option>
                    <option value="invoiceDate" ${sort.field === 'invoiceDate' ? 'selected' : ''}>Fecha de factura</option>
                    <option value="amount" ${sort.field === 'amount' ? 'selected' : ''}>Monto</option>
                </select>
            </label>
            <button type="button" data-app-fn="pcToggleMovementSortDirection"
                aria-label="${esc(directionLabel)}; cambiar dirección del orden" title="Cambiar dirección del orden"
                class="pcn-sort-direction">
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${arrowPath}"/></svg>
                ${directionLabel}
            </button>
        </div>
    </div>`;
}

function _duplicateSummary(movements, duplicatesByMovement) {
    const count = movements.reduce(
        (total, movement) => total + (duplicatesByMovement.has(movement.id) ? 1 : 0),
        0
    );
    if (!count) return '';
    return `<div role="status" class="pcn-duplicate-warning">
        <strong>${count} registro${count === 1 ? '' : 's'} requiere${count === 1 ? '' : 'n'} revisión por posible duplicado.</strong>
        La app no elimina datos automáticamente.
    </div>`;
}

// ══ handlers (window.*) ════════════════════════════════════════════════
// Shared manual/voice registration. A draft never enters the ledger before confirmation.
export async function savePettyCashMovementDraft(form, fields, { periodId = null, voiceRequestId = null, canProceed = () => {} } = {}) {
    const d = pc();
    const period = periodId ? d.periods.find(item => item.id === periodId) : currentPeriod();
    const owner = auth?.currentUser?.uid;
    const guard = () => {
        canProceed();
        if (auth?.currentUser?.uid !== owner) throw Error('Cambió la sesión de Caja Chica.');
        if (!period || !d.periods.some(item => item.id === period.id && item.projectId === period.projectId && item.status !== 'cerrada') || !d.projects.some(item => item.id === period.projectId)) throw Error('Selecciona una caja y un periodo abierto.');
    };
    guard();
    const existing = voiceRequestId && d.movements.find(item => item.voiceRequestId === voiceRequestId);
    if (existing) return existing;
    if (!form) throw Error('No hay un borrador de gasto.');
    const amount = parseMoneyInput(fields.amount);
    if (amount === null) throw Error('Ingresa un monto válido mayor que 0.');
    const photo = form.photoDataUrl || null;
    const hasLocalOriginal = !!form.receiptStoredLocally;
    const now = Date.now();
    const mov = form.pendingMovement || {
        id: form.id || uid('mov'), periodId: period.id, projectId: period.projectId,
        type: form.type, amount: round2(amount),
        date: fields.date || today(),
        description: String(fields.description || '').trim(),
        createdBy: 'app', updatedAt: now
    };
    if (mov.periodId !== period.id || mov.projectId !== period.projectId) throw Error('Reintenta el registro pendiente en su caja y periodo originales.');
    mov.amount = round2(amount); mov.date = fields.date || today(); mov.description = String(fields.description || '').trim();
    if (voiceRequestId) mov.voiceRequestId = voiceRequestId;
    if (!form.pendingMovement) await assignNewMovementIdentity(mov, period, now, {
        source: photo ? 'receipt-confirm' : 'manual'
    });
    guard();
    if (form.type === 'gasto') {
        mov.paidTo = String(fields.paidTo || '').trim();
        mov.category = fields.category || '';
        mov.hasReceipt = !!fields.hasReceipt || !!photo;
        mov.fechaEmision = mov.date; // la fecha que se confirma en el formulario es la de la factura
        if (hasLocalOriginal) {
            mov.receiptStatus = 'local';
            mov.receiptStorage = 'local-only';
            mov.receiptKind = form.photoCapture?.receiptKind || null;
            mov.receiptMimeType = form.photoCapture?.originalType || null;
            mov.receiptPageCount = form.photoCapture?.pageCount || null;
        }
        // Datos fiscales pre-extraídos por el OCR (no visibles en el form rápido)
        if (form.ocr) {
            if (form.ocr.rncEmisor) mov.rncEmisor = form.ocr.rncEmisor;
            if (form.ocr.ncf) mov.ncf = form.ocr.ncf;
            if (form.ocr.cliente) mov.cliente = form.ocr.cliente;
            if (form.ocr.rncCliente) mov.rncCliente = form.ocr.rncCliente;
            if (form.ocr.subtotal != null) mov.subtotal = form.ocr.subtotal;
            if (form.ocr.itbis != null) mov.itbis = form.ocr.itbis;
            if (form.ocr.total != null) mov.total = form.ocr.total;
            if (form.ocr.descuento != null) mov.descuento = form.ocr.descuento;
            if (form.ocr.propina != null) mov.propina = form.ocr.propina;
            if (form.ocr.exento != null) mov.exento = form.ocr.exento;
            if (form.ocr.itbisIncluido != null) mov.itbisIncluido = form.ocr.itbisIncluido;
            if (form.ocr.notas) mov.notas = form.ocr.notas;
            if (Array.isArray(form.ocr.items) && form.ocr.items.length) mov.items = form.ocr.items;
        }
    }
    // La captura se guarda al seleccionarla. Aquí se confirma el borrador,
    // se conserva el Blob original y se inicia el respaldo remoto.
    let receiptReadyForBackup = false;
    if (photo && mov.type === 'gasto') {
        try {
            if (!hasLocalOriginal && form.photoCapture) {
                await saveLocalReceiptCapture(mov.id, form.photoCapture, {
                    periodId: period.id,
                    projectId: period.projectId,
                    queueStatus: 'confirmed', ownerUid: financialStamp().ownerUid || null,
                    ocrStatus: form.ocr ? 'extracted' : 'skipped',
                    userConfirmedAt: Date.now()
                });
            } else {
                await indexedDBService.updateReceiptJob(mov.id, {
                    periodId: period.id,
                    projectId: period.projectId,
                    queueStatus: 'confirmed', ownerUid: financialStamp().ownerUid || null,
                    ocrStatus: form.ocr ? 'extracted' : 'skipped',
                    userConfirmedAt: Date.now()
                });
            }
            mov.receiptStatus = 'local';
            mov.receiptStorage = 'local-only';
            mov.hasReceipt = true;
            mov.receiptKind = form.photoCapture?.receiptKind || mov.receiptKind || null;
            mov.receiptMimeType = form.photoCapture?.originalType || mov.receiptMimeType || null;
            mov.receiptPageCount = form.photoCapture?.pageCount || mov.receiptPageCount || null;
            mov.updatedAt = Date.now();
            receiptReadyForBackup = true;
        } catch (e) {
            console.warn('⚠️ saveReceipt local:', e);
            if (voiceRequestId) throw new Error('No se pudo guardar la foto. Conservamos el borrador para reintentar.');
            Modal.alert({ title: 'Comprobante', message: 'El gasto se guardó, pero el comprobante no se pudo guardar localmente.' });
        }
    }
    guard();
    form.pendingMovement = mov;
    const outcome = await saveMovement(
        mov,
        mov.type === 'gasto' ? 'Gasto guardado' : 'Movimiento guardado',
        photo ? 'receipt-confirm' : 'manual',
        { requireLocal: !!voiceRequestId }
    );
    if (voiceRequestId && outcome?.localOk && outcome.queuedOffline === false) {
        throw new Error('El gasto está en este dispositivo. Conservamos el borrador para reintentar el envío del mismo movimiento.');
    }
    if (outcome?.localOk === false || (voiceRequestId && outcome?.localOk !== true)) {
        if (photo) await indexedDBService.updateReceiptJob(mov.id, { queueStatus: 'draft', userConfirmedAt: null }).catch(() => {});
        throw new Error(voiceRequestId ? 'No se pudo conservar el cargo localmente. Reintenta sin crear otra grabación.'
            : 'No se pudo guardar el movimiento. Conservamos el formulario para reintentar.');
    }
    guard();
    if (!d.movements.some(item => item.id === mov.id)) d.movements.push(mov);
    if (d.form === form) d.form = null;
    persist();
    window.render?.();
    if (receiptReadyForBackup) {
        uploadPendingReceipts().catch((error) => console.warn('receipt backup after save', error));
    }
    return mov;
}

export function registerPettyCashGlobals() {
    if (!window.__pcEscBound && typeof document !== 'undefined') {
        window.__pcEscBound = true;
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (!pc()?.editMov) return;
            if (document.querySelector('[data-pcam], [data-modal-overlay], dialog[open], .modal-overlay, .modal-backdrop, .pcn-dialog-overlay, [role="dialog"]:not([data-pcn-side])')) return;
            e.preventDefault();
            window.pcCancelMovementEdit?.();
        });
    }
    window.pcRetryEditorPhoto = () => {
        const d = pc();
        if (!d.editMov) return;
        d._editSource = undefined;
        d._editSourceError = null;
        repaintEditor();
        loadEditorSource(d.editMov);
    };
    window.startPettyCashSync = startPettyCashSync;
    window.activatePettyCashSync = activatePettyCashSync;
    window.schedulePettyCashIdleStop = schedulePettyCashIdleStop;
    window.cancelPettyCashIdleStop = cancelPettyCashIdleStop;
    window.getPettyCashCatalogState = getPettyCashCatalogState;
    window.getPettyCashBackupCoverage = getPettyCashBackupCoverage;
    window.syncAllPettyCashForBackup = syncAllPettyCashForBackup;
    window.stopPettyCashSync = async () => {
        _syncEpoch += 1;
        cancelPettyCashIdleStop();
        PettyCashStore.cancelScheduledFlush();
        _liveSyncRequested = false;
        _pcLocalLoadPromise = null;
        _liveMovementPeriodIds = [];
        _remoteCatalogSynced.projects = false;
        _remoteCatalogSynced.periods = false;
        _remoteLoadedMovementPeriods.clear();
        _remoteVerifiedMovementPeriods.clear();
        _inFlightHistoricalLoads.clear();
        await Promise.all([
            PettyCashLiveSyncCoordinator.stop().catch(() => undefined),
            _movementCoordinator.stop().catch(() => undefined)
        ]);
    };
    window.getPettyCashSyncRole = () => PettyCashLiveSyncCoordinator.role();

    // Cargar datos locales (IndexedDB) al arrancar, aun sin sesión (offline-safe).
    loadPettyCashLocal();
    registerCashLifecycle();
    registerCashSearchGlobals();
    registerCashProjectNavigation();
    registerCashProjectManagement();
    registerCashPeriodNavigation();
    registerCashMovementForm();
    registerCashMovementNavigation();
    registerCashBoxActions();
    registerCashViewerActions();
    registerCashEditorCorrections();
    registerCashFileActions();
    registerCashReviewNavigation();
    registerCashExport();
    registerCashRescan();
    registerCashReceiptPicker();
    registerCashCameraActions();
    registerCashNewPhoto();
    registerCashNewScan();
    registerCashReceiptEditor();
    registerCashSaveAndClose();
}

function registerCashLifecycle() {
    if (typeof window !== 'undefined' && !window._pcOnlineHooked) {
        window._pcOnlineHooked = true;
        window.addEventListener('online', () => {
            PettyCashStore.flush();
            PettyCashStore.flushMirror();
            processPendingReceiptJobs().catch((e) => console.warn('receipt queue online', e));
            uploadPendingReceipts();
            drainPendingReceiptDeletes();
            if (state.activeTab === 'pettycash' && auth?.currentUser) {
                syncActivePeriodClosure();
            }
        });
        window.addEventListener('offline', () => {
            invalidateLiveVerification();
        });
        window.addEventListener('pagehide', () => {
            PettyCashStore.flush();
            PettyCashStore.flushMirror();
            cancelPettyCashIdleStop();
            _syncEpoch += 1;
            _liveSyncRequested = false;
            _liveMovementPeriodIds = [];
            invalidateLiveVerification();
            if (PettyCashLiveSyncCoordinator.role() !== 'inactive') {
                PettyCashLiveSyncCoordinator.stop().catch(() => undefined);
            }
            if (_movementCoordinator.role() !== 'inactive') {
                _movementCoordinator.stop().catch(() => undefined);
            }
        });
        window.addEventListener('pageshow', (event) => {
            if (event?.persisted && state.activeTab === 'pettycash' && auth?.currentUser) {
                activatePettyCashSync().catch(() => undefined);
            }
        });
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) {
                    PettyCashStore.flush();
                    PettyCashStore.flushMirror();
                    schedulePettyCashIdleStop();
                } else if (state.activeTab === 'pettycash' && auth?.currentUser) {
                    activatePettyCashSync().catch(() => undefined);
                }
            });
        }
    }
}

function registerCashSearchGlobals() {
    window.pcContinueReceiptQueue = () => processPendingReceiptJobs({ force: true });

    window.pcSetMovementSort = (field) => {
        const d = pc();
        const sort = normalizePettyCashMovementSort({
            field,
            direction: d.movementSortDirection
        });
        d.movementSortBy = sort.field;
        d.movementSortDirection = sort.direction;
        d.movementVisibleCount = DEFAULT_PETTY_CASH_PAGE_SIZE;
        persist();
        window.render?.();
    };

    window.pcToggleMovementSortDirection = () => {
        const d = pc();
        d.movementSortDirection = d.movementSortDirection === 'asc' ? 'desc' : 'asc';
        d.movementVisibleCount = DEFAULT_PETTY_CASH_PAGE_SIZE;
        persist();
        window.render?.();
    };
    window.pcSetMovementSearch = (query) => {
        pc().movementSearchQuery = String(query || '').slice(0, 120);
        pc().movementVisibleCount = DEFAULT_PETTY_CASH_PAGE_SIZE;
        window.render?.();
    };
    window.pcClearMovementSearch = () => {
        pc().movementSearchQuery = '';
        pc().movementVisibleCount = DEFAULT_PETTY_CASH_PAGE_SIZE;
        window.render?.();
    };
    window.pcLoadMoreMovements = () => {
        const d = pc();
        d.movementVisibleCount = (Number(d.movementVisibleCount) || DEFAULT_PETTY_CASH_PAGE_SIZE)
            + DEFAULT_PETTY_CASH_PAGE_SIZE;
        window.render?.();
    };
}

function registerCashProjectNavigation() {
    window.pcNewProject = async () => {
        const name = (await Modal.prompt({ title: 'Nuevo proyecto / obra', message: 'Nombre del proyecto u obra:', placeholder: 'Ej. Torre A', confirmText: 'Crear' }) || '').trim();
        if (!name) return;
        const d = pc();
        const p = { id: uid('proj'), name, status: 'activo', createdBy: 'app', updatedAt: Date.now() };
        // F1.7 (DEP-SA-001): birth stamping sólo con Projects ON — vínculo al
        // active vigente (fallback al default canónico bajo la semántica
        // existente). Con OFF la key se OMITE por completo (byte-stable).
        if (isProjectsEnabled()) {
            try {
                let activeId = null;
                let defaultId = null;
                try { activeId = await projectContext.getActiveProjectId(); } catch { activeId = null; }
                try {
                    const def = await defaultProjectService.ensureDefaultProject();
                    defaultId = def?.id || null;
                } catch { defaultId = null; }
                p[OFFICIAL_LINK_KEY] = resolveBirthOfficialId({
                    activeProjectId: activeId,
                    defaultProjectId: defaultId
                });
            } catch { p[OFFICIAL_LINK_KEY] = null; }
        }
        d.projects.push(p);
        d.selectedProjectId = p.id;
        d.selectedPeriodId = null;
        d.movementSearchQuery = '';
        if (d.screenFilter === 'respaldo') d.screenFilter = 'todos';
        persist(); saveProject(p, 'Proyecto creado'); refreshLiveMovementScope(); window.render?.();
    };

    window.pcToggleAllObras = () => {
        const d = pc();
        d.showAllObras = !d.showAllObras;
        window.render?.();
    };

    window.pcSelectProject = (id) => {
        const d = pc();
        d.selectedProjectId = id || null;
        d.selectedPeriodId = null;
        d.movementSearchQuery = '';
        if (d.screenFilter === 'respaldo') d.screenFilter = 'todos';
        d.form = null; d.periodForm = null; d.editMov = null; closeEditorState();
        persist(); refreshLiveMovementScope(); window.render?.();
        const active = resolveActivePeriod(d.periods);
        if (active?.id && active.status === 'cerrada') {
            loadHistoricalPeriodMovements(active.id)
                .catch((error) => console.warn('petty cash history load', error));
        }
    };
}

function registerCashProjectManagement() {
    window.pcEditProjectFiscal = () => {
        const proj = currentProject();
        if (!proj) return;
        const modal = new Modal({
            title: 'Datos fiscales del proyecto',
            subtitle: proj.name || '',
            content: projectFiscalFormHTML(proj),
            size: 'small',
            buttons: [
                { text: 'Cancelar', class: 'btn-secondary', onClick() { this.close(); } },
                {
                    text: 'Guardar', class: 'btn-primary', onClick() {
                        const result = readProjectFiscalForm(this.element);
                        const error = this.element.querySelector('[data-fiscal-error]');
                        if (!result.ok) {
                            error.textContent = result.error; error.hidden = false;
                            this.element.querySelector(result.field === 'rnc' ? '[data-fiscal-rnc]' : '[data-fiscal-min]')?.focus();
                            return;
                        }
                        Object.assign(proj, result.patch, { updatedAt: Date.now() });
                        persist(); saveProject(proj, 'Datos fiscales guardados'); window.render?.();
                        this.close();
                    }
                }
            ]
        });
        modal.open();
    };

    window.pcEditProject = async () => {
        const proj = currentProject();
        if (!proj) return;
        const name = (await Modal.prompt({ title: 'Renombrar proyecto', message: 'Nuevo nombre del proyecto:', defaultValue: proj.name, confirmText: 'Guardar' }) || '').trim();
        if (!name) return;
        proj.name = name; proj.updatedAt = Date.now();
        persist(); saveProject(proj, 'Proyecto renombrado'); window.render?.();
    };

    window.pcDeleteProject = async () => {
        const d = pc();
        const proj = currentProject();
        if (!proj) return;
        const pers = periodsOfProject(d.periods, proj.id);
        const ok = await Modal.confirm({ title: 'Eliminar proyecto', message: `¿Eliminar el proyecto "${proj.name}"${pers.length ? ` y sus ${pers.length} periodo(s)` : ''}? No se puede deshacer.`, confirmText: 'Eliminar', cancelText: 'Cancelar', type: 'danger' });
        if (!ok) return;
        // cascada: movimientos + periodos del proyecto
        d.movements.filter(m => m.projectId === proj.id).forEach(m => {
            if (m.receiptStatus) discardMovementReceipt(m.id).then(drainPendingReceiptDeletes, (e) => console.warn('delete receipt', e));
            removeMovementDoc(m.id);
        });
        pers.forEach(p => removePeriodDoc(p.id));
        removeProjectDoc(proj.id);
        d.movements = d.movements.filter(m => m.projectId !== proj.id);
        d.periods = d.periods.filter(p => p.projectId !== proj.id);
        d.projects = d.projects.filter(p => p.id !== proj.id);
        d.selectedProjectId = null; d.selectedPeriodId = null; d.form = null; d.periodForm = null; d.editMov = null; closeEditorState();
        persist(); refreshLiveMovementScope(); window.render?.();
    };
}

function registerCashPeriodNavigation() {
    window.pcNewPeriod = async () => {
        const proj = currentProject();
        if (!proj) return;
        const label = (await Modal.prompt({ title: 'Nuevo periodo de caja', message: 'Etiqueta del periodo:', placeholder: 'Ej. Quincena 1 - Enero', confirmText: 'Crear' }) || '').trim();
        if (!label) return;
        const d = pc();
        const per = { id: uid('per'), projectId: proj.id, label, status: 'abierta', openingDate: today(), closingDate: null, createdBy: 'app', updatedAt: Date.now() };
        d.periods.push(per);
        d.selectedPeriodId = per.id;
        d.movementSearchQuery = '';
        if (d.screenFilter === 'respaldo') d.screenFilter = 'todos';
        d.movementVisibleCount = DEFAULT_PETTY_CASH_PAGE_SIZE;
        d.form = null; d.periodForm = null; d.editMov = null; closeEditorState();
        persist(); savePeriod(per, 'Periodo creado'); refreshLiveMovementScope(); window.render?.();
    };

    window.pcSelectPeriod = (id) => {
        const d = pc();
        d.selectedPeriodId = id;
        d.movementSearchQuery = '';
        if (d.screenFilter === 'respaldo') d.screenFilter = 'todos';
        d.movementVisibleCount = DEFAULT_PETTY_CASH_PAGE_SIZE;
        d.form = null; d.periodForm = null; d.editMov = null; closeEditorState();
        persist(); refreshLiveMovementScope(); window.render?.();
        return loadHistoricalPeriodMovements(id)
            .catch((error) => console.warn('petty cash history load', error));
    };

    window.pcEditPeriod = () => {
        if (!currentPeriod()) return;
        pc().periodForm = true; pc().form = null; pc().editMov = null; closeEditorState();
        window.render?.();
    };
    window.pcCancelPeriodEdit = () => { pc().periodForm = null; window.render?.(); };
    window.pcSavePeriodEdit = () => {
        const period = currentPeriod();
        if (!period) return;
        const label = document.getElementById('pc-per-label')?.value?.trim();
        if (!label) { Modal.alert({ title: 'Nombre requerido', message: 'El nombre del periodo no puede estar vacío.' }); return; }
        const openingDate = document.getElementById('pc-per-open')?.value || period.openingDate || today();
        const closingDate = document.getElementById('pc-per-close')?.value || null;
        if (closingDate && openingDate && closingDate < openingDate) {
            Modal.alert({ title: 'Fechas inválidas', message: 'La fecha de cierre no puede ser anterior a la fecha de apertura.' });
            return;
        }
        period.label = label;
        period.openingDate = openingDate;
        period.closingDate = closingDate;
        period.updatedAt = Date.now();
        pc().periodForm = null;
        persist(); savePeriod(period, 'Periodo actualizado'); window.render?.();
    };
}

function registerCashMovementForm() {
    window.pcDeletePeriod = async () => {
        const d = pc();
        const period = currentPeriod();
        if (!period) return;
        const movs = movementsOfPeriod(d.movements, period.id);
        const ok = await Modal.confirm({ title: 'Eliminar periodo', message: `¿Eliminar el periodo "${period.label}"${movs.length ? ` y sus ${movs.length} movimiento(s)` : ''}? No se puede deshacer.`, confirmText: 'Eliminar', cancelText: 'Cancelar', type: 'danger' });
        if (!ok) return;
        movs.forEach(m => {
            if (m.receiptStatus) discardMovementReceipt(m.id).then(drainPendingReceiptDeletes, (e) => console.warn('delete receipt', e));
            removeMovementDoc(m.id);
        });
        removePeriodDoc(period.id);
        d.movements = d.movements.filter(m => m.periodId !== period.id);
        d.periods = d.periods.filter(p => p.id !== period.id);
        d.selectedPeriodId = null; d.periodForm = null; d.form = null; d.editMov = null; closeEditorState();
        persist(); refreshLiveMovementScope(); window.render?.();
    };

    window.pcOpenForm = (type) => {
        pc().form = {
            id: uid('mov'),
            type,
            amount: '',
            date: today(),
            category: CATEGORIAS[0],
            hasReceipt: false
        };
        pc().periodForm = null; pc().editMov = null; closeEditorState();
        window.render?.();
    };
    window.pcCancelForm = async () => {
        const form = pc().form;
        pc().form = null;
        window.render?.();
        if (form?.receiptStoredLocally && form?.id) {
            try { await indexedDBService.deleteReceipt(form.id); }
            catch (e) { console.warn('delete receipt draft', e); }
        }
    };

    window.pcSaveMovement = async () => {
        const d = pc();
        const form = d.form;
        if (!currentPeriod() || !form || d._savingForm) return;
        const fields = {
            amount: document.getElementById('pc-amount')?.value,
            date: document.getElementById('pc-date')?.value,
            description: document.getElementById('pc-desc')?.value,
            paidTo: document.getElementById('pc-tienda')?.value,
            category: document.getElementById('pc-cat')?.value,
            hasReceipt: document.getElementById('pc-receipt')?.checked
        };
        d._savingForm = true;
        try { return await savePettyCashMovementDraft(form, fields); }
        catch (error) { Modal.alert({ title: 'Gasto', message: error.message }); }
        finally { d._savingForm = false; }
    };
}

function registerCashMovementNavigation() {
    window.pcOpenMovement = (movId) => {
        pc().editMov = movId;
        pc().form = null;
        pc().periodForm = null;
        pc()._editPhoto = null;
        pc()._editPhotoCapture = null;
        pc()._rescanStatus = null;
        openEditorState(movId);
        repaintEditor();
        requestEditorFocus(movId, true);
    };
    window.pcOpenDuplicateReference = (movId) => {
        const d = pc();
        const movement = d.movements.find((item) => item.id === movId);
        if (!movement) return;
        d.selectedProjectId = movement.projectId;
        d.selectedPeriodId = movement.periodId;
        d.editMov = movement.id;
        d.form = null;
        d.periodForm = null;
        d._editPhoto = null;
        d._editPhotoCapture = null;
        d._rescanStatus = null;
        openEditorState(movement.id);
        persist();
        refreshLiveMovementScope();
        loadHistoricalPeriodMovements(movement.periodId)
            .catch((error) => console.warn('petty cash history load', error));
        window.render?.();
        requestEditorFocus(movement.id, true);
    };
    window.pcCancelMovementEdit = async (force = false) => {
        const d = pc();
        if (!force && d.editMov) {
            const mov = d.movements.find(m => m.id === d.editMov);
            const hasStagedPhoto = !!(d._editPhoto && d._editPhotoFor === d.editMov);
            let dirty = hasStagedPhoto;
            if (!dirty && mov) {
                const val = (id) => document.getElementById(id)?.value;
                const amountEl = document.getElementById('pce-amount');
                if (amountEl) {
                    const typed = String(val('pce-amount') ?? '').trim();
                    const origAmt = mov.amount != null ? String(mov.amount) : '';
                    if (typed !== origAmt) dirty = true;
                }
                const checks = [
                    ['pce-desc', mov.description || ''],
                    ['pce-tienda', mov.paidTo || ''],
                    ['pce-ncf', mov.ncf || ''],
                    ['pce-rnc', mov.rncEmisor || ''],
                    ['pce-rnccli', mov.rncCliente || ''],
                    ['pce-notas', mov.notas || '']
                ];
                for (const [id, orig] of checks) {
                    const el = document.getElementById(id);
                    if (el && el.value.trim() !== String(orig).trim()) { dirty = true; break; }
                }
            }
            if (dirty) {
                const ok = await Modal.confirm({
                    title: 'Cambios sin guardar',
                    message: 'Tienes cambios sin guardar en este registro. ¿Descartarlos?',
                    confirmText: 'Descartar',
                    cancelText: 'Seguir editando',
                    type: 'danger'
                });
                if (!ok) return;
            }
        }
        const previous = d.editMov;
        d.editMov = null;
        d._editPhoto = null;
        d._editPhotoCapture = null;
        d._rescanStatus = null;
        closeEditorState();
        window.render?.();
        if (previous) requestEditorFocus(previous, false);
    };
}

function registerCashBoxActions() {
    const editorAct = (name) => (arg) => {
        const d = pc();
        const mov = editingMovement();
        if (!mov) return;
        const ui = { ...editorUi(), draft: readEditorDraft(document) };
        const shown = editorViewState(mov, { context: editorContext(mov), ui, showConfidence: state.settings?.pettyCashReadConfidence === true });
        d._editorUi = editorUiAction(ui, name, arg, shown);
        repaintEditor();
    };
    window.pcEditorItems = editorAct('items');
    window.pcEditorMore = editorAct('more');
    window.pcEditorSecurity = editorAct('security');
    window.pcEditorField = editorAct('field');
    window.pcEditorMark = editorAct('mark');
    // Posición de un dato puesta a mano (manualBoxes): manda sobre la del lector y sobrevive a volver a leer la factura.
    const saveManualBoxes = async (mov, manualBoxes) => {
        const d = pc();
        const draft = readEditorDraft(document);
        await applyReceiptFix(mov.id, { patch: { manualBoxes } });
        d._editorUi = { ...editorUi(), draft };
        repaintEditor();
    };
    // Con la foto enderezada en espera, las marcas son de la foto nueva y esperan con ella (no se escriben en el gasto).
    const writeManualBoxes = async (mov, manualBoxes) => {
        const d = pc();
        if (!d._editBoxes) { await saveManualBoxes(mov, manualBoxes); return; }
        const draft = readEditorDraft(document);
        d._editBoxes = { ...d._editBoxes, manualBoxes };
        d._editorUi = { ...editorUi(), draft };
        repaintEditor();
    };
    window.pcEditorBoxCommit = async (key, box) => {
        const mov = editingMovement();
        if (!mov || !isValidBox(box) || !EDITOR_BOX_KEYS.has(key)) return;
        const shown = boxesForDisplay(mov, pc()._editBoxes);
        await writeManualBoxes(mov, { ...(shown.manualBoxes || {}), [key]: box.slice() });
    };
    window.pcEditorBoxClear = async (key) => {
        const mov = editingMovement();
        const shown = mov ? boxesForDisplay(mov, pc()._editBoxes) : null;
        if (!shown || !shown.manualBoxes || !(key in shown.manualBoxes)) return;
        const rest = { ...shown.manualBoxes };
        delete rest[key];
        await writeManualBoxes(mov, rest);
    };
}

function registerCashViewerActions() {
    if (typeof document !== 'undefined' && !_photoViewer) {
        _photoViewer = attachPhotoViewer({
            doc: document,
            getUi: () => pc()?._editorUi || null,
            setUi: (patch) => { const d = pc(); if (d?._editorUi) d._editorUi = { ...d._editorUi, ...patch }; }
        });
    }
    if (typeof document !== 'undefined' && !_boxEditorDetach) {
        _boxEditorDetach = attachBoxEditor({ doc: document, onCommit: (key, box) => window.pcEditorBoxCommit?.(key, box) });
    }
    // Enderezar a mano: la foto original, cuatro esquinas que se arrastran y la foto enderezada en espera hasta confirmar.
    if (!_straightenFlow) {
        _straightenFlow = createStraightenFlow({
            doc: document,
            getState: () => pc(),
            getMovement: editingMovement,
            isClosed: (mov) => pc().periods.find((item) => item.id === mov.periodId)?.status === 'cerrada',
            resolveOriginal: async (txId) => resolveReceiptOriginal({
                txId,
                getReceipt: (id) => indexedDBService.getReceipt(id),
                lookup: APP_CONFIG?.RECEIPT_UPLOAD_URL && auth?.currentUser
                    ? async (id) => lookupReceiptBackup({ url: APP_CONFIG.RECEIPT_UPLOAD_URL, idToken: await auth.currentUser.getIdToken(), txId: id })
                    : null
            }),
            prepareCapture: prepareReceiptCapture,
            notify: (message, type) => window.showNotification?.(message, type),
            repaint: repaintEditor,
            releaseSource: releaseEditorSource,
            invalidatePhotoSelection: () => { editorPhotoSelectionGeneration += 1; },
            reloadSource: () => { const d = pc(); if (d.editMov) loadEditorSource(d.editMov); },
            readDraft: () => readEditorDraft(document)
        });
    }
    window.pcEditorStraighten = () => _straightenFlow.start();
    window.pcEditorUndoStraighten = () => _straightenFlow.undo();
    window.pcEditorReloadSource = () => {
        const d = pc();
        if (!d.editMov) return;
        releaseEditorSource();
        d._editSource = undefined;
        window.render?.();
        loadEditorSource(d.editMov);
    };
    window.pcEditorFocus = (id) => {
        const d = pc();
        const mov = editingMovement();
        if (!mov) return;
        const ui = { ...editorUi(), draft: readEditorDraft(document) };
        const hidden = !!document.getElementById(id)?.closest('[data-pcn-more]')?.hidden;
        const key = EDITOR_FIELDS[id]?.key;
        d._editorUi = { ...ui, field: key || ui.field, more: hidden ? true : ui.more };
        window.render?.();
        setTimeout(() => document.getElementById(id)?.focus?.(), 0);
    };
}

function registerCashEditorCorrections() {
    window.pcEditorPickDate = async (which) => {
        const d = pc();
        const mov = editingMovement();
        if (!mov) return;
        const value = which === 'registro' ? mov.date : mov.fechaEmision;
        if (!value) return;
        const draft = readEditorDraft(document);
        delete draft.date;
        delete draft.fechaEmision;
        await applyReceiptFix(mov.id, { patch: { date: value, fechaEmision: value } });
        d._editorUi = { ...editorUi(), draft };
        window.render?.();
    };
    window.pcEditorFix = async (arg) => {
        const [code, kind] = String(arg || '').split('|');
        const d = pc();
        const mov = editingMovement();
        if (!mov) return;
        const draft = readEditorDraft(document);
        const issue = checkReceipt({ ...mov, ...draft }, editorContext(mov)).find((item) => item.code === code);
        const fix = issue && fixesFor(issue).find((item) => item.kind === kind);
        if (!fix || (fix.kind !== 'apply' && fix.kind !== 'accept')) return;
        if (fix.kind === 'apply') {
            Object.keys(fix.patch).forEach((key) => { delete draft[key]; });
            await applyReceiptFix(mov.id, { patch: fix.patch });
        } else {
            await applyReceiptFix(mov.id, { accept: code });
        }
        d._editorUi = { ...editorUi(), draft };
        window.render?.();
    };
    // Cambió un valor: solo se repinta si cambian el estado o los avisos.
    const editorSignature = (mov, draft) => {
        const review = movementReviewState({ ...mov, ...draft }, editorContext(mov));
        const merged = { ...mov, ...draft };
        const diff = Number(merged.total) > 0 && Math.abs(Number(merged.amount) - Number(merged.total)) > 0.005;
        return `${review.key}|${draftSignature(review.issues)}|${diff}`;
    };
    window.pcEditorTouch = () => {
        const d = pc();
        const mov = editingMovement();
        if (!mov) return;
        const ui = editorUi();
        const draft = readEditorDraft(document);
        const changed = editorSignature(mov, ui.draft) !== editorSignature(mov, draft);
        d._editorUi = { ...ui, draft };
        if (changed) window.render?.();
    };
}

function registerCashFileActions() {
    const editorFile = () => {
        const d = pc();
        const mov = editingMovement();
        const source = editorPhotoSource(d);
        return mov && source?.url ? { url: source.url, mime: source.mime || 'image/jpeg', name: receiptFileName(mov, source.mime || 'image/jpeg') } : null;
    };
    window.pcEditorDownload = async () => {
        const file = editorFile();
        if (!file) return;
        const result = await downloadReceipt(file);
        if (result.status === 'downloaded') window.showNotification?.(`Foto descargada (${result.name}).`, 'success');
        else window.showNotification?.(result.message || 'No se pudo descargar la foto.', 'error');
    };
    window.pcEditorShare = async () => {
        const file = editorFile();
        if (!file) return;
        const result = await shareReceipt(file);
        if (result.status === 'downloaded') window.showNotification?.('Este navegador no permite compartir archivos: la foto se descargó para que la adjuntes desde tu app.', 'info');
        else if (result.status === 'error') window.showNotification?.(result.message || 'No se pudo compartir la foto.', 'error');
    };
    window.pcFilterState = (key) => {
        const valid = ['todos', 'revisar', 'respaldo', 'consumo', 'otra', 'leida'];
        if (!valid.includes(key)) return;
        const d = pc();
        d.screenFilter = key === 'respaldo' && d.screenFilter === key ? 'todos' : key;
        d.movementVisibleCount = DEFAULT_PETTY_CASH_PAGE_SIZE;
        window.render?.();
    };
    window.pcToggleReviewFirst = () => {
        const d = pc();
        d.reviewFirst = d.reviewFirst === false;
        persist();
        window.render?.();
    };
}

function registerCashReviewNavigation() {
    window.pcEditorQueue = (direction) => {
        const mov = editingMovement();
        const ids = attentionQueueIds(pc().periods.find((item) => item.id === mov?.periodId));
        if (!ids.length) return;
        const dir = Number(direction) < 0 ? -1 : 1;
        const at = ids.indexOf(mov.id);
        const next = at < 0 ? (dir > 0 ? 0 : ids.length - 1) : (at + dir + ids.length) % ids.length;
        window.pcOpenMovement(ids[next]);
    };
    window.pcEditorFocusIn = (event) => {
        const key = EDITOR_FIELDS[event?.target?.id]?.key;
        const mov = editingMovement();
        if (!key || !mov || !Array.isArray(boxesForDisplay(mov, pc()._editBoxes).ocrBoxes?.[key])) return;
        const ui = editorUi();
        if (ui.field === key) return;
        pc()._editorUi = { ...ui, field: key, draft: readEditorDraft(document) };
        repaintEditor();
    };
}

function addCashSummarySheets(wb, sheets, tableHeaderStyle) {
    // Hoja 1: Resumen
    const resumenSheet = wb.addWorksheet('Resumen');
    resumenSheet.addRows(sheets.resumen);
    resumenSheet.getColumn(1).width = 24;
    resumenSheet.getColumn(2).width = 30;
    resumenSheet.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0F172A' } };

    // Hoja 2: Beneficiarios (Fecha, Beneficiario/Comercio, Categoría, Monto)
    const benefSheet = wb.addWorksheet('Beneficiarios');
    benefSheet.addRows(sheets.beneficiarios);
    benefSheet.columns = [
        { width: 14 }, // Fecha
        { width: 36 }, // Beneficiario/Comercio
        { width: 22 }, // Categoría
        { width: 18 }  // Monto
    ];
    benefSheet.getRow(1).height = 24;
    benefSheet.getRow(1).eachCell(c => { c.style = tableHeaderStyle; });
}

function addCashMovementSheets(wb, sheets, tableHeaderStyle) {
    // Hoja 4: Movimientos completos
    const movSheet = wb.addWorksheet('Movimientos');
    movSheet.addRows(sheets.movimientos);
    movSheet.columns = [
        { width: 14 }, // Fecha
        { width: 14 }, // Tipo
        { width: 30 }, // Tienda/Proveedor
        { width: 18 }, // Categoría
        { width: 35 }, // Descripción
        { width: 16 }, // NCF
        { width: 16 }, // RNC emisor
        { width: 22 }, // Cliente
        { width: 16 }, // RNC cliente
        { width: 14 }, // Subtotal
        { width: 14 }, // ITBIS
        { width: 14 }, // Total
        { width: 14 }, // Monto
        { width: 14 }, // Comprobante
        { width: 12 }  // Por revisar
    ];
    movSheet.getRow(1).height = 24;
    movSheet.getRow(1).eachCell(c => { c.style = tableHeaderStyle; });

    // Hoja 5: Artículos (si existen)
    if (sheets.items && sheets.items.length > 1) {
        const itemsSheet = wb.addWorksheet('Artículos');
        itemsSheet.addRows(sheets.items);
        itemsSheet.columns = [
            { width: 14 }, // Fecha
            { width: 28 }, // Tienda
            { width: 32 }, // Artículo
            { width: 12 }, // Cantidad
            { width: 14 }  // Precio
        ];
        itemsSheet.getRow(1).height = 24;
        itemsSheet.getRow(1).eachCell(c => { c.style = tableHeaderStyle; });
    }
}

function writeComprobanteHeader(compSheet, summary, startRow, tableHeaderStyle) {
    const titleRow = compSheet.getRow(startRow);
    titleRow.getCell(1).value = summary.titleText;
    compSheet.mergeCells(startRow, 1, startRow, 5);
    titleRow.height = 24;
    titleRow.getCell(1).font = { bold: true, size: 12, color: { argb: 'FF0F172A' } };
    titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };

    const headerRowIdx = startRow + 1;
    const headerRow = compSheet.getRow(headerRowIdx);
    headerRow.height = 24;
    COMPROBANTES_HEADER.forEach((label, idx) => {
        const col = idx + 1;
        const cell = headerRow.getCell(col);
        cell.value = label;
        if (col >= 2) {
            cell.style = tableHeaderStyle;
        }
    });
    return headerRowIdx + 1;
}

function writeComprobanteRows(compSheet, rows, dataStartRow) {
    let nextRow = dataStartRow;
    if (rows.length === 0) {
        const emptyRow = compSheet.getRow(nextRow);
        emptyRow.getCell(2).value = 'Sin gastos en esta sección';
        compSheet.mergeCells(nextRow, 2, nextRow, 5);
        emptyRow.getCell(2).font = { italic: true, color: { argb: 'FF64748B' } };
        emptyRow.getCell(2).alignment = { vertical: 'middle', horizontal: 'left' };
        emptyRow.height = 20;
        nextRow += 1;
    } else {
        for (const item of rows) {
            const palette = DAY_SECTION_PALETTE[item.colorIndex] || DAY_SECTION_PALETTE[0];
            const dayFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: palette.fill } };
            const dayFont = { color: { argb: palette.font } };
            const r = compSheet.getRow(nextRow);
            r.height = 20;

            const dayCell = r.getCell(1);
            dayCell.value = item.dayNumber;
            if (item.isFirstOfDay) {
                dayCell.fill = dayFill;
                dayCell.font = dayFont;
                dayCell.alignment = { vertical: 'middle', horizontal: 'right' };
            }

            const dateCell = r.getCell(2);
            dateCell.value = item.formattedDate;
            dateCell.fill = dayFill;
            dateCell.font = dayFont;
            dateCell.alignment = { vertical: 'middle', horizontal: 'center' };

            const benefCell = r.getCell(3);
            benefCell.value = item.beneficiary;
            benefCell.fill = dayFill;
            benefCell.font = dayFont;
            benefCell.alignment = { vertical: 'middle', horizontal: 'left' };

            const catCell = r.getCell(4);
            catCell.value = item.category;
            catCell.fill = dayFill;
            catCell.font = dayFont;
            catCell.alignment = { vertical: 'middle', horizontal: 'left' };

            const amtCell = r.getCell(5);
            amtCell.value = item.amount;
            amtCell.fill = dayFill;
            amtCell.font = dayFont;
            amtCell.numFmt = '#,##0.00';
            amtCell.alignment = { vertical: 'middle', horizontal: 'right' };

            nextRow += 1;
        }
    }
    return nextRow;
}

function writeComprobanteTotal(compSheet, rows, summary, dataStartRow, nextRow) {
    const totalRow = compSheet.getRow(nextRow);
    totalRow.height = 22;
    const totalBorder = { top: { style: 'thin', color: { argb: 'FF1E293B' } } };
    for (let c = 2; c <= 5; c++) {
        const cell = totalRow.getCell(c);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        cell.border = totalBorder;
        cell.font = { bold: true, color: { argb: 'FF0F172A' } };
    }
    totalRow.getCell(2).value = summary.totalLabel;
    compSheet.mergeCells(nextRow, 2, nextRow, 4);
    totalRow.getCell(2).alignment = { vertical: 'middle', horizontal: 'left' };

    const totalAmtCell = totalRow.getCell(5);
    if (rows.length > 0) {
        totalAmtCell.value = { formula: `SUM(E${dataStartRow}:E${nextRow - 1})`, result: summary.total };
    } else {
        totalAmtCell.value = 0;
    }
    totalAmtCell.numFmt = '#,##0.00';
    totalAmtCell.alignment = { vertical: 'middle', horizontal: 'right' };
    return nextRow + 1;
}

function renderComprobanteTable(compSheet, title, group, startRow, tableHeaderStyle) {
    const rows = Array.isArray(group?.rows) ? group.rows : [];
    const summary = buildComprobanteTableSummary(title, group);
    const dataStartRow = writeComprobanteHeader(compSheet, summary, startRow, tableHeaderStyle);
    const nextRow = writeComprobanteRows(compSheet, rows, dataStartRow);
    return writeComprobanteTotal(compSheet, rows, summary, dataStartRow, nextRow);
}

function addCashComprobanteSheet(wb, sheets, tableHeaderStyle) {
    // Hoja 3: Por comprobante (dos tablas con los días seccionados por color)
    const compSheet = wb.addWorksheet('Por comprobante');
    compSheet.columns = [
        { width: 5 },  // Nº día
        { width: 14 }, // Fecha
        { width: 36 }, // Beneficiario/Comercio
        { width: 20 }, // Categoría
        { width: 16 }  // Monto
    ];
    const nextTableRow = renderComprobanteTable(compSheet, 'Con comprobante', sheets.comprobantes?.conComprobante, 1, tableHeaderStyle);
    renderComprobanteTable(compSheet, 'Sin comprobante', sheets.comprobantes?.sinComprobante, nextTableRow + 2, tableHeaderStyle);
}

function populateCashWorkbook(wb, sheets) {
    // Estilos comunes
    const tableHeaderStyle = {
        font: { bold: true, color: { argb: 'FFFFFFFF' } },
        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } },
        alignment: { vertical: 'middle', horizontal: 'center' }
    };
    addCashSummarySheets(wb, sheets, tableHeaderStyle);
    addCashComprobanteSheet(wb, sheets, tableHeaderStyle);
    addCashMovementSheets(wb, sheets, tableHeaderStyle);
}

function registerCashExport() {
    window.pcExportExcel = async () => {
        const proj = currentProject();
        const period = currentPeriod();
        if (!proj || !period) return;
        const loading = (typeof window.showNotification === 'function') ? window.showNotification('Generando Excel...', 'loading') : null;
        try {
            await ensureExcelJSLoaded();
            const ExcelJS = window.ExcelJS;
            if (!ExcelJS) throw new Error('ExcelJS no disponible');
            const movs = movementsOfPeriod(pc().movements, period.id);
            const sheets = buildPeriodSheets(proj, period, movs);
            const wb = new ExcelJS.Workbook();

            populateCashWorkbook(wb, sheets);

            const buffer = await wb.xlsx.writeBuffer();
            const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const safe = (s) => String(s || '').replace(/[^\w\-]+/g, '_').slice(0, 40);
            const filename = `CajaChica_${safe(proj.name)}_${safe(period.label)}.xlsx`;
            loading?.dismiss?.();
            if (typeof window.showExportMenu === 'function') {
                window.showExportMenu({ filename, blob, title: `Caja Chica — ${proj.name}`, text: period.label });
            } else {
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1500);
            }
        } catch (e) {
            loading?.dismiss?.();
            console.warn('pcExportExcel:', e);
            Modal.alert({ title: 'Excel', message: 'No se pudo generar el Excel. (' + (e.message || '') + ')' });
        }
    };
}

async function prepareRescanReceipt(d, movId, user) {
    let prepared = d._editPhotoCapture
        ? {
            fileDataUrl: d._editPhotoCapture.processingDataUrl,
            mimeType: d._editPhotoCapture.processingMimeType,
            fileName: d._editPhotoCapture.originalName
        }
        : null;
    if (!prepared) {
        // Solo el original sirve para leer: la miniatura de 480 px hace que el lector falle en montos y totales.
        const found = await resolveReceiptOriginal({
            txId: movId,
            getReceipt: (id) => indexedDBService.getReceipt(id),
            lookup: APP_CONFIG?.RECEIPT_UPLOAD_URL
                ? async (id) => lookupReceiptBackup({ url: APP_CONFIG.RECEIPT_UPLOAD_URL, idToken: await user.getIdToken(), txId: id })
                : null
        });
        if (!found.ok) {
            Modal.alert({ title: 'Re-escanear', message: 'No se pudo obtener la foto original (hace falta conexión para bajarla del respaldo). La miniatura no sirve para leer la factura.' });
            return null;
        }
        try {
            if (found.dataUrl) {
                prepared = { fileDataUrl: found.dataUrl, mimeType: found.type, fileName: found.name || 'factura.jpg' };
            } else {
                prepared = await prepareReceiptForOcr(found.blob, { maxWidth: cameraProfile(state.settings).ocrMaxWidth });
                prepared.fileName = found.name || prepared.fileName;
            }
        } catch {
            Modal.alert({ title: 'Re-escanear', message: 'No se pudo preparar la foto para leerla.' });
            return null;
        }
    }
    if (!prepared?.fileDataUrl) { Modal.alert({ title: 'Re-escanear', message: 'No hay un comprobante para escanear. Agrega o cambia el archivo primero.' }); return null; }
    return prepared;
}

function applyRescanResult(d, mov, normalized) {
    const before = { ...mov };
    const savedOcrBoxes = mov.ocrBoxes;
    applyReceiptOcrToMovement(mov, normalized);
    if (d._editBoxes) {
        // La foto enderezada aún no se guardó: sus recuadros esperan con ella. Los nuevos del lector
        // ganan sobre los pasados de la foto vieja, y la foto vigente conserva los suyos hasta confirmar.
        const fresh = mov.ocrBoxes && mov.ocrBoxes !== savedOcrBoxes ? mov.ocrBoxes : d._editBoxes.ocrBoxes;
        d._editBoxes = { ...d._editBoxes, ocrBoxes: fresh };
        if (savedOcrBoxes === undefined) delete mov.ocrBoxes; else mov.ocrBoxes = savedOcrBoxes;
    }
    mov.reviewPending = true;
    mov.localDraft = true;
    mov.updatedAt = Date.now();
    d._rescanStatus = null;
    d._rescanResult = rescanSummary(before, mov, normalized.got);
    // Lo que el lector cambió gana sobre lo escrito antes de volver a leer.
    if (d._editorUi?.draft) {
        const draft = { ...d._editorUi.draft };
        d._rescanResult.keys.forEach((key) => { delete draft[key]; });
        d._editorUi = { ...d._editorUi, draft };
    }
}

async function reportRescanError(movId, e) {
    console.warn('rescan OCR:', e);
    const rec = await indexedDBService.getReceipt(movId).catch(() => null);
    const retry = receiptRetryState(rec?.attempts, {
        online: typeof navigator === 'undefined' || navigator.onLine !== false
    });
    await indexedDBService.updateReceiptJob(movId, {
        ...retry,
        ocrStatus: 'failed',
        lastError: e.message || 'Error de OCR'
    }).catch(() => null);
    getReceiptQueueProcessor().scheduleNextRetry().catch(() => null);
    await refreshReceiptQueueSummary();
    pc()._rescanStatus = null;
    pc()._rescanResult = { tone: 'error', text: 'No se pudo leer la factura. Revisa la conexión y vuelve a intentarlo.', keys: [] };
    window.render?.();
    Modal.alert({ title: 'Re-escanear', message: 'No se pudo escanear. (' + (e.message || '') + ')' });
}

function registerCashRescan() {
    window.pcRescanReceipt = async (movId) => {
        const url = APP_CONFIG && APP_CONFIG.OCR_WEBHOOK_URL;
        const user = auth && auth.currentUser;
        if (!url) { Modal.alert({ title: 'OCR', message: 'No hay URL de OCR configurada.' }); return; }
        if (!user) { Modal.alert({ title: 'Sesión requerida', message: 'Inicia sesión para escanear con IA.' }); return; }
        const d = pc();
        const mov = d.movements.find(m => m.id === movId);
        if (!mov) return;
        const prepared = await prepareRescanReceipt(d, movId, user);
        if (!prepared) return;
        d._rescanStatus = 'Escaneando…';
        d._rescanResult = null;
        d._editorUi = { ...editorUi(), draft: readEditorDraft(document) };
        window.render?.();
        try {
            await indexedDBService.updateReceiptJob(movId, {
                queueStatus: 'processing',
                ocrStatus: 'processing',
                lastError: null
            });
            const idToken = await user.getIdToken();
            const data = await requestReceiptOcr({
                url,
                idToken,
                fileDataUrl: prepared.fileDataUrl,
                mimeType: prepared.mimeType,
                fileName: prepared.fileName
            });
            const normalized = normalizeReceiptOcr(data, CATEGORIAS);
            applyRescanResult(d, mov, normalized);
            await indexedDBService.updateReceiptJob(movId, {
                queueStatus: 'awaiting-review',
                ocrStatus: normalized.got ? 'extracted' : 'needs-review',
                attempts: 0,
                nextRetryAt: null,
                lastError: null
            });
            await refreshReceiptQueueSummary();
            persist();
            await saveMovementLocal(mov, 'receipt-ocr');
            window.render?.();
        } catch (e) {
            await reportRescanError(movId, e);
        }
    };
}

function registerCashReceiptPicker() {
    window.pcOpenReceiptSourcePicker = () => {
        pc().receiptSourcePickerOpen = true;
        window.render?.();
    };

    window.pcCloseReceiptSourcePicker = () => {
        pc().receiptSourcePickerOpen = false;
        window.render?.();
    };

    window.pcBatchPhotos = async (input) => {
        const files = input && input.files ? Array.from(input.files) : [];
        if (input) input.value = '';
        pc().receiptSourcePickerOpen = false;
        const period = currentPeriod();
        if (!files.length || !period) return;
        const d = pc();
        const queuedIds = [];
        d.receiptBatchProgress = {
            total: files.length,
            queuedIds,
            failedToSave: 0
        };
        d.batchStatus = `0/${files.length} procesados · ${files.length} aún procesándose`;
        window.render?.();

        for (let i = 0; i < files.length; i++) {
            try {
                const { movement } = await enqueueReceiptFile(files[i], period);
                queuedIds.push(movement.id);
                d.receiptQueueHiddenIds = [
                    ...new Set([...(d.receiptQueueHiddenIds || []), movement.id])
                ];
            } catch (e) {
                console.warn('batch save original receipt', e);
                d.receiptBatchProgress.failedToSave++;
                continue;
            }
            window.render?.();
        }

        await refreshReceiptQueueSummary();
        persist(); window.render?.();
        if (queuedIds.length) {
            processPendingReceiptJobs({ txIds: queuedIds })
                .catch((e) => console.warn('batch OCR queue', e));
        }
    };
}

function registerCashCameraActions() {
    window.pcCameraBatchPhoto = async (input) => {
        const file = input?.files?.[0];
        if (input) input.value = '';
        const period = currentPeriod();
        if (!file || !period) return;
        const d = pc();
        if (!d.cameraBatchSession?.active) {
            d.cameraBatchSession = { active: true, count: 0, queuedIds: [], lastPreviewDataUrl: null };
        }
        d.batchStatus = 'Guardando foto original...';
        window.render?.();
        try {
            const { movement, capture } = await enqueueReceiptFile(file, period);
            d.cameraBatchSession.count++;
            d.cameraBatchSession.queuedIds.push(movement.id);
            d.cameraBatchSession.lastPreviewDataUrl = capture.previewDataUrl;
            d.batchStatus = null;
            await refreshReceiptQueueSummary();
            window.render?.();
            processPendingReceiptJobs({ txIds: [movement.id] })
                .catch((error) => console.warn('camera batch OCR queue', error));
        } catch (error) {
            d.batchStatus = null;
            window.render?.();
            console.warn('camera batch receipt', error);
            Modal.alert({
                title: 'No se guardó la foto',
                message: 'La factura no se agregó. Puedes volver a tomarla sin perder las anteriores.'
            });
        }
    };

    window.pcOpenCamera = () => openReceiptCamera();
    window.pcCameraDiagCopy = async () => {
        const copied = await copyCameraDiagnostics();
        window.showNotification?.(copied ? 'Diagnóstico copiado. Pégalo en el chat.' : 'Se descargó el diagnóstico como archivo.', 'success');
    };
    window.pcCameraDiagClear = () => {
        cameraDiagnostics().clear();
        window.showNotification?.('Diagnóstico borrado.', 'info');
        window.render?.();
    };

    window.pcFinishCameraBatch = () => {
        const d = pc();
        d.cameraBatchSession = null;
        d.batchStatus = null;
        window.render?.();
        processPendingReceiptJobs().catch((error) => console.warn('camera batch finish', error));
    };
}

function registerCashNewPhoto() {
    window.pcPhotoNew = async (input) => {
        const file = input?.files?.[0];
        if (!file || !pc().form) return;
        try {
            const form = pc().form;
            const period = currentPeriod();
            const capture = await prepareReceiptCapture(file);
            await saveLocalReceiptCapture(form.id, capture, {
                periodId: period?.id || null,
                projectId: period?.projectId || null,
                queueStatus: 'draft',
                ocrStatus: 'pending'
            });
            form.photoCapture = capture;
            form.photoDataUrl = capture.processingDataUrl;
            form.photoPreviewDataUrl = capture.previewDataUrl;
            form.receiptStoredLocally = true;
            form.hasReceipt = true;
            window.render?.();
        }
        catch (e) {
            console.warn('prepareReceiptCapture', e);
            Modal.alert({ title: 'Comprobante', message: e.message || 'No se pudo procesar el archivo.' });
        }
    };
    window.pcRemovePhotoNew = async () => {
        const form = pc().form;
        if (!form) return;
        if (form.receiptStoredLocally && form.id) {
            try { await indexedDBService.deleteReceipt(form.id); }
            catch (e) { console.warn('delete receipt draft', e); }
        }
        form.photoCapture = null;
        form.photoDataUrl = null;
        form.photoPreviewDataUrl = null;
        form.receiptStoredLocally = false;
        form.scanStatus = null;
        form.ocr = null;
        window.render?.();
    };
}

function registerCashNewScan() {
    window.pcScanReceipt = async () => {
        const form = pc().form;
        if (!form || !form.photoDataUrl) return;
        const url = APP_CONFIG && APP_CONFIG.OCR_WEBHOOK_URL;
        if (!url) { Modal.alert({ title: 'OCR', message: 'No hay URL de OCR configurada.' }); return; }
        const user = auth && auth.currentUser;
        if (!user) { Modal.alert({ title: 'Sesión requerida', message: 'Inicia sesión para escanear con IA.' }); return; }
        form.scanStatus = 'Escaneando…';
        window.render?.();
        try {
            await indexedDBService.updateReceiptJob(form.id, {
                queueStatus: 'processing',
                ocrStatus: 'processing',
                lastError: null
            });
            const idToken = await user.getIdToken();
            const data = await requestReceiptOcr({
                url,
                idToken,
                fileDataUrl: form.photoDataUrl,
                mimeType: form.photoCapture?.processingMimeType || 'image/jpeg',
                fileName: form.photoCapture?.originalName || null
            });
            console.log('🤖 OCR respuesta:', data);
            const f = pc().form;
            if (!f) return;
            const normalized = normalizeReceiptOcr(data, CATEGORIAS);
            applyReceiptOcrToForm(f, normalized);
            const got = normalized.got;
            f.scanStatus = got ? 'Datos extraídos — revisa y guarda' : 'La IA no pudo leer datos de este comprobante';
            await indexedDBService.updateReceiptJob(form.id, {
                queueStatus: 'awaiting-review',
                ocrStatus: got ? 'extracted' : 'needs-review',
                lastError: null
            });
            window.render?.();
            reflectScannedDraft(f);
        } catch (e) {
            console.warn('OCR scan:', e);
            const f = pc().form;
            if (f) f.scanStatus = 'No se pudo escanear';
            const rec = await indexedDBService.getReceipt(form.id).catch(() => null);
            await indexedDBService.updateReceiptJob(form.id, {
                queueStatus: 'draft',
                ocrStatus: 'failed',
                attempts: (Number(rec?.attempts) || 0) + 1,
                lastError: e.message || 'Error de OCR'
            }).catch(() => null);
            window.render?.();
            Modal.alert({ title: 'Escaneo', message: 'No se pudo escanear la factura; llena los datos a mano. (' + (e.message || '') + ')' });
        }
    };
}

async function resolveViewerReceipt(movId, owner) {
    const rec = await indexedDBService.getReceipt(movId);
    let source = null;
    let sourceIsPreview = false;
    let remoteError = null;
    let mimeType = rec?.originalType || rec?.originalBlob?.type || null;
    if (rec?.originalBlob) {
        if (mimeType === 'application/pdf') {
            owner.objectUrl = URL.createObjectURL(rec.originalBlob);
            source = owner.objectUrl;
        } else {
            source = await blobToDataUrl(rec.originalBlob);
        }
    }
    if (!source && auth?.currentUser && APP_CONFIG?.RECEIPT_UPLOAD_URL) {
        try {
            const idToken = await auth.currentUser.getIdToken();
            const remote = await lookupReceiptBackup({
                url: APP_CONFIG.RECEIPT_UPLOAD_URL,
                idToken,
                txId: movId
            });
            source = remote.signedUrl || null;
            mimeType = remote.receipt?.mime_type || mimeType;
        } catch (error) {
            remoteError = error;
        }
    }
    if (!source) {
        source = rec?.dataUrl || rec?.previewDataUrl || null;
        sourceIsPreview = !!source && source === rec?.previewDataUrl;
    }
    if (!source) throw remoteError || new Error('Comprobante no disponible');
    return { rec, source, sourceIsPreview, mimeType };
}

async function showViewerReceipt({ rec, source, sourceIsPreview, mimeType }) {
    const safePreviewUrl = _safeReceiptUrl(rec?.previewDataUrl);
    const safeSourceUrl = _safeReceiptUrl(source);
    if (!safeSourceUrl && !(mimeType === 'application/pdf' && sourceIsPreview && safePreviewUrl)) throw new Error('URL de comprobante inválida');
    if (mimeType === 'application/pdf') {
        await Modal.alert({
            title: 'Comprobante PDF',
            message: html`<div class="pcn-receipt-modal">
                ${safePreviewUrl ? html`<img src="${safePreviewUrl}" alt="Vista previa del PDF" class="pcn-receipt-preview">` : ''}
                ${sourceIsPreview
                    ? html`<div class="pcn-receipt-notice">Vista previa local. Conéctate para abrir el PDF original.</div>`
                    : html`<a href="${safeSourceUrl}" target="_blank" rel="noopener" class="pcn-receipt-open">Abrir PDF original</a>`}
            </div>`
        });

    } else {
        Modal.alert({
            title: 'Comprobante',
            message: html`<img src="${safeSourceUrl}" alt="Comprobante" class="pcn-receipt-image">`
        });
    }
}


function registerCashReceiptEditor() {
    window.pcPhotoEdit = async (input) => {
        const resetInput = () => { if (input && 'value' in input) { try { input.value = ''; } catch { /* noop */ } } };
        const file = input?.files?.[0];
        const d = pc();
        const movement = editingMovement();
        if (!file || !movement || movement.periodId !== d.selectedPeriodId) { resetInput(); return; }
        const generation = ++editorPhotoSelectionGeneration;
        const selectedProjectId = d.selectedProjectId;
        const uid = auth?.currentUser?.uid || null;
        const datasetIsCurrent = captureOutboxDataset();
        const stillCurrent = () => state.pettyCash === d && d.editMov === movement.id
            && d.selectedPeriodId === movement.periodId && d.selectedProjectId === selectedProjectId
            && Array.isArray(d.movements) && d.movements.some(item => item.id === movement.id)
            && Array.isArray(d.periods) && d.periods.some(period => period.id === movement.periodId && period.status !== 'cerrada')
            && generation === editorPhotoSelectionGeneration && (auth?.currentUser?.uid || null) === uid
            && datasetIsCurrent();
        if (!stillCurrent()) { resetInput(); return; }
        try {
            const capture = await prepareReceiptCapture(file);
            if (!stillCurrent()) { resetInput(); return; }
            d._editorUi = { ...editorUi(), draft: readEditorDraft(document) };
            d._editPhoto = capture.previewDataUrl;
            d._editPhotoCapture = capture;
            d._editPhotoFor = movement.id;
            // Los recuadros del gasto son de la foto vieja: no se dibujan sobre esta otra y, al confirmar, se limpian.
            d._editBoxes = { ocrBoxes: {}, manualBoxes: {} };
            // Invalida cualquier carga de foto en vuelo o enderezada anterior.
            releaseEditorSource();
            d._editSource = undefined;
            resetInput();
            window.render?.();
        }
        catch (e) {
            resetInput();
            if (!stillCurrent()) return;
            console.warn('prepareReceiptCapture', e);
            Modal.alert({ title: 'Comprobante', message: e.message || 'No se pudo procesar el archivo.' });
        }
    };

    window.pcViewReceipt = async (movId) => {
        const owner = { objectUrl: null };
        try {
            await showViewerReceipt(await resolveViewerReceipt(movId, owner));
        } catch (e) {
            console.warn('getReceipt', e);
            if (e?.code === 'RECEIPT_NOT_FOUND') {
                Modal.alert({
                    title: 'Comprobante no respaldado',
                    message: 'Este comprobante no está guardado en este dispositivo ni existe todavía en el respaldo de la nube. Si el archivo original sigue en otro dispositivo, abre Caja Chica desde allí para completar su respaldo.'
                });
                return;
            }
            Modal.alert({
                title: 'Comprobante',
                message: 'No se pudo cargar el archivo. Verifica la conexión e inténtalo nuevamente.'
            });
        } finally {
            if (owner.objectUrl) URL.revokeObjectURL(owner.objectUrl);
        }
    };
}

async function persistReviewedMovement(d, mov, period, wasPending) {
    if (wasPending) {
        const project = d.projects.find(item => item.id === (mov.projectId || period?.projectId));
        if (project) await saveProject(project, null, 'receipt-confirm');
    }
    await saveMovement(mov, 'Movimiento actualizado', wasPending || mov.receiptStatus ? 'receipt-confirm' : 'manual');
}

function openNextMovementAfterSave(mov) {
    const wide = typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 960px)').matches;
    if (wide) {
        const ids = attentionQueueIds(pc().periods.find(item => item.id === mov.periodId)).filter(id => id !== mov.id);
        const order = pc().movements.map(item => item.id);
        const next = ids.find(id => order.indexOf(id) > order.indexOf(mov.id)) || ids[0];
        if (next) { window.pcOpenMovement(next); return; }
    }
    requestEditorFocus(mov.id, false);
}

function registerCashSaveAndClose() {
    window.pcSaveMovementEdit = async () => {
        const d = pc();
        if (d._savingEdit) return;
        const mov = d.movements.find(m => m.id === d.editMov);
        if (!mov) return;
        const wasPending = mov.reviewPending === true || mov.localDraft === true;
        const period = d.periods.find(p => p.id === mov.periodId);
        if (period?.status === 'cerrada') {
            Modal.alert({ title: 'Periodo cerrado', message: 'No se pueden editar movimientos de un periodo cerrado.' });
            return;
        }
        const numOrNull = (id) => {
            const el = document.getElementById(id);
            if (!el) return null;
            const v = String(el.value ?? '').trim();
            if (!v) return null;
            const n = parseMoneyInput(v, { allowZero: true });
            return n === null ? NaN : round2(n);
        };
        const txt = (id) => document.getElementById(id)?.value?.trim() || '';
        const amount = parseMoneyInput(document.getElementById('pce-amount')?.value);
        if (amount === null) {
            Modal.alert({ title: 'Monto inválido', message: 'Ingresa un monto válido mayor que 0.' });
            return;
        }
        const updated = { ...mov, amount: round2(amount) };
        // Solo se escribe la fecha si la persona la cambió: un gasto con dos fechas distintas conserva las dos.
        const dateEl = document.getElementById('pce-date');
        const typedDate = dateEl?.value || '';
        if (dateEl && !typedDate && receiptDate(mov)) {
            Modal.alert({ title: 'Fecha requerida', message: 'La fecha del registro no puede quedar vacía.' });
            return;
        }
        if (typedDate && typedDate !== receiptDate(mov)) { updated.date = typedDate; if (updated.type === 'gasto') updated.fechaEmision = typedDate; }
        updated.description = txt('pce-desc');
        if (updated.type === 'gasto') {
            updated.paidTo = txt('pce-tienda');
            updated.rncEmisor = txt('pce-rnc');
            updated.cliente = txt('pce-cliente');
            updated.rncCliente = txt('pce-rnccli');
            updated.ncf = txt('pce-ncf');
            updated.category = document.getElementById('pce-cat')?.value || '';
            updated.hasReceipt = !!document.getElementById('pce-receipt')?.checked;
            const fiscalFields = [
                ['subtotal', 'pce-subtotal', 'Subtotal'],
                ['itbis', 'pce-itbis', 'ITBIS'],
                ['total', 'pce-total', 'Total'],
                ['descuento', 'pce-descuento', 'Descuento'],
                ['propina', 'pce-propina', 'Propina'],
                ['exento', 'pce-exento', 'Exento']
            ];
            for (const [key, id, label] of fiscalFields) {
                if (!document.getElementById(id)) continue;
                const val = numOrNull(id);
                if (Number.isNaN(val)) {
                    Modal.alert({ title: 'Monto fiscal inválido', message: `${label} debe ser un número válido mayor o igual a 0.` });
                    return;
                }
                updated[key] = val;
            }
            if (!updated.fechaEmision) updated.fechaEmision = updated.date; // la fecha de la factura es la de emisión
            updated.fechaVencimiento = document.getElementById('pce-fvenc')?.value || null;
            updated.notas = document.getElementById('pce-notas')?.value?.trim() || '';
            const included = document.getElementById('pce-itbisincl');
            if (included?.checked) updated.itbisIncluido = true;
            else if (included && updated.itbisIncluido === true) updated.itbisIncluido = false; // «no se sabe» (null) se respeta
        }
        // Si quedan alertas rojas sin resolver, pedir confirmación explícita antes de marcar como revisado.
        if (updated.type === 'gasto') {
            const redIssues = (checkReceipt(updated, editorContext(mov)) || []).filter(i => i.tone === 'red');
            if (redIssues.length > 0) {
                const list = redIssues.map(i => `• ${i.text || i.message || i.code}`).join('\n');
                const ok = await Modal.confirm({
                    title: 'Alertas pendientes',
                    message: `Este gasto todavía tiene alertas críticas:\n${list}\n\n¿Confirmar y marcar como revisado de todos modos?`,
                    confirmText: 'Guardar igual',
                    cancelText: 'Volver a revisar',
                    type: 'danger'
                });
                if (!ok) return;
            }
        }
        updated.reviewPending = false; // guardar el detalle = revisado/confirmado
        delete updated.localDraft;
        updated.updatedAt = Date.now();
        // Lo que está en espera solo vale para el gasto al que pertenece (nunca se le pone a otro la foto de uno).
        const stagedForOther = !!d._editPhotoFor && d._editPhotoFor !== updated.id;
        const pendingPhoto = stagedForOther ? null : d._editPhoto;
        const pendingCapture = stagedForOther ? null : d._editPhotoCapture;
        let receiptReadyForBackup = false;
        let photoSaveFailed = false;
        d._savingEdit = true;
        try {
            // Sustituir la copia local únicamente después de que el usuario guarde.
            if (pendingPhoto && pendingCapture && updated.type === 'gasto') {
                try {
                    await saveLocalReceiptCapture(updated.id, pendingCapture, {
                        periodId: updated.periodId,
                        projectId: updated.projectId,
                        queueStatus: 'confirmed', ownerUid: financialStamp().ownerUid || null,
                        ocrStatus: 'pending',
                        userConfirmedAt: Date.now()
                    });
                    updated.receiptStatus = 'local';
                    updated.receiptStorage = 'local-only';
                    updated.receiptKind = pendingCapture.receiptKind;
                    updated.receiptMimeType = pendingCapture.originalType;
                    updated.receiptPageCount = pendingCapture.pageCount;
                    updated.hasReceipt = true;
                    updated.updatedAt = Date.now();
                    // Los recuadros de la foto enderezada se escriben junto con ella, no antes (ni si la foto no se guardó).
                    if (d._editBoxes && !stagedForOther) applyStagedBoxes(updated, d._editBoxes);
                    receiptReadyForBackup = true;
                } catch (e) {
                    photoSaveFailed = true;
                    console.warn('⚠️ saveReceipt local (edit):', e);
                    Modal.alert({ title: 'Comprobante', message: 'El comprobante no se pudo guardar localmente. Conservamos la foto para que reintentes.' });
                }
            } else if (updated.receiptStatus) {
                try {
                    await indexedDBService.updateReceiptJob(updated.id, {
                        queueStatus: 'confirmed', ownerUid: financialStamp().ownerUid || null,
                        userConfirmedAt: Date.now()
                    });
                    receiptReadyForBackup = true;
                } catch (e) {
                    console.warn('confirm existing receipt after edit', e);
                }
            }
            if (photoSaveFailed) {
                d._editorUi = { ...editorUi(), draft: readEditorDraft(document) };
                window.render?.();
                return;
            }
            const idx = d.movements.findIndex(m => m.id === updated.id);
            if (idx >= 0) d.movements[idx] = updated;
            await persistReviewedMovement(d, updated, period, wasPending);
            d.editMov = null;
            d._editPhoto = null; d._editPhotoCapture = null; d._editBoxes = null; d._editPhotoFor = null;
            closeEditorState();
            persist();
            openNextMovementAfterSave(updated);
            window.render?.();
            if (receiptReadyForBackup) {
                uploadPendingReceipts().catch((error) => console.warn('receipt backup after edit', error));
            }
        } finally {
            d._savingEdit = false;
        }
    };

    window.pcDeleteMovement = async (movId) => {
        const d = pc();
        const mov = d.movements.find(m => m.id === movId);
        if (!mov) return;
        const period = d.periods.find(p => p.id === mov.periodId);
        if (period?.status === 'cerrada') {
            Modal.alert({ title: 'Periodo cerrado', message: 'No se pueden eliminar movimientos de un periodo cerrado.' });
            return;
        }
        const label = mov.type === 'gasto' ? (mov.paidTo || mov.description || 'gasto') : 'reposición';
        const localWarn = mov.receiptStatus === 'local'
            ? '\n\nAtención: la foto del comprobante aún NO se ha subido a la nube. Al borrar este registro perderás la única copia.'
            : '';
        const ok = await Modal.confirm({ title: '🗑️ Eliminar movimiento', message: `¿Eliminar "${label}" de ${rd(mov.amount)}?${localWarn}`, confirmText: 'Eliminar', cancelText: 'Cancelar', type: 'danger' });
        if (!ok) return;
        if (mov.receiptStatus) await discardMovementReceipt(movId);
        removeMovementDoc(movId, 'Movimiento eliminado');
        d.movements = d.movements.filter(m => m.id !== movId);
        await refreshReceiptQueueSummary();
        persist(); window.render?.();
        drainPendingReceiptDeletes();
    };

    window.pcClosePeriod = async () => {
        const d = pc();
        const period = currentPeriod();
        if (!period || period.status === 'cerrada') return;
        const periodMovs = movementsOfPeriod(d.movements, period.id);
        const r = resumenPeriodo(periodMovs);
        const pendingReview = periodMovs.filter(m => m.reviewPending).length;
        const missingReceipts = periodMovs.filter(m => isMissingReceipt(m)).length;
        const localUnsynced = periodMovs.filter(m => m.receiptStatus === 'local').length;
        if (pendingReview || missingReceipts || localUnsynced) {
            const notes = [];
            if (pendingReview) notes.push(`• ${pendingReview} por revisar`);
            if (missingReceipts) notes.push(`• ${missingReceipts} sin comprobante`);
            if (localUnsynced) notes.push(`• ${localUnsynced} foto(s) sin subir a la nube`);
            const ack = await Modal.confirm({
                title: 'Pendientes antes de cerrar',
                message: `Este periodo aún tiene:\n${notes.join('\n')}\n\nEl cierre es definitivo. ¿Continuar con el arqueo?`,
                confirmText: 'Continuar',
                cancelText: 'Volver',
                type: 'danger'
            });
            if (!ack) return;
        }
        const contadoStr = await Modal.prompt({ title: '🔒 Cerrar periodo — conciliación', message: html`Saldo calculado: <b>${rd(r.saldo)}</b>. Ingresa el efectivo realmente contado (RD$):`, inputType: 'text', defaultValue: String(Math.max(0, r.saldo)), confirmText: 'Cerrar periodo', cancelText: 'Cancelar' });
        if (contadoStr === null) return;
        const contado = parseMoneyInput(contadoStr, { allowZero: true });
        if (contado === null) {
            Modal.alert({ title: 'Efectivo inválido', message: 'Ingresa un monto contado válido mayor o igual a 0. El periodo no se cerró.' });
            return;
        }
        const diferencia = round2(contado - r.saldo);
        period.status = 'cerrada';
        period.saldoFinal = r.saldo;
        period.efectivoContado = contado;
        period.diferencia = diferencia;
        period.closingDate = today();
        period.updatedAt = Date.now();
        persist(); savePeriod(period, 'Periodo cerrado'); refreshLiveMovementScope(); window.render?.();
        const estado = diferencia === 0 ? 'Cuadra perfecto' : diferencia > 0 ? `Sobra ${rd(diferencia)}` : `Falta ${rd(-diferencia)}`;
        Modal.alert({ title: 'Periodo cerrado', message: html`Saldo calculado: ${rd(r.saldo)}<br>Efectivo contado: ${rd(contado)}<br><b>Diferencia: ${estado}</b>` });
    };
}
