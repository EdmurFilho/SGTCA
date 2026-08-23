'use strict';

const { HttpError } = require('./errors');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new HttpError(400, 'INVALID_BODY', 'O corpo da requisição deve ser um objeto JSON.');
    }
    return value;
}

function requireUuid(value, label) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
        throw new HttpError(400, 'INVALID_FIELD', `${label} deve ser um UUID válido.`);
    }
    return value.toLowerCase();
}

function requireTrimmedText(value, label, min, max) {
    if (typeof value !== 'string') {
        throw new HttpError(400, 'INVALID_FIELD', `${label} é obrigatório.`);
    }
    const text = value.trim().replace(/\s+/g, ' ');
    if (text.length < min || text.length > max) {
        throw new HttpError(400, 'INVALID_FIELD', `${label} deve conter entre ${min} e ${max} caracteres.`);
    }
    return text;
}

function validateEnrollment(body) {
    const input = requireObject(body);
    return {
        professorId: requireUuid(input.id_professor, 'O orientador'),
        theme: requireTrimmedText(input.tema_proposto, 'O tema', 10, 300),
    };
}

function validateProjectTransition(body) {
    const input = requireObject(body);
    return { projectId: requireUuid(input.id_projeto, 'O projeto') };
}

module.exports = { UUID_PATTERN, validateEnrollment, validateProjectTransition };
