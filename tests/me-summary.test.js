'use strict';

// F1-A: GET /api/me/resumo e a tabela estado → etapa da Trilha (src/services/student-summary.js).
// O serviço real (sgtca-service) roda contra um gateway sintético que só responde às RPCs que já existem e conta
// as transações; os demais serviços são dublês contados. Nada aqui prova a autorização SQL real: isso fica nos
// harnesses PostgreSQL das RPCs reaproveitadas (ver relatório F1-A, homologação).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createSgtcaService } = require('../src/services/sgtca-service');
const summary = require('../src/services/student-summary');

const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };
const silent = { log() {}, info() {}, warn() {}, error() {} };
const userId = '11111111-1111-4111-8111-111111111111';
const otherUser = '99999999-9999-4999-8999-999999999999';
const projectId = '22222222-2222-4222-8222-222222222222';
const otherProject = '44444444-4444-4444-8444-444444444444';
const advisorId = '33333333-3333-4333-8333-333333333333';
const v1 = '55555555-5555-4555-8555-555555555551';
const v2 = '55555555-5555-4555-8555-555555555552';
const marker = text => Object.assign(new Error(text), { code: 'P0001' });

const VERSIONS = [
    { id: v1, id_projeto: projectId, numero_versao: 1, nome_original: 'v1.pdf', tipo_original: 'application/pdf', tamanho_original: 10, estado: 'pronto', inspecao_estado: 'aprovado', congelada_banca: false, criado_em: '2026-10-01T12:00:00Z',
        revisoes: [{ id: 'r1', concluida: true, publicada_em: '2026-10-05T20:40:00Z' }] },
    { id: v2, id_projeto: projectId, numero_versao: 2, nome_original: 'v2.pdf', tipo_original: 'application/pdf', tamanho_original: 10, estado: 'pronto', inspecao_estado: 'aprovado', congelada_banca: false, criado_em: '2026-11-09T15:00:00Z',
        revisoes: [{ id: 'r2', concluida: false, publicada_em: null }, { id: 'r3', concluida: true, publicada_em: '2026-11-15T20:40:00Z' }] },
];
const MINE = { papel: 'aluno', projetos: [
    { id_projeto: projectId, prazos: [
        { tipo: 'entrega_versao', titulo: 'Entrega da versão 3', vence_efetivo: '2030-11-22T02:59:00Z', situacao: 'pendente', prorrogado: false },
        { tipo: 'entrega_versao', titulo: 'Entrega da versão 2', vence_efetivo: '2026-11-10T02:59:00Z', situacao: 'cumprido', prorrogado: false },
        { tipo: 'versao_final', titulo: 'Versão para a banca', vence_efetivo: '2030-12-01T02:59:00Z', situacao: 'pendente', prorrogado: true },
    ] },
    { id_projeto: otherProject, prazos: [{ tipo: 'informativo', titulo: 'Prazo de outro projeto', vence_efetivo: '2030-01-01T00:00:00Z', situacao: 'pendente' }] },
] };

// Mundo sintético: `project` = null | 'ambiguo' | objeto; `fail` força erro em uma etapa; `calls` registra a ordem e o custo.
function world({ funcao = 'aluno', project = { status: 'em_producao', tema_proposto: 'A memória da ferrovia', orientador_nome: 'Renato Vasques' },
    versions = VERSIONS, mine = MINE, calendar = [], result = { liberado: false }, archive = null, campaigns = [], fail = {}, profile = 'ativo' } = {}) {
    const calls = [];
    const actors = [];
    const sqlValues = [];
    const maybeFail = name => { if (fail[name]) throw fail[name]; };
    const gateway = {
        async withSessionProfile(actor, fn) {
            calls.push('perfil'); actors.push(actor.userId); maybeFail('perfil');
            return fn({ async query() { return { rows: [{ situacao: profile, id: userId, nome: 'Lívia Antunes', email: 'livia@example.test', funcao }] }; } });
        },
        async withActor(actor, fn) {
            actors.push(actor.userId);
            return fn({ async query(sql, values) {
                sqlValues.push([sql, values]);
                if (sql.includes('consultar_projeto_proprio')) {
                    calls.push('projeto'); maybeFail('projeto');
                    if (project === null) throw marker('PROJETO_NAO_ENCONTRADO');
                    if (project === 'ambiguo') throw marker('PROJETO_CONTEXTO_AMBIGUO');
                    return { rows: [{ id: projectId, tema_proposto: project.tema_proposto ?? null, status: project.status, orientador_nome: project.orientador_nome ?? null }] };
                }
                if (sql.includes('listar_projetos_proprios')) {
                    calls.push('lista-projetos');
                    return { rows: [
                        { id_projeto: projectId, tema: 'Trabalho A', estado: 'em_producao', orientador_nome: 'Renato Vasques' },
                        { id_projeto: otherProject, tema: null, estado: 'inscrito', orientador_nome: null },
                    ] };
                }
                if (sql.includes('resolver_projeto_proprio')) {
                    calls.push('resolver');
                    return { rows: [{ id: projectId, id_aluno: userId, id_professor: advisorId, status: project.status }] };
                }
                if (sql.includes('listar_versoes_projeto_contextual')) {
                    calls.push('versoes'); maybeFail('versoes');
                    return { rows: [{ versoes: structuredClone(versions) }] };
                }
                throw new Error(`SQL não simulado: ${sql}`);
            } });
        },
    };
    const real = createSgtcaService({ auth: {}, postgresGateway: gateway });
    const service = Object.create(real);
    service.authenticate = async token => {
        if (token === 'ok') return { userId };
        throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.');
    };
    const counted = (name, value) => async input => {
        calls.push(name); actors.push(input.userId); maybeFail(name);
        return typeof value === 'function' ? value(input) : structuredClone(value);
    };
    const services = {
        deadlinesService: { mine: counted('prazos', mine), campaigns: async () => [] },
        boardService: { listCalendar: counted('agenda', { apresentacoes: calendar, proximo_cursor: null }), getMyResult: counted('resultado', input => {
            assert.equal(input.projectId, projectId, 'o resultado é pedido do projeto resolvido no servidor');
            return structuredClone(result);
        }) },
        campaignsService: { list: counted('campanhas', { campanhas: campaigns }) },
        archiveConsentService: { myArchive: counted('acervo', { termo: { versao: 1 }, tcas: archive ? [archive] : [] }) },
    };
    return { service, services, calls, actors, sqlValues };
}

async function call(options, { path = '/api/me/resumo', token = 'ok', method = 'GET', body } = {}) {
    const w = world(options);
    const app = createApp({ config, service: w.service, ...w.services, logger: silent });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        if (body) headers['Content-Type'] = 'application/json';
        const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
        return { status: response.status, body: await response.json().catch(() => null), ...w };
    } finally { await new Promise(resolve => server.close(resolve)); }
}

const etapas = trilha => trilha.etapas.map(e => `${e.id}:${e.estado}`);

// ───────────── tabela estado → etapa (uma linha por teste) ─────────────
const TABELA = [
    ['sem projeto', { projeto: null }, 'inscricao'],
    ['inscrito', { projeto: { status: 'inscrito', tema_proposto: 'Tema' } }, 'tema'],
    ['inscrito sem tema', { projeto: { status: 'inscrito', tema_proposto: null } }, 'tema'],
    ['em_producao sem tema (conservador)', { projeto: { status: 'em_producao', tema_proposto: '   ' } }, 'tema'],
    ['em_producao com tema', { projeto: { status: 'em_producao', tema_proposto: 'Tema' } }, 'producao'],
    ['enviado_banca, nota não liberada', { projeto: { status: 'enviado_banca', tema_proposto: 'T' }, resultado: { liberado: false } }, 'banca'],
    ['enviado_banca, resultado sem leitura (conservador)', { projeto: { status: 'enviado_banca', tema_proposto: 'T' }, resultado: null }, 'banca'],
    ['enviado_banca, nota liberada', { projeto: { status: 'enviado_banca', tema_proposto: 'T' }, resultado: { liberado: true } }, 'resultado'],
    ['ajustes_requeridos', { projeto: { status: 'ajustes_requeridos', tema_proposto: 'T' }, resultado: { liberado: true } }, 'resultado'],
    ['aprovado, acervo sem leitura (conservador)', { projeto: { status: 'aprovado', tema_proposto: 'T' }, acervo: null }, 'acervo'],
    ['aprovado, item em preparo', { projeto: { status: 'aprovado', tema_proposto: 'T' }, acervo: { autorizacao: 'autoriza', item: { estado: 'em_preparo' } } }, 'acervo'],
    ['aprovado, item retirado', { projeto: { status: 'aprovado', tema_proposto: 'T' }, acervo: { autorizacao: 'revoga', item: { estado: 'retirado' } } }, 'acervo'],
    ['aprovado, item publicado', { projeto: { status: 'aprovado', tema_proposto: 'T' }, acervo: { autorizacao: 'autoriza', item: { estado: 'publicado', publicado_em: '2026-12-20T15:00:00Z' } } }, null],
    ['estado desconhecido (conservador)', { projeto: { status: 'outro', tema_proposto: 'T' } }, 'inscricao'],
];
for (const [nome, ctx, esperado] of TABELA) {
    test(`Trilha: ${nome} → ${esperado ?? 'todas concluídas'}`, () => {
        assert.equal(summary.etapaAtual(ctx), esperado);
        const trilha = summary.montarTrilha(ctx);
        assert.equal(trilha.atual, esperado);
        assert.equal(trilha.etapas.length, 6);
        assert.deepEqual(trilha.etapas.map(e => e.nome), ['Inscrição', 'Tema', 'Produção', 'Banca', 'Resultado', 'Acervo']);
        const posicao = esperado === null ? 6 : summary.ETAPAS.findIndex(([id]) => id === esperado);
        trilha.etapas.forEach((e, i) => {
            assert.equal(e.estado, i < posicao ? 'concluida' : i === posicao ? 'atual' : 'futura');
            assert.equal(typeof e.detalhe, 'string');
            assert.ok(e.detalhe.length > 0, `${e.id} tem detalhe`);
        });
        assert.equal(trilha.etapas.filter(e => e.estado === 'atual').length, esperado === null ? 0 : 1);
    });
}

test('Trilha: detalhes por etapa (datas no horário de Brasília) e próxima ação de cada situação', () => {
    const prazos = summary.prazosDoProjeto(MINE, projectId);
    const ctx = { projeto: { status: 'em_producao', tema_proposto: 'T' }, versoes: VERSIONS, prazos, agenda: { inicio: '2030-12-09T17:00:00Z', fim: '2030-12-09T18:00:00Z', local: 'Sala 12' } };
    const t = summary.montarTrilha(ctx);
    assert.deepEqual(t.etapas.map(e => e.detalhe), ['Confirmada', 'Definido', 'Versão 3 até 21 nov', '9 dez, 14h', 'Depois da banca', 'Se aprovado']);
    assert.deepEqual(summary.proximaAcao(ctx), { rotulo: 'Enviar a versão 3', destino: '/project' });
    assert.deepEqual(summary.proximaAcao({ projeto: null, campanha: { estado: 'aberta' } }), { rotulo: 'Escolher o orientador', destino: '/campaigns' });
    assert.equal(summary.proximaAcao({ projeto: null, campanha: { estado: 'agendada', abreEm: '2030-03-01T12:00:00Z' } }), null);
    assert.equal(summary.montarTrilha({ projeto: null, campanha: { estado: 'agendada', abreEm: '2030-03-01T12:00:00Z' } }).etapas[0].detalhe, 'Abrem em 1 mar');
    assert.equal(summary.proximaAcao({ projeto: null, campanha: null }), null);
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'inscrito', tema_proposto: null } }), { rotulo: 'Propor o tema', destino: '/project' });
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'inscrito', tema_proposto: 'T' } }), { rotulo: 'Revisar o tema', destino: '/project' });
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'em_producao', tema_proposto: 'T' }, versoes: [] }), { rotulo: 'Enviar a primeira versão', destino: '/project' });
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'enviado_banca', tema_proposto: 'T' }, agenda: { inicio: 'x' } }), { rotulo: 'Ver a agenda da banca', destino: '/calendar' });
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'enviado_banca', tema_proposto: 'T' } }), { rotulo: 'Abrir meu TCA', destino: '/project' });
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'enviado_banca', tema_proposto: 'T' }, resultado: { liberado: true } }), { rotulo: 'Ver o resultado da banca', destino: '/project' });
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'ajustes_requeridos', tema_proposto: 'T' } }), { rotulo: 'Enviar a versão com os ajustes', destino: '/project' });
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'aprovado', tema_proposto: 'T' }, acervo: { autorizacao: 'pendente', item: null } }), { rotulo: 'Decidir sobre o acervo', destino: '/my-published' });
    assert.deepEqual(summary.proximaAcao({ projeto: { status: 'aprovado', tema_proposto: 'T' }, acervo: { autorizacao: 'autoriza', item: { estado: 'publicado' } } }), { rotulo: 'Ver meu TCA no acervo', destino: '/my-published' });
});

test('destinos: só a lista fechada de endereços internos', () => {
    for (const ok of ['/project', '/campaigns', '/calendar', '/my-published', `/review?version=${v1}`, `/project?project=${projectId}`]) assert.equal(summary.destino(ok), ok);
    for (const bad of ['//evil.test', 'javascript:alert(1)', '/review?version=1', '/project?project=x&y', 'https://x.test/project', '/admin', null]) assert.equal(summary.destino(bad), null);
});

// ───────────── rota ─────────────
test('aluno com projeto em produção: Trilha, próxima ação, pendências, prazos, movimentações e orientador; custo contado', async () => {
    const r = await call({ calendar: [{ id_banca: 'b', versao: 1, inicio: '2030-12-09T17:00:00Z', fim: '2030-12-09T18:00:00Z', local: 'Sala 12', formato: 'presencial' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.tipo, 'aluno');
    assert.deepEqual(r.body.data.perfil, { nome: 'Lívia Antunes', funcao: 'aluno' }, 'perfil mínimo: sem e-mail nem id');
    const s = r.body.data.resumo;
    assert.equal(s.situacao, 'projeto');
    assert.deepEqual(s.projeto, { tema: 'A memória da ferrovia', estado: 'em_producao', orientador: { nome: 'Renato Vasques' } });
    assert.equal(JSON.stringify(s).includes(projectId), false, 'o id do projeto não volta ao navegador');
    assert.equal(s.trilha.atual, 'producao');
    assert.deepEqual(etapas(s.trilha), ['inscricao:concluida', 'tema:concluida', 'producao:atual', 'banca:futura', 'resultado:futura', 'acervo:futura']);
    assert.deepEqual(s.proximaAcao, { rotulo: 'Enviar a versão 3', destino: '/project' });
    assert.deepEqual(s.pendencias.map(p => [p.titulo, p.destino]), [['Ler o parecer da versão 2', `/review?version=${v2}`], ['Enviar a versão 3', '/project']]);
    assert.deepEqual(s.prazos.map(p => [p.tipo, p.titulo]), [['entrega_versao', 'Entrega da versão 3'], ['versao_final', 'Versão para a banca'], ['banca', 'Banca']],
        'só prazos pendentes deste projeto, em ordem, com a banca agendada');
    assert.equal(s.prazos[2].detalhe, '14h · Sala 12 · apresentação presencial');
    assert.deepEqual(s.movimentacoes.map(m => m.texto), ['Renato Vasques publicou o parecer da versão 2', 'Você enviou a versão 2', 'Renato Vasques publicou o parecer da versão 1', 'Você enviou a versão 1']);
    assert.deepEqual(s.indisponivel, []);
    // Custo: perfil da rota (1) + painel (perfil + projeto = 2) + versões (perfil + resolver + versões = 3) + prazos (1) + agenda (1) = 8 transações.
    assert.deepEqual(r.calls, ['perfil', 'perfil', 'projeto', 'perfil', 'resolver', 'versoes', 'prazos', 'agenda']);
    assert.ok(r.actors.every(id => id === userId), 'todas as consultas com o ator do token');
});

// Professor (orientador) recebe o bloco do orientador desde a F1-H: ver tests/me-summary-orientador.test.js.
for (const funcao of ['admin', 'avaliador']) {
    test(`perfil ${funcao}: só { perfil, tipo } e resumo nulo, com uma consulta`, async () => {
        const r = await call({ funcao });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, { data: { perfil: { nome: 'Lívia Antunes', funcao }, tipo: funcao, resumo: null } });
        assert.deepEqual(r.calls, ['perfil']);
    });
}

test('aluno sem projeto com campanha aberta: convite para a inscrição; sem campanha: sem botão', async () => {
    const aberta = await call({ project: null, campaigns: [{ id: 'c', nome: 'TCA 2027', estado: 'aberta', abre_em: '2026-11-01T12:00:00Z', encerra_em: '2030-11-30T12:00:00Z', acoes: { consultar: true, gerenciar: false } }] });
    const s = aberta.body.data.resumo;
    assert.equal(s.situacao, 'sem-projeto');
    assert.equal(s.trilha.atual, 'inscricao');
    assert.deepEqual(s.proximaAcao, { rotulo: 'Escolher o orientador', destino: '/campaigns' });
    assert.deepEqual(s.campanha, { nome: 'TCA 2027', estado: 'aberta', abreEm: '2026-11-01T12:00:00Z', encerraEm: '2030-11-30T12:00:00Z' });
    assert.deepEqual(aberta.calls, ['perfil', 'perfil', 'projeto', 'campanhas']);
    const nenhuma = await call({ project: null, campaigns: [{ id: 'c', nome: 'Encerrada', estado: 'encerrada', acoes: { consultar: true } }] });
    assert.equal(nenhuma.body.data.resumo.proximaAcao, null);
    assert.equal(nenhuma.body.data.resumo.campanha, null);
    assert.equal(nenhuma.body.data.resumo.trilha.etapas[0].detalhe, 'Aguardando a abertura');
});

test('aluno com dois projetos: lista definida (tema, etapa, link próprio), sem Trilha e sem botão primário', async () => {
    const r = await call({ project: 'ambiguo' });
    assert.equal(r.status, 200);
    const s = r.body.data.resumo;
    assert.equal(s.situacao, 'varios-projetos');
    assert.equal(s.trilha, null);
    assert.equal(s.proximaAcao, null);
    assert.deepEqual(s.projetos, [
        { tema: 'Trabalho A', orientador: 'Renato Vasques', etapa: 'producao', etapaNome: 'Produção', destino: `/project?project=${projectId}` },
        { tema: null, orientador: null, etapa: 'tema', etapaNome: 'Tema', destino: `/project?project=${otherProject}` },
    ]);
    assert.deepEqual(r.calls, ['perfil', 'perfil', 'projeto', 'perfil', 'lista-projetos']);
});

test('negativo: sem token e com token inválido → 401, sem consulta nenhuma ao banco', async () => {
    const semToken = await call({}, { token: null });
    assert.equal(semToken.status, 401);
    assert.deepEqual(semToken.calls, []);
    const invalido = await call({}, { token: 'forjado' });
    assert.equal(invalido.status, 401);
    assert.deepEqual(invalido.calls, []);
});

test('negativo: id de aluno ou de projeto forjado em query ou corpo é ignorado', async () => {
    const r = await call({}, { path: `/api/me/resumo?studentId=${otherUser}&project=${otherProject}&userId=${otherUser}`, method: 'GET' });
    assert.equal(r.status, 200);
    assert.ok(r.actors.every(id => id === userId), 'nenhuma consulta com o ator forjado');
    const projetos = r.sqlValues.filter(([sql]) => /consultar_projeto_proprio|resolver_projeto_proprio/.test(sql)).map(([, values]) => values[0]);
    assert.deepEqual(projetos, [null, null], 'o projeto é sempre resolvido pelo banco, nunca escolhido pelo cliente');
    assert.equal(JSON.stringify(r.body).includes(otherProject), false);
    const corpo = await call({}, { path: '/api/me/resumo', method: 'POST', body: { studentId: otherUser } });
    assert.equal(corpo.status, 404, 'a rota é só leitura (GET)');
});

test('serviço de bloco 503 degrada só o bloco; 403 vira bloco vazio; erro inesperado vira 500 sem detalhe', async () => {
    const prazos503 = await call({ fail: { prazos: new HttpError(503, 'DEADLINES_UNAVAILABLE', 'x') } });
    assert.equal(prazos503.status, 200);
    assert.deepEqual(prazos503.body.data.resumo.indisponivel, ['prazos']);
    assert.equal(prazos503.body.data.resumo.prazos, null);
    assert.equal(prazos503.body.data.resumo.trilha.atual, 'producao', 'a Trilha continua');
    const versoes503 = await call({ fail: { versoes: Object.assign(new Error('falha'), { code: '42P01', message: 'relation x does not exist' }) } });
    assert.equal(versoes503.status, 200);
    assert.deepEqual(versoes503.body.data.resumo.indisponivel, ['versoes']);
    assert.equal(versoes503.body.data.resumo.movimentacoes, null);
    assert.deepEqual(versoes503.body.data.resumo.proximaAcao, { rotulo: 'Enviar a primeira versão', destino: '/project' });
    const agenda403 = await call({ fail: { agenda: new HttpError(403, 'BOARD_FORBIDDEN', 'x') } });
    assert.equal(agenda403.status, 200);
    assert.deepEqual(agenda403.body.data.resumo.indisponivel, []);
    const inesperado = await call({ fail: { prazos: new Error('segredo interno do banco') } });
    assert.equal(inesperado.status, 500);
    assert.equal(JSON.stringify(inesperado.body).includes('segredo'), false);
});

test('projeto 503 → resumo indisponível com 200; projeto 403 → sem acesso; perfil 503 e senha temporária sobem', async () => {
    const p503 = await call({ fail: { projeto: Object.assign(new Error('x'), { code: '08006' }) } });
    assert.equal(p503.status, 200);
    assert.equal(p503.body.data.resumo.situacao, 'indisponivel');
    assert.deepEqual(p503.body.data.resumo.indisponivel, ['projeto']);
    const p403 = await call({ fail: { projeto: marker('PROJETO_NAO_AUTORIZADO') } });
    assert.equal(p403.status, 200);
    assert.equal(p403.body.data.resumo.situacao, 'sem-acesso');
    assert.equal(p403.body.data.resumo.trilha, null);
    const perfil503 = await call({ fail: { perfil: new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'x') } });
    assert.equal(perfil503.status, 503);
    const senha = await call({ fail: { projeto: new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'Troque a senha temporária para continuar.') } });
    assert.equal(senha.status, 403);
    assert.equal(senha.body.code, 'PASSWORD_CHANGE_REQUIRED');
    const inativo = await call({ profile: 'inativo' });
    assert.equal(inativo.status, 403);
});

test('banca, resultado e acervo: só consultados no estado em que fazem sentido', async () => {
    const banca = await call({ project: { status: 'enviado_banca', tema_proposto: 'T', orientador_nome: 'R' }, result: { liberado: true, liberado_em: '2026-12-10T12:00:00Z', nota_maxima: 10, conclusao: null } });
    assert.equal(banca.body.data.resumo.trilha.atual, 'resultado');
    assert.deepEqual(banca.calls.slice(-3), ['prazos', 'agenda', 'resultado']);
    assert.equal(banca.body.data.resumo.movimentacoes[0].texto, 'A coordenação liberou a nota da banca');
    const aprovado = await call({ project: { status: 'aprovado', tema_proposto: 'T', orientador_nome: 'R' }, result: { liberado: true },
        archive: { id_projeto: projectId, titulo: 'T', autorizacao: 'autoriza', item: { id: 'i', estado: 'publicado', publicado_em: '2026-12-20T15:00:00Z' } } });
    const s = aprovado.body.data.resumo;
    assert.equal(s.trilha.atual, null);
    assert.ok(s.trilha.etapas.every(e => e.estado === 'concluida'));
    assert.equal(s.trilha.etapas[5].detalhe, 'Publicado em 20 dez');
    assert.deepEqual(aprovado.calls.slice(-3), ['prazos', 'resultado', 'acervo']);
    const inscrito = await call({ project: { status: 'inscrito', tema_proposto: null } });
    assert.deepEqual(inscrito.calls, ['perfil', 'perfil', 'projeto', 'perfil', 'resolver', 'versoes', 'prazos'], 'inscrito: 7 transações, sem banca/resultado/acervo');
    assert.deepEqual(inscrito.body.data.resumo.pendencias.map(p => p.titulo), ['Propor o tema do trabalho']);
});

test('F1-R2: limite por conta — 40 contas no mesmo endereço abrem o Início sem 429', async () => {
    const w = world({ funcao: 'admin' });
    w.service.authenticate = async token => {
        const m = /^ok-(\d+)$/.exec(token);
        if (!m) throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.');
        return { userId: `00000000-0000-4000-8000-${m[1].padStart(12, '0')}` };
    };
    const app = createApp({ config, service: w.service, ...w.services, logger: silent });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
        const url = `http://127.0.0.1:${server.address().port}/api/me/resumo`;
        const statuses = [];
        for (let i = 0; i < 40; i++) statuses.push((await fetch(url, { headers: { Authorization: `Bearer ok-${i}` } })).status);
        assert.deepEqual(statuses, Array(40).fill(200));
    } finally { await new Promise(resolve => server.close(resolve)); }
});

test('limite próprio de requisições: a 31ª consulta no minuto recebe 429', async () => {
    const w = world({ funcao: 'admin' });
    const app = createApp({ config, service: w.service, ...w.services, logger: silent });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
        const url = `http://127.0.0.1:${server.address().port}/api/me/resumo`;
        const statuses = [];
        for (let i = 0; i < 31; i++) statuses.push((await fetch(url, { headers: { Authorization: 'Bearer ok' } })).status);
        assert.deepEqual(statuses.slice(0, 30), Array(30).fill(200));
        assert.equal(statuses[30], 429);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
