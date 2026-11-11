'use strict';

const { HttpError } = require('./errors');

const FIELDS = new Set(['sourceReference', 'title', 'theme', 'abstract', 'keywords', 'year', 'area', 'authors', 'advisor']);

function invalid(field) { throw new HttpError(400, 'ARCHIVE_RECORD_INVALID', `${field} inválido.`); }
function string(value, field, min, max, required = false) {
    if ((value === undefined || value === null || value === '') && !required) return null;
    if (typeof value !== 'string') invalid(field);
    const trimmed = value.trim();
    if (trimmed.length < min || trimmed.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) invalid(field);
    return trimmed;
}
function list(value, field, maxLength) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 20) invalid(field);
    return value.map(entry => string(entry, field, 2, maxLength, true));
}

// Itens do sistema (062) têm referência gerada "SGTCA-<id>"; só a edição aceita essa forma (origem 'sgtca').
const SYSTEM_REFERENCE = /^SGTCA-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function validateArchiveRecord(body, { allowSystem = false } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Registro');
    if (Object.keys(body).some(key => !FIELDS.has(key))) invalid('Campos adicionais');
    if (!Number.isInteger(body.year) || body.year < 1900 || body.year > 2100) invalid('Ano');
    const originRef = string(body.sourceReference, 'Referência de origem', 3, 160, true);
    const system = SYSTEM_REFERENCE.test(originRef);
    if (!system && /^sgtca-/i.test(originRef)) invalid('Referência de origem');
    if (system && !allowSystem) invalid('Referência de origem');
    return {
        origin: system ? 'sgtca' : 'historico',
        originRef,
        title: string(body.title, 'Título', 3, 300, true),
        theme: string(body.theme, 'Tema', 3, 300, true),
        abstract: string(body.abstract, 'Resumo', 10, 5000),
        keywords: list(body.keywords, 'Palavras-chave', 100),
        year: body.year,
        area: string(body.area, 'Área', 2, 120),
        authors: list(body.authors, 'Autoria', 180),
        advisor: string(body.advisor, 'Orientador', 2, 180),
    };
}

function validateArchiveBatch(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'items')) invalid('Lote');
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 20) invalid('Quantidade de trabalhos');
    const records = body.items.map(validateArchiveRecord);
    const references = records.map(record => record.originRef);
    if (new Set(references).size !== references.length) invalid('Referências duplicadas no lote');
    return records;
}

module.exports = { validateArchiveRecord, validateArchiveBatch };
