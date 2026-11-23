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
    // F4-C (103): ata da banca.
    ['ATA_PROJETO_NAO_ENCONTRADO', [404, 'Este aluno não foi encontrado nesta campanha. Busque de novo.']],
    ['ATA_ENTRADA_INVALIDA', [400, 'Escolha um aluno para gerar a ata.']],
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

// F4-C (103): a ata só sai com o que a tela usa; qualquer outro campo (ou formato) é recusado como indisponível.
const FALTA = new Set(['sem_banca', 'banca_nao_enviada', 'sem_modelo', 'calculo_invalido', 'avaliacoes_pendentes']);
const POSICOES = ['orientador', 'especialista', 'terceiro'];
const SITUACOES = new Set(['aprovado', 'reprovado', 'revogado', 'nao_registrada']);
const str = v => typeof v === 'string';
const optStr = v => v === null || v === undefined || typeof v === 'string';
const optNum = v => v === null || v === undefined || (typeof v === 'number' && Number.isFinite(v));
const count = v => v === null || v === undefined || (Number.isSafeInteger(v) && v >= 0);
function minutes(d) {
    if (!d || typeof d !== 'object') return null;
    if (d.pronta === false) {
        if (!FALTA.has(d.falta) || !count(d.presentes) || !count(d.confirmadas)) return null;
        return { pronta: false, falta: d.falta, presentes: d.presentes ?? null, confirmadas: d.confirmadas ?? null };
    }
    if (d.pronta !== true) return null;
    const a = d.agenda, c = d.campanha;
    // F4-R2 (M-3): tema vazio (NULL) é válido; sem isso a ata respondia 503 depois de o evento já estar gravado.
    if (!str(d.aluno) || !optStr(d.tema) || !optStr(d.orientador) || !optStr(d.etapa) || !str(d.gerado_em)
        || !a || typeof a !== 'object' || !optStr(a.inicio) || !optStr(a.fim) || !optStr(a.local) || !optStr(a.formato)
        || !c || typeof c !== 'object' || !str(c.nome) || !optStr(c.codigo)
        || typeof d.nota_final !== 'number' || !Number.isFinite(d.nota_final) || !optNum(d.nota_maxima)
        || !(d.casas_decimais === null || d.casas_decimais === undefined || (Number.isSafeInteger(d.casas_decimais) && d.casas_decimais >= 0 && d.casas_decimais <= 4))
        || !SITUACOES.has(d.situacao) || !Array.isArray(d.membros) || d.membros.length > 3) return null;
    const membros = [];
    for (const m of d.membros) {
        if (!m || !POSICOES.includes(m.posicao) || !str(m.nome) || !optStr(m.estado) || !optNum(m.nota)) return null;
        membros.push({ posicao: m.posicao, nome: m.nome, estado: m.estado ?? null, nota: m.nota ?? null });
    }
    return { pronta: true, gerado_em: d.gerado_em, campanha: { nome: c.nome, codigo: c.codigo ?? null },
        aluno: d.aluno, tema: d.tema ?? null, orientador: d.orientador ?? null, etapa: d.etapa ?? null,
        agenda: { inicio: a.inicio ?? null, fim: a.fim ?? null, local: a.local ?? null, formato: a.formato ?? null },
        membros, nota_final: d.nota_final, nota_maxima: d.nota_maxima ?? null, casas_decimais: d.casas_decimais ?? null, situacao: d.situacao };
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
        // F4-H (108): o próprio tempo de devolução do orientador, na campanha corrente dele. Sem parâmetro: o banco usa o ator.
        myTurnaround: input => call(input, 'SELECT sgtca.minha_devolucao_orientador() AS resultado', [],
            d => d.campanha === null || (d.campanha && typeof d.campanha === 'object' && Number.isSafeInteger(d.versoes))),
        // F4-C (103): ata da banca sob demanda; o banco confere escopo e resultado e grava o evento só quando a ata sai.
        boardMinutes: async input => {
            let out = null;
            await call(input, 'SELECT sgtca.gerar_ata_banca($1::uuid,$2::uuid) AS resultado', [input.campaignId, input.projectId], d => (out = minutes(d)) !== null);
            return out;
        },
        archive: input => call(input, 'SELECT sgtca.relatorio_acervo($1::integer) AS resultado', [input.year ?? null],
            d => Array.isArray(d.por_estado) && Array.isArray(d.publicados_por_ano) && d.tcas_aprovados && Array.isArray(d.retiradas_pendentes)),
    });
}

module.exports = { createReportsService };
