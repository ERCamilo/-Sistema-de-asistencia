/**
 * Suite TDD para CloudReconcileModal y cierre de Slice 1D (#425).
 * Trazabilidad SDD: REQ-R1D-01 .. REQ-R1D-05.
 * @jest-environment jsdom
 */

import fs from 'fs';
import path from 'path';
import { jest } from '@jest/globals';
import { openCloudReconcileModal } from '../modules/ui/CloudReconcileModal.js';

const ROOT = path.resolve(__dirname, '../..');

function makeNotifySpy() {
    return {
        error: jest.fn(),
        info: jest.fn(),
        success: jest.fn()
    };
}

describe('Slice 1D — CloudReconcileModal y Limpieza de Código Muerto (REQ-R1D-01 .. REQ-R1D-05)', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        document.querySelectorAll('.modal-overlay').forEach((el) => el.remove());
        document.body.style.overflow = '';
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
        document.querySelectorAll('.modal-overlay').forEach((el) => el.remove());
        document.body.style.overflow = '';
    });

    test('REQ-R1D-01: rechaza sin sesión o con schemaVersion < 2 y aborta ante fallo/null de Firestore', async () => {
        const notify = makeNotifySpy();
        const unauth = await openCloudReconcileModal({
            employees: [],
            schemaVersion: 2,
            hasUser: false,
            notify
        });
        expect(unauth.status).toBe('error');
        expect(notify.error).toHaveBeenCalledWith(expect.stringContaining('sesión activa'));

        notify.error.mockClear();
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const thrown = await openCloudReconcileModal({
                employees: [],
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => { throw new Error('offline'); },
                notify
            });
            expect(thrown.status).toBe('error');

            const nullRead = await openCloudReconcileModal({
                employees: [],
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => null,
                notify
            });
            expect(nullRead.status).toBe('error');
            expect(notify.error).toHaveBeenCalledTimes(2);
        } finally {
            errSpy.mockRestore();
        }
    });

    test('REQ-R1D-01: con 0 huérfanos informa alineación; con huérfanos escapa XSS en Modal.confirm real y aborta en Cancel/Escape', async () => {
        const notify = makeNotifySpy();
        const aligned = await openCloudReconcileModal({
            employees: [{ id: 'emp-1', name: 'Ana' }],
            schemaVersion: 2,
            hasUser: true,
            loadCloudEmployees: async () => [{ id: 'emp-1', name: 'Ana' }],
            notify
        });
        expect(aligned.status).toBe('aligned');
        expect(notify.info).toHaveBeenCalled();

        // Modal.confirm real: escape XSS + tope de 6 elementos + botón Cancelar
        const snap = jest.fn();
        const reconcile = jest.fn();
        const orphans = Array.from({ length: 8 }, (_, idx) => ({
            id: `orph-${idx}<img src=x onerror=alert(1)>`,
            name: `Hostil ${idx}<svg onload=alert(1)>`
        }));

        const cancelFlow = openCloudReconcileModal({
            employees: [{ id: 'emp-1', name: 'Ana' }],
            schemaVersion: 2,
            hasUser: true,
            loadCloudEmployees: async () => [{ id: 'emp-1', name: 'Ana' }, ...orphans],
            createSnapshot: snap,
            reconcile,
            notify
        });
        await Promise.resolve();
        await Promise.resolve();

        const overlay = document.body.querySelector('.modal-overlay');
        expect(overlay).not.toBeNull();
        expect(overlay.querySelectorAll('img, svg[onload]').length).toBe(0);
        expect(overlay.querySelectorAll('.modal-body li')).toHaveLength(7); // 6 huérfanos + "… y 2 más"
        expect(overlay.textContent).toContain('… y 2 más');
        overlay.querySelector('[data-button-index="0"]').click();

        const cancelRes = await cancelFlow;
        expect(cancelRes.status).toBe('cancelled');
        expect(snap).not.toHaveBeenCalled();
        expect(reconcile).not.toHaveBeenCalled();
        document.querySelectorAll('.modal-overlay').forEach((el) => el.remove());

        // Cierre por Escape también aborta sin tocar snapshot ni Firestore
        const escFlow = openCloudReconcileModal({
            employees: [],
            schemaVersion: 2,
            hasUser: true,
            loadCloudEmployees: async () => [{ id: 'o1', name: 'X' }],
            createSnapshot: snap,
            reconcile,
            notify
        });
        await Promise.resolve();
        await Promise.resolve();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        const escRes = await escFlow;
        expect(escRes.status).toBe('cancelled');
        expect(snap).not.toHaveBeenCalled();
        expect(reconcile).not.toHaveBeenCalled();
    });

    test('REQ-R1D-01: aborta si falla el snapshot de seguridad y ejecuta reconciliación + errores parciales/totales al confirmar', async () => {
        const notify = makeNotifySpy();
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const reconcile = jest.fn(async () => ({ deleted: ['o1'], written: 2, errors: [] }));
        const render = jest.fn();

        try {
            const snapFail = await openCloudReconcileModal({
                employees: [{ id: 'e1' }],
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                confirm: async () => true,
                createSnapshot: async () => { throw new Error('disk full'); },
                reconcile,
                notify,
                render
            });
            expect(snapFail.status).toBe('snapshot-error');
            expect(reconcile).not.toHaveBeenCalled();

            const markUploaded = jest.fn();
            const employees = [{ id: 'e1' }, { id: 'e2' }];
            const ok = await openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                confirm: async () => true,
                createSnapshot: async () => 'snap-1',
                reconcile: async (emps, opts) => {
                    opts.onUploaded?.(emps);
                    return reconcile(emps, opts);
                },
                markUploaded,
                notify,
                render
            });
            expect(ok.status).toBe('completed');
            expect(reconcile).toHaveBeenLastCalledWith(employees, expect.objectContaining({
                allowedDeleteIds: ['o1'],
                abortOnDrift: true,
                verifyScope: expect.any(Function)
            }));
            expect(markUploaded).toHaveBeenCalledWith(employees);
            expect(notify.success).toHaveBeenCalledWith(expect.stringContaining('1 huérfanos borrados'));
            expect(render).toHaveBeenCalledTimes(1);

            const partial = await openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                confirm: async () => true,
                createSnapshot: async () => 'snap-1',
                reconcile: async () => ({ deleted: ['o1'], written: 1, errors: ['e2 failed'] }),
                notify,
                render
            });
            expect(partial.status).toBe('completed');
            expect(notify.error).toHaveBeenCalledWith(expect.stringContaining('1 errores'));

            const boom = await openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                confirm: async () => true,
                createSnapshot: async () => 'snap-1',
                reconcile: async () => { throw new Error('network lost'); },
                notify,
                render
            });
            expect(boom.status).toBe('reconcile-error');

            // W3 / R1D-01: respuesta truthy no-array retorna error sin TypeError; doble invocación retorna busy
            const nonArr = await openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => ({ unexpected: true }),
                notify
            });
            expect(nonArr.status).toBe('error');

            let releaseCloud;
            const slowCloud = new Promise((res) => { releaseCloud = res; });
            const p1 = openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: () => slowCloud,
                notify
            });
            const p2 = openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => [],
                notify
            });
            const r2 = await p2;
            expect(r2.status).toBe('busy');
            releaseCloud([]);
            const r1 = await p1;
            expect(r1.status).toBe('aligned');

            // P1: respaldo ausente (sin globalThis.createFirebaseSnapshot) o nulo aborta sin llamar reconcile
            const prevGlobalSnap = globalThis.createFirebaseSnapshot;
            const prevGlobalUser = globalThis.currentUser;
            globalThis.createFirebaseSnapshot = undefined;
            globalThis.currentUser = { uid: 'uid-1' };
            try {
                reconcile.mockClear();
                const noGlobalSnap = await openCloudReconcileModal({
                    employees,
                    schemaVersion: 2,
                    loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                    confirm: async () => true,
                    reconcile,
                    notify
                });
                expect(noGlobalSnap.status).toBe('snapshot-error');
                expect(reconcile).not.toHaveBeenCalled();
            } finally {
                globalThis.createFirebaseSnapshot = prevGlobalSnap;
                globalThis.currentUser = prevGlobalUser;
            }

            reconcile.mockClear();
            const nullSnap = await openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                confirm: async () => true,
                createSnapshot: async () => null,
                reconcile,
                notify
            });
            expect(nullSnap.status).toBe('snapshot-error');
            expect(reconcile).not.toHaveBeenCalled();

            // P1: cambio de cuenta o de obra/local durante confirmación aborta sin crear snapshot ni borrar
            let activeUid = 'uid-A';
            const snapSpy = jest.fn(async () => 'snap-1');
            reconcile.mockClear();
            const uidChanged = await openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                getUserUid: () => activeUid,
                loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                confirm: async () => { activeUid = 'uid-B'; return true; },
                createSnapshot: snapSpy,
                reconcile,
                notify
            });
            expect(uidChanged.status).toBe('aborted');
            expect(uidChanged.reason).toBe('scope-changed');
            expect(snapSpy).not.toHaveBeenCalled();
            expect(reconcile).not.toHaveBeenCalled();

            let activeProj = 'proj-1';
            let localEmps = [{ id: 'e1' }];
            reconcile.mockClear();
            const projChanged = await openCloudReconcileModal({
                getLocalEmployees: () => localEmps,
                getUserUid: () => 'uid-A',
                getProjectId: () => activeProj,
                schemaVersion: 2,
                loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                confirm: async () => true,
                createSnapshot: async () => { activeProj = 'proj-2'; return 'snap-1'; },
                reconcile,
                notify
            });
            expect(projChanged.status).toBe('aborted');
            expect(projChanged.reason).toBe('scope-changed');
            expect(reconcile).not.toHaveBeenCalled();

            const driftAborted = await openCloudReconcileModal({
                employees,
                schemaVersion: 2,
                hasUser: true,
                loadCloudEmployees: async () => [{ id: 'o1', name: 'Orphan' }],
                confirm: async () => true,
                createSnapshot: async () => 'snap-1',
                reconcile: async () => ({ aborted: true, reason: 'cloud-drift', deleted: [], written: 0, errors: [] }),
                notify
            });
            expect(driftAborted.status).toBe('aborted');
            expect(driftAborted.reason).toBe('cloud-drift');
        } finally {
            errSpy.mockRestore();
            warnSpy.mockRestore();
        }
    });

    test('REQ-R1D-01, REQ-R1D-02, REQ-R1D-03, REQ-R1D-04: archivos legacy retirados y sin referencias muertas en app.js/DuplicatesScreenBoot/sw.js', () => {
        const deletedFiles = [
            'js/modules/ui/MaintenanceUI.js',
            'js/modules/components/VirtualScroll.js',
            'js/modules/ui/VirtualScroll.js',
            'ExtractedDashboard.js'
        ];
        for (const rel of deletedFiles) {
            expect(fs.existsSync(path.join(ROOT, rel))).toBe(false);
        }

        const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
        expect(appJs).not.toMatch(/MaintenanceUI|_maintenanceUI|VirtualScroll/);
        expect(appJs.match(/window\.deletePosition\s*=\s*EmployeesUI\.deletePosition/g) || []).toHaveLength(1);

        const bootJs = fs.readFileSync(path.join(ROOT, 'js/modules/ui/DuplicatesScreenBoot.js'), 'utf8');
        expect(bootJs).toContain('CloudReconcileModal.js');
        expect(bootJs).not.toMatch(/MaintenanceUI/);

        const swJs = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
        expect(swJs).not.toMatch(/MaintenanceUI|VirtualScroll/);
    });
});
