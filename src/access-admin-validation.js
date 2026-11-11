'use strict';

const { HttpError } = require('./errors');
const { UUID_PATTERN } = require('./validation');

function invalid() { throw new HttpError(400, 'ACCESS_ADMIN_INPUT_INVALID', 'Os parâmetros da consulta são inválidos.'); }
function identifier(value) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) invalid();
    return value.toLowerCase();
}
function cursor(value) { return value === undefined ? null : identifier(value); }
function limit(value) {
    if (value === undefined) return 20;
    if (typeof value !== 'string' || !/^[1-9]\d?$/.test(value) || Number(value) > 50) invalid();
    return Number(value);
}
function keys(query, allowed) { if (!query || Object.keys(query).some(key => !allowed.includes(key))) invalid(); }
function searchPage(query) {
    keys(query, ['search', 'limit', 'cursor']);
    if (typeof query.search !== 'string') invalid();
    const search = query.search.replace(/^ +| +$/g, '');
    if (Array.from(search).length > 120 || /[\u0000-\u001f\u007f]/.test(search)) invalid();
    return { search, limit: limit(query.limit), cursor: cursor(query.cursor) };
}
function accessPage(query) {
    keys(query, ['limit', 'function_cursor', 'block_cursor']);
    return { limit: limit(query.limit), functionCursor: cursor(query.function_cursor), blockCursor: cursor(query.block_cursor) };
}

module.exports = { identifier, searchPage, accessPage };
