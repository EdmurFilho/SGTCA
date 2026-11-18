'use strict';
// Demonstração local (F1-D): serve só o relatório "Inscrições (uma a uma)" com dados fictícios, no formato da função 073.
// Só a coordenação da demonstração tem acesso; os demais relatórios seguem indisponíveis na demonstração.
const { HttpError } = require('../../src/errors');
const { campaignDemoIds } = require('./campaigns-preview.cjs');

const FMT = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const local = iso => (iso ? FMT.format(new Date(iso)).replace(',', '') : null);
const ROWS = [
    ['2026-11-10T11:00:00.120Z', 'Ana Júlia Conceição', '3º A · demonstração', 'Orientadora fictícia', 'confirmada'],
    ['2026-11-10T11:00:01.250Z', 'Bruno Ávila', '3º A · demonstração', 'Orientadora fictícia', 'cancelada', '2026-11-12T14:05:33Z', '=SOMA(A1:A9) desistência registrada pela secretaria'],
    ['2026-11-10T11:00:01.750Z', 'Caio Müller', '3º B · demonstração', 'Orientador fictício', 'confirmada', null, null, null, '2026-11-13T10:00:00Z'],
    ['2026-11-11T13:15:30.123Z', 'Débora Simões', '3º B · demonstração', 'Orientador fictício', 'cancelada', '2026-11-12T18:40:02Z', '@aluna pediu cancelamento; mudou de escola'],
    ['2026-11-13T02:30:00Z', 'Érica Gonçalves', '3º A · demonstração', 'Orientadora fictícia', 'confirmada'],
    ['2026-11-14T12:00:07Z', 'Bruno Ávila', '3º A · demonstração', 'Orientador fictício', 'confirmada', null, null, 2],
];

function createDemoReportsService() {
    return Object.freeze({
        async registrations({ userId, campaignId }) {
            if (userId !== campaignDemoIds.coordinator) throw new HttpError(403, 'SGTCA_ACESSO_NEGADO', 'Sua conta não tem acesso a este relatório.');
            if (campaignId !== campaignDemoIds.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
            const now = new Date().toISOString();
            const inscricoes = ROWS.map(([conf, aluno, turma, orientador, estado, canc = null, motivo = null, subst = null, reat = null], i) => ({
                ordem: i + 1, confirmada_em: conf, confirmada_em_local: local(conf), aluno, turma, orientador, etapa: 'Etapa 1 · demonstração', estado,
                cancelada_em: canc, cancelada_em_local: local(canc), motivo_cancelamento: motivo, motivo_restrito: false, substitui_ordem: subst, reativada_em_local: local(reat) }));
            return { campanha: { id: campaignId, codigo: '2026-TCA-DEMO', nome: 'Escolha de orientação · demonstração' }, gerado_em: now, gerado_em_local: local(now),
                fuso: 'America/Sao_Paulo', resumo: { total: inscricoes.length, confirmadas: inscricoes.filter(r => r.estado === 'confirmada').length,
                    canceladas: inscricoes.filter(r => r.estado === 'cancelada').length }, inscricoes, teto: 1000, truncado: false };
        },
    });
}

module.exports = { createDemoReportsService };
