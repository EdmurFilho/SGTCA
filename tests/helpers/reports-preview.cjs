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

function guard(userId, campaignId) {
    if (userId !== campaignDemoIds.coordinator) throw new HttpError(403, 'SGTCA_ACESSO_NEGADO', 'Sua conta não tem acesso a este relatório.');
    if (campaignId !== campaignDemoIds.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
}

// F2-D: visão geral da coordenação, no formato da função 083, com nomes e números fictícios (os do protótipo).
const CAMPANHA_ANTERIOR = '7a1e4567-e89b-42d3-a456-426614179025';
function demoOverview(campaignId) {
    // Datas relativas a hoje, em horários redondos de Brasília (UTC−3, sem horário de verão).
    const agora = Date.now(), hoje = new Date(agora - 3 * 3600000);
    const em = (dias, hora = 0, minuto = 0) => new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate() + dias, hora + 3, minuto)).toISOString();
    const campanhas = [{ id: campaignDemoIds.campaign, nome: 'Campanha TCA 2026 · demonstração', estado: 'encerrada' },
        { id: CAMPANHA_ANTERIOR, nome: 'Campanha TCA 2025 · demonstração', estado: 'encerrada' }];
    if (campaignId === CAMPANHA_ANTERIOR) {
        return { campanha: { id: CAMPANHA_ANTERIOR, codigo: '2025-TCA-DEMO', nome: campanhas[1].nome, estado: 'encerrada', abre_em: '2025-03-01T12:00:00Z', encerra_em: '2025-03-15T23:00:00Z' },
            campanhas, gerado_em: em(0), dias_sem_envio: 14, acesso: { bancas: true, prazos: true },
            etapas: { inscricao: 0, tema: 0, producao: 0, banca: 0, resultado: 3, acervo: 79, banca_com_data: 0, total: 82 },
            atencao: { sem_envio: { n: 0, nomes: [], mais_antigo_em: null }, bancas_incompletas: { n: 0, nomes: [], sem_data: 0, proxima_em: null, proxima_aluno: null },
                entregas_48h: { n: 0, nomes: [], vence_em: null, titulo: null }, atrasados: { n: 0, nomes: [], mais_antigo_em: null } },
            bancas_semana: { n: 0, itens: [] }, orientadores: { n: 0, pareceres: 0, itens: [] }, prazos: [] };
    }
    const semEnvio = ['Heitor Sampaio', 'Davi Nogueira', 'Íris Cavalcanti', 'Lucas Andrade', 'Marina Teles', 'Noah Ferreira', 'Olívia Rangel'];
    return { campanha: { id: campaignDemoIds.campaign, codigo: '2026-TCA-DEMO', nome: campanhas[0].nome, estado: 'encerrada', abre_em: '2026-03-01T12:00:00Z', encerra_em: '2026-03-15T23:00:00Z' },
        campanhas, gerado_em: new Date(agora).toISOString(), dias_sem_envio: 14, acesso: { bancas: true, prazos: true },
        etapas: { inscricao: 0, tema: 4, producao: 61, banca: 15, resultado: 6, acervo: 0, banca_com_data: 9, total: 86 },
        atencao: {
            sem_envio: { n: semEnvio.length, nomes: semEnvio, mais_antigo_em: em(-31) },
            bancas_incompletas: { n: 3, nomes: ['Bianca Rezende', 'Pedro Lins', 'Sofia Araújo'], sem_data: 2, proxima_em: em(2, 9), proxima_aluno: 'Bianca Rezende' },
            entregas_48h: { n: 5, nomes: ['Ana Prates', 'Bruno Ávila', 'Caio Müller', 'Débora Simões', 'Érica Gonçalves'], vence_em: em(1, 23, 59), titulo: 'Versão 3' },
            atrasados: { n: 2, nomes: ['Yasmin Prado', 'Tales Moreira'], mais_antigo_em: em(-4) },
        },
        bancas_semana: { n: 4, itens: [
            { aluno: 'Heitor Sampaio', orientador: 'Otávio Siqueira', inicio: em(1, 14), local: 'Sala 12', estado: 'pronta' },
            { aluno: 'Bianca Rezende', orientador: 'Helena Brandão', inicio: em(2, 9), local: 'Lab. 2', estado: 'falta_avaliador' },
            { aluno: 'Tales Moreira', orientador: 'Darlene Couto', inicio: em(3, 15, 30), local: 'Sala 8', estado: 'pronta' },
            { aluno: 'Yasmin Prado', orientador: 'Renato Vasques', inicio: em(4, 10), local: 'Auditório', estado: 'sem_versao_final' } ] },
        orientadores: { n: 11, pareceres: 9, devolucao: { dias: 3.6, versoes: 32 }, itens: [
            { nome: 'Darlene Couto', area: 'Língua Portuguesa', vagas: 10, ocupadas: 8, pareceres: 5, parecer_mais_antigo_em: em(-12), devolucao_dias: 6.4, devolvidos: 7 },
            { nome: 'Renato Vasques', area: 'História', vagas: 10, ocupadas: 9, pareceres: 3, parecer_mais_antigo_em: em(-3), devolucao_dias: 2.5, devolvidos: 11 },
            { nome: 'Helena Brandão', area: 'Biologia', vagas: 10, ocupadas: 10, pareceres: 1, parecer_mais_antigo_em: em(-1), devolucao_dias: 1.8, devolvidos: 9 },
            { nome: 'Otávio Siqueira', area: 'Matemática', vagas: 8, ocupadas: 6, pareceres: 0, parecer_mais_antigo_em: null, devolucao_dias: 3.1, devolvidos: 5 } ] },
        prazos: [
            { titulo: 'Entrega da versão 3', tipo: 'entrega_versao', abre_em: em(-10), vence_em: em(3, 23, 59), pendentes: 61 },
            { titulo: 'Versão para a banca', tipo: 'versao_final', abre_em: null, vence_em: em(12, 23, 59), pendentes: 80 },
            { titulo: 'Semana de bancas', tipo: 'informativo', abre_em: null, vence_em: em(19, 8), pendentes: null } ] };
}

// F4-C: ata da banca na demonstração (só dados fictícios). Um aluno com resultado e um com notas pendentes.
const ATA_PRONTA = 'a4c00000-0000-4000-8000-000000000103', ATA_PENDENTE = 'a4c00000-0000-4000-8000-000000000104';
const ATA_ALUNOS = [
    { id: ATA_PRONTA, rotulo: 'Ana Júlia Conceição', detalhe: 'Água e cidade: o rio que passa pela escola · ata disponível' },
    { id: ATA_PENDENTE, rotulo: 'Bruno Ávila', detalhe: 'Feiras livres do bairro · resultado pendente' }];
function createDemoMinutesSearch() {
    const fold = v => String(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return Object.freeze({
        async boardMinutesProjects({ userId }, { campaignId, q }) {
            guard(userId, campaignId);
            const needle = fold(q);
            return { itens: ATA_ALUNOS.filter(a => fold(`${a.rotulo} ${a.detalhe}`).includes(needle)), mais: false };
        },
    });
}

function createDemoReportsService() {
    return Object.freeze({
        // F2-I: vagas e bancas fictícias para o fechamento da campanha.
        async enrollments({ userId, campaignId }) {
            guard(userId, campaignId);
            return { gerado_em: new Date().toISOString(), resumo: { elegiveis: 6, inscritos: 4, sem_inscricao: 2, cancelados: 2, vagas: 8, vagas_livres: 4 },
                etapas: [{ etapa: 'Etapa 1 · demonstração', ofertas: 2, capacidade: 8, inscritos: 4, livres: 4 }],
                ofertas: [{ professor: 'Orientadora fictícia', etapa: 'Etapa 1 · demonstração', capacidade: 4, inscritos: 2, livres: 2, ativa: true, area: 'Educação' },
                    { professor: 'Orientador fictício', etapa: 'Etapa 1 · demonstração', capacidade: 4, inscritos: 2, livres: 2, ativa: true, area: 'Tecnologia' }],
                sem_inscricao: [{ aluno: 'Fábio Teixeira', turma: '3º B · demonstração' }, { aluno: 'Gabriela Nunes', turma: '3º A · demonstração' }], sem_inscricao_truncado: false };
        },
        async boards({ userId, campaignId }) {
            guard(userId, campaignId);
            return { gerado_em: new Date().toISOString(), resumo: { projetos: 1, restritos: 0, com_banca: 1, agendadas: 1, com_nota_final: 0, liberadas: 0, aprovacoes_registradas: 0, aprovados: 0, reprovados: 0, revogados: 0, nota_media: null, nota_minima: null, nota_maxima_obtida: null },
                projetos: [{ aluno: 'Ana Júlia Conceição', orientador: 'Orientadora fictícia', etapa: 'Etapa 1 · demonstração', estado_projeto: 'enviado_banca', banca: 'preparada', data_banca: null, local: null,
                    avaliacoes_confirmadas: 0, ausencias: 0, membros: 3, nota_final: null, nota_maxima: 10, casas_decimais: 1, liberada: null, situacao: null, aprovacao_registrada_em: null, versao_final_confirmada_em: null }] };
        },
        // F4-H: o próprio tempo de devolução (no banco, só o da conta do token; aqui, um número fictício fixo).
        async myTurnaround() {
            return { campanha: { nome: 'Campanha TCA 2026', estado: 'aberta' }, dias: 2.4, versoes: 6 };
        },
        async boardMinutes({ userId, campaignId, projectId }) {
            guard(userId, campaignId);
            if (projectId === ATA_PENDENTE) return { pronta: false, falta: 'avaliacoes_pendentes', presentes: 3, confirmadas: 2 };
            if (projectId !== ATA_PRONTA) throw new HttpError(404, 'ATA_PROJETO_NAO_ENCONTRADO', 'Este aluno não foi encontrado nesta campanha. Busque de novo.');
            return { pronta: true, gerado_em: new Date().toISOString(), campanha: { nome: 'Escolha de orientação · demonstração', codigo: '2026-TCA-DEMO' },
                aluno: 'Ana Júlia Conceição', tema: 'Água e cidade: o rio que passa pela escola', orientador: 'Orientadora fictícia', etapa: 'Etapa 1 · demonstração',
                agenda: { inicio: '2026-11-20T17:00:00.000Z', fim: '2026-11-20T18:00:00.000Z', local: 'Sala 12 (bloco B)', formato: 'presencial' },
                membros: [{ posicao: 'orientador', nome: 'Orientadora fictícia', estado: 'confirmada', nota: 8.5 },
                    { posicao: 'especialista', nome: 'Especialista fictícia', estado: 'confirmada', nota: 9 },
                    { posicao: 'terceiro', nome: 'Terceiro membro fictício', estado: 'confirmada', nota: 7.5 }],
                nota_final: 8.3, nota_maxima: 10, casas_decimais: 1, situacao: 'aprovado' };
        },
        async overview({ userId, campaignId }) {
            if (userId !== campaignDemoIds.coordinator) throw new HttpError(403, 'SGTCA_ACESSO_NEGADO', 'Sua conta não tem acesso a este relatório.');
            if (campaignId && campaignId !== campaignDemoIds.campaign && campaignId !== CAMPANHA_ANTERIOR) throw new HttpError(403, 'SGTCA_ACESSO_NEGADO', 'Sua conta não tem acesso a este relatório.');
            return demoOverview(campaignId);
        },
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

module.exports = { createDemoReportsService, createDemoMinutesSearch };
