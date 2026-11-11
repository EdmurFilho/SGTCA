'use strict';

const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const SCOPES = ['global', 'ciclo', 'turma', 'campanha', 'projeto', 'banca'];
const SITUATIONS = ['revogada', 'futura', 'expirada', 'vigente', 'catalogo_inativo'];
const ADMIN_MARKERS = {
    SGTCA_ACESSO_NEGADO: 403, SGTCA_ATOR_AUSENTE: 403, SGTCA_ATOR_INVALIDO: 403,
    SGTCA_ATOR_NAO_AUTORIZADO: 403, ACESSOS_BUSCA_INVALIDA: 400, ACESSOS_LIMITE_INVALIDO: 400,
    ACESSOS_CURSOR_INVALIDO: 400, ACESSOS_PESSOA_NAO_ENCONTRADA: 404,
};
function adminError(error) {
    if (error instanceof HttpError) return error;
    if (error?.code === 'P0001' && typeof error.message === 'string') {
        const marker = Object.keys(ADMIN_MARKERS).find(item => error.message.includes(item));
        if (marker) return new HttpError(ADMIN_MARKERS[marker], marker, ADMIN_MARKERS[marker] === 403
            ? 'Sua conta não pode consultar a gestão de acessos.' : ADMIN_MARKERS[marker] === 404
                ? 'Esta pessoa não foi encontrada.' : 'Os parâmetros da consulta são inválidos.');
    }
    if (['40P01', '40001', '55P03'].includes(error?.code)) return new HttpError(409, 'ACCESS_ADMIN_CONFLICT', 'Os acessos mudaram durante a consulta. Tente novamente.');
    return new HttpError(503, 'ACCESS_ADMIN_UNAVAILABLE', 'A consulta de acessos está temporariamente indisponível.');
}
function assert(condition) { if (!condition) throw new Error('Resposta de gestão de acessos inválida.'); }
function text(value, max = 300) { return typeof value === 'string' && value.trim().length > 0 && Array.from(value).length <= max && !/[\u0000-\u001f\u007f]/.test(value); }
function code(value) { return typeof value === 'string' && /^[a-z][a-z0-9_.]{0,99}$/.test(value); }
function person(row) {
    assert(row && UUID_PATTERN.test(row.id) && text(row.nome) && typeof row.ativo === 'boolean');
    return { id: row.id.toLowerCase(), nome: row.nome, ativo: row.ativo };
}
function date(value, nullable = false) {
    if (value === null) return nullable;
    if (value === 'infinity' || value === '-infinity') return true;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}
function nextCursor(value, rows, previous) {
    assert(value === null || (UUID_PATTERN.test(value) && rows.length > 0 && value.toLowerCase() === rows.at(-1).id && value.toLowerCase() !== previous));
    return value === null ? null : value.toLowerCase();
}
function entries(rows, type, limit, previous) {
    assert(Array.isArray(rows) && rows.length <= limit);
    const known = new Set();
    let lastId = previous;
    return rows.map(row => {
        assert(row && UUID_PATTERN.test(row.id) && row.tipo === type && code(type === 'funcao' ? row.funcao : row.permissao)
            && SCOPES.includes(row.escopo_tipo) && (row.escopo_tipo === 'global' ? row.escopo_id === null : UUID_PATTERN.test(row.escopo_id))
            && text(row.escopo_rotulo) && date(row.inicia_em, true) && date(row.termina_em, true) && date(row.revogada_em, true)
            && SITUATIONS.includes(row.situacao));
        const id = row.id.toLowerCase();
        assert(!known.has(id) && (!lastId || id > lastId)); known.add(id); lastId = id;
        return { id, tipo: type, [type === 'funcao' ? 'funcao' : 'permissao']: type === 'funcao' ? row.funcao : row.permissao,
            escopo_tipo: row.escopo_tipo, escopo_id: row.escopo_id === null ? null : row.escopo_id.toLowerCase(),
            escopo_rotulo: row.escopo_rotulo, inicia_em: row.inicia_em, termina_em: row.termina_em,
            revogada_em: row.revogada_em, situacao: row.situacao };
    });
}

const PROFILE_ERRORS = new Set([
    'SGTCA_ATOR_AUSENTE',
    'SGTCA_ATOR_INVALIDO',
    'SGTCA_ATOR_NAO_AUTORIZADO',
]);

const CONNECTION_ERROR_CODES = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'EAI_AGAIN',
    'ENETDOWN',
    'ENETUNREACH',
    'EHOSTDOWN',
    'EHOSTUNREACH',
    'ENOTFOUND',
    'EPIPE',
    'ETIMEDOUT',
    '57P01',
    '57P02',
    '57P03',
]);

function databaseMarker(error) {
    if (error?.code !== 'P0001' || typeof error.message !== 'string') return null;
    return [...PROFILE_ERRORS].find((marker) => error.message.includes(marker)) || null;
}

function mapDatabaseError(error) {
    if (error instanceof HttpError) return error;
    if ((typeof error?.code === 'string' && (error.code.startsWith('08') || error.code.startsWith('53')))
        || CONNECTION_ERROR_CODES.has(error?.code)) {
        return new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.');
    }
    if (error?.code === '40P01' || error?.code === '40001') {
        return new HttpError(409, 'ACCESS_CONTEXT_CONFLICT', 'O acesso mudou durante a consulta. Tente novamente.');
    }
    if (databaseMarker(error)) {
        return new HttpError(403, 'PROFILE_FORBIDDEN', 'Sua conta não possui acesso ativo a esta operação.');
    }
    return new HttpError(500, 'ACCESS_CONTEXT_FAILED', 'Não foi possível consultar o contexto de acesso.');
}

function createPermissionsService({ gateway }) {
    if (!gateway || typeof gateway.withActor !== 'function') {
        throw new TypeError('Gateway PostgreSQL é obrigatório.');
    }

    async function getAccessContext({ userId, requestId }) {
        try {
            return await gateway.withActor({ userId, requestId }, async (tx) => {
                const result = await tx.query('SELECT sgtca.contexto_sessao() AS contexto');
                const context = result.rows[0]?.contexto;
                if (!context || typeof context !== 'object' || Array.isArray(context)) {
                    throw new Error('Resposta inválida de contexto de acesso.');
                }
                return context;
            });
        } catch (error) {
            throw mapDatabaseError(error);
        }
    }

    async function adminQuery(actor, query, parameters, normalize) {
        try {
            return await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const response = await tx.query(query, parameters);
                assert(Array.isArray(response.rows) && response.rows.length === 1 && response.rows[0]?.resultado && typeof response.rows[0].resultado === 'object' && !Array.isArray(response.rows[0].resultado));
                return normalize(response.rows[0].resultado);
            });
        } catch (error) { throw adminError(error); }
    }
    async function getAdminModel(actor) {
        return adminQuery(actor, 'SELECT sgtca.modelo_painel_acessos() AS resultado', [], row => {
            assert(Array.isArray(row.acoes) && row.acoes.length === 2 && new Set(row.acoes).size === 2
                && row.acoes.includes('pesquisar_pessoas') && row.acoes.includes('consultar_acessos')
                && Array.isArray(row.funcoes) && row.funcoes.length <= 100 && Array.isArray(row.permissoes) && row.permissoes.length <= 500
                && Array.isArray(row.tipos_escopo) && row.tipos_escopo.length === SCOPES.length && new Set(row.tipos_escopo).size === SCOPES.length && row.tipos_escopo.every(scope => SCOPES.includes(scope)));
            const normalize = (items, names) => {
                const seen = new Set();
                return items.map(item => {
                    assert(code(item?.codigo) && typeof item.ativa === 'boolean' && (!names || text(item.nome)) && !seen.has(item.codigo)); seen.add(item.codigo);
                    return names ? { codigo: item.codigo, nome: item.nome, ativa: item.ativa } : { codigo: item.codigo, ativa: item.ativa };
                });
            };
            return { acoes: [...row.acoes], funcoes: normalize(row.funcoes, true), permissoes: normalize(row.permissoes, false), tipos_escopo: [...row.tipos_escopo] };
        });
    }
    async function searchPeople(args) {
        if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50 || typeof args.search !== 'string'
            || Array.from(args.search).length > 120 || /[\u0000-\u001f\u007f]/.test(args.search)
            || (args.cursor !== null && !UUID_PATTERN.test(args.cursor))) throw new HttpError(400, 'ACCESS_ADMIN_INPUT_INVALID', 'Os parâmetros da consulta são inválidos.');
        return adminQuery(args, 'SELECT sgtca.pesquisar_pessoas_acessos($1::text,$2::integer,$3::uuid) AS resultado', [args.search, args.limit, args.cursor], row => {
            assert(Array.isArray(row.pessoas) && row.pessoas.length <= args.limit);
            const pessoas = row.pessoas.map(person), ids = pessoas.map(item => item.id);
            assert(new Set(ids).size === ids.length && ids.every((id, index) => (!args.cursor || id > args.cursor) && (!index || id > ids[index - 1])));
            return { pessoas, proximo_cursor: nextCursor(row.proximo_cursor, pessoas, args.cursor) };
        });
    }
    async function getPersonAccess(args) {
        if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50 || !UUID_PATTERN.test(args.personId)
            || (args.functionCursor !== null && !UUID_PATTERN.test(args.functionCursor))
            || (args.blockCursor !== null && !UUID_PATTERN.test(args.blockCursor))) throw new HttpError(400, 'ACCESS_ADMIN_INPUT_INVALID', 'Os parâmetros da consulta são inválidos.');
        return adminQuery(args, 'SELECT sgtca.consultar_acessos_pessoa($1::uuid,$2::integer,$3::uuid,$4::uuid) AS resultado',
            [args.personId, args.limit, args.functionCursor, args.blockCursor], row => {
                const pessoa = person(row.pessoa); assert(pessoa.id === args.personId);
                const atribuicoes = entries(row.atribuicoes, 'funcao', args.limit, args.functionCursor);
                const bloqueios = entries(row.bloqueios, 'bloqueio', args.limit, args.blockCursor);
                return { pessoa, atribuicoes, bloqueios,
                    proximo_cursor_funcao: nextCursor(row.proximo_cursor_funcao, atribuicoes, args.functionCursor),
                    proximo_cursor_bloqueio: nextCursor(row.proximo_cursor_bloqueio, bloqueios, args.blockCursor) };
            });
    }
    return Object.freeze({ getAccessContext, getAdminModel, searchPeople, getPersonAccess });
}

module.exports = { createPermissionsService, mapDatabaseError };
