'use strict';

// F1-H: GET /api/me/resumo para o professor orientador (orientandos, fila de revisão, prazos e bancas) e as regras
// puras de src/services/advisor-summary.js. O serviço real (sgtca-service + teacher-project-service) roda contra um
// gateway sintético que só responde às RPCs que já existem, filtra pelo ator como as RPCs reais e conta as transações.
// Nada aqui prova a autorização SQL real (listar_projetos_orientados, listar_versoes_projeto_contextual, meus_prazos,
// listar_agenda_participante): isso fica nos harnesses PostgreSQL dessas RPCs e na homologação (relatório F1-H).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createSgtcaService } = require('../src/services/sgtca-service');
const summary = require('../src/services/student-summary');
const advisor = require('../src/services/advisor-summary');

const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };
const silent = { log() {}, info() {}, warn() {}, error() {} };
const NOW = Date.parse('2026-11-17T15:00:00Z');
const dias = n => new Date(NOW - n * 86400000).toISOString();
const futuro = n => new Date(NOW + n * 86400000).toISOString();
const marker = text => Object.assign(new Error(text), { code: 'P0001' });

const prof = '33333333-3333-4333-8333-333333333333';
const outroProf = '33333333-3333-4333-8333-333333333399';
const aluno = '11111111-1111-4111-8111-111111111111';
const admin = '77777777-7777-4777-8777-777777777777';
const pid = n => `22222222-2222-4222-8222-2222222222${String(n).padStart(2, '0')}`;
const vid = (n, v) => `55555555-5555-4555-8555-${String(n).padStart(4, '0')}0000000${v}`;
const PESSOAS = { [prof]: ['Renato Vasques', 'professor'], [outroProf]: ['Outra Orientadora', 'professor'], [aluno]: ['Lívia Antunes', 'aluno'], [admin]: ['Coordenação', 'admin'] };

function versao(n, v, { criado, estado = 'pronto', inspecao = 'aprovado', revisoes = [], paginas = 28 } = {}) {
    return { id: vid(n, v), id_projeto: pid(n), numero_versao: v, nome_original: `v${v}.pdf`, tipo_original: 'application/pdf', tamanho_original: 1000,
        estado, inspecao_estado: inspecao, congelada_banca: false, criado_em: criado, previa_pdf: { paginas }, revisoes };
}
// Projetos do mundo: os do orientador do token e um de outro orientador (que nunca pode aparecer).
const PROJETOS = [
    { id: pid(1), id_professor: prof, aluno: 'Tales Moreira', tema: 'Imigração italiana', status: 'em_producao',
        versoes: [versao(1, 1, { criado: dias(20), revisoes: [{ id: 'r', concluida: true, publicada_em: dias(15) }] }), versao(1, 2, { criado: dias(5) })] },
    { id: pid(2), id_professor: prof, aluno: 'Yasmin Prado', tema: 'Cartas de pracinhas', status: 'em_producao',
        versoes: [versao(2, 1, { criado: dias(3), revisoes: [{ id: 'd', concluida: false, publicada_em: null }], paginas: 41 })] },
    { id: pid(3), id_professor: prof, aluno: 'Davi Nogueira', tema: 'Rádio e política', status: 'ajustes_requeridos',
        versoes: [versao(3, 3, { criado: dias(1) })] },
    // Já revisada: não entra na fila.
    { id: pid(4), id_professor: prof, aluno: 'Caio Mendonça', tema: 'A enchente de 1983', status: 'em_producao',
        versoes: [versao(4, 1, { criado: dias(9), revisoes: [{ id: 'r4', concluida: true, publicada_em: dias(2) }] })] },
    // Versão nova ainda em inspeção: não entra (e a anterior, superada, também não).
    { id: pid(5), id_professor: prof, aluno: 'Heitor Sampaio', tema: 'Greves operárias', status: 'em_producao',
        versoes: [versao(5, 1, { criado: dias(16) }), versao(5, 2, { criado: dias(0), estado: 'quarentena', inspecao: 'pendente' })] },
    { id: pid(6), id_professor: prof, aluno: 'Íris Cavalcanti', tema: null, status: 'inscrito', versoes: [] },
    { id: pid(7), id_professor: prof, aluno: 'Bianca Rezende', tema: 'Mulheres na feira livre', status: 'enviado_banca', versoes: [versao(7, 4, { criado: dias(30) })] },
    { id: pid(8), id_professor: outroProf, aluno: 'Aluno de outro orientador', tema: 'Tema secreto de outra orientação', status: 'em_producao',
        versoes: [versao(8, 1, { criado: dias(40) })] },
];
const MINE = { papel: 'orientador', projetos: [
    { id_projeto: pid(1), aluno: 'Tales Moreira', prazos: [
        { id_prazo: 'p3', tipo: 'entrega_versao', titulo: 'Entrega da versão 3', vence_geral: futuro(4), vence_efetivo: futuro(4), situacao: 'pendente', prorrogado: false },
        { id_prazo: 'p2', tipo: 'entrega_versao', titulo: 'Entrega da versão 2', vence_geral: dias(6), vence_efetivo: dias(6), situacao: 'cumprido', prorrogado: false }] },
    { id_projeto: pid(2), aluno: 'Yasmin Prado', prazos: [
        { id_prazo: 'p3', tipo: 'entrega_versao', titulo: 'Entrega da versão 3', vence_geral: futuro(4), vence_efetivo: futuro(9), situacao: 'pendente', prorrogado: true },
        { id_prazo: 'p2', tipo: 'entrega_versao', titulo: 'Entrega da versão 2', vence_geral: dias(6), vence_efetivo: dias(6), situacao: 'atrasado', prorrogado: false },
        { id_prazo: 'pi', tipo: 'informativo', titulo: 'Reunião de orientação', vence_geral: futuro(2), vence_efetivo: futuro(2), situacao: 'pendente' }] },
] };
const AGENDA = [
    { id_banca: 'b1', versao: 1, inicio: futuro(22), fim: futuro(22.05), local: 'Sala 12', formato: 'presencial' },
    { id_banca: 'b0', versao: 1, inicio: dias(3), fim: dias(2.95), local: 'Sala 8', formato: 'presencial' },
];

function world({ projetos = PROJETOS, fail = {}, failProject = {}, mine = MINE, agenda = AGENDA, devolucao } = {}) {
    const calls = [], actors = [], versoesPedidas = [], pedidosDevolucao = [];
    const maybeFail = name => { if (fail[name]) throw fail[name]; };
    const gateway = {
        async withSessionProfile(actor, fn) {
            calls.push('perfil'); actors.push(actor.userId); maybeFail('perfil');
            const [nome, funcao] = PESSOAS[actor.userId];
            return fn({ async query() { return { rows: [{ situacao: 'ativo', id: actor.userId, nome, email: 'x@example.test', funcao }] }; } });
        },
        async withActor(actor, fn) {
            actors.push(actor.userId);
            const [, funcao] = PESSOAS[actor.userId];
            return fn({ async query(sql, values) {
                if (sql.includes('consultar_perfil_orientador')) {
                    calls.push('painel'); maybeFail('painel');
                    if (funcao !== 'professor') throw marker('SGTCA_ACESSO_NEGADO');
                    return { rows: [{ nome: PESSOAS[actor.userId][0] }] };
                }
                if (sql.includes('listar_projetos_orientados')) {
                    // Como a RPC: só os projetos em que o ator é o orientador, por id, até o limite.
                    return { rows: projetos.filter(p => p.id_professor === actor.userId).sort((a, b) => a.id.localeCompare(b.id)).slice(0, values[0])
                        .map(p => ({ id_projeto: p.id, tema: p.tema, estado: p.status, aluno_nome: p.aluno })) };
                }
                if (sql.includes('listar_versoes_projeto_contextual')) {
                    calls.push('versoes'); versoesPedidas.push(values[0]);
                    if (failProject[values[0]]) throw failProject[values[0]];
                    maybeFail('versoes');
                    const p = projetos.find(x => x.id === values[0]);
                    if (!p || p.id_professor !== actor.userId) throw marker('PROJETO_NAO_ENCONTRADO');
                    return { rows: [{ versoes: structuredClone(p.versoes) }] };
                }
                if (sql.includes('consultar_projeto_proprio')) { calls.push('projeto'); throw marker('PROJETO_NAO_ENCONTRADO'); }
                throw new Error(`SQL não simulado: ${sql}`);
            } });
        },
    };
    const service = Object.create(createSgtcaService({ auth: {}, postgresGateway: gateway }));
    const tokens = { ok: prof, outro: outroProf, aluno, admin };
    service.authenticate = async token => {
        if (tokens[token]) return { userId: tokens[token] };
        throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.');
    };
    const counted = (name, value) => async input => {
        calls.push(name); actors.push(input.userId); maybeFail(name);
        return typeof value === 'function' ? value(input) : structuredClone(value);
    };
    const services = {
        deadlinesService: { mine: counted('prazos', mine), campaigns: async () => [] },
        boardService: { listCalendar: counted('agenda', { apresentacoes: agenda, proximo_cursor: null }), getMyResult: counted('resultado', { liberado: false }) },
        campaignsService: { list: counted('campanhas', { campanhas: [] }) },
        archiveConsentService: { myArchive: counted('acervo', { tcas: [] }) },
    };
    // F4-H: só quando o teste pede; sem o serviço, o bloco não aparece (e o custo das rotas antigas não muda).
    if (devolucao !== undefined) services.reportsService = { myTurnaround: counted('devolucao', input => { pedidosDevolucao.push(Object.keys(input).sort()); return structuredClone(devolucao); }) };
    return { service, services, calls, actors, versoesPedidas, pedidosDevolucao };
}

async function call(options, { path = '/api/me/resumo', token = 'ok' } = {}) {
    const w = world(options);
    const realNow = Date.now;
    const app = createApp({ config, service: w.service, ...w.services, logger: silent });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    Date.now = () => NOW; // a rota usa Date.now() como relógio padrão
    try {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
        return { status: response.status, body: await response.json().catch(() => null), ...w };
    } finally { Date.now = realNow; await new Promise(resolve => server.close(resolve)); }
}

// ───────────── regras puras ─────────────
test('fila: só a versão mais recente, pronta, liberada e sem parecer concluído; da mais antiga para a mais nova', () => {
    const itens = PROJETOS.filter(p => p.id_professor === prof).map(p => advisor.itemFila(
        { id: p.id, tema_proposto: p.tema, status: p.status, aluno_info: { nome: p.aluno } },
        p.versoes.map(v => ({ ...v, documentos: { previa: { paginas: v.previa_pdf.paginas } } })), NOW)).filter(Boolean);
    const fila = advisor.ordenarFila(itens);
    assert.deepEqual(fila.map(i => [i.aluno, i.versao, i.diasEspera]), [['Bianca Rezende', 4, 30], ['Tales Moreira', 2, 5], ['Yasmin Prado', 1, 3], ['Davi Nogueira', 3, 1]]);
    assert.equal(fila[2].rascunho, true, 'rascunho do próprio orientador continua na fila, marcado');
    assert.equal(fila[1].paginas, 28);
    assert.equal(fila[1].destino, `/advisor-review?project=${pid(1)}&version=${vid(1, 2)}`);
    // Empate na data: ordem pelo nome do aluno.
    const empate = advisor.ordenarFila([{ aluno: 'Zeca', chegouEm: dias(2) }, { aluno: 'Ana', chegouEm: dias(2) }, { aluno: 'Bia', chegouEm: dias(4) }]);
    assert.deepEqual(empate.map(i => i.aluno), ['Bia', 'Ana', 'Zeca']);
});

test('etapa de cada orientando: a mesma regra de student-summary.etapaAtual', () => {
    for (const status of ['inscrito', 'em_producao', 'enviado_banca', 'ajustes_requeridos', 'aprovado', 'desconhecido']) {
        for (const tema of [null, '  ', 'Tema']) {
            const o = advisor.orientando({ id: pid(1), status, tema_proposto: tema, aluno_info: { nome: 'A' } }, undefined);
            assert.equal(o.etapa, summary.etapaAtual({ projeto: { status, tema_proposto: tema } }), `${status}/${tema}`);
        }
    }
    assert.equal(advisor.orientando({ status: 'em_producao', tema_proposto: 'T', aluno_info: {} }, undefined).etapaNome, 'Produção');
    assert.equal(advisor.orientando({ status: 'em_producao', tema_proposto: null, aluno_info: {} }, undefined).etapaNome, 'Tema');
});

test('destinos do orientador: lista fechada; a revisão só com dois UUIDs', () => {
    for (const ok of ['/teacher', '/messages', '/calendar', `/advisor-review?project=${pid(1)}&version=${vid(1, 2)}`]) assert.equal(advisor.destinoOrientador(ok), ok);
    for (const bad of ['//evil.test', '/advisor-review?project=x&version=y', `/advisor-review?project=${pid(1)}`, `/advisor-review?project=${pid(1)}&version=${vid(1, 2)}&x=1`,
        '/project', 'javascript:alert(1)', null]) assert.equal(advisor.destinoOrientador(bad), null);
});

test('prazos do orientador: agrupados por prazo, com quantos orientandos faltam; bancas futuras entram; passadas e cumpridos não', () => {
    const lista = advisor.prazosOrientador(MINE, AGENDA, NOW);
    assert.deepEqual(lista.map(p => [p.tipo, p.titulo, p.pendentes, p.atrasados]), [
        ['entrega_versao', 'Entrega da versão 2', 0, 1],
        ['informativo', 'Reunião de orientação', null, null],
        ['entrega_versao', 'Entrega da versão 3', 2, 0],
        ['banca', 'Banca', null, null],
    ]);
    assert.equal(lista[2].venceEm, futuro(4), 'a data mais próxima entre os orientandos');
    assert.equal(lista[2].prorrogado, true);
    assert.equal(lista[3].detalhe, 'Sala 12 · apresentação presencial');
});

// ───────────── rota ─────────────
test('orientador com orientandos: fila, orientandos com etapa, prazos e bancas; custo contado; tudo com o ator do token', async () => {
    const r = await call({});
    assert.equal(r.status, 200);
    assert.equal(r.body.data.tipo, 'professor');
    const s = r.body.data.resumo;
    assert.equal(s.situacao, 'orientandos');
    assert.deepEqual(s.indisponivel, []);
    // Fila: Bianca está com a banca (sem revisão de orientador), então não entra; da mais antiga para a mais nova.
    assert.deepEqual(s.fila.map(i => [i.aluno, i.versao, i.diasEspera, i.paginas, i.rascunho]),
        [['Tales Moreira', 2, 5, 28, false], ['Yasmin Prado', 1, 3, 41, true], ['Davi Nogueira', 3, 1, 28, false]]);
    assert.equal(s.fila[0].destino, `/advisor-review?project=${pid(1)}&version=${vid(1, 2)}`);
    assert.equal(s.filaIncompleta, false);
    assert.equal(s.totalOrientandos, 7);
    assert.equal(s.maisOrientandos, false);
    assert.deepEqual(s.orientandos.map(o => [o.aluno, o.etapa, o.etapaNome]), [
        ['Bianca Rezende', 'banca', 'Banca'], ['Caio Mendonça', 'producao', 'Produção'], ['Davi Nogueira', 'resultado', 'Resultado'],
        ['Heitor Sampaio', 'producao', 'Produção'], ['Íris Cavalcanti', 'tema', 'Tema'], ['Tales Moreira', 'producao', 'Produção'], ['Yasmin Prado', 'producao', 'Produção']]);
    const tales = s.orientandos.find(o => o.aluno === 'Tales Moreira');
    assert.equal(tales.ultimaEntrega, dias(5));
    assert.equal(tales.aguardaParecer, true);
    assert.equal(s.orientandos.find(o => o.aluno === 'Íris Cavalcanti').ultimaEntrega, null, 'sem leitura de versões fora da produção');
    assert.deepEqual(s.prazos.map(p => p.titulo), ['Entrega da versão 2', 'Reunião de orientação', 'Entrega da versão 3', 'Banca']);
    // O id do projeto só aparece no link de revisão de cada item da fila; os orientandos não levam id.
    assert.equal(JSON.stringify(s.orientandos).includes('22222222-'), false);
    // Custo: perfil da rota (1) + painel (1) + versões dos 5 trabalhos em produção/ajustes (2 cada) + prazos (1) + agenda (1) = 14.
    assert.deepEqual(r.calls, ['perfil', 'painel', ...Array(5).fill(['perfil', 'versoes']).flat(), 'prazos', 'agenda']);
    assert.deepEqual(r.versoesPedidas, [pid(1), pid(2), pid(3), pid(4), pid(5)], 'só os projetos em produção ou com ajustes');
    assert.ok(r.actors.every(id => id === prof), 'todas as consultas com o ator do token');
});

test('negativo: o orientador NÃO vê projeto de outro orientador, nem com id forjado na query', async () => {
    const r = await call({}, { path: `/api/me/resumo?professorId=${outroProf}&project=${pid(8)}&projectId=${pid(8)}` });
    assert.equal(r.status, 200);
    const corpo = JSON.stringify(r.body);
    assert.equal(corpo.includes('Tema secreto'), false);
    assert.equal(corpo.includes('Aluno de outro orientador'), false);
    assert.equal(corpo.includes(pid(8)), false);
    assert.equal(r.versoesPedidas.includes(pid(8)), false, 'as versões só são pedidas dos projetos que o banco devolveu ao ator');
    assert.ok(r.actors.every(id => id === prof));
    // O outro orientador, com o próprio token, vê só o próprio orientando.
    const outro = await call({}, { token: 'outro' });
    assert.deepEqual(outro.body.data.resumo.orientandos.map(o => o.aluno), ['Aluno de outro orientador']);
    assert.ok(outro.actors.every(id => id === outroProf));
    assert.equal(JSON.stringify(outro.body).includes('Tales Moreira'), false);
});

test('orientador sem orientandos: estado vazio, com 2 transações', async () => {
    const r = await call({ projetos: PROJETOS.filter(p => p.id_professor !== prof) });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.resumo, { situacao: 'sem-orientandos', orientandos: [], totalOrientandos: 0, maisOrientandos: false, fila: [], filaIncompleta: false, prazos: [], indisponivel: [] });
    assert.deepEqual(r.calls, ['perfil', 'painel']);
});

test('aluno e coordenação não recebem o bloco do orientador', async () => {
    const coord = await call({}, { token: 'admin' });
    assert.equal(coord.status, 200);
    assert.deepEqual(coord.body.data, { perfil: { nome: 'Coordenação', funcao: 'admin' }, tipo: 'admin', resumo: null });
    assert.deepEqual(coord.calls, ['perfil']);
    const estudante = await call({}, { token: 'aluno' });
    assert.equal(estudante.status, 200);
    assert.equal(estudante.body.data.tipo, 'aluno');
    for (const chave of ['orientandos', 'fila', 'filaIncompleta']) assert.equal(Object.hasOwn(estudante.body.data.resumo, chave), false, chave);
    assert.equal(estudante.calls.includes('painel'), false);
    assert.equal(estudante.calls.includes('versoes'), false);
});

test('painel 503 → indisponível; 403 → sem acesso; senha temporária sobe; erro inesperado vira 500 sem detalhe', async () => {
    const indisp = await call({ fail: { painel: Object.assign(new Error('conexão'), { code: '08006' }) } });
    assert.equal(indisp.status, 200);
    assert.equal(indisp.body.data.resumo.situacao, 'indisponivel');
    assert.deepEqual(indisp.body.data.resumo.indisponivel, ['orientandos']);
    const negado = await call({ fail: { painel: marker('SGTCA_ACESSO_NEGADO') } });
    assert.equal(negado.body.data.resumo.situacao, 'sem-acesso');
    assert.equal(negado.body.data.resumo.orientandos, null);
    const senha = await call({ fail: { perfil: new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'Troque a senha temporária para continuar.') } });
    assert.equal(senha.status, 403);
    assert.equal(senha.body.code, 'PASSWORD_CHANGE_REQUIRED');
    const inesperado = await call({ fail: { prazos: new Error('segredo interno do banco') } });
    assert.equal(inesperado.status, 500);
    assert.equal(JSON.stringify(inesperado.body).includes('segredo'), false);
});

test('erro parcial: versões 503 → fila indisponível (não parcial) e os orientandos seguem; prazos 503 → só as bancas', async () => {
    const versoes = await call({ fail: { versoes: Object.assign(new Error('x'), { code: '42P01', message: 'relation x does not exist' }) } });
    assert.equal(versoes.status, 200);
    const s = versoes.body.data.resumo;
    assert.equal(s.situacao, 'orientandos');
    assert.equal(s.fila, null);
    assert.deepEqual(s.indisponivel, ['fila']);
    assert.equal(s.orientandos.length, 7);
    assert.ok(s.orientandos.every(o => o.ultimaEntrega === null && o.aguardaParecer === false));
    assert.equal(versoes.calls.filter(c => c === 'versoes').length, 1, 'para no primeiro 503, sem martelar o banco');
    const prazos = await call({ fail: { prazos: new HttpError(503, 'DEADLINES_UNAVAILABLE', 'x') } });
    assert.deepEqual(prazos.body.data.resumo.indisponivel, ['prazos']);
    assert.deepEqual(prazos.body.data.resumo.prazos.map(p => p.tipo), ['banca']);
    const ambos = await call({ fail: { prazos: new HttpError(503, 'X', 'x'), agenda: new HttpError(503, 'Y', 'y') } });
    assert.equal(ambos.body.data.resumo.prazos, null);
    assert.deepEqual(ambos.body.data.resumo.indisponivel, ['prazos', 'banca']);
    const agenda403 = await call({ fail: { agenda: new HttpError(403, 'BOARD_FORBIDDEN', 'x') } });
    assert.deepEqual(agenda403.body.data.resumo.indisponivel, []);
});

test('projeto que saiu da orientação no meio da leitura (404) só é pulado na fila', async () => {
    const r = await call({ failProject: { [pid(1)]: marker('PROJETO_NAO_ENCONTRADO') } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.resumo.fila.map(i => i.aluno), ['Yasmin Prado', 'Davi Nogueira']);
    assert.deepEqual(r.body.data.resumo.indisponivel, []);
});

test('custo limitado: com 14 trabalhos em produção, só os 12 primeiros têm as versões lidas e a fila avisa que está incompleta', async () => {
    const muitos = Array.from({ length: 14 }, (_, i) => ({ id: pid(10 + i), id_professor: prof, aluno: `Aluno ${String(i).padStart(2, '0')}`, tema: 'T', status: 'em_producao',
        versoes: [versao(10 + i, 1, { criado: dias(i) })] }));
    const r = await call({ projetos: muitos });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.calls.filter(c => c === 'versoes').length, 12);
    assert.equal(r.calls.length, 4 + 2 * 12);
    assert.equal(r.body.data.resumo.filaIncompleta, true);
    assert.equal(r.body.data.resumo.fila.length, 12);
    assert.equal(r.body.data.resumo.orientandos.length, 14);
});

// ───────────── F4-H: tempo de devolução do próprio orientador ─────────────
const DEV = { campanha: { nome: 'Campanha TCA 2026', estado: 'aberta' }, dias: 3.24, versoes: 7 };

test('F4-H: devolução do próprio orientador entra no resumo, numa transação a mais, sem parâmetro do cliente', async () => {
    const r = await call({ devolucao: DEV }, { path: `/api/me/resumo?professorId=${outroProf}&campanha=${pid(8)}` });
    assert.equal(r.status, 200);
    const s = r.body.data.resumo;
    assert.deepEqual(s.devolucao, { campanha: 'Campanha TCA 2026', dias: 3.2, versoes: 7 });
    assert.deepEqual(s.indisponivel, []);
    assert.equal(r.calls.at(-1), 'devolucao');
    assert.equal(r.calls.filter(c => c === 'devolucao').length, 1);
    assert.deepEqual(r.pedidosDevolucao, [['requestId', 'userId']], 'só o ator do token; nada da query string');
    assert.ok(r.actors.every(id => id === prof));
    // Nunca o de outro orientador: a resposta não traz nome de colega nem ranking.
    assert.equal(JSON.stringify(s.devolucao).includes('Outra Orientadora'), false);
});

test('F4-H: devolução sem campanha, sem parecer, 503 e 403; sem orientandos, nem consulta', async () => {
    assert.equal((await call({ devolucao: { campanha: null } })).body.data.resumo.devolucao, null);
    assert.deepEqual((await call({ devolucao: { ...DEV, dias: null, versoes: 0 } })).body.data.resumo.devolucao, { campanha: 'Campanha TCA 2026', dias: null, versoes: 0 });
    const fora = await call({ devolucao: DEV, fail: { devolucao: new HttpError(503, 'REPORTS_UNAVAILABLE', 'x') } });
    assert.equal(fora.status, 200);
    assert.equal(fora.body.data.resumo.devolucao, null);
    assert.deepEqual(fora.body.data.resumo.indisponivel, ['devolucao']);
    const negado = await call({ devolucao: DEV, fail: { devolucao: new HttpError(403, 'SGTCA_ACESSO_NEGADO', 'x') } });
    assert.equal(negado.body.data.resumo.devolucao, null);
    assert.deepEqual(negado.body.data.resumo.indisponivel, []);
    const vazio = await call({ devolucao: DEV, projetos: PROJETOS.filter(p => p.id_professor !== prof) });
    assert.deepEqual(vazio.calls, ['perfil', 'painel']);
});

test('F4-H: reportsService.myTurnaround chama a RPC sem parâmetros, com o ator do token, e confere a forma', async () => {
    const { createReportsService } = require('../src/services/reports-service');
    const vistos = [];
    const gateway = { async withActor(actor, fn) { return fn({ async query(sql, values) { vistos.push([actor.userId, sql, values]); return { rows: [{ resultado: DEV }] }; } }); } };
    const reports = createReportsService({ gateway });
    assert.deepEqual(await reports.myTurnaround({ userId: prof, requestId: 'r1', professorId: outroProf }), DEV);
    assert.deepEqual(vistos, [[prof, 'SELECT sgtca.minha_devolucao_orientador() AS resultado', []]]);
    const torto = createReportsService({ gateway: { async withActor(_a, fn) { return fn({ async query() { return { rows: [{ resultado: { campanha: 'x' } }] }; } }); } } });
    await assert.rejects(torto.myTurnaround({ userId: prof }), e => e.status === 503);
    const negado = createReportsService({ gateway: { async withActor() { throw marker('SGTCA_ACESSO_NEGADO'); } } });
    await assert.rejects(negado.myTurnaround({ userId: aluno }), e => e.status === 403);
});

test('F4-H: advisor.devolucao arredonda a uma casa, recusa valores estranhos e esconde a média sem versões', () => {
    assert.deepEqual(advisor.devolucao({ campanha: { nome: 'C' }, dias: 2.25, versoes: 3 }), { campanha: 'C', dias: 2.3, versoes: 3 });
    assert.deepEqual(advisor.devolucao({ campanha: { nome: 'C' }, dias: -1, versoes: 3 }), { campanha: 'C', dias: null, versoes: 3 });
    assert.deepEqual(advisor.devolucao({ campanha: { nome: 'C' }, dias: 4, versoes: 0 }), { campanha: 'C', dias: null, versoes: 0 });
    assert.deepEqual(advisor.devolucao({ campanha: { nome: 'C' }, dias: '4', versoes: 1.5 }), { campanha: 'C', dias: null, versoes: 0 });
    for (const x of [null, undefined, {}, { campanha: null }, { campanha: 'C' }]) assert.equal(advisor.devolucao(x), null);
});
