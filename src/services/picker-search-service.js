'use strict';
// F2-A (082): buscas do seletor (.picker) que substitui os campos de identificador. Somente leitura.
// Quem pode buscar decide o banco, com a MESMA permissão da ação que o seletor alimenta (ver a migração 082).
// Unidade, etapa e turma vêm do catálogo do ciclo que a coordenação já lê (consultar_catalogo_academico, 009):
// a API só filtra pelo texto e devolve o mínimo. A resposta é conferida aqui: só id, rótulo e detalhe saem.
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const LIMIT = 20;
const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'ENETDOWN', 'ENETUNREACH', 'EHOSTDOWN', 'EHOSTUNREACH', 'ENOTFOUND', 'EPIPE', 'ETIMEDOUT']);
const FORBIDDEN = ['SGTCA_ACESSO_NEGADO', 'SGTCA_PERMISSAO_NEGADA', 'SGTCA_ATOR_AUSENTE', 'SGTCA_ATOR_INVALIDO', 'SGTCA_ATOR_NAO_AUTORIZADO'];
const NOT_FOUND = ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 'SGTCA_CICLO_NAO_ENCONTRADO'];
const BAD = ['BUSCA_TEXTO_INVALIDO', 'BANCA_ENTRADA_INVALIDA', 'SGTCA_CAMPANHA_INVALIDA', 'SGTCA_CICLO_INVALIDO'];

function unavailable() { return new HttpError(503, 'SEARCH_UNAVAILABLE', 'A busca está indisponível agora. Tente de novo em instantes.'); }
function textInvalid() { return new HttpError(400, 'SEARCH_TEXT_INVALID', 'Digite pelo menos 2 letras do nome (até 80).'); }

function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    const has = list => list.find(marker => new RegExp(`(^|[^A-Z0-9_])${marker}($|[^A-Z0-9_])`).test(text));
    if (error?.code === 'P0001' || error?.code === '42501') {
        if (has(['BUSCA_TEXTO_INVALIDO'])) return textInvalid();
        if (has(FORBIDDEN)) return new HttpError(403, 'SEARCH_FORBIDDEN', 'Sua conta não pode fazer esta busca.');
        if (has(NOT_FOUND)) return new HttpError(404, 'SEARCH_CONTEXT_NOT_FOUND', 'A campanha ou o ciclo não foi encontrado. Atualize a página.');
        if (has(BAD)) return new HttpError(400, 'SEARCH_INPUT_INVALID', 'A busca está incompleta. Atualize a página.');
    }
    if (CONNECTION_CODES.has(error?.code)) return unavailable();
    return unavailable();
}

// Mesma normalização do banco (_texto_busca_082): sem acento, minúsculas, espaços simples.
function normalize(value) {
    return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function item(value, extra) {
    if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !UUID_PATTERN.test(value.id)
        || typeof value.rotulo !== 'string' || !value.rotulo.trim()
        || (value.detalhe !== null && value.detalhe !== undefined && typeof value.detalhe !== 'string')) throw unavailable();
    const out = { id: value.id.toLowerCase(), rotulo: value.rotulo, detalhe: value.detalhe ?? null };
    if (extra === 'tipo') {
        if (!['conta', 'projeto', 'campanha'].includes(value.tipo)) throw unavailable();
        out.tipo = value.tipo;
    }
    if (extra === 'aluno') {
        const a = value.aluno;
        if (!a || typeof a.id !== 'string' || !UUID_PATTERN.test(a.id) || typeof a.nome !== 'string') throw unavailable();
        out.aluno = { id: a.id.toLowerCase(), nome: a.nome };
    }
    return out;
}

function result(data, extra) {
    if (!data || !Array.isArray(data.itens) || data.itens.length > LIMIT || typeof data.mais !== 'boolean') throw unavailable();
    return { itens: data.itens.map(v => item(v, extra)), mais: data.mais };
}

function createPickerSearchService({ gateway, campaignsService = null }) {
    async function rpc(actor, sql, values) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const r = await tx.query(sql, values);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].r;
            });
        } catch (error) { throw mapError(error); }
    }
    async function catalog(actor, { cycleId, kind, q }) {
        if (!campaignsService || typeof campaignsService.getCatalog !== 'function') throw unavailable();
        let data;
        try { data = await campaignsService.getCatalog({ userId: actor.userId, requestId: actor.requestId, cycleId }); }
        catch (error) {
            if (error instanceof HttpError && error.status === 403) throw new HttpError(403, 'SEARCH_FORBIDDEN', 'Sua conta não pode fazer esta busca.');
            if (error instanceof HttpError && error.status === 404) throw mapError(Object.assign(new Error('SGTCA_CICLO_NAO_ENCONTRADO'), { code: 'P0001' }));
            throw mapError(error);
        }
        if (!data || !Array.isArray(data.unidades) || !Array.isArray(data.turmas)) throw unavailable();
        const text = (...parts) => parts.filter(p => typeof p === 'string' && p).join(' · ');
        const stages = data.unidades.flatMap(u => (Array.isArray(u?.etapas) ? u.etapas : []).map(e => ({ ...e, unidade: u.nome })));
        const stageName = new Map(stages.map(e => [e.id, e.nome]));
        const all = kind === 'unidades' ? data.unidades.map(u => ({ id: u.id, rotulo: u.nome, detalhe: text(u.codigo) }))
            : kind === 'etapas' ? stages.map(e => ({ id: e.id, rotulo: e.nome, detalhe: text(e.codigo, e.unidade) }))
                : data.turmas.filter(t => t?.ativa !== false).map(t => ({ id: t.id, rotulo: t.nome, detalhe: text(t.codigo, stageName.get(t.id_etapa)) }));
        const needle = normalize(q);
        const found = all.filter(v => typeof v.id === 'string' && typeof v.rotulo === 'string' && normalize(`${v.rotulo} ${v.detalhe}`).includes(needle))
            .sort((a, b) => Number(normalize(b.rotulo).startsWith(needle)) - Number(normalize(a.rotulo).startsWith(needle))
                || a.rotulo.localeCompare(b.rotulo, 'pt-BR'));
        return result({ itens: found.slice(0, LIMIT).map(v => ({ ...v, detalhe: v.detalhe || null })), mais: found.length > LIMIT });
    }
    return Object.freeze({
        professors: async (actor, i) => result(await rpc(actor, 'SELECT sgtca.buscar_professores_oferta($1::uuid,$2::text) AS r', [i.campaignId, i.q])),
        students: async (actor, i) => result(await rpc(actor, 'SELECT sgtca.buscar_alunos_ciclo($1::uuid,$2::text) AS r', [i.cycleId, i.q])),
        exceptionProjects: async (actor, i) => result(await rpc(actor, 'SELECT sgtca.buscar_projetos_excecao($1::uuid,$2::text) AS r', [i.campaignId, i.q]), 'aluno'),
        cycles: async (actor, i) => result(await rpc(actor, 'SELECT sgtca.buscar_ciclos($1::text) AS r', [i.q])),
        auditRecords: async (actor, i) => result(await rpc(actor, 'SELECT sgtca.buscar_registros_auditoria($1::text) AS r', [i.q]), 'tipo'),
        // F2-F (087): candidato da composição da banca (mesma regra de listar_candidatos_banca).
        boardCandidates: async (actor, i) => result(await rpc(actor, 'SELECT sgtca.buscar_candidatos_banca($1::uuid,$2::text) AS r', [i.projectId, i.q])),
        // F4-C (103): aluno da campanha para a ata da banca (mesma permissão do relatório de bancas).
        boardMinutesProjects: async (actor, i) => result(await rpc(actor, 'SELECT sgtca.buscar_atas_banca($1::uuid,$2::text) AS r', [i.campaignId, i.q])),
        // F4-P (111): aluno elegível na campanha, ainda sem vaga garantida (mesma permissão de marcar: campanhas.gerenciar).
        guaranteedSeatStudents: async (actor, i) => result(await rpc(actor, 'SELECT sgtca.buscar_alunos_vaga_garantida($1::uuid,$2::text) AS r', [i.campaignId, i.q])),
        catalog,
    });
}

module.exports = { createPickerSearchService, normalize, LIMIT };
