'use strict';
// B1 (067): prazos gerais por campanha e prorrogações. O banco decide quem pode; aqui só tradução de erros e formato.
const { HttpError } = require('../errors');

const MESSAGES = new Map([
    ['SGTCA_ACESSO_NEGADO', [403, 'Sua conta não pode gerenciar prazos desta campanha.']],
    ['SGTCA_PERMISSAO_NEGADA', [403, 'Sua conta não pode gerenciar prazos desta campanha.']],
    ['SGTCA_ATOR_NAO_AUTORIZADO', [403, 'Sua conta não tem acesso.']],
    ['SGTCA_ATOR_AUSENTE', [403, 'Sua conta não tem acesso.']],
    ['SGTCA_ATOR_INVALIDO', [403, 'Sua conta não tem acesso.']],
    ['PRAZO_NAO_ENCONTRADO', [404, 'Prazo ou campanha não encontrado.']],
    ['PRAZO_ENTRADA_INVALIDA', [400, 'Dados inválidos. Confira título, datas e justificativa (8 a 1000 caracteres).']],
    ['PRAZO_DATA_INVALIDA', [400, 'A nova data precisa ser posterior ao prazo geral (até 2 anos).']],
    ['PRAZO_PROJETO_FORA_DA_CAMPANHA', [400, 'Algum projeto escolhido não pertence a esta campanha.']],
    ['PRAZO_PROPRIO_PROJETO', [403, 'Ninguém pode prorrogar o prazo do próprio projeto.']],
    ['PRAZO_CANCELADO', [409, 'Este prazo foi cancelado.']],
    ['PRAZO_REVISAO_DESATUALIZADA', [409, 'O prazo foi alterado por outra pessoa. Recarregue a página.']],
    ['PRAZO_PRORROGACAO_REVOGADA', [409, 'Esta prorrogação já foi revogada.']],
]);
function unavailable() { return new HttpError(503, 'DEADLINES_UNAVAILABLE', 'Os prazos estão temporariamente indisponíveis.'); }
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    if (error?.code === 'P0001' || error?.code === '42501') {
        for (const [marker, [status, message]] of MESSAGES) if (text.includes(marker)) return new HttpError(status, marker, message);
    }
    return unavailable();
}

function createDeadlinesService({ gateway }) {
    async function call(actor, sql, values, check) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        let data;
        try {
            data = await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const r = await tx.query(sql, values);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].r;
            });
        } catch (error) { throw mapError(error); }
        if (data == null || typeof data !== 'object' || !check(data)) throw unavailable();
        return data;
    }
    const isList = d => Array.isArray(d);
    const isDeadline = d => typeof d.id === 'string' && typeof d.revisao === 'number';
    return Object.freeze({
        campaigns: actor => call(actor, 'SELECT sgtca.listar_campanhas_prazos() AS r', [], isList),
        list: (actor, campaignId) => call(actor, 'SELECT sgtca.listar_prazos_campanha($1::uuid) AS r', [campaignId], isList),
        create: (actor, campaignId, d) => call(actor, 'SELECT sgtca.criar_prazo($1::uuid,$2::text,$3::text,$4::timestamptz,$5::timestamptz) AS r',
            [campaignId, d.tipo, d.titulo, d.abreEm, d.venceEm], isDeadline),
        update: (actor, id, d) => call(actor, 'SELECT sgtca.alterar_prazo($1::uuid,$2::integer,$3::text,$4::timestamptz,$5::timestamptz,$6::text) AS r',
            [id, d.revisao, d.titulo, d.abreEm, d.venceEm, d.motivo], isDeadline),
        cancel: (actor, id, d) => call(actor, 'SELECT sgtca.cancelar_prazo($1::uuid,$2::integer,$3::text) AS r', [id, d.revisao, d.motivo], isDeadline),
        overview: (actor, id) => call(actor, 'SELECT sgtca.panorama_prazo($1::uuid) AS r', [id], d => d.prazo && Array.isArray(d.projetos)),
        extend: (actor, id, d) => call(actor, 'SELECT sgtca.prorrogar_prazo($1::uuid,$2::uuid[],$3::timestamptz,$4::text) AS r',
            [id, d.projetos, d.novaData, d.motivo], r => typeof r.id_lote === 'string'),
        revoke: (actor, id, motivo) => call(actor, 'SELECT sgtca.revogar_prorrogacao($1::uuid,$2::text) AS r', [id, motivo], r => r.revogada === true),
        history: (actor, id) => call(actor, 'SELECT sgtca.historico_prazo($1::uuid) AS r', [id], isList),
        extensionsReport: (actor, campaignId) => call(actor, 'SELECT sgtca.relacao_prorrogacoes($1::uuid) AS r', [campaignId], isList),
        mine: actor => call(actor, 'SELECT sgtca.meus_prazos() AS r', [], d => typeof d.papel === 'string' && Array.isArray(d.projetos)),
    });
}

module.exports = { createDeadlinesService, mapError };
