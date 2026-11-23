'use strict';

const { HttpError } = require('./errors');
const { UUID_PATTERN } = require('./validation');

const STATES = new Set(['rascunho', 'agendada', 'aberta', 'encerrada', 'cancelada']);

function invalid(message = 'Os dados da campanha são inválidos.') {
    throw new HttpError(400, 'INVALID_CAMPAIGN_INPUT', message);
}

function object(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) invalid();
    return body;
}

function uuid(value, label = 'identificador') {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) invalid(`${label} inválido.`);
    return value.toLowerCase();
}

function text(value, label, min, max, { optional = false } = {}) {
    if (optional && (value === undefined || value === null || value === '')) return null;
    if (typeof value !== 'string') invalid(`${label} inválido.`);
    const normalized = value.trim().replace(/\s+/g, ' ');
    if (normalized.length < min || normalized.length > max || /[\u0000-\u001f\u007f]/.test(normalized)) {
        invalid(`${label} inválido.`);
    }
    return normalized;
}

function validCivilDate(year, month, day) {
    if (month < 1 || month > 12 || day < 1) return false;
    return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function date(value, label) {
    const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match || !validCivilDate(Number(match[1]), Number(match[2]), Number(match[3]))) invalid(`${label} inválida.`);
    return value;
}

function instant(value, label, { optional = false } = {}) {
    if (optional && (value === undefined || value === null || value === '')) return null;
    const match = typeof value === 'string' && value.length <= 40
        && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
    if (!match || !validCivilDate(Number(match[1]), Number(match[2]), Number(match[3]))
        || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] || 0) > 59
        || (match[8] && (Number(match[8]) > 23 || Number(match[9]) > 59))
        || Number.isNaN(Date.parse(value))) invalid(`${label} inválido.`);
    return value;
}

function reason(value, { optional = true } = {}) {
    return text(value, 'Motivo', 8, 1000, { optional });
}

function validateEnrollment(body) {
    body = object(body);
    return { offerId: uuid(body.offerId, 'Oferta'), clientRequestId: uuid(body.clientRequestId, 'Requisição') };
}

function validateConfiguration(body) {
    body = object(body);
    const state = text(body.state, 'Estado', 5, 10);
    if (!STATES.has(state)) invalid('Estado inválido.');
    const opensAt = instant(body.opensAt, 'Abertura', { optional: true });
    const closesAt = instant(body.closesAt, 'Encerramento', { optional: true });
    if (['agendada', 'aberta'].includes(state) && (!opensAt || !closesAt || Date.parse(closesAt) <= Date.parse(opensAt))) {
        invalid('A janela da campanha é inválida.');
    }
    return { state, opensAt, closesAt, reason: reason(body.reason) };
}

function validateEligibility(body) {
    body = object(body);
    return { classId: uuid(body.classId, 'Turma'), reason: reason(body.reason) };
}

function validateOffer(body) {
    body = object(body);
    if (!Number.isSafeInteger(body.capacity) || body.capacity < 1 || body.capacity > 10000) invalid('Capacidade inválida.');
    return {
        stageId: uuid(body.stageId, 'Etapa'), professorId: uuid(body.professorId, 'Professor'),
        professorDisplayName: text(body.professorDisplayName, 'Nome do professor', 1, 200),
        capacity: body.capacity, interestArea: text(body.interestArea, 'Área de interesse', 1, 500, { optional: true }),
        reason: reason(body.reason),
    };
}

function validateCancellation(body) {
    body = object(body);
    return { enrollmentId: uuid(body.enrollmentId, 'Inscrição'), reason: reason(body.reason, { optional: false }) };
}

function validateReassignment(body) {
    body = object(body);
    return { enrollmentId: uuid(body.enrollmentId, 'Inscrição'), newOfferId: uuid(body.newOfferId, 'Nova oferta'), reason: reason(body.reason, { optional: false }) };
}

function validateReenrollment(body) {
    body = object(body);
    if (Object.keys(body).some(k => !['enrollmentId', 'mode', 'offerId', 'reason'].includes(k))) invalid();
    if (body.mode !== 'mesmo_projeto' && body.mode !== 'projeto_novo') invalid('Escolha se o aluno volta ao mesmo projeto ou começa um projeto novo.');
    const offerId = body.mode === 'projeto_novo' ? uuid(body.offerId, 'Oferta')
        : (body.offerId === undefined || body.offerId === null || body.offerId === '' ? null : uuid(body.offerId, 'Oferta'));
    return { enrollmentId: uuid(body.enrollmentId, 'Inscrição'), mode: body.mode, offerId, reason: reason(body.reason, { optional: false }) };
}

function validateCatalog(kind, body) {
    body = object(body);
    const codeName = () => ({ code: text(body.code, 'Código', 1, 50), name: text(body.name, 'Nome', 1, 200) });
    if (kind === 'cycles') {
        const values = { ...codeName(), startsOn: date(body.startsOn, 'Data inicial'), endsOn: date(body.endsOn, 'Data final') };
        if (values.endsOn < values.startsOn) invalid('O período do ciclo é inválido.');
        return values;
    }
    if (kind === 'units') return codeName();
    if (kind === 'stages') return { unitId: uuid(body.unitId, 'Unidade'), ...codeName() };
    if (kind === 'classes') return { cycleId: uuid(body.cycleId, 'Ciclo'), stageId: uuid(body.stageId, 'Etapa'), ...codeName() };
    if (kind === 'memberships') return { studentId: uuid(body.studentId, 'Aluno'), classId: uuid(body.classId, 'Turma'), startsAt: instant(body.startsAt, 'Início', { optional: true }) };
    if (kind === 'campaigns') return { cycleId: uuid(body.cycleId, 'Ciclo'), ...codeName() };
    invalid('Ação de catálogo inválida.');
}

function exactKeys(body, keys) {
    body = object(body);
    if (Object.keys(body).some(key => !keys.includes(key))) invalid('Campos desconhecidos não são aceitos.');
    return body;
}

function validateProductionStart(body) {
    body = exactKeys(body, ['requestId', 'expectedCount']);
    if (!Number.isInteger(body.expectedCount) || body.expectedCount < 0 || body.expectedCount > 100000) invalid('Quantidade esperada inválida.');
    return { clientRequestId: uuid(body.requestId, 'Requisição'), expectedCount: body.expectedCount };
}

function validateProductionException(body) {
    body = exactKeys(body, ['requestId', 'studentId', 'justification']);
    return {
        clientRequestId: uuid(body.requestId, 'Requisição'), studentId: uuid(body.studentId, 'Aluno'),
        justification: text(body.justification, 'Justificativa', 10, 500),
    };
}

// F4-P (111): vaga garantida. Só o aluno e marcar/desmarcar; não existe campo de motivo nem texto livre.
function validateGuaranteedSeat(body) {
    body = exactKeys(body, ['studentId', 'guaranteed']);
    if (typeof body.guaranteed !== 'boolean') invalid('Informe se o aluno tem vaga garantida.');
    return { studentId: uuid(body.studentId, 'Aluno'), guaranteed: body.guaranteed };
}

// F4-P (111): data da inscrição antecipada (ou null para tirar, quando não há aluno marcado).
function validateEarlyEnrollment(body) {
    body = exactKeys(body, ['earlyAt']);
    if (!Object.prototype.hasOwnProperty.call(body, 'earlyAt')) invalid('Informe a data da inscrição antecipada.');
    return { earlyAt: instant(body.earlyAt, 'Inscrição antecipada', { optional: true }) };
}

module.exports = { validateGuaranteedSeat, validateEarlyEnrollment, validateProductionStart, validateProductionException, uuid, validateEnrollment, validateConfiguration, validateEligibility, validateOffer, validateCancellation, validateReassignment, validateReenrollment, validateCatalog };
