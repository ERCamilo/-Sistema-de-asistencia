import { revisionesForceMatches, revisionesForceNote } from './RevisionesExcelImport.js';
import { resolveMiniPositionId } from './MiniPositionMatch.js';

const ALLOCATION_MODES = new Set(['all_normal', 'split_at_regular_limit']);
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
function normalizeName(value) {
    return String(value ?? '').trim().normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLocaleLowerCase('es')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .replace(/\s+/gu, ' ');
}
function normalizeNumber(value) {
    const raw = String(value ?? '').trim();
    if (!/^\d+$/u.test(raw)) return null;
    return raw.replace(/^0+(?=\d)/u, '');
}
export {
    normalizeName as normalizeMiniAttendanceName,
    normalizeNumber as normalizeMiniAttendanceNumber
};

export function isMiniAttendanceEmployeeEligible(employee) {
    return Boolean(employee) && employee.active !== false && employee.deletedAt == null;
}

function editDistance(left, right) {
    if (left === right) return 0;
    if (!left.length) return right.length;
    if (!right.length) return left.length;
    let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let leftIndex = 1; leftIndex <= left.length; leftIndex++) {
        const current = [leftIndex];
        for (let rightIndex = 1; rightIndex <= right.length; rightIndex++) {
            current[rightIndex] = Math.min(
                current[rightIndex - 1] + 1,
                previous[rightIndex] + 1,
                previous[rightIndex - 1] +
                    (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1)
            );
        }
        previous = current;
    }
    return previous[right.length];
}

function characterSimilarity(left, right) {
    if (!left || !right) return 0;
    return 1 - editDistance(left, right) / Math.max(left.length, right.length);
}

function nameSuggestionScore(sourceName, employeeName) {
    if (!sourceName || !employeeName) return 0;
    if (sourceName === employeeName) return 1;
    const sourceTokens = sourceName.split(' ');
    const employeeTokens = new Set(employeeName.split(' '));
    const sourceTokenCoverage =
        sourceTokens.filter(token => employeeTokens.has(token)).length / sourceTokens.length;
    return Math.max(
        characterSimilarity(sourceName, employeeName),
        sourceTokenCoverage === 1 ? 0.82 : sourceTokenCoverage * 0.75
    );
}

function isLikelyTypo(sourceName, employeeName) {
    if (!sourceName || !employeeName) return false;
    const sourceTokens = sourceName.split(' ');
    const employeeTokens = employeeName.split(' ');
    return sourceTokens.length === employeeTokens.length &&
        characterSimilarity(sourceName, employeeName) >= 0.88;
}

function bestNameSuggestions(name, employees) {
    if (!name) return [];
    return employees
        .map((employee, index) => ({
            employee,
            index,
            score: nameSuggestionScore(name, normalizeName(employee.name))
        }))
        .filter(candidate => candidate.score >= 0.72)
        .sort((left, right) => right.score - left.score || left.index - right.index)
        .slice(0, 3)
        .map(candidate => candidate.employee);
}

export function rankMiniAttendanceEmployeeSuggestions({
    rawNumber,
    rawName,
    employees = [],
    limit = 3
} = {}) {
    const sourceRawNumber = String(rawNumber ?? '').trim();
    const sourceNumber = normalizeNumber(rawNumber);
    const sourceName = normalizeName(rawName);
    const ranked = employees
        .filter(isMiniAttendanceEmployeeEligible)
        .map((employee, index) => {
            const employeeRawNumber = String(employee?.number ?? '').trim();
            const employeeNumber = normalizeNumber(employee?.number);
            const employeeName = normalizeName(employee?.name);
            const rawNumberExact = Boolean(sourceRawNumber) && sourceRawNumber === employeeRawNumber;
            const numericNumberMatch = Boolean(sourceNumber) && sourceNumber === employeeNumber;
            const nameScore = nameSuggestionScore(sourceName, employeeName);
            const nameExact = Boolean(sourceName) && sourceName === employeeName;

            let score = 0;
            if (rawNumberExact) score += 50;
            else if (numericNumberMatch) score += 35;
            if (nameExact) score += 45;
            else if (nameScore >= 0.88) score += 35;
            else if (nameScore >= 0.80) score += 28;
            else if (nameScore >= 0.72) score += 18;

            const reasons = [];
            if (rawNumberExact) reasons.push('Número exacto');
            else if (numericNumberMatch) reasons.push('Número equivalente');
            if (nameExact) reasons.push('Nombre exacto');
            else if (nameScore >= 0.88) reasons.push('Nombre muy parecido');
            else if (nameScore >= 0.72) reasons.push('Nombre parecido');
            else if (numericNumberMatch && sourceName && employeeName) reasons.push('Nombre diferente');

            return {
                employee,
                index,
                score,
                rawNumberExact,
                numericNumberMatch,
                nameScore,
                nameExact,
                reasons,
                confidence: score >= 80 ? 'high' : score >= 55 ? 'medium' : 'low'
            };
        })
        .filter(candidate =>
            candidate.numericNumberMatch || candidate.score >= 50 ||
            (candidate.nameScore >= 0.72 && candidate.score >= 18)
        )
        .sort((left, right) =>
            right.score - left.score ||
            right.nameScore - left.nameScore ||
            left.index - right.index
        )
        .slice(0, Math.max(1, Number(limit) || 3));

    return ranked;
}

function uniqueEmployees(...groups) {
    const seen = new Set();
    return groups.flat().filter(employee => {
        if (seen.has(employee.id)) return false;
        seen.add(employee.id);
        return true;
    });
}

function deepFreeze(value, seen = new WeakSet()) {
    if (value === null || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    Object.values(value).forEach(child => deepFreeze(child, seen));
    return Object.freeze(value);
}

function employeeCandidate(employee) {
    return {
        employeeId: employee.id,
        positionIds: Array.isArray(employee.positions) ? [...employee.positions] : []
    };
}

function matchesSourceIdentity(sourceRow, employee) {
    const sourceNumber = normalizeNumber(sourceRow.rawNumber);
    return sourceNumber !== null &&
        sourceNumber === normalizeNumber(employee.number) &&
        normalizeName(sourceRow.rawName) === normalizeName(employee.name);
}

function findUniqueInactiveMatch(sourceRow, employees, eligibleEmployees) {
    const hasEligibleIdentity = eligibleEmployees.some(employee =>
        matchesSourceIdentity(sourceRow, employee));
    if (hasEligibleIdentity) return null;
    const inactiveMatches = employees.filter(employee =>
        employee?.active === false && employee?.deletedAt == null &&
        matchesSourceIdentity(sourceRow, employee));
    return inactiveMatches.length === 1 ? inactiveMatches[0] : null;
}

function matchesOnlyInactiveEmployee(sourceRow, employees, eligibleEmployees) {
    return Boolean(findUniqueInactiveMatch(sourceRow, employees, eligibleEmployees));
}

function rememberedEmployee(sourceRow, employees, aliases, scope) {
    if (!scope || !Array.isArray(aliases) || aliases.length === 0) return null;
    const number = normalizeNumber(sourceRow.rawNumber);
    const name = normalizeName(sourceRow.rawName);
    const matches = aliases.filter(alias =>
        alias?.active === true &&
        alias.tombstonedAt == null &&
        alias.ownerUid === String(scope.ownerUid ?? '').trim() &&
        alias.siteId === String(scope.siteId ?? '').trim() &&
        alias.sourceId === String(scope.sourceId ?? '').trim() &&
        alias.sourceNumberNormalized === number &&
        alias.sourceNameNormalized === name
    );
    if (matches.length !== 1) return null;
    const alias = matches[0];
    const employee = employees.find(item => item.id === alias.targetEmployeeId);
    if (!isMiniAttendanceEmployeeEligible(employee)) return null;
    return { alias, employee };
}

function matchEmployee(sourceRow, employees, aliases, aliasScope) {
    const remembered = rememberedEmployee(sourceRow, employees, aliases, aliasScope);
    if (remembered) {
        const candidate = employeeCandidate(remembered.employee);
        return {
            status: 'remembered_match',
            employeeId: remembered.employee.id,
            candidateIds: [remembered.employee.id],
            candidatePositions: [candidate],
            positionIds: candidate.positionIds,
            requiresConfirmation: false,
            rememberedAliasId: remembered.alias.aliasId
        };
    }
    const number = normalizeNumber(sourceRow.rawNumber);
    const name = normalizeName(sourceRow.rawName);
    const byNumber = number
        ? employees.filter(employee => normalizeNumber(employee.number) === number)
        : [];
    const exactNames = candidates =>
        candidates.filter(employee => normalizeName(employee.name) === name);
    const byName = exactNames(employees);
    const globalNameSuggestions = bestNameSuggestions(name, employees);
    let status;
    let candidates;
    let selected = null;
    let requiresConfirmation = false;

    if (byNumber.length === 1) {
        const numberCandidate = byNumber[0];
        const normalizedCandidateName = normalizeName(numberCandidate.name);
        candidates = uniqueEmployees(byNumber, globalNameSuggestions);
        if (normalizedCandidateName === name) {
            status = 'number_match';
            selected = numberCandidate;
        } else if (byName.length === 1) {
            status = 'name_suggestion';
            candidates = uniqueEmployees(byNumber, byName, globalNameSuggestions);
            selected = byName[0];
            requiresConfirmation = true;
        } else if (isLikelyTypo(name, normalizedCandidateName)) {
            status = 'name_suggestion';
            selected = numberCandidate;
            requiresConfirmation = true;
        } else {
            status = 'ambiguous';
        }
    } else if (byNumber.length > 1) {
        const disambiguated = exactNames(byNumber);
        candidates = disambiguated.length === 1
            ? disambiguated
            : uniqueEmployees(byNumber, globalNameSuggestions);
        status = disambiguated.length === 1 ? 'number_name_match' : 'ambiguous';
        selected = disambiguated.length === 1 ? disambiguated[0] : null;
    } else {
        candidates = byName.length ? byName : globalNameSuggestions;
        if (byName.length === 1) {
            status = 'name_suggestion';
            selected = byName[0];
            requiresConfirmation = true;
        } else {
            status = byName.length > 1 ? 'ambiguous' : 'unmatched';
        }
    }

    return {
        status,
        employeeId: selected?.id ?? null,
        candidateIds: candidates.map(employee => employee.id),
        candidatePositions: candidates.map(employeeCandidate),
        positionIds: selected ? employeeCandidate(selected).positionIds : [],
        requiresConfirmation
    };
}

function allocate(totalHours, mode, regularLimit) {
    if (!Number.isFinite(totalHours)) return { normalHours: 0, overtimeHours: 0 };
    if (mode === 'all_normal') return { normalHours: totalHours, overtimeHours: 0 };
    return {
        normalHours: Math.min(totalHours, regularLimit),
        overtimeHours: Math.max(0, totalHours - regularLimit)
    };
}

function classifyDuplicates(rows) {
    const groups = new Map();
    rows.forEach((row, index) => {
        const number = normalizeNumber(row.sourceRow.rawNumber);
        if (!number) return;
        const indexes = groups.get(number) || [];
        indexes.push(index);
        groups.set(number, indexes);
    });

    const statuses = Array(rows.length).fill(null);
    for (const indexes of groups.values()) {
        if (indexes.length < 2) continue;
        const names = new Set(indexes.map(index => normalizeName(rows[index].sourceRow.rawName)));
        const hours = new Set(indexes.map(index => rows[index].sourceRow.totalHours));
        const status = names.size === 1 && hours.size === 1
            ? 'probable_duplicate'
            : 'conflicting_duplicate';
        indexes.forEach(index => { statuses[index] = status; });
    }
    return statuses;
}

function rowBlockers(row) {
    if (row.excluded === true) return [];
    const blockers = [];
    if (row.sourceRow.errors.length) blockers.push('source_hours_invalid');
    if (row.inactiveIdentity && !row.reviewed && !row.match?.employeeId) {
        blockers.push('inactive_employee');
    }
    if (row.match.status === 'ambiguous') blockers.push('employee_ambiguous');
    if (row.match.status === 'unmatched' && !row.inactiveIdentity) blockers.push('employee_unmatched');
    if (row.match.requiresConfirmation) blockers.push('employee_confirmation_required');
    const conflictingDuplicateResolved = row.duplicateStatus === 'conflicting_duplicate' &&
        row.reviewed === true &&
        row.approved === true &&
        row.match.status === 'confirmed' &&
        Boolean(row.match.employeeId);
    if (row.duplicateStatus === 'conflicting_duplicate' && !conflictingDuplicateResolved) {
        blockers.push('conflicting_duplicate');
    }
    const { normalHours, overtimeHours } = row.allocation;
    if (![normalHours, overtimeHours].every(Number.isFinite) ||
        normalHours < 0 || overtimeHours < 0 || normalHours + overtimeHours > 24) {
        blockers.push('hours_invalid');
    }
    return blockers;
}

function inspectDate(parsed, isoDate, confirmed) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(isoDate || '');
    if (!match) return { confirmedDate: null, dateBlockers: ['invalid_iso_date'] };
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const valid = date.getUTCFullYear() === year &&
        date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
    if (!valid) return { confirmedDate: null, dateBlockers: ['invalid_iso_date'] };

    const hint = parsed.header.dateHint;
    const mismatch = hint && (
        hint.day !== day || hint.month !== month ||
        (hint.year !== null && hint.year !== year) ||
        normalizeName(hint.weekday) !== WEEKDAYS[date.getUTCDay()]
    );
    if (mismatch) return { confirmedDate: null, dateBlockers: ['date_hint_mismatch'] };
    return confirmed
        ? { confirmedDate: isoDate, dateBlockers: [] }
        : { confirmedDate: null, dateBlockers: ['date_confirmation_required'] };
}

export function suggestMiniAttendanceDate(parsed, referenceIsoDate) {
    const hint = parsed?.header?.dateHint;
    const referenceMatch = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(referenceIsoDate || '');
    if (!hint || !referenceMatch) return referenceIsoDate || null;
    const referenceYear = Number(referenceMatch[1]);
    const years = Number.isInteger(hint.year)
        ? [hint.year]
        : [referenceYear - 1, referenceYear, referenceYear + 1];
    const candidates = years.map(year => {
        const date = new Date(Date.UTC(year, hint.month - 1, hint.day));
        const valid = date.getUTCFullYear() === year &&
            date.getUTCMonth() + 1 === hint.month &&
            date.getUTCDate() === hint.day;
        if (!valid) return null;
        return {
            date,
            isoDate: `${year}-${String(hint.month).padStart(2, '0')}-` +
                String(hint.day).padStart(2, '0'),
            weekdayMatches: normalizeName(hint.weekday) === WEEKDAYS[date.getUTCDay()]
        };
    }).filter(Boolean);
    const weekdayCandidates = candidates.filter(candidate => candidate.weekdayMatches);
    const eligible = weekdayCandidates.length ? weekdayCandidates : candidates;
    const referenceTime = Date.UTC(
        referenceYear,
        Number(referenceMatch[2]) - 1,
        Number(referenceMatch[3])
    );
    eligible.sort((left, right) =>
        Math.abs(left.date.getTime() - referenceTime) -
        Math.abs(right.date.getTime() - referenceTime)
    );
    return eligible[0]?.isoDate || referenceIsoDate || null;
}

function finalize(draft) {
    const rows = draft.rows.map(row => ({ ...row, blockers: rowBlockers(row) }));
    const sourceBlockers = draft.parsed.unparsedFragments.length ? ['unparsed_source'] : [];
    return deepFreeze({
        ...draft,
        rows,
        sourceBlockers,
        hasBlockingIssues: draft.dateBlockers.length > 0 ||
            sourceBlockers.length > 0 || rows.some(row => row.blockers.length > 0)
    });
}

export function createMiniAttendanceDraft({
    parsed,
    employees = [],
    aliases = [],
    aliasScope = null,
    proposedDate = null,
    regularLimit = 8
}) {
    const allocationMode = 'all_normal';
    const eligibleEmployees = employees.filter(isMiniAttendanceEmployeeEligible);
    const rows = parsed.rows.map(sourceRow => {
        const inactiveMatch = findUniqueInactiveMatch(
            sourceRow,
            employees,
            eligibleEmployees
        );
        const inactiveIdentity = Boolean(inactiveMatch);
        return {
            sourceRow,
            match: matchEmployee(sourceRow, eligibleEmployees, aliases, aliasScope),
            allocation: allocate(sourceRow.totalHours, allocationMode, regularLimit),
            duplicateStatus: null,
            inactiveIdentity,
            inactiveEmployee: inactiveMatch ? employeeCandidate(inactiveMatch) : null,
            inactiveEmployeeId: inactiveMatch?.id ?? null,
            excluded: false,
            exclusionReason: null,
            reviewed: false,
            approved: false
        };
    });
    const duplicateStatuses = classifyDuplicates(rows);
    const dated = inspectDate(parsed, proposedDate, false);
    return finalize({
        revision: 1,
        parsed,
        proposedDate,
        ...dated,
        regularLimit,
        allocationMode,
        employeeOptions: eligibleEmployees.map(employeeCandidate),
        rows: rows.map((row, index) => ({ ...row, duplicateStatus: duplicateStatuses[index] }))
    });
}

/**
 * Convierte un día ya consolidado entre Minis («Conectados») en el mismo
 * borrador que produce el texto pegado, para que ambos caminos compartan la
 * conciliación con SA (automáticas → pendientes → resumen → aplicar).
 *
 * - Cada fila llega vinculada al empleado elegido en la consolidación
 *   (`remembered_match`): no se vuelve a preguntar la identidad.
 * - Las horas normales y extra se conservan tal como las mandó Mini.
 * - `sources` guarda qué Mini aportó el dato (queda en miniImportAudit).
 * - 0 h («sin asistencia» o pausado) solo entra si SA tiene asistencia ese
 *   día: sin registro previo no cambia nada, igual que una persona que no
 *   aparece en el texto pegado.
 */
export function createMiniAttendanceDraftFromConsolidatedDay({
    date,
    items = [],
    employees = [],
    attendance = {},
    regularLimit = 8,
    preserveHourSplit = false,
    sumRevisionesOvertime = false
}) {
    const eligibleEmployees = employees.filter(isMiniAttendanceEmployeeEligible);
    const byId = new Map(employees.map(employee => [employee.id, employee]));
    const dayItems = items.filter(item =>
        item && item.workDate === date && !item.excluded && item.saEmployeeId
    );
    const rows = [];
    for (const item of dayItems) {
        // Vinculado a un empleado que ya no está en SA: entra sin vincular para
        // elegirlo en la revisión, nunca se descarta en silencio.
        const employee = byId.get(item.saEmployeeId) || null;
        const normalHours = Number(item.normalHours) || 0;
        const overtimeHours = Number(item.overtimeHours) || 0;
        const totalHours = normalHours + overtimeHours;
        const existing = employee ? attendance[`${employee.id}-${date}`] : null;
        const existingHours = existing && existing.deletedAt == null
            ? getMiniAttendanceExistingHours(existingProjection(existing)).totalHours
            : 0;
        // Mini manda 0 y SA no tiene horas ese día (sin registro o con 0): no
        // hay nada que cambiar ni que revisar.
        // Excel must also retain an unmatched zero so an explicit identity
        // association can reveal an existing attendance on the destination.
        if (totalHours === 0 && existingHours === 0 && (!preserveHourSplit || employee)) continue;
        const eligible = Boolean(employee) && isMiniAttendanceEmployeeEligible(employee);
        const candidate = employee ? employeeCandidate(employee) : null;
        const sourceRow = {
            rawNumber: String(item.displayNumber || employee?.number || ''),
            rawName: String(item.displayName || employee?.name || ''),
            rawHours: item.sourceBlank ? '' : String(totalHours),
            ...(item.sourceBlank ? {sourceBlank:true, sourceEmployeeId:item.sourceEmployeeId || item.saEmployeeId} : {}),
            totalHours,
            sourceSpan: null,
            rawFragment: '',
            errors: [],
            ...(sumRevisionesOvertime ? { reportedHours: { normalHours, overtimeHours, totalHours } } : {}),
            ...(item.positionName ? { rawPosition: item.positionName } : {}),
            ...(item.saPositionId ? { saPositionId: item.saPositionId } : {})
        };
        rows.push({
            sourceRow,
            match: eligible ? {
                status: 'remembered_match',
                employeeId: employee.id,
                candidateIds: [employee.id],
                candidatePositions: [candidate],
                positionIds: candidate.positionIds,
                requiresConfirmation: false
            } : {
                status: 'unmatched',
                employeeId: null,
                candidateIds: [],
                candidatePositions: [],
                positionIds: [],
                requiresConfirmation: false
            },
            allocation: sumRevisionesOvertime
                ? { normalHours: Math.round(totalHours * 100) / 100, overtimeHours: 0 }
                : { normalHours, overtimeHours },
            duplicateStatus: null,
            inactiveIdentity: Boolean(employee) && !eligible,
            inactiveEmployee: employee && !eligible ? candidate : null,
            inactiveEmployeeId: employee && !eligible ? employee.id : null,
            excluded: false,
            exclusionReason: null,
            reviewed: false,
            approved: false,
            sources: Array.isArray(item.sources) ? cloneValue(item.sources) : [],
            consolidatedItemId: item.id || null
        });
    }
    const parsed = {
        source: '',
        header: { dateHint: null, updateTimeHint: null },
        rows: rows.map(row => row.sourceRow),
        unparsedFragments: [],
        unparsedText: '',
        hasBlockingIssues: false
    };
    return finalize({
        revision: 1,
        origin: 'connected',
        preserveHourSplit,
        sumRevisionesOvertime,
        parsed,
        proposedDate: date,
        ...inspectDate(parsed, date, true),
        regularLimit,
        allocationMode: 'all_normal',
        employeeOptions: eligibleEmployees.map(employeeCandidate),
        rows
    });
}

export function reactivateMiniAttendanceDraftEmployee(draft, employee) {
    if (!employee || !employee.id) throw new TypeError('Invalid employee for draft reactivation');
    const candidate = employeeCandidate(employee);
    const existingIndex = draft.employeeOptions.findIndex(item => item.employeeId === employee.id);
    const employeeOptions = existingIndex >= 0
        ? draft.employeeOptions.map((item, index) => index === existingIndex ? candidate : item)
        : [...draft.employeeOptions, candidate];

    const rows = draft.rows.map(row => {
        if (row.inactiveIdentity && row.inactiveEmployeeId === employee.id) {
            return {
                ...row,
                inactiveIdentity: false,
                inactiveEmployee: null,
                inactiveEmployeeId: null,
                match: {
                    ...row.match,
                    status: 'confirmed',
                    employeeId: employee.id,
                    positionIds: candidate.positionIds,
                    requiresConfirmation: false,
                    candidateIds: [employee.id],
                    candidatePositions: [{ employeeId: employee.id, positionIds: candidate.positionIds }]
                },
                reviewed: true,
                approved: true
            };
        }
        return row;
    });

    return finalize({
        ...draft,
        revision: draft.revision + 1,
        employeeOptions,
        rows
    });
}

export function confirmMiniAttendanceDraftDate(draft, isoDate) {
    return finalize({
        ...draft,
        revision: draft.revision + 1,
        proposedDate: isoDate,
        ...inspectDate(draft.parsed, isoDate, true)
    });
}

export function setMiniAttendanceAllocationMode(draft, mode) {
    if (!ALLOCATION_MODES.has(mode)) throw new RangeError(`Unknown allocation mode: ${mode}`);
    if (mode === draft.allocationMode) return draft;
    return finalize({
        ...draft,
        revision: draft.revision + 1,
        allocationMode: mode,
        rows: draft.rows.map(row => ({
            ...row,
            allocation: allocate(row.sourceRow.totalHours, mode, draft.regularLimit),
            reviewed: false,
            approved: false
        }))
    });
}

export function editMiniAttendanceDraftRow(draft, rowIndex, allocation) {
    if (!draft.rows[rowIndex]) throw new RangeError(`Unknown draft row: ${rowIndex}`);
    return finalize({
        ...draft,
        revision: draft.revision + 1,
        rows: draft.rows.map((row, index) => index === rowIndex
            ? { ...row, allocation: { ...allocation }, reviewed: false, approved: false }
            : row)
    });
}

export function reviewMiniAttendanceDraftRow(draft, rowIndex, review = {}) {
    const current = draft.rows[rowIndex];
    if (!current) throw new RangeError(`Unknown draft row: ${rowIndex}`);
    let match = current.match;
    if (review.employeeId) {
        const candidate = draft.employeeOptions.find(item => item.employeeId === review.employeeId);
        if (!candidate) throw new RangeError(`Employee is not in the draft roster: ${review.employeeId}`);
        match = {
            ...match,
            status: 'confirmed',
            employeeId: review.employeeId,
            positionIds: candidate.positionIds,
            requiresConfirmation: false
        };
    }
    return finalize({
        ...draft,
        revision: draft.revision + 1,
        rows: draft.rows.map((row, index) => index === rowIndex
            ? {
                ...row,
                match,
                excluded: false,
                reviewed: true,
                approved: review.approved === true
            }
            : row)
    });
}

export function excludeMiniAttendanceDraftRow(draft, rowIndex) {
    const current = draft.rows[rowIndex];
    if (!current) throw new RangeError(`Unknown draft row: ${rowIndex}`);
    return finalize({
        ...draft,
        revision: draft.revision + 1,
        rows: draft.rows.map((row, index) => index === rowIndex
            ? { ...row, excluded: true, reviewed: true, approved: false }
            : row)
    });
}

function cloneValue(value) {
    if (Array.isArray(value)) return value.map(cloneValue);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, cloneValue(child)]));
    }
    return value;
}

export function existingProjection(record) {
    if (!record) return null;
    const snapshot = cloneValue(record);
    const breakdown = Array.isArray(snapshot.positionHours) && snapshot.positionHours.length
        ? cloneValue(snapshot.positionHours)
        : snapshot.selectedPosition ? [{
            positionId: snapshot.selectedPosition,
            hours: snapshot.hoursWorked || 0,
            overtimeHours: snapshot.overtimeHours || 0
        }] : [];
    return { record: snapshot, breakdown };
}

function clonePositionAllocations(allocations) {
    if (!Array.isArray(allocations)) return [];
    return allocations.map(allocation => ({
        positionId: allocation?.positionId ?? null,
        normalHours: Number(allocation?.normalHours),
        overtimeHours: Number(allocation?.overtimeHours)
    }));
}

function summarizePositionAllocations(allocations) {
    return allocations.reduce((summary, allocation) => ({
        normalHours: summary.normalHours + allocation.normalHours,
        overtimeHours: summary.overtimeHours + allocation.overtimeHours,
        totalHours: summary.totalHours + allocation.normalHours + allocation.overtimeHours
    }), { normalHours: 0, overtimeHours: 0, totalHours: 0 });
}

function positionAllocationBlockers(row) {
    const importedTotal = Number(row?.imported?.normalHours || 0) + Number(row?.imported?.overtimeHours || 0);
    // 0h means "sin asistencia": there are no hours to assign to a position.
    if (importedTotal === 0 && !row.decision.manualBase) return [];
    const allocations = row.positionAllocations;
    if (!allocations.length) return ['target_position_required'];

    const blockers = [];
    const positionIds = allocations.map(allocation => allocation.positionId);
    if (new Set(positionIds).size !== positionIds.length) {
        blockers.push('position_allocation_duplicate');
    }
    if (allocations.some(allocation =>
        typeof allocation.positionId !== 'string' ||
        (!row.employeePositionIds.includes(allocation.positionId) &&
            !(row.autoNormalizedEqualTotal && row.existing?.breakdown.some(part => part.positionId === allocation.positionId))))) {
        blockers.push('target_position_invalid');
    }
    if (allocations.some(allocation =>
        !Number.isFinite(allocation.normalHours) ||
        !Number.isFinite(allocation.overtimeHours) ||
        allocation.normalHours < 0 ||
        allocation.overtimeHours < 0)) {
        blockers.push('position_allocation_invalid');
    } else {
        const { totalHours } = summarizePositionAllocations(allocations);
        if (totalHours <= 0) blockers.push('position_allocation_required');
        if (totalHours > 24) blockers.push('position_allocation_exceeds_day');
    }
    return blockers;
}

function conflictBlockers(row) {
    if (row.draftBlockers.includes('inactive_employee')) {
        return ['inactive_employee', ...row.draftBlockers.filter(blocker => blocker !== 'inactive_employee')];
    }
    const blockers = row.decision.action === 'keep_existing'
        ? row.draftBlockers.filter(blocker => blocker !== 'conflicting_duplicate')
        : [...row.draftBlockers];
    if ((row.existing || row.forcedWorksite) && !row.decision.acknowledged) blockers.push('decision_unacknowledged');
    if (row.decision.action === 'use_imported') {
        if (!row.allReviewed) blockers.push('row_review_required');
        if (!row.allApproved) blockers.push('row_not_approved');
        blockers.push(...positionAllocationBlockers(row));
        if (row.existing?.breakdown.length > 1 && !row.decision.collapseAcknowledged) {
            blockers.push('collapse_acknowledgement_required');
        }
    }
    return [...new Set(blockers)];
}

function finalizeConflictPlan(plan) {
    const rows = plan.rows.map(row => ({ ...row, blockers: conflictBlockers(row) }));
    return deepFreeze({
        ...plan,
        rows,
        hasBlockingIssues: plan.globalBlockers.length > 0 ||
            rows.some(row => row.blockers.length > 0)
    });
}

function groupDraftRows(draft) {
    const groups = new Map();
    draft.rows.forEach((row, sourceIndex) => {
        if (row.excluded === true) return;
        const key = row.match.employeeId ||
            (row.inactiveIdentity ? `inactive:${row.inactiveEmployeeId || sourceIndex}` : `unresolved:${sourceIndex}`);
        const group = groups.get(key) || [];
        group.push({ row, sourceIndex });
        groups.set(key, group);
    });
    return [...groups.values()];
}

export function createMiniAttendanceConflictPlan(draft, attendance = {}, { positions = [], canKeepIdenticalRevisiones = null, normalizeEqualRevisiones = false, revisionesForceApprovals = null, revisionesScope = null } = {}) {
    const rows = groupDraftRows(draft).map(group => {
        const representative = group[0].row;
        const employeeId = representative.match.employeeId || representative.inactiveEmployeeId || null;
        const employee = draft.employeeOptions.find(option => option.employeeId === employeeId) ||
            (representative.inactiveEmployee ? representative.inactiveEmployee : null);
        const key = employeeId && draft.confirmedDate
            ? `${employeeId}-${draft.confirmedDate}`
            : null;
        const candidate = key ? attendance[key] : null;
        // Excel joins attendance by employee/date, but the global map can hold a
        // record owned by another worksite. Never present it as the local SA
        // attendance; keep only a separately labelled collision for diagnosis.
        const foreignProjection = candidate && canKeepIdenticalRevisiones && !canKeepIdenticalRevisiones(candidate)
            ? existingProjection(candidate) : null;
        const proposedForce = revisionesForceApprovals?.get(key);
        const forcedWorksite = foreignProjection && group.length === 1 && proposedForce?.sourceIndex === group[0].sourceIndex &&
            revisionesForceMatches(proposedForce, candidate, revisionesScope, key) ? proposedForce : null;
        const foreignExisting = forcedWorksite ? null : foreignProjection;
        // A forced row must use a valid active-obra position, never inherit the foreign one.
        const existing = foreignProjection ? null : existingProjection(candidate);
        const positionIds = employee?.positionIds || [];
        const draftBlockers = group.flatMap(item => item.row.blockers);
        if (foreignExisting) draftBlockers.push('attendance_other_worksite');
        const allocations = new Set(group.map(item => JSON.stringify(item.row.allocation)));
        const explicitlyConsolidated = allocations.size === 1 && group.every(item =>
            item.row.reviewed === true &&
            item.row.approved === true &&
            item.row.match.status === 'confirmed'
        );
        if (!explicitlyConsolidated && group.length > 1 &&
            (!group.every(item => item.row.duplicateStatus === 'probable_duplicate') ||
                allocations.size > 1)) {
            draftBlockers.push('conflicting_duplicate');
        }
        const imported = { ...representative.allocation };
        // Revisiones does not report positions. A trusted employee match with the
        // same distribution is already up to date; preserve the entire SA record,
        // including historic positions that are no longer in the active catalog.
        const record = existing?.record;
        const sameHours = (normal, overtime) => Number.isFinite(normal) && Number.isFinite(overtime) &&
            Math.abs(normal - imported.normalHours) < 0.001 && Math.abs(overtime - imported.overtimeHours) < 0.001;
        const breakdown = existing?.breakdown ?? [];
        const keptIdentical = Boolean(canKeepIdenticalRevisiones && record && group.length === 1 &&
            draftBlockers.length === 0 && representative.match.status === 'remembered_match' &&
            record.present === true && record.deletedAt == null &&
            (!record.employeeId || record.employeeId === employeeId) &&
            (!record.date || record.date === draft.confirmedDate) &&
            sameHours(record.hoursWorked, record.overtimeHours ?? 0) &&
            (!breakdown.length || (breakdown.every(part => Number.isFinite(part.hours) && Number.isFinite(part.overtimeHours ?? 0)) &&
                sameHours(breakdown.reduce((sum, part) => sum + part.hours, 0),
                    breakdown.reduce((sum, part) => sum + (part.overtimeHours ?? 0), 0)))) &&
            canKeepIdenticalRevisiones(record));
        // The comparison card and payroll both treat the existing per-position
        // breakdown as authoritative whenever it is present. The cached record
        // totals can be stale after old edits/restores. Compare what SA actually
        // shows and pays, rather than requiring the cache to equal the detail.
        const validAmount = value => Number.isFinite(value) && value >= 0;
        const breakdownAmountsValid = breakdown.length > 0 && breakdown.every(part =>
            validAmount(part.hours) && validAmount(part.overtimeHours ?? 0));
        const effectiveNormal = breakdownAmountsValid ? breakdown.reduce((sum, part) => sum + part.hours, 0) : NaN;
        const effectiveExtra = breakdownAmountsValid ? breakdown.reduce((sum, part) => sum + (part.overtimeHours ?? 0), 0) : NaN;
        const equalDisplayedTotal = Number.isFinite(effectiveNormal + effectiveExtra) &&
            Math.abs(effectiveNormal + effectiveExtra - imported.normalHours - imported.overtimeHours) < 0.001;
        const matchingWorksite = record && canKeepIdenticalRevisiones?.(record);
        const matchingIdentity = record && (!record.employeeId || record.employeeId === employeeId) &&
            (!record.date || record.date === draft.confirmedDate);
        const trustedMatch = group.length === 1 && draftBlockers.length === 0 &&
            representative.match.status === 'remembered_match';
        // A historical position may no longer be assigned to the employee. It
        // can still be normalized in place if it remains in the scoped catalog.
        // Do not infer an unknown position or create/reassign an employee.
        const knownBreakdown = breakdownAmountsValid &&
            new Set(breakdown.map(part => part.positionId)).size === breakdown.length &&
            breakdown.every(part => typeof part.positionId === 'string' && part.positionId &&
                positions.some(position => position.id === part.positionId && !position.deletedAt));
        const wantsNormalization = normalizeEqualRevisiones && imported.normalHours + imported.overtimeHours > 0 && record && !keptIdentical &&
            !representative.reviewed && equalDisplayedTotal;
        const normalizationReviewReason = foreignExisting ? 'La jornada pertenece a otra obra o no tiene una obra válida.'
            : !wantsNormalization ? null
            : !matchingWorksite ? 'La jornada pertenece a otra obra o no tiene una obra válida.'
            : !matchingIdentity || !trustedMatch ? 'La identidad o la fecha de la jornada necesita revisión.'
            : record.present !== true || record.deletedAt != null ? 'La jornada está ausente o eliminada.'
            : !knownBreakdown ? 'Hay un cargo histórico desconocido, duplicado o una distribución de horas inválida.'
            : null;
        const autoNormalizedEqualTotal = Boolean(wantsNormalization && !normalizationReviewReason);
        // When the user just chose a different destination identity, preselect
        // the configured equal-total split but keep the identity confirmation
        // pending. Never silently approve a newly associated employee.
        const suggestedEqualTotal = Boolean(normalizeEqualRevisiones && record && equalDisplayedTotal &&
            !keptIdentical && representative.match.status === 'confirmed' && !representative.approved &&
            group.length === 1 && draftBlockers.length === 0 && matchingWorksite && matchingIdentity &&
            record.present === true && record.deletedAt == null && knownBreakdown &&
            breakdown.every(part => positionIds.includes(part.positionId)));
        // Preserve the primary selected position when it is present in the
        // authoritative breakdown, but tolerate a missing/stale cache pointer.
        const orderedBreakdown = (autoNormalizedEqualTotal || suggestedEqualTotal)
            ? [...breakdown].sort((a, b) => Number(b.positionId === record.selectedPosition) - Number(a.positionId === record.selectedPosition))
            : breakdown;
        // Mini >= 2.15: day position from WhatsApp " _Position_" or P2P rows.
        const reportedPositionId = resolveMiniPositionId({
            positionIds,
            positions,
            id: representative.sourceRow?.saPositionId || null,
            name: representative.sourceRow?.rawPosition || null
        });
        const defaultPositionId = reportedPositionId || (positionIds.length === 1 ? positionIds[0] : null);
        // Maintain each historical cargo's own total. In split mode, keep its
        // existing split wherever possible and convert only the difference in
        // normal/extra hours required by the reviewed Excel, primary cargo first.
        let normalDelta = imported.normalHours - effectiveNormal;
        const positionAllocations = (autoNormalizedEqualTotal || suggestedEqualTotal) ? orderedBreakdown.map(part => {
            const normal = part.hours;
            const extra = part.overtimeHours ?? 0;
            if (imported.overtimeHours === 0) return { positionId:part.positionId, normalHours:normal + extra, overtimeHours:0 };
            const shift = normalDelta > 0 ? Math.min(normalDelta, extra) : Math.max(normalDelta, -normal);
            normalDelta -= shift;
            const clean = value => Math.abs(value) < 1e-9 ? 0 : Math.round(value * 1e9) / 1e9;
            return {positionId:part.positionId, normalHours:clean(normal + shift), overtimeHours:clean(extra - shift)};
        }) : defaultPositionId ? [{
            positionId: defaultPositionId,
            normalHours: imported.normalHours,
            overtimeHours: imported.overtimeHours
        }] : [];
        return {
            key,
            employeeId,
            inactiveEmployee: representative.inactiveEmployee || null,
            inactiveIdentity: representative.inactiveIdentity || false,
            sourceIndexes: group.map(item => item.sourceIndex),
            sourceRows: group.map(item => item.row.sourceRow),
            draftBlockers: [...new Set(draftBlockers)],
            allReviewed: autoNormalizedEqualTotal || group.every(item => item.row.reviewed),
            allApproved: autoNormalizedEqualTotal || group.every(item => item.row.approved),
            imported,
            existing,
            ...(foreignExisting ? { foreignExisting } : {}),
            ...(forcedWorksite ? { forcedWorksite: cloneValue(forcedWorksite), forcedPrevious: foreignProjection } : {}),
            ...(keptIdentical ? { keptIdentical } : {}),
            ...(autoNormalizedEqualTotal ? { autoNormalizedEqualTotal, normalizationMode: draft.sumRevisionesOvertime ? 'combined' : 'split' } : {}),
            ...(normalizationReviewReason ? { normalizationReviewReason } : {}),
            decision: autoNormalizedEqualTotal
                ? { action: 'use_imported', acknowledged: true, collapseAcknowledged: true }
                : suggestedEqualTotal ? { action: 'use_imported', acknowledged: false }
                : existing ? { action: 'keep_existing', acknowledged: keptIdentical }
                    : { action: 'use_imported', acknowledged: !forcedWorksite },
            targetPositionId: positionAllocations[0]?.positionId ?? defaultPositionId,
            employeePositionIds: positionIds,
            positionAllocations,
            sources: representative.sources || group.flatMap(item => item.row.sources || [])
        };
    });
    return finalizeConflictPlan({
        revision: 1,
        draftRevision: draft.revision,
        date: draft.confirmedDate,
        globalBlockers: [...draft.dateBlockers, ...draft.sourceBlockers],
        rows
    });
}

export function reviewMiniAttendanceConflict(plan, rowIndex, review) {
    const current = plan.rows[rowIndex];
    if (!current) throw new RangeError(`Unknown conflict row: ${rowIndex}`);
    if (!['keep_existing', 'use_imported'].includes(review.action)) {
        throw new RangeError(`Unknown conflict action: ${review.action}`);
    }
    const decision = {
        action: review.action,
        acknowledged: review.acknowledged === true,
        ...(review.action === 'use_imported'
            ? { collapseAcknowledged: review.collapseAcknowledged === true,
                ...(['keep_existing', 'use_imported'].includes(review.manualBase) ? { manualBase: review.manualBase } : {}) }
            : {})
    };
    let positionAllocations = current.positionAllocations;
    if (Object.hasOwn(review, 'positionAllocations')) {
        positionAllocations = clonePositionAllocations(review.positionAllocations);
    } else if (review.targetPositionId) {
        positionAllocations = [{
            positionId: review.targetPositionId,
            normalHours: current.imported.normalHours,
            overtimeHours: current.imported.overtimeHours
        }];
    }
    const targetPositionId = positionAllocations[0]?.positionId ?? null;
    return finalizeConflictPlan({
        ...plan,
        revision: plan.revision + 1,
        rows: plan.rows.map((row, index) => index === rowIndex ? {
            ...row,
            ...(row.autoNormalizedEqualTotal ? { autoNormalizedEqualTotal: false } : {}),
            targetPositionId,
            positionAllocations,
            decision
        } : row)
    });
}

function appliedPositionAllocations(row, mergeOvertimeIntoNormal) {
    const total = Number(row.imported?.normalHours || 0) + Number(row.imported?.overtimeHours || 0);
    if (total === 0 && !row.decision.manualBase) return [];
    const mergeExtras = mergeOvertimeIntoNormal && !row.decision.manualBase;
    return row.positionAllocations.map(allocation => ({
        ...allocation,
        normalHours: mergeExtras ? allocation.normalHours + allocation.overtimeHours : allocation.normalHours,
        overtimeHours: mergeExtras ? 0 : allocation.overtimeHours
    }));
}

// Existing daily allocation: use the authoritative position breakdown, as
// in the comparison and payroll, even if the cached totals are outdated.
export function getMiniAttendanceExistingHours(existing) {
    const breakdown = existing?.breakdown || [];
    const record = existing?.record || {};
    return summarizePositionAllocations(breakdown.length
        ? breakdown.map(part => ({normalHours:Number(part.hours)||0,overtimeHours:Number(part.overtimeHours)||0}))
        : [{normalHours:Number(record.hoursWorked)||0,overtimeHours:Number(record.overtimeHours)||0}]);
}

// Display exactly what will be kept or written, using the same distribution
// transformation as the write path. A manual split takes precedence over merge.
export function getMiniAttendanceDecisionHours(row, {mergeOvertimeIntoNormal = false} = {}) {
    if (row.decision.action !== 'keep_existing') {
        return summarizePositionAllocations(appliedPositionAllocations(row, mergeOvertimeIntoNormal));
    }
    return getMiniAttendanceExistingHours(row.existing);
}

function importedRecord(row, date, { mergeOvertimeIntoNormal = false, source = 'mini' } = {}) {
    const existing = row.existing?.record || {};
    const force = source === 'revisiones-excel' ? row.forcedWorksite : null;
    const previous = row.forcedPrevious?.record;
    if (row.forcedWorksite && !force) throw new Error('Excepción de obra fuera de Revisiones');
    const importedTotal = Number(row.imported?.normalHours || 0) + Number(row.imported?.overtimeHours || 0);
    const explicitZeroHours = importedTotal === 0 && !row.decision.manualBase;
    const original = row.sourceRows?.[0]?.reportedHours ?? { ...row.imported, totalHours: importedTotal };
    const appliedAllocations = appliedPositionAllocations(row, mergeOvertimeIntoNormal);
    const applied = summarizePositionAllocations(appliedAllocations);
    const positionHours = appliedAllocations.map(allocation => ({
        ...(row.autoNormalizedEqualTotal ? cloneValue(row.existing.breakdown.find(part => part.positionId === allocation.positionId) || {}) : {}),
        positionId: allocation.positionId,
        hours: allocation.normalHours,
        overtimeHours: allocation.overtimeHours
    }));
    return {
        notes: '',
        isHoliday: false,
        ...cloneValue(existing),
        ...(force ? {
            projectId: force.toProjectId,
            notes: [previous.notes, revisionesForceNote(force, previous)].filter(Boolean).join('\n'),
            noteUpdatedAt: Math.max(force.confirmedAt, Number.isFinite(previous.noteUpdatedAt) ? previous.noteUpdatedAt + 1 : 0),
            ...(previous.voiceNoteRequests ? { voiceNoteRequests: cloneValue(previous.voiceNoteRequests) } : {}),
            ...(previous.noteCard ? { noteCard: cloneValue(previous.noteCard) } : {})
        } : {}),
        employeeId: row.employeeId,
        date,
        present: !explicitZeroHours,
        deletedAt: null,
        hoursWorked: applied.normalHours,
        overtimeHours: applied.overtimeHours,
        selectedPosition: explicitZeroHours ? null : (positionHours[0]?.positionId ?? null),
        multiPosition: !explicitZeroHours && positionHours.length > 1,
        positionHours,
        miniImportAudit: {
            source,
            ...(row.sourceRows?.some(sourceRow => sourceRow.sourceBlank) ? {originalBlank:true} : {}),
            original: { ...original },
            applied,
            differenceHours: applied.totalHours - original.totalHours,
            ...(force ? { worksiteOverride: {
                fromProjectId: force.fromProjectId, toProjectId: force.toProjectId,
                actorUid: force.actorUid, confirmedAt: force.confirmedAt,
                previous: { projectId: previous.projectId ?? null, present: previous.present ?? null, isHoliday: previous.isHoliday ?? false,
                    deletedAt: previous.deletedAt ?? null, updatedAt: previous.updatedAt ?? null,
                    hoursWorked: previous.hoursWorked ?? null, overtimeHours: previous.overtimeHours ?? 0,
                    selectedPosition: previous.selectedPosition ?? null,
                    positionHours: cloneValue(previous.positionHours || []),
                    ...(previous.positionAssignments ? { positionAssignments: cloneValue(previous.positionAssignments) } : {}) }
            } } : existing.miniImportAudit?.worksiteOverride ? { worksiteOverride: cloneValue(existing.miniImportAudit.worksiteOverride) } : {}),
            ...(row.decision.manualBase ? {
                manualAdjustment: true,
                manualBase: row.decision.manualBase === 'keep_existing' ? 'sa' : source,
                ...(row.existing ? { previousSA: { normalHours: existing.hoursWorked ?? null, overtimeHours: existing.overtimeHours ?? 0 } } : {})
            } : {}),
            ...(row.autoNormalizedEqualTotal ? {
                normalization: row.normalizationMode === 'split' ? 'equal-total-to-split' : 'equal-total-to-normal',
                previousSA: { normalHours: existing.hoursWorked ?? null, overtimeHours: existing.overtimeHours ?? 0 },
                previousSAByPosition: {
                    normalHours: row.existing.breakdown.reduce((sum, part) => sum + part.hours, 0),
                    overtimeHours: row.existing.breakdown.reduce((sum, part) => sum + (part.overtimeHours ?? 0), 0)
                }
            } : {}),
            ...(Array.isArray(row.sources) && row.sources.length > 0 ? { sources: cloneValue(row.sources) } : {})
        }
    };
}

export function buildMiniAttendanceApplyPlan(plan, { expectedDraftRevision, mergeOvertimeIntoNormal = false, source = 'mini' } = {}) {
    if (expectedDraftRevision !== plan.draftRevision) throw new Error('Stale draft revision');
    if (plan.hasBlockingIssues) throw new Error('Conflict plan has unresolved blockers');
    const writes = [];
    const keptKeys = [];
    const writtenKeys = new Set();
    for (const row of plan.rows) {
        if (row.decision.action === 'keep_existing') {
            if (row.forcedWorksite) throw new Error('Una reasignación requiere aplicar las horas revisadas.');
            keptKeys.push(row.key);
            continue;
        }
        if (writtenKeys.has(row.key)) throw new Error(`Duplicate write key: ${row.key}`);
        writtenKeys.add(row.key);
        writes.push({ key: row.key, record: importedRecord(row, plan.date, { mergeOvertimeIntoNormal, source }),
            ...(row.forcedWorksite ? { revisionesForce: cloneValue(row.forcedWorksite) } : {}) });
    }
    return deepFreeze({
        draftRevision: plan.draftRevision,
        conflictRevision: plan.revision,
        date: plan.date,
        writes,
        keptKeys
    });
}
