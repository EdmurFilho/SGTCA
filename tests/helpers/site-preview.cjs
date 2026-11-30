'use strict';

// Servidor de demonstração local e sintético. Não carrega dotenv, .env, Supabase
// ou qualquer outro serviço externo. As rotas de domínio usam o serviço real.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { createApp } = require('../../src/app');
const { HttpError } = require('../../src/errors');
const { securityHeaders } = require('../../src/middleware/security-headers');
const { createSgtcaService } = require('./session-rpc-memory.cjs');
const { createMemoryAdmin, ids } = require('./active-accounts-admin.cjs');
const { createMessageMemory } = require('./message-history-memory.cjs');
const { managerId, createAccessAdminMemory } = require('./access-admin-memory.cjs');
const { createDemoCampaignsService, campaignDemoIds } = require('./campaigns-preview.cjs');
const { createDemoReportsService, createDemoMinutesSearch } = require('./reports-preview.cjs');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 4317;
const PASSWORD = 'SgtcaTeste2026!';
const SESSION_MS = 60 * 60 * 1000;
const USERS = new Map([
    ['aluno@example.test', ids.student],
    ['campanha@example.test', campaignDemoIds.student],
    ['outro@example.test', ids.otherStudent],
    ['coordenacao@example.test', campaignDemoIds.coordinator],
    ['orientadora@example.test', ids.professor],
    ['acessos@example.test', managerId],
]);

// F4-A: busca da paleta na demonstração, com dados fictícios e a mesma divisão por perfil do banco (migração 101):
// orientadora acha os próprios orientandos; coordenação acha projetos e contas (na demonstração ela também gerencia contas);
// aluno não acha ninguém. O serviço real confere o formato e monta o endereço de cada tela.
function paletteDemo() {
    const { createPaletteSearchService, normalize } = require('../../src/services/palette-search-service');
    const id = n => `123e4567-e89b-42d3-a456-4266141749${String(n).padStart(2, '0')}`;
    const camp = campaignDemoIds.campaign;
    const porConta = new Map([
        [ids.professor, [{ tipo: 'orientando', id: id(1), rotulo: 'Bruna Prado', detalhe: 'Energia solar em escolas públicas' },
            { tipo: 'orientando', id: id(2), rotulo: 'Bruno Teixeira', detalhe: 'Tema ainda não proposto' }]],
        [campaignDemoIds.coordinator, [{ tipo: 'projeto', id: id(3), rotulo: 'Bruna Prado', detalhe: 'Orientação: Profa. Helena · Campanha TCA 2026', campanha: camp },
            { tipo: 'projeto', id: id(4), rotulo: 'Bruno Teixeira', detalhe: 'Orientação: Prof. Renato · Campanha TCA 2026', campanha: camp },
            { tipo: 'conta', id: id(5), rotulo: 'Bruna Prado', detalhe: 'Estudante · br***@example.test' },
            { tipo: 'conta', id: id(6), rotulo: 'Bruno Teixeira', detalhe: 'Estudante · Desativada · br***@example.test' }]],
    ]);
    const gateway = { async withActor(actor, fn) {
        return fn({ async query(_sql, [q, limite]) {
            const achados = (porConta.get(actor.userId) || []).filter(i => normalize(`${i.rotulo} ${i.detalhe}`).includes(normalize(q)));
            return { rows: [{ r: { itens: achados.slice(0, limite), mais: achados.length > limite } }] };
        } });
    } };
    return createPaletteSearchService({ gateway });
}

const SILENT_LOGGER = Object.freeze({ log() {}, info() {}, warn() {}, error() {} });
const PAGE_FILES = new Map([
    ['/', 'index.html'], ['/index.html', 'index.html'], ['/home', 'inicio.html'],
    ['/project', 'dashboard_aluno.html'], ['/teacher', 'dashboard_professor.html'],
    ['/review', 'revisao_versao.html'], ['/advisor-review', 'revisao_orientador.html'], ['/messages', 'mensagens.html'],
    ['/notifications', 'notificacoes.html'],
    ['/campaigns', 'campanhas.html'],
    ['/campaign-admin', 'coordenacao_campanhas.html'],
    ['/archive', 'acervo.html'],
    ['/archive-admin', 'acervo.html'],
    ['/board-admin', 'coordenacao_bancas.html'],
    ['/my-boards', 'minhas_bancas.html'],
    ['/board-evaluation', 'avaliacao_banca.html'], // F3-C
    ['/calendar', 'calendario.html'],
    ['/access-admin', 'gestao_acessos.html'],
    ['/orientadores', 'orientadores.html'], // F1-B
    ['/projects-admin', 'projetos.html'], ['/deadline-admin', 'prazos.html'], // F2-E
    ['/campaign-live', 'abertura_ao_vivo.html'], // F2-H
    ['/comunicados', 'comunicados.html'], // F2-G
    ['/campaign-new', 'coordenacao_nova_campanha.html'], // F2-B
    ['/accounts', 'contas.html'], // F3-A
]);

const DEMO_BANNER = `<div role="status" style="position:relative;z-index:9999;padding:.65rem 1rem;background:#f5c542;color:#241b00;text-align:center;font:700 14px/1.35 system-ui,sans-serif">DEMONSTRAÇÃO LOCAL · dados fictícios em memória · alterações são perdidas ao encerrar · documentos indisponíveis</div>`;

const AUTH_SHIM = `'use strict';
(() => {
  const key = 'sgtca-demo-session-v1';
  const stored = () => { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } };
  const save = value => { if (value) sessionStorage.setItem(key, JSON.stringify(value)); else sessionStorage.removeItem(key); };
  async function call(path, options) {
    const response = await fetch(path, { ...options, cache: 'no-store' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return { data: { session: null }, error: { message: payload.error || 'Não foi possível autenticar.' } };
    return { data: payload.data, error: null };
  }
  window.supabase = { createClient() { return { auth: {
    async signInWithPassword(credentials) {
      const result = await call('/api/demo-auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(credentials) });
      if (!result.error) save(result.data.session);
      return result;
    },
    async getSession() {
      const session = stored();
      if (!session || Date.parse(session.expires_at) <= Date.now()) { save(null); return { data: { session: null }, error: null }; }
      return { data: { session }, error: null };
    },
    onAuthStateChange(callback) { return { data: { subscription: { unsubscribe() {} } } }; },
    async signOut() {
      const session = stored();
      if (session?.access_token) await call('/api/demo-auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + session.access_token } });
      save(null); return { error: null };
    }
  } }; } };
})();`;

function enrichMemory(memory) {
    const { tables, client } = memory;
    const professor = tables.usuarios.find(row => row.id === ids.professor);
    const student = tables.usuarios.find(row => row.id === ids.student);
    tables.usuarios.push({ id: campaignDemoIds.student, nome: 'Aluno de campanha', email: 'campanha@example.test', funcao: 'aluno', ativo: true });
    tables.usuarios.push({ id: campaignDemoIds.coordinator, nome: 'Coordenação sintética', email: 'coordenacao@example.test', funcao: 'admin', ativo: true });
    Object.assign(tables.projetos_tca[0], {
        usuarios_professor: { nome: professor.nome },
        aluno_info: { nome: student.nome, email: student.email },
    });
    // A prévia não possui Storage: não anuncie um arquivo inexistente como
    // disponível. Upload e download continuam recusados explicitamente com 503.
    tables.versoes_projeto.length = 0;
    Object.assign(tables.notificacoes[0], {
        tipo: 'aviso', link: '/project', criado_em: '2026-09-10T13:05:00Z',
        titulo: 'Aviso de demonstração', corpo: 'Este aviso contém somente dados fictícios.',
    });

    const baseRpc = client.rpc.bind(client);
    client.rpc = async (name, args) => {
        const result = await baseRpc(name, args);
        if (result.error) return result;
        if (name === 'alterar_tema_projeto') {
            tables.projetos_tca[0].tema_proposto = args.p_tema;
            result.data = { ...result.data, tema_proposto: args.p_tema };
        }
        if (name === 'enviar_projeto_banca') tables.projetos_tca[0].status = 'enviado_banca';
        if (name === 'marcar_leitura_canal') {
            const existing = tables.leituras_canal.find(row => row.id_usuario === args.p_id_usuario && row.id_projeto === args.p_id_projeto);
            if (existing) existing.lido_ate = args.p_lido_ate;
            else tables.leituras_canal.push({ id_usuario: args.p_id_usuario, id_projeto: args.p_id_projeto, lido_ate: args.p_lido_ate });
        }
        return result;
    };
    return memory;
}

// UI-MENSAGENS-2: mais dois orientandos fictícios da orientadora de demonstração, cada um com a sua conversa, para a lista
// de conversas da página de Mensagens. Só na demonstração com reviewDemo; nomes, temas e mensagens são sintéticos.
function seedConversationsDemo(memory, now) {
    const { tables } = memory;
    const at = minutes => new Date(now() - minutes * 60000).toISOString();
    for (const [nome, email, tema, mensagens] of [
        ['Bruno Sintético', 'bruno@example.test', 'Leitura literária nos anos finais: clubes de leitura e mediação', [[0, 'Professora, posso trocar o capítulo 2 de lugar com o 3?', 95]]],
        ['Carla Sintética', 'carla@example.test', 'Robótica com sucata como apoio ao ensino de frações no 6º ano do ensino fundamental', [[1, 'Carla, li a versão nova. Ficou bem melhor a introdução.', 60 * 26], [0, 'Obrigada! Vou ajustar as referências até sexta.', 60 * 25]]],
    ]) {
        const aluno = randomUUID(), projeto = randomUUID();
        tables.usuarios.push({ id: aluno, nome, email, funcao: 'aluno', ativo: true });
        tables.projetos_tca.push({ id: projeto, id_aluno: aluno, id_professor: ids.professor, status: 'em_producao', tema_proposto: tema });
        for (const [doProfessor, conteudo, minutos] of mensagens) tables.mensagens_projeto.push({ id: randomUUID(), id_projeto: projeto, enviado_por: doProfessor ? ids.professor : aluno, conteudo, criado_em: at(minutos) });
    }
}

function createDemoApp({ port = DEFAULT_PORT, logger = SILENT_LOGGER, now = () => Date.now(), reviewDemo = false, orientadorDemo = false, compareDemo = false, guiaDemo = false } = {}) {
    const memory = enrichMemory(createMemoryAdmin());
    memory.tables.usuarios.push({ id: managerId, nome: 'Gestora de acessos sintética', email: 'acessos@example.test', funcao: 'admin', ativo: true });
    const accessAdmin = createAccessAdminMemory(memory.tables.usuarios);
    const permissionsService = accessAdmin.service;
    const sessions = new Map();
    memory.client.auth.getUser = async token => {
        const session = sessions.get(token);
        if (!session || session.expiresAt <= now()) {
            sessions.delete(token);
            return { data: { user: null }, error: { message: 'Sessão de demonstração inválida ou expirada.' } };
        }
        return { data: { user: { id: session.userId, email: session.email } }, error: null };
    };

    // Adaptador sintético da seleção contextual. Não executa SQL nem se conecta
    // a banco; sua autorização não constitui evidência da função PostgreSQL.
    const { resolveProjectMemory, dashboardProjectMemory } = require('./project-context-memory.cjs');
    const messageMemory=createMessageMemory(memory);
    const postgresGateway = { async withActor({ userId }, operation) {
        const actor = memory.tables.usuarios.find(row => row.id === userId);
        if (actor?.ativo !== true || !['aluno','professor'].includes(actor.funcao)) throw new HttpError(403, 'PROJETO_NAO_AUTORIZADO', 'Projeto indisponível.');
        return operation({ async query(sql, values) {
            if(sql.includes('listar_canais_mensagens')||sql.includes('listar_mensagens_canal')||sql.includes('confirmar_leitura_canal')||sql.includes('modelo_canal_mensagens')||sql.includes('enviar_mensagem_canal'))return messageMemory.query(userId,sql,values);
            if (sql.includes('consultar_perfil_orientador') || sql.includes('listar_projetos_orientados')) {
                if (actor.funcao !== 'professor') throw new HttpError(403,'PROJETO_NAO_AUTORIZADO','Projeto indisponível.');
                if (sql.includes('consultar_perfil_orientador')) return { rows: [{ nome: actor.nome }] };
                return { rows: memory.tables.projetos_tca.filter(row => row.id_professor === userId
                    && !memory.state?.deniedProjectIds?.includes(row.id) && ['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos'].includes(row.status)
                    && (!values[1] || row.id > values[1])).sort((a,b) => a.id.localeCompare(b.id)).slice(0,values[0])
                    .map(row => ({id_projeto:row.id,tema:row.tema_proposto,estado:row.status,aluno_nome:memory.tables.usuarios.find(user => user.id === row.id_aluno)?.nome || null})) };
            }
            if(actor.funcao!=='aluno')throw new HttpError(403, 'PROJETO_NAO_AUTORIZADO', 'Projeto indisponível.');
            const owned = memory.tables.projetos_tca.filter(row => row.id_aluno === userId);
            if (sql.includes('listar_projetos_proprios')) return { rows: owned.filter(row => !values[1] || row.id > values[1]).sort((a,b) => a.id.localeCompare(b.id)).slice(0,values[0]).map(row => ({ id_projeto: row.id, tema: row.tema_proposto, estado: row.status, orientador_nome: memory.tables.usuarios.find(item => item.id === row.id_professor)?.nome || null })) };
            if (sql.includes('consultar_projeto_proprio')) return dashboardProjectMemory(memory,userId,values[0]);
            if (sql.includes('resolver_projeto_proprio')) return resolveProjectMemory(memory,userId,values[0]);
            const project = owned.find(row => row.id === values[0]);
            if (!project) throw new HttpError(403, 'PROJETO_NAO_AUTORIZADO', 'Projeto indisponível.');
            if (sql.includes('alterar_tema_projeto_contextual')) {
                if (!['inscrito','em_producao'].includes(project.status)) throw new HttpError(409, 'PROJETO_ESTADO_INVALIDO', 'Tema indisponível.');
                project.tema_proposto = values[1];
            } else if (!sql.includes('resolver_projeto_proprio')) throw new Error('Operação contextual não simulada.');
            return { rows: [structuredClone(project)] };
        } });
    } };
    const realService = createSgtcaService({ supabaseAdmin: memory.client, documentBucket: 'demo-disabled', postgresGateway });
    const unavailable = async () => { throw new HttpError(503, 'DEMO_DOCUMENTS_UNAVAILABLE', 'Documentos não são armazenados nesta demonstração local.'); };
    const service = Object.create(realService);
    service.uploadStudentVersion = unavailable;
    service.createStudentVersionDownload = unavailable;
    service.createProfessorVersionDownload = unavailable;
    service.createStudentVersionPreview = unavailable;
    service.createProfessorVersionPreview = unavailable;
    if (reviewDemo) require('./advisor-review-preview.cjs').configureReviewDemo({ memory, service, ids, now, compareDemo });
    if (reviewDemo) seedConversationsDemo(memory, now); // UI-MENSAGENS-2: a orientadora fictícia passa a ter 3 conversas
    if (guiaDemo) require('./first-access-preview.cjs').configureFirstAccessDemo({ service, now }); // F4-D: primeiro acesso guiado (opt-in)
    // F2-G: comunicado (Início e página Comunicados) e lembrete de inscrição (Relatórios), fictícios e em memória.
    require('./coordination-notices-preview.cjs').configureCoordinationNoticesDemo({ service, coordinator: campaignDemoIds.coordinator, now,
        campaign: { id: campaignDemoIds.campaign, nome: 'Escolha de orientação · demonstração', codigo: '2026-TCA-DEMO', encerra_em: '2026-12-31T23:59:59.000Z' },
        students: [ids.student, campaignDemoIds.student, ids.otherStudent], professors: [ids.professor] });
    const baseNavigation = realService.getMyNavigation.bind(realService);
    service.getMyNavigation = async input => {
        const navigation = await baseNavigation(input);
        if (input.userId === campaignDemoIds.coordinator) navigation.itens = [];
        return navigation;
    };
    let advisorPhotosDemo = null; // F1-C: preenchido abaixo, lido só quando a inscrição consulta
    const demoCampaigns = createDemoCampaignsService({
        profiles: memory.tables.usuarios,
        projects: memory.tables.projetos_tca,
        eligibleUserIds: new Set([campaignDemoIds.student, ids.otherStudent]),
        now,
        // F1-C: na demonstração de revisão, os orientadores fictícios da tela Orientadores entram na inscrição com foto e linha.
        ...(reviewDemo ? require('./enrollment-demo.cjs').enrollmentDemoOptions(() => advisorPhotosDemo) : {}),
    });
    // F1-J: lista de conferência (só na demonstração com revisão); o serviço de campanhas da demo é congelado, então é estendido numa cópia.
    const campaignsService = reviewDemo ? require('./checklist-preview.cjs').configureChecklistDemo({ service, campaignsService: demoCampaigns }) : demoCampaigns;
    const archiveItems = Object.freeze([
        Object.freeze({ id: '723e4567-e89b-42d3-a456-426614174001', title: 'Captação de água da chuva na escola', theme: 'Sustentabilidade e recursos hídricos', abstract: 'Pesquisa fictícia sobre reúso de água em ambiente escolar.', keywords: ['água', 'sustentabilidade'], year: 2024, area: 'Ciências da Natureza', authors: ['Estudante fictício A'], advisor: 'Orientador fictício A' }),
        Object.freeze({ id: '723e4567-e89b-42d3-a456-426614174002', title: 'Memória cultural do bairro', theme: 'História oral e identidade local', abstract: 'Pesquisa fictícia sobre relatos e memória da comunidade.', keywords: ['memória', 'história'], year: 2023, area: 'Ciências Humanas', authors: ['Estudante fictício B'], advisor: 'Orientadora fictícia B' }),
    ]);
    // F3-E: mais trabalhos fictícios para os filtros com contagem, a ordenação e a gaveta (só na pesquisa nova e no detalhe).
    const archiveExtra = Object.freeze([
        ...[['Hortas verticais em apartamentos pequenos', 2025, 'Ciências da Natureza', 'Marina Tavares', 'Helena Brandão'],
            ['O que os memes dizem sobre as eleições', 2025, 'Linguagens', 'Caio Mendonça', 'Darlene Couto'],
            ['A matemática escondida nas rifas da quermesse', 2024, 'Matemática', 'Rafaela Lins', 'Otávio Siqueira'],
            ['Quando o rio secou: memórias de moradores', 2024, 'Ciências Humanas', 'Gustavo Paiva', 'Renato Vasques'],
            ['Gírias de torcida na sala de aula', 2022, 'Linguagens', 'Pedro Haddad', 'Darlene Couto']].map(([title, year, area, author, advisor], i) =>
            Object.freeze({ id: `723e4567-e89b-42d3-a456-42661417410${i}`, title, theme: `Tema de ${title}`, abstract: `Resumo fictício de ${title}. Medimos, entrevistamos e comparamos para entender o assunto.`,
                keywords: ['fictício', 'acervo'], year, area, authors: [author], advisor })),
    ]);
    const archiveAll = Object.freeze([...archiveItems, ...archiveExtra]);
    const archiveDrafts = [];
    function requireArchiveCoordinator(userId) {
        if (userId !== campaignDemoIds.coordinator) throw new HttpError(403, 'ARCHIVE_FORBIDDEN', 'Sua conta não pode catalogar trabalhos.');
    }
    const archiveService = Object.freeze({
        async list({ query, year, area, page }) {
            const term = query.toLocaleLowerCase('pt-BR');
            const filtered = archiveItems.filter(item => (!term || `${item.title} ${item.theme}`.toLocaleLowerCase('pt-BR').includes(term))
                && (!year || item.year === year) && (!area || item.area.toLocaleLowerCase('pt-BR').includes(area.toLocaleLowerCase('pt-BR'))));
            return { items: page === 1 ? filtered : [], page, totalPages: Math.max(1, Math.ceil(filtered.length / 20)), total: filtered.length };
        },
        // F3-E: filtros múltiplos e contagem por opção, como a função do banco (cada grupo conta com os outros filtros).
        async search({ query, years, areas, advisor, order, page }) {
            const term = query.toLocaleLowerCase('pt-BR');
            const base = archiveAll.filter(item => !term || `${item.title} ${item.theme}`.toLocaleLowerCase('pt-BR').includes(term));
            const fit = (item, skip) => (skip === 'years' || !years.length || years.includes(item.year)) && (skip === 'areas' || !areas.length || areas.includes(item.area))
                && (skip === 'advisors' || !advisor || item.advisor === advisor);
            const facet = (key, skip, values) => [...new Set([...base.map(i => i[key]), ...values])].map(value => ({ value, count: base.filter(i => i[key] === value && fit(i, skip)).length }));
            const selected = base.filter(item => fit(item));
            selected.sort((a, b) => order === 'titulo' ? a.title.localeCompare(b.title, 'pt-BR') : b.year - a.year || a.title.localeCompare(b.title, 'pt-BR'));
            const total = selected.length;
            return { items: selected.slice((page - 1) * 20, page * 20), page, totalPages: Math.ceil(total / 20), total,
                facets: { years: facet('year', 'years', years).sort((a, b) => b.value - a.value), areas: facet('area', 'areas', areas).sort((a, b) => a.value.localeCompare(b.value, 'pt-BR')),
                    advisors: facet('advisor', 'advisors', advisor ? [advisor] : []).sort((a, b) => a.value.localeCompare(b.value, 'pt-BR')) },
                overall: { total: archiveAll.length, firstYear: Math.min(...archiveAll.map(i => i.year)), lastYear: Math.max(...archiveAll.map(i => i.year)) } };
        },
        async get({ id }) {
            const item = archiveAll.find(entry => entry.id === id);
            if (!item) throw new HttpError(404, 'ARCHIVE_ITEM_NOT_FOUND', 'Trabalho não encontrado no acervo.');
            return item;
        },
        async listAdministration({ userId, query, year, area, page }) {
            requireArchiveCoordinator(userId);
            const term = (query || '').toLocaleLowerCase('pt-BR');
            const region = (area || '').toLocaleLowerCase('pt-BR');
            const filtered = archiveDrafts.filter(item => (!term || `${item.title} ${item.theme} ${item.sourceReference}`.toLocaleLowerCase('pt-BR').includes(term))
                && (!year || item.year === year) && (!region || (item.area || '').toLocaleLowerCase('pt-BR').includes(region)));
            const start = (page - 1) * 20;
            return { items: filtered.slice(start, start + 20), page, totalPages: Math.max(1, Math.ceil(filtered.length / 20)), total: filtered.length };
        },
        async createDraft({ userId, record }) {
            requireArchiveCoordinator(userId);
            if (archiveDrafts.some(item => item.sourceReference === record.originRef)) throw new HttpError(409, 'ARCHIVE_REFERENCE_EXISTS', 'Esta referência já foi catalogada.');
            const { originRef, ...fields } = record;
            const item = { ...fields, sourceReference: originRef, id: randomUUID(), state: 'rascunho' };
            archiveDrafts.unshift(item);
            return item;
        },
        async createDraftBatch({ userId, records }) {
            requireArchiveCoordinator(userId);
            if (records.some(record => archiveDrafts.some(item => item.sourceReference === record.originRef))) {
                throw new HttpError(409, 'ARCHIVE_REFERENCE_EXISTS', 'Uma referência do lote já foi catalogada.');
            }
            const created = records.map(record => {
                const { originRef, ...fields } = record;
                return { ...fields, sourceReference: originRef, id: randomUUID(), state: 'rascunho' };
            });
            archiveDrafts.unshift(...created);
            return { created, count: created.length };
        },
        async updateDraft({ userId, id, record }) {
            requireArchiveCoordinator(userId);
            const index = archiveDrafts.findIndex(item => item.id === id);
            if (index < 0) throw new HttpError(404, 'ARCHIVE_ITEM_NOT_FOUND', 'Rascunho não encontrado.');
            if (archiveDrafts[index].sourceReference !== record.originRef || archiveDrafts.some(item => item.id !== id && item.sourceReference === record.originRef)) throw new HttpError(409, 'ARCHIVE_REFERENCE_EXISTS', 'Esta referência não pode ser alterada ou já foi catalogada.');
            const { originRef, ...fields } = record;
            archiveDrafts[index] = { ...archiveDrafts[index], ...fields };
            return archiveDrafts[index];
        },
    });

    const boardCandidates = [
        { id_usuario: randomUUID(), nome: 'Especialista fictícia' },
        { id_usuario: randomUUID(), nome: 'Avaliador fictício' },
    ];
    let demoBoard = null;
    let demoRubric = { versao: 0, estado: 'ausente', criterios: [] };
    let demoSchedule = { versao: 0, inicio: null, fim: null, local: null, formato: null };
    function requireBoardCoordinator(userId) {
        if (userId !== campaignDemoIds.coordinator) {
            throw new HttpError(403, 'BOARD_FORBIDDEN', 'Sua conta não pode gerenciar esta banca de demonstração.');
        }
    }
    const bancasDemo = require('./bancas-preview.cjs').createBancasDemo({ coordinatorId: campaignDemoIds.coordinator }); // F2-F
    // F3-C: avaliação da banca pela orientadora fictícia (só com reviewDemo).
    const avaliacaoDemo = reviewDemo ? require('./avaliacao-preview.cjs').createAvaliacaoDemo({ memberId: ids.professor, now }) : null;
    if (avaliacaoDemo) {
        service.createBoardVersionPreview = input => avaliacaoDemo.document({ ...input, preview: true });
        service.createBoardVersionDownload = input => avaliacaoDemo.document({ ...input, preview: false });
    }
    const boardService = Object.freeze({
        ...(avaliacaoDemo ? avaliacaoDemo.boardService : {}),
        async listCoordination(input) { return bancasDemo.listCoordination(input); },
        async getBoardResult(input) { return bancasDemo.getBoardResult(input); },
        async listModels(input) { return bancasDemo.listModels(input); },
        async listBoardModels(input) { return bancasDemo.listModels(input).filter(m => m.vigente !== false); }, // F3-R2 (I-2)
        async testModel(input) { return bancasDemo.testModel(input); },
        async listCalendar({ userId, limit, cursor }) {
            if (![ids.student, ids.professor].includes(userId) || !demoBoard || !demoSchedule.versao || cursor || limit < 1) return { apresentacoes: [], proximo_cursor: null };
            return { apresentacoes: [{ id_banca: demoBoard.id, ...demoSchedule }], proximo_cursor: null };
        },
        async listMyBoards({ userId, limit, cursor }) {
            const extra = avaliacaoDemo && userId === ids.professor && !cursor ? [avaliacaoDemo.boardItem] : [];
            if (userId !== ids.professor || !demoBoard || cursor || limit < 1) {
                return { bancas: extra, proximo_cursor: null };
            }
            return { bancas: [...extra, { id_banca: demoBoard.id, posicao: 'orientador',
                estado_acesso: 'aguardando_envio', tema: null, id_versao: null }],
            proximo_cursor: null };
        },
        async listProjects({ userId, limit, cursor }) {
            requireBoardCoordinator(userId);
            const project = memory.tables.projetos_tca[0];
            if (cursor || limit < 1) return { projetos: [], proximo_cursor: null };
            return { projetos: [{ id_projeto: project.id, tema: project.tema_proposto,
                estado_projeto: project.status, aluno_nome: 'Aluno fictício',
                orientador_nome: 'Orientadora fictícia', id_banca: demoBoard?.id ?? null,
                estado_banca: demoBoard?.estado ?? null }], proximo_cursor: null };
        },
        async listCandidates({ userId, projectId, limit, cursor }) {
            requireBoardCoordinator(userId);
            if (projectId !== ids.project) throw new HttpError(403, 'BOARD_FORBIDDEN', 'Projeto não autorizado.');
            const eligible = boardCandidates.filter(person => !cursor || person.id_usuario > cursor)
                .sort((a, b) => a.id_usuario.localeCompare(b.id_usuario));
            const candidates = eligible.slice(0, limit);
            return { candidatos: candidates, proximo_cursor: candidates.length === limit ? candidates.at(-1).id_usuario : null };
        },
        async prepare({ userId, projectId, specialistId, thirdId }) {
            requireBoardCoordinator(userId);
            if (projectId !== ids.project || demoBoard || specialistId === thirdId
                || !boardCandidates.some(person => person.id_usuario === specialistId)
                || !boardCandidates.some(person => person.id_usuario === thirdId)) {
                throw new HttpError(409, 'BOARD_CONFLICT', 'Composição indisponível na demonstração.');
            }
            demoBoard = { id: randomUUID(), id_projeto: projectId, estado: 'preparada' };
            return demoBoard;
        },
        async getRubric({ userId, boardId }) {
            requireBoardCoordinator(userId);
            if (!demoBoard || demoBoard.id !== boardId) throw new HttpError(403, 'BOARD_FORBIDDEN', 'Banca não autorizada.');
            return { id_banca: boardId, versao: demoRubric.versao, estado: demoRubric.estado,
                criterios: demoRubric.criterios, quantidade_criterios: demoRubric.criterios.length,
                peso_total: demoRubric.criterios.reduce((total, item) => total + item.peso, 0) };
        },
        async getSchedule({ userId, boardId }) {
            requireBoardCoordinator(userId);
            if (!demoBoard || demoBoard.id !== boardId) throw new HttpError(403, 'BOARD_FORBIDDEN', 'Banca não autorizada.');
            return { id_banca: boardId, ...demoSchedule };
        },
        async configureSchedule({ userId, boardId, expectedVersion, startsAt, endsAt, location, format }) {
            requireBoardCoordinator(userId);
            if (!demoBoard || demoBoard.id !== boardId) throw new HttpError(403, 'BOARD_FORBIDDEN', 'Banca não autorizada.');
            if (expectedVersion !== demoSchedule.versao) throw new HttpError(409, 'BOARD_CONFLICT', 'Agenda alterada na demonstração.');
            demoSchedule = { versao: demoSchedule.versao + 1, inicio: startsAt, fim: endsAt, local: location, formato: format };
            return { id_banca: boardId, ...demoSchedule };
        },
        async configureRubric({ userId, boardId, expectedVersion, criteria }) {
            requireBoardCoordinator(userId);
            if (!demoBoard || demoBoard.id !== boardId || demoRubric.estado === 'publicada'
                || expectedVersion !== demoRubric.versao) {
                throw new HttpError(409, 'BOARD_CONFLICT', 'Rubrica alterada na demonstração.');
            }
            demoRubric = { versao: demoRubric.versao + 1, estado: 'rascunho', criterios: criteria };
            return { id_banca: boardId, versao: demoRubric.versao, estado: demoRubric.estado,
                quantidade_criterios: criteria.length,
                peso_total: criteria.reduce((total, item) => total + item.peso, 0) };
        },
        async publishRubric() {
            throw new HttpError(409, 'BOARD_NOT_SENT', 'A demonstração não contém versão inspecionada enviada à banca.');
        },
        async configureRelease() {
            throw new HttpError(409, 'BOARD_NOT_SENT', 'A demonstração não contém versão inspecionada enviada à banca.');
        },
    });

    const origin = `http://${DEFAULT_HOST}:${port}`;
    const allowedOrigins = new Set([origin, `http://localhost:${port}`]);
    const config = Object.freeze({
        nodeEnv: 'test', trustProxy: false, serveStatic: true,
        corsOrigins: [...allowedOrigins], supabaseUrl: origin, supabaseAnonKey: 'demo-public-key',
        maxUploadBytes: 15 * 1024 * 1024,
    });
    const reportsService = createDemoReportsService();

    // F1-A: prazos fictícios só para o Início do aluno (GET /api/me/resumo) e a página Prazos da demonstração.
    const deadlinesService = Object.freeze({
        async campaigns() { return []; },
        async mine({ userId }) {
            if (userId !== ids.student) return { papel: 'orientador', projetos: [] };
            const dia = n => new Date(now() + n * 86400000).toISOString();
            return { papel: 'aluno', projetos: [{ id_projeto: ids.project, titulo_projeto: memory.tables.projetos_tca[0].tema_proposto, aluno: 'Aluno sintético', prazos: [
                { id_prazo: randomUUID(), titulo: 'Entrega da versão 2', tipo: 'entrega_versao', abre_em: null, vence_geral: dia(6), vence_efetivo: dia(6), prorrogado: false, situacao: 'pendente', cumprido_em: null },
                { id_prazo: randomUUID(), titulo: 'Versão para a banca', tipo: 'versao_final', abre_em: null, vence_geral: dia(15), vence_efetivo: dia(15), prorrogado: false, situacao: 'pendente', cumprido_em: null },
            ] }] };
        },
    });
    // F1-F: o Meu TCA só mostra a área de envio depois de consultar a autorização do acervo; a demonstração responde "já decidida".
    // Qualquer outra operação continua indisponível, como era sem este serviço.
    const consentUnavailable = async () => { throw new HttpError(503, 'ARCHIVE_CONSENT_UNAVAILABLE', 'A autorização do acervo está temporariamente indisponível.'); };
    const archiveConsentService = Object.freeze({
        async status() { return { decisao: 'autorizada', decidido_em: null, versao_termo_aceito: 1, termo: { versao: 1, texto: 'Termo de demonstração.', minuta: true }, publicado_no_acervo: false }; },
        decide: consentUnavailable, authorizeLater: consentUnavailable, revoke: consentUnavailable, myArchive: consentUnavailable, allowPublication: consentUnavailable,
        revokeAuthorization: consentUnavailable, requestWithdrawal: consentUnavailable, cancelWithdrawal: consentUnavailable,
    });
    const advisorPhotos = require('./advisor-photos-demo.cjs').createAdvisorPhotosDemo({ usuarios: memory.tables.usuarios, coordinatorId: campaignDemoIds.coordinator }); // F1-B
    // F1-H: Início do orientador com dados fictícios, só quando pedido (orientadorDemo: 'cheio' | 'vazio' | 'erro-parcial').
    const deadlinesDemo = require('./orientador-inicio-preview.cjs').configureOrientadorDemo({ mode: orientadorDemo, service, deadlinesService, ids, now });
    advisorPhotosDemo = advisorPhotos; // F1-C
    const wizardDemo = require('./campaign-wizard-preview.cjs').createCampaignWizardDemo({ coordinatorId: campaignDemoIds.coordinator, now }); // F2-B
    // F2-E: lista de projetos e Prazos da coordenação, com dados fictícios (só com reviewDemo).
    const coordinationDemo = reviewDemo ? require('./coordination-demo.cjs').configureCoordinationDemo({ deadlinesService: deadlinesDemo, coordinatorId: campaignDemoIds.coordinator, now }) : null;
    const domainApp = createApp({ config, service, permissionsService, campaignsService, archiveService, archiveConsentService, boardService, deadlinesService: coordinationDemo ? coordinationDemo.deadlinesService : deadlinesDemo, reportsService, advisorPhotosService: advisorPhotos.service, projectListService: coordinationDemo?.projectListService, campaignWizardService: wizardDemo.service, accountsService: reviewDemo ? require('./accounts-demo.cjs').createAccountsDemo({ managerId: campaignDemoIds.coordinator, now }) : undefined, pickerSearchService: { ...wizardDemo.pickerSearchService, ...bancasDemo.pickerSearchService, ...createDemoMinutesSearch(), guaranteedSeatStudents: async (_actor, i) => demoCampaigns.searchGuaranteedStudents(i.q) /* F4-P */ }, paletteSearchService: paletteDemo(), logger });
    const app = express();
    app.disable('x-powered-by');
    app.use(securityHeaders(config));
    app.use(express.json({ limit: '32kb', strict: true }));

    function requireSameOrigin(req, res, next) {
        if (!allowedOrigins.has(req.get('Origin'))) return res.status(403).json({ error: 'Origem local não autorizada.', code: 'ORIGIN_FORBIDDEN' });
        next();
    }
    const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 50, standardHeaders: 'draft-7', legacyHeaders: false });
    app.post('/api/demo-auth/login', requireSameOrigin, loginLimiter, (req, res) => {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const userId = USERS.get(email);
        if (!userId || req.body?.password !== PASSWORD) {
            return res.status(401).set('Cache-Control', 'no-store').json({ error: 'E-mail ou senha de demonstração inválidos.', code: 'INVALID_CREDENTIALS' });
        }
        const accessToken = randomBytes(32).toString('base64url');
        const expiresAt = now() + SESSION_MS;
        sessions.set(accessToken, { userId, email, expiresAt });
        return res.set('Cache-Control', 'no-store').json({ data: { session: {
            access_token: accessToken, token_type: 'bearer', expires_in: SESSION_MS / 1000,
            expires_at: new Date(expiresAt).toISOString(), user: { id: userId, email },
        } } });
    });
    app.post('/api/demo-auth/logout', requireSameOrigin, (req, res) => {
        const match = req.get('Authorization')?.match(/^Bearer ([^\s]+)$/i);
        if (match) sessions.delete(match[1]);
        res.set('Cache-Control', 'no-store').json({ success: true });
    });
    app.get('/vendor/supabase.js', (_req, res) => res.type('application/javascript').set('Cache-Control', 'no-store').send(AUTH_SHIM));
    for (const [route, file] of PAGE_FILES) {
        app.get(route, async (_req, res, next) => {
            try {
                const html = await readFile(path.resolve(__dirname, '..', '..', file), 'utf8');
                const banner = reviewDemo ? DEMO_BANNER.replace('documentos indisponíveis', 'PDF fictício para revisão e preparação · aceita somente o exemplo sintético · processamento simulado, sem inspeção real') : DEMO_BANNER;
                res.type('html').set('Cache-Control', 'no-store').send(html.replace(/<body([^>]*)>/i, `<body$1>${banner}`));
            } catch (error) { next(error); }
        });
    }
    app.use(domainApp);
    return { app, memory, sessions, service, permissionsService, accessAdmin, campaignsService, archiveService, boardService, origin };
}

function startDemoServer({ host = DEFAULT_HOST, port = DEFAULT_PORT, logger = console, reviewDemo = false, orientadorDemo = false, compareDemo = false, guiaDemo = false } = {}) {
    if (host !== DEFAULT_HOST) throw new Error('A demonstração aceita somente o endereço 127.0.0.1.');
    const demo = createDemoApp({ port, logger, reviewDemo, orientadorDemo, compareDemo, guiaDemo });
    const server = demo.app.listen(port, host, () => logger.info(`Demonstração SGTCA: http://${host}:${port}`));
    return { ...demo, server };
}

module.exports = { DEFAULT_HOST, DEFAULT_PORT, PASSWORD, createDemoApp, startDemoServer };

if (require.main === module) startDemoServer();
