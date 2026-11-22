'use strict';
// Relatórios da coordenação (065): inscrições e vagas, bancas e notas, acervo; (073) inscrições uma a uma. Somente leitura; o banco decide quem vê.
const { HttpError } = require('../errors');

const MESSAGES = new Map([
    ['SGTCA_ACESSO_NEGADO', [403, 'Sua conta não tem acesso a este relatório.']],
    ['SGTCA_PERMISSAO_NEGADA', [403, 'Sua conta não tem acesso a este relatório.']],
    ['SGTCA_CAMPANHA_NAO_ENCONTRADA', [404, 'Campanha não encontrada.']],
    ['SGTCA_CAMPANHA_INVALIDA', [400, 'Campanha inválida.']],
    ['SGTCA_FILTRO_INVALIDO', [400, 'Filtro inválido.']],
    ['SGTCA_ATOR_NAO_AUTORIZADO', [403, 'Sua conta não tem acesso a este relatório.']],
    ['SGTCA_ATOR_AUSENTE', [403, 'Sua conta não tem acesso a este relatório.']],
    ['SGTCA_ATOR_INVALIDO', [403, 'Sua conta não tem acesso a este relatório.']],
]);
function unavailable() { return new HttpError(503, 'REPORTS_UNAVAILABLE', 'Os relatórios estão temporariamente indisponíveis.'); }
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    if (error?.code === 'P0001' || error?.code === '42501') {
        for (const [marker, [status, message]] of MESSAGES) if (text.includes(marker)) return new HttpError(status, marker, message);
    }
    return unavailable();
}

function createReportsService({ gateway }) {
    async function call(input, sql, values, check) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        let data;
        try {
            data = await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async tx => {
                const r = await tx.query(sql, values);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].resultado;
            });
        } catch (error) { throw mapError(error); }
        if (!data || typeof data !== 'object' || !check(data)) throw unavailable();
        return data;
    }
    return Object.freeze({
        enrollments: input => call(input, 'SELECT sgtca.relatorio_inscricoes_campanha($1::uuid) AS resultado', [input.campaignId],
            d => d.resumo && Array.isArray(d.ofertas) && Array.isArray(d.etapas) && Array.isArray(d.sem_inscricao)),
        // F1-D (073): uma linha por inscrição, em ordem de chegada; mesma porta e mesmo evento de auditoria da 065.
        registrations: input => call(input, 'SELECT sgtca.relatorio_inscricoes_lista_campanha($1::uuid) AS resultado', [input.campaignId],
            d => d.resumo && Array.isArray(d.inscricoes)),
        boards: input => call(input, 'SELECT sgtca.relatorio_bancas_campanha($1::uuid) AS resultado', [input.campaignId],
            d => d.resumo && Array.isArray(d.projetos)),
        // F2-D (083): visão geral do Início da coordenação, numa chamada. Campanha opcional (null = a do Início).
        overview: input => call(input, 'SELECT sgtca.visao_geral_coordenacao($1::uuid,$2::integer) AS resultado', [input.campaignId ?? null, input.days ?? 14],
            d => Array.isArray(d.campanhas) && (d.campanha === null || (d.campanha && typeof d.campanha === 'object' && d.etapas && d.atencao))),
        archive: input => call(input, 'SELECT sgtca.relatorio_acervo($1::integer) AS resultado', [input.year ?? null],
            d => Array.isArray(d.por_estado) && Array.isArray(d.publicados_por_ano) && d.tcas_aprovados && Array.isArray(d.retiradas_pendentes)),
    });
}

module.exports = { createReportsService };
