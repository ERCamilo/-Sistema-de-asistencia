export class Attendance {
    constructor(data) {
        this.employeeId = data.employeeId;
        this.date = data.date;
        this.present = data.present !== undefined ? data.present : false;
        this.hoursWorked = data.hoursWorked || 0;
        this.overtimeHours = data.overtimeHours || 0;
        this.isHoliday = data.isHoliday || false;
        this.selectedPosition = data.selectedPosition || null;
        this.multiPosition = data.multiPosition || false;
        this.positionHours = data.positionHours || [];
        if (typeof data.positionReviewKey === 'string') this.positionReviewKey = data.positionReviewKey;
        if (data.positionAssignments) this.positionAssignments = data.positionAssignments;
        this.notes = data.notes || '';
        if (Number.isFinite(data.noteUpdatedAt)) this.noteUpdatedAt = data.noteUpdatedAt;
        if (data.noteCard) this.noteCard = data.noteCard;
        if (Array.isArray(data.voiceNoteRequests)) this.voiceNoteRequests = data.voiceNoteRequests;
        this.deviceId = data.deviceId || null;
        // Fase 1 (U1a): frescura por-registro. `updatedAt` sobrevive el
        // round-trip persistir→cargar (antes se descartaba acá y en toJSON),
        // así el merge entrante (U3) puede comparar por registro en vez del
        // spread ciego. Default 0 = legacy "más viejo posible": nunca inventa
        // una frescura que no tenemos. `deletedAt` es el tombstone (U2): un
        // borrado marcado viaja como dato y no se confunde con "nunca existió".
        this.updatedAt = data.updatedAt || 0;
        this.deletedAt = (data.deletedAt !== undefined) ? data.deletedAt : null;
        // F1.5 (ADR-008): proyecto propietario del registro dentro del documento
        // diario compartido. Igual que deletedAt en Employee: sólo se conserva
        // cuando la clave existe, para no alterar registros legacy en el
        // round-trip (ausencia ⇒ proyecto predeterminado, F0.4 §2).
        if (Object.prototype.hasOwnProperty.call(data, 'projectId')) {
            this.projectId = data.projectId ?? null;
        }
        // Auditoría de horas importadas desde Mini: se conserva tal cual para
        // que recargar y volver a guardar no borre su procedencia.
        if (data.miniImportAudit != null) {
            this.miniImportAudit = data.miniImportAudit;
        }
    }

    get key() {
        return `${this.employeeId}-${this.date}`;
    }

    get totalHours() {
        return this.hoursWorked + this.overtimeHours;
    }

    addPositionHours(positionId, hours, overtime = 0) {
        const existing = this.positionHours.find(ph => ph.positionId === positionId);
        if (existing) {
            existing.hours = hours;
            existing.overtimeHours = overtime;
        } else {
            this.positionHours.push({
                positionId,
                hours,
                overtimeHours: overtime
            });
        }
        this.recalculateTotals();
        return this;
    }

    recalculateTotals() {
        if (this.multiPosition && this.positionHours.length > 0) {
            this.hoursWorked = this.positionHours.reduce((sum, ph) => sum + ph.hours, 0);
            this.overtimeHours = this.positionHours.reduce((sum, ph) => sum + ph.overtimeHours, 0);
        }
        return this;
    }

    toJSON() {
        const json = {
            employeeId: this.employeeId,
            date: this.date,
            present: this.present,
            hoursWorked: this.hoursWorked,
            overtimeHours: this.overtimeHours,
            isHoliday: this.isHoliday,
            selectedPosition: this.selectedPosition,
            multiPosition: this.multiPosition,
            positionHours: this.positionHours,
            ...(this.positionReviewKey ? { positionReviewKey: this.positionReviewKey } : {}),
            ...(this.positionAssignments ? { positionAssignments: this.positionAssignments } : {}),
            notes: this.notes,
            ...(Number.isFinite(this.noteUpdatedAt) ? { noteUpdatedAt: this.noteUpdatedAt } : {}),
            ...(this.noteCard ? { noteCard: this.noteCard } : {}),
            ...(this.voiceNoteRequests ? { voiceNoteRequests: this.voiceNoteRequests } : {}),
            // Fase 1 (U1a): persistir/subir la frescura y el tombstone. El
            // null explícito de deletedAt importa — Firestore distingue
            // ausencia de null, y el merge por-registro chequea != null.
            updatedAt: this.updatedAt,
            deletedAt: this.deletedAt
        };
        if (Object.prototype.hasOwnProperty.call(this, 'projectId')) {
            json.projectId = this.projectId;
        }
        if (this.miniImportAudit != null) {
            json.miniImportAudit = this.miniImportAudit;
        }
        return json;
    }

    static fromJSON(json) {
        return new Attendance(json);
    }
}
