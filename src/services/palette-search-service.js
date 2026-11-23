'use strict';
// F4-A (101): busca de pessoas e trabalhos da paleta "Ir para…". Somente leitura.
// Quem acha o quê decide o banco (sgtca.buscar_paleta), com a regra de cada tela: Orientandos, Projetos da coordenação e
// Contas. Aqui a resposta é conferida (só os campos esperados saem) e cada item ganha o endereço da tela que o mostra.
// O endereço leva só identificadores, nunca nome nem texto buscado (endereço vai para histórico e registros de acesso).
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { normalize } = require('./picker-search-service');

const MAX_LIMIT = 20;
const FORBIDDEN = ['SGTCA_ACESSO_NEGADO', 'SGTCA_PERMISSAO_NEGADA', 'SGTCA_ATOR_AUSENTE', 'SGTCA_ATOR_INVALIDO', 'SGTCA_ATOR_NAO_AUTORIZADO'];

function unavailable() { return new HttpError(503, 'SEARCH_UNAVAILABLE', 'A busca de pessoas e trabalhos está indisponível agora. Tente de novo em instantes.'); }
function textInvalid(minimum = 3) { return new HttpError(400, 'SEARCH_TEXT_INVALID', `Digite pelo menos ${minimum} letras (até 80).`); }

function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    const has = list => list.find(marker => new RegExp(`(^|[^A-Z0-9_])${marker}($|[^A-Z0-9_])`).test(text));
    if (error?.code === 'P0001' || error?.code === '42501') {
        if (has(['BUSCA_TEXTO_INVALIDO', 'BUSCA_LIMITE_INVALIDO'])) return textInvalid();
        if (has(FORBIDDEN)) return new HttpError(403, 'SEARCH_FORBIDDEN', 'Sua conta não pode fazer esta busca.');
    }
    return unavailable();
}

// Tela de destino de cada tipo. Mudou a tela? Muda aqui (e no teste).
function destination(item) {
    if (item.tipo === 'orientando') return `/teacher?projeto=${item.id}`;
    if (item.tipo === 'projeto') return `/projects-admin?campanha=${item.campanha}&projeto=${item.id}`;
    return `/accounts?conta=${item.id}`;
}

function item(value) {
    if (!value || typeof value !== 'object' || !['orientando', 'projeto', 'conta'].includes(value.tipo)
        || typeof value.id !== 'string' || !UUID_PATTERN.test(value.id)
        || typeof value.rotulo !== 'string' || !value.rotulo.trim()
        || (value.detalhe !== null && value.detalhe !== undefined && typeof value.detalhe !== 'string')
        || (value.tipo === 'projeto' && (typeof value.campanha !== 'string' || !UUID_PATTERN.test(value.campanha)))) throw unavailable();
    const out = { tipo: value.tipo, id: value.id.toLowerCase(), rotulo: value.rotulo.slice(0, 200), detalhe: value.detalhe ? value.detalhe.slice(0, 200) : null };
    if (value.tipo === 'projeto') out.campanha = value.campanha.toLowerCase();
    out.href = destination(out);
    return out;
}

function createPaletteSearchService({ gateway }) {
    async function search(actor, { q, limit }) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw unavailable();
        let data;
        try {
            data = await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const r = await tx.query('SELECT sgtca.buscar_paleta($1::text,$2::integer) AS r', [q, limit]);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].r;
            });
        } catch (error) { throw mapError(error); }
        if (!data || !Array.isArray(data.itens) || data.itens.length > limit || typeof data.mais !== 'boolean') throw unavailable();
        return { itens: data.itens.map(item), mais: data.mais };
    }
    return Object.freeze({ search });
}

module.exports = { createPaletteSearchService, destination, normalize, textInvalid, MAX_LIMIT };
