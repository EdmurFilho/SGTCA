'use strict';

const { randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');

const ids = Object.freeze({
    student: '123e4567-e89b-42d3-a456-426614174008',
    campaign: '123e4567-e89b-42d3-a456-426614174009',
    offer: '123e4567-e89b-42d3-a456-426614174010',
    fullOffer: '123e4567-e89b-42d3-a456-426614174011',
    coordinator: '123e4567-e89b-42d3-a456-426614174013',
    cycle: '123e4567-e89b-42d3-a456-426614174014',
    class: '123e4567-e89b-42d3-a456-426614174015',
});

// F1-C: `extraOffers` (ofertas fictícias a mais, só na demonstração de revisão) e `presentation(idProfessor)` →
// { linha_interesse, foto_versao } (a apresentação cadastrada na tela Orientadores), como a 077 devolve.
function createDemoCampaignsService({ profiles, projects, eligibleUserIds, now = () => Date.now(), extraOffers = [], presentation = null }) {
    if (!Array.isArray(projects)) throw new TypeError('A demonstração exige sua tabela sintética de projetos.');
    const enrollments = new Map();
    const attempts = new Map();
    const eligibility = new Set([ids.class]);
    // A coordenação da prévia é uma concessão nominal. O papel legado
    // `admin` do perfil não concede, por si só, nenhuma ação de campanha.
    const campaignManagers = new Set([ids.coordinator]);
    const campaignState = { estado: 'aberta', abre_em: '2026-01-01T00:00:00.000Z', encerra_em: '2026-12-31T23:59:59.000Z' };
    const offers = new Map([
        [ids.offer, { id: ids.offer, id_etapa: '123e4567-e89b-42d3-a456-426614174012', id_professor: '123e4567-e89b-42d3-b456-426614174001', nome_professor: 'Orientadora sintética', area_interesse: 'Tecnologia e sociedade', capacidade: 1, ocupadas: 0 }],
        [ids.fullOffer, { id: ids.fullOffer, id_etapa: '123e4567-e89b-42d3-a456-426614174012', id_professor: '123e4567-e89b-42d3-a456-426614174006', nome_professor: 'Outro professor sintético', area_interesse: 'Educação e cidadania', capacidade: 1, ocupadas: 1 }],
    ]);
    for (const extra of extraOffers) offers.set(extra.id, { ...extra, demo: true });
    function profile(userId) {
        const profile = profiles.find(item => item.id === userId);
        if (!profile || profile.ativo !== true) {
            throw new HttpError(403, 'SGTCA_ATOR_NAO_AUTORIZADO', 'Sua conta não possui acesso ativo a esta campanha.');
        }
        return profile;
    }
    function actor(userId) {
        const found = profile(userId);
        if (found.funcao !== 'aluno' || !eligibleUserIds.has(userId)) {
            throw new HttpError(403, 'SGTCA_ATOR_NAO_AUTORIZADO', 'Sua conta não possui acesso ativo a esta campanha.');
        }
    }
    function coordinator(userId) {
        profile(userId);
        if (!campaignManagers.has(userId)) throw new HttpError(403, 'SGTCA_ATOR_NAO_AUTORIZADO', 'Sua conta não possui acesso administrativo a campanhas.');
    }
    function requireCampaign(campaignId) {
        if (campaignId !== ids.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
    }
    const timestamp = () => new Date(now()).toISOString();
    const effectiveState = () => {
        if (!['agendada', 'aberta'].includes(campaignState.estado)) return campaignState.estado;
        if (now() < Date.parse(campaignState.abre_em)) return 'agendada';
        return now() >= Date.parse(campaignState.encerra_em) ? 'encerrada' : 'aberta';
    };
    const campaign = () => ({ id: ids.campaign, codigo: '2026-TCA-DEMO', nome: 'Escolha de orientação · demonstração', ...campaignState, estado: effectiveState(), acoes: { consultar: true } });
    const enrollmentDto = (item, replay) => ({ id_inscricao: item.id_inscricao, id_oferta: item.id_oferta,
        id_projeto: item.id_projeto, confirmada_em: item.confirmada_em, replay, agora_servidor: timestamp() });
    const workspaceUnavailable = item => {
        if (projects.some(project => project.id_inscricao_campanha === item.id_inscricao)) {
            throw new HttpError(409, 'SGTCA_WORKSPACE_INDISPONIVEL', 'A intervenção está indisponível para esta inscrição. Procure a coordenação.');
        }
    };
    const apresentacao = id => { const a = presentation ? presentation(id) : null; return { linha_interesse: a?.linha_interesse ?? null, foto_versao: a?.foto_versao ?? null }; };
    const offerDto = offer => ({ id: offer.id, id_etapa: offer.id_etapa, id_professor: offer.id_professor, nome_professor: offer.nome_professor, area_interesse: offer.area_interesse, capacidade: offer.capacidade, vagas_restantes: offer.capacidade - offer.ocupadas, ...apresentacao(offer.id_professor) });
    return Object.freeze({
        async list({ userId }) {
            const found = profile(userId);
            const manages = campaignManagers.has(userId);
            if (!manages) actor(userId);
            return { agora_servidor: timestamp(), campanhas: [{ ...campaign(), id_ciclo: ids.cycle, acoes: manages ? { consultar: true, gerenciar: true, intervir: true } : { consultar: true } }] };
        },
        async get({ userId, campaignId }) {
            actor(userId);
            if (campaignId !== ids.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
            const inscricao = enrollments.get(userId) || null;
            return { ...campaign(), agora_servidor: timestamp(), elegivel: true,
                inscricao: inscricao ? { ...inscricao, id: inscricao.id_inscricao } : null,
                ofertas: [...offers.values()].map(offerDto), acoes: { inscrever: !inscricao && effectiveState() === 'aberta', gerenciar: false, intervir: false } };
        },
        // F1-C (077): leitura leve das vagas, com a mesma guarda da consulta completa.
        async getVacancies({ userId, campaignId }) {
            actor(userId);
            if (campaignId !== ids.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
            const inscricao = enrollments.get(userId) || null;
            return { id: ids.campaign, estado: effectiveState(), abre_em: campaignState.abre_em, encerra_em: campaignState.encerra_em, agora_servidor: timestamp(),
                inscricao_estado: inscricao ? inscricao.estado : null,
                ofertas: [...offers.values()].map(o => ({ id: o.id, capacidade: o.capacidade, vagas_restantes: o.capacidade - o.ocupadas })).sort((a, b) => a.id.localeCompare(b.id)) };
        },
        async enroll({ userId, campaignId, offerId, clientRequestId }) {
            actor(userId);
            if (campaignId !== ids.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
            const attemptKey = `${userId}:${clientRequestId}`;
            const previous = attempts.get(attemptKey);
            if (previous) {
                if (previous.estado === 'cancelada' || previous.cancelada_em) throw new HttpError(409, 'SGTCA_INSCRICAO_JA_CANCELADA', 'A inscrição desta tentativa foi cancelada.');
                if (previous.id_oferta !== offerId) throw new HttpError(409, 'SGTCA_INSCRICAO_EXISTENTE', 'A chave desta tentativa já foi usada para outra oferta.');
                const project = projects.find(item => item.id === previous.id_projeto && item.id_aluno === userId
                    && item.id_inscricao_campanha === previous.id_inscricao);
                if (!project) throw new HttpError(409, 'SGTCA_WORKSPACE_INCONSISTENTE', 'Projeto indisponível.');
                return enrollmentDto(previous, true);
            }
            if (enrollments.has(userId)) throw new HttpError(409, 'SGTCA_INSCRICAO_EXISTENTE', 'Já existe uma inscrição nesta campanha.');
            const offer = offers.get(offerId);
            if (!offer) throw new HttpError(409, 'SGTCA_OFERTA_INVALIDA', 'A oferta selecionada não é válida.');
            if (projects.some(item => item.id_aluno === userId && item.id_ciclo === ids.cycle && item.id_etapa === offer.id_etapa)) {
                throw new HttpError(409, 'SGTCA_INSCRICAO_EXISTENTE', 'Já existe um projeto nesta etapa e ciclo.');
            }
            if (effectiveState() !== 'aberta') throw new HttpError(409, 'SGTCA_CAMPANHA_FECHADA', 'A campanha está encerrada.');
            if (!offer.demo && !profiles.some(item => item.id === offer.id_professor && item.ativo === true && item.funcao === 'professor')) {
                throw new HttpError(409, 'SGTCA_OFERTA_INVALIDA', 'A oferta selecionada não é válida.');
            }
            if (offer.ocupadas >= offer.capacidade) throw new HttpError(409, 'SGTCA_VAGAS_ESGOTADAS', 'As vagas desta oferta se esgotaram.');
            const result = { id_inscricao: randomUUID(), id_oferta: offerId, id_projeto: randomUUID(), estado: 'confirmada', confirmada_em: timestamp(), cancelada_em: null };
            // Commit sintético síncrono: nenhuma espera entre workspace, vaga e
            // inscrição. Não constitui evidência de transação PostgreSQL real.
            projects.push({ id: result.id_projeto, id_aluno: userId, id_professor: offer.id_professor,
                id_inscricao_campanha: result.id_inscricao, id_ciclo: ids.cycle, id_etapa: offer.id_etapa,
                tema_proposto: null, status: 'inscrito', criado_em: result.confirmada_em, atualizado_em: result.confirmada_em });
            offer.ocupadas += 1;
            enrollments.set(userId, result); attempts.set(attemptKey, result);
            return enrollmentDto(result, false);
        },
        async getAdministration({ userId, campaignId }) {
            coordinator(userId);
            if (campaignId !== ids.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
            return { ...campaign(), id_ciclo: ids.cycle, agora_servidor: timestamp(),
                elegibilidades: [...eligibility].map(id_turma => ({ id_turma, codigo: '3A-DEMO', nome: '3º A · demonstração', id_etapa: '123e4567-e89b-42d3-a456-426614174012' })),
                ofertas: [...offers.values()].map(offer => ({ ...offerDto(offer), ocupadas: offer.ocupadas, ativa: true })),
                inscricoes: [...enrollments.entries()].map(([id_aluno, item]) => ({ id: item.id_inscricao, id_aluno, id_oferta: item.id_oferta, estado: item.estado, confirmada_em: item.confirmada_em, cancelada_em: item.cancelada_em, id_turma: ids.class })),
                acoes: { gerenciar: true, intervir: true } };
        },
        // F2-H (089): abertura ao vivo da coordenação. Na demonstração, além das inscrições feitas aqui, as ofertas fictícias
        // a mais (extraOffers) já trazem ocupação: elas entram como inscrições sintéticas espalhadas nos últimos minutos.
        async getOpeningLive({ userId, campaignId }) {
            coordinator(userId); requireCampaign(campaignId);
            const agora = now(), minuto = Math.floor(agora / 60000) * 60000;
            const feitas = [...enrollments.values()].map(item => Date.parse(item.confirmada_em));
            const lista = [...offers.values()];
            lista.filter(o => o.demo).forEach((o, k) => { for (let i = 0; i < o.ocupadas; i++) feitas.push(agora - ((k * 3 + i * 7) % 11) * 60000 - 9000 * (i % 5)); });
            const por_minuto = Array.from({ length: 12 }, (_, i) => { const m = minuto - (11 - i) * 60000; return { minuto: new Date(m).toISOString(), inscricoes: feitas.filter(t => t >= m && t < m + 60000).length }; });
            const ofertas = lista.map(o => ({ id: o.id, professor: o.nome_professor, etapa: 'Etapa de demonstração', capacidade: o.capacidade, ocupadas: o.ocupadas,
                vagas_restantes: Math.max(0, o.capacidade - o.ocupadas), visivel: true, ultima_em: o.ocupadas ? new Date(agora - 90000).toISOString() : null,
                esgotou_em: o.ocupadas >= o.capacidade ? new Date(agora - 90000).toISOString() : null })).sort((a, b) => a.professor.localeCompare(b.professor, 'pt-BR'));
            const soma = k => ofertas.reduce((t, o) => t + o[k], 0), inscritos = enrollments.size + lista.filter(o => o.demo).reduce((t, o) => t + o.ocupadas, 0);
            const elegiveis = Math.max(inscritos, 40);
            return { id: ids.campaign, codigo: '2026-TCA-DEMO', nome: 'Escolha de orientação · demonstração', estado: effectiveState(), abre_em: campaignState.abre_em, encerra_em: campaignState.encerra_em,
                agora_servidor: timestamp(), por_minuto, ofertas,
                totais: { ofertas: ofertas.length, capacidade: soma('capacidade'), ocupadas: soma('ocupadas'), vagas_restantes: soma('vagas_restantes'),
                    ofertas_esgotadas: ofertas.filter(o => o.vagas_restantes === 0).length, elegiveis, sem_inscricao: elegiveis - inscritos, inscritos,
                    ultima_em: feitas.length ? new Date(Math.max(...feitas)).toISOString() : null } };
        },
        async getCatalog({ userId, cycleId }) {
            coordinator(userId);
            if (cycleId !== ids.cycle) throw new HttpError(404, 'SGTCA_CICLO_NAO_ENCONTRADO', 'Ciclo não encontrado.');
            return { ciclo: { id: ids.cycle, codigo: '2026-DEMO', nome: 'Ciclo 2026 · demonstração' }, unidades: [], etapas: [], turmas: [{ id: ids.class, codigo: '3A-DEMO', nome: '3º A · demonstração' }], alunos: [], professores: [] };
        },
        async configure({ userId, campaignId, state, opensAt, closesAt }) {
            coordinator(userId);
            if (campaignId !== ids.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
            Object.assign(campaignState, { estado: state, abre_em: opensAt, encerra_em: closesAt });
            return { id: ids.campaign, ...campaignState, atualizado_em: timestamp() };
        },
        async defineEligibility({ userId, campaignId, classId }) {
            coordinator(userId);
            if (campaignId !== ids.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
            eligibility.add(classId); return classId;
        },
        async saveOffer({ userId, campaignId, stageId, professorId, professorDisplayName, capacity, interestArea }) {
            coordinator(userId);
            if (campaignId !== ids.campaign) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Campanha não encontrada.');
            const id = randomUUID();
            offers.set(id, { id, id_etapa: stageId, id_professor: professorId, nome_professor: professorDisplayName, area_interesse: interestArea, capacidade: capacity, ocupadas: 0 });
            return id;
        },
        async cancel({ userId, campaignId, enrollmentId }) {
            coordinator(userId);
            requireCampaign(campaignId);
            const entry = [...enrollments.entries()].find(([, item]) => item.id_inscricao === enrollmentId);
            if (!entry) throw new HttpError(404, 'SGTCA_INSCRICAO_NAO_ENCONTRADA', 'Inscrição não encontrada.');
            const item = entry[1];
            workspaceUnavailable(item);
            if (item.estado === 'cancelada' || item.cancelada_em) throw new HttpError(409, 'SGTCA_INSCRICAO_JA_CANCELADA', 'A inscrição já foi cancelada.');
            const current = offers.get(item.id_oferta);
            if (!current || current.ocupadas < 1) throw new HttpError(409, 'SGTCA_CONTADOR_INCONSISTENTE', 'A ocupação da oferta está inconsistente.');
            item.estado = 'cancelada'; item.cancelada_em = timestamp(); current.ocupadas -= 1;
            return enrollmentId;
        },
        async reassign({ userId, campaignId, enrollmentId, newOfferId }) {
            coordinator(userId);
            requireCampaign(campaignId);
            const entry = [...enrollments.entries()].find(([, item]) => item.id_inscricao === enrollmentId);
            const target = offers.get(newOfferId);
            if (!entry) throw new HttpError(404, 'SGTCA_INSCRICAO_NAO_ENCONTRADA', 'Inscrição não encontrada.');
            const item = entry[1];
            workspaceUnavailable(item);
            if (item.estado === 'cancelada' || item.cancelada_em) throw new HttpError(409, 'SGTCA_INSCRICAO_JA_CANCELADA', 'Inscrição cancelada não pode ser reatribuída.');
            if (item.id_oferta === newOfferId) throw new HttpError(409, 'SGTCA_OFERTA_INALTERADA', 'A inscrição já pertence a esta oferta.');
            if (!target || target.ocupadas >= target.capacidade) throw new HttpError(409, 'SGTCA_VAGAS_ESGOTADAS', 'As vagas desta oferta se esgotaram.');
            const current = offers.get(item.id_oferta);
            if (!current || current.ocupadas < 1) throw new HttpError(409, 'SGTCA_CONTADOR_INCONSISTENTE', 'A ocupação da oferta está inconsistente.');
            current.ocupadas -= 1; target.ocupadas += 1;
            Object.assign(item, { id_oferta: newOfferId, estado: 'confirmada', cancelada_em: null });
            return { id_inscricao: enrollmentId, id_oferta: newOfferId, atualizada_em: timestamp() };
        },
        async createCycle({ userId }) { coordinator(userId); throw new HttpError(503, 'DEMO_CATALOG_MUTATION_UNAVAILABLE', 'A criação de catálogo não está disponível nesta demonstração.'); },
        async createUnit({ userId }) { coordinator(userId); throw new HttpError(503, 'DEMO_CATALOG_MUTATION_UNAVAILABLE', 'A criação de catálogo não está disponível nesta demonstração.'); },
        async createStage({ userId }) { coordinator(userId); throw new HttpError(503, 'DEMO_CATALOG_MUTATION_UNAVAILABLE', 'A criação de catálogo não está disponível nesta demonstração.'); },
        async createClass({ userId }) { coordinator(userId); throw new HttpError(503, 'DEMO_CATALOG_MUTATION_UNAVAILABLE', 'A criação de catálogo não está disponível nesta demonstração.'); },
        async createMembership({ userId }) { coordinator(userId); throw new HttpError(503, 'DEMO_CATALOG_MUTATION_UNAVAILABLE', 'A criação de catálogo não está disponível nesta demonstração.'); },
        async createCampaign({ userId }) { coordinator(userId); throw new HttpError(503, 'DEMO_CATALOG_MUTATION_UNAVAILABLE', 'A criação de catálogo não está disponível nesta demonstração.'); },
    });
}

module.exports = { createDemoCampaignsService, campaignDemoIds: ids };
