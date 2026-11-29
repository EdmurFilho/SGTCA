'use strict';
// F2-B (085): assistente de nova campanha — serviço, rotas e demonstração.
// O que o banco decide (quem pode, rascunho invisível para aluno, cópia só de estrutura, vagas para todos) está no ensaio
// SQL database/tests/campaign-wizard-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createCampaignWizardService } = require('../src/services/campaign-wizard-service');
const { campaignWizardRouter, validateSave } = require('../src/routes/campaign-wizard');
const { createCampaignWizardDemo, WIZARD_DEMO } = require('./helpers/campaign-wizard-preview.cjs');
const { HttpError } = require('../src/errors');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const CAMP = '123e4567-e89b-42d3-a456-426614174001';
const PROF = '123e4567-e89b-42d3-a456-426614174002';
const pgError = marker => Object.assign(new Error(`${marker}`), { code: 'P0001' });
const draft = (over = {}) => ({ id: CAMP, estado: 'rascunho', nome: 'TCA 2091', turmas: [], orientadores: [], pendencias: ['turmas'], totais: { turmas: 0 }, inscricoes: {}, ...over });

function gw(result) {
    const calls = [];
    return { calls, gateway: { async withActor(who, fn) { calls.push({ who }); return fn({ async query(sql, values) { calls.at(-1).sql = sql; calls.at(-1).values = values; if (result instanceof Error) throw result; return { rows: [{ resultado: result }] }; } }); } } };
}

test('serviço: cada ação chama a RPC da 085 com a identidade do ator e os parâmetros na ordem', async () => {
    const who = { userId: ACTOR, requestId: 'req-1' };
    const cases = [
        ['create', [{ nome: 'TCA', codigo: 'TCA-1', ano: 2091, descricao: null, origem: null }], draft(), /assistente_campanha_criar\(\$1::text,\$2::text,\$3::integer,\$4::text,\$5::uuid\)/, ['TCA', 'TCA-1', 2091, null, null]],
        ['get', [CAMP], draft(), /assistente_campanha_consultar\(\$1::uuid\)/, [CAMP]],
        ['save', [CAMP, { passo: 3 }], draft(), /assistente_campanha_salvar\(\$1::uuid,\$2::jsonb\)/, [CAMP, '{"passo":3}']],
        ['copy', [CAMP, ['turmas']], { copia: { turmas_incluidas: 1 }, assistente: draft() }, /assistente_campanha_copiar\(\$1::uuid,\$2::text\[\]\)/, [CAMP, ['turmas']]],
        ['open', [CAMP], { id: CAMP, estado: 'agendada' }, /assistente_campanha_abrir\(\$1::uuid\)/, [CAMP]],
        ['home', [], { rascunhos: [], origens: [], pode_criar: true }, /assistente_campanha_inicio\(\)/, []],
    ];
    for (const [method, args, result, sql, values] of cases) {
        const g = gw(result);
        await createCampaignWizardService({ gateway: g.gateway })[method](who, ...args);
        assert.deepEqual(g.calls[0].who, who, method); assert.match(g.calls[0].sql, sql, method); assert.deepEqual(g.calls[0].values, values, method);
    }
});

test('serviço: códigos do banco viram status e frases; resposta fora do formato vira 503', async () => {
    const svc = r => createCampaignWizardService({ gateway: gw(r).gateway });
    const cases = [['SGTCA_ACESSO_NEGADO', 403], ['ASSISTENTE_CODIGO_EM_USO', 409], ['ASSISTENTE_VAGAS_INSUFICIENTES', 409], ['ASSISTENTE_ORIENTADOR_SEM_VAGAS', 409], ['ASSISTENTE_DADOS_INVALIDOS', 400],
        ['ASSISTENTE_NAO_E_RASCUNHO', 404], ['ASSISTENTE_JA_ABERTA', 409], ['SGTCA_PROFESSOR_NAO_AUTORIZADO', 409], ['ASSISTENTE_ORIGEM_INVALIDA', 403], ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404]];
    for (const [marker, status] of cases) {
        await assert.rejects(svc(pgError(`erro: ${marker}`)).get({ userId: ACTOR }, CAMP), e => e instanceof HttpError && e.status === status && /[a-z]/.test(e.message) && !/SGTCA|ASSISTENTE/.test(e.message), marker);
    }
    for (const bad of [{ id: CAMP, estado: 'agendada' }, { id: CAMP, estado: 'rascunho' }, null]) await assert.rejects(svc(bad).get({ userId: ACTOR }, CAMP), e => e.status === 503);
    await assert.rejects(svc({ id: 'outro', estado: 'agendada' }).open({ userId: ACTOR }, CAMP), e => e.status === 503);
    await assert.rejects(svc(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })).home({ userId: ACTOR }), e => e.status === 503);
});

test('serviço (121): "Abrir" sem vagas diz a etapa e quantas faltam; DETAIL fora do formato fica com a frase geral', async () => {
    const svc = detail => createCampaignWizardService({ gateway: gw(Object.assign(pgError('ASSISTENTE_VAGAS_INSUFICIENTES'), { detail })).gateway });
    const open = detail => svc(detail).open({ userId: ACTOR }, CAMP).then(() => assert.fail('esperava recusa'), e => e);
    let e = await open(JSON.stringify([{ etapa: 'Ensino médio', alunos: 12, vagas: 9, faltam: 3 }]));
    assert.equal(e.status, 409); assert.equal(e.code, 'ASSISTENTE_VAGAS_INSUFICIENTES');
    assert.match(e.message, /^Faltam 3 vagas em Ensino médio \(12 alunos e 9 vagas\)\. /);
    e = await open(JSON.stringify([{ etapa: 'Anos finais', alunos: 3, vagas: 2, faltam: 1 }, { etapa: 'Ensino médio', alunos: 2, vagas: 0, faltam: 2 }]));
    assert.match(e.message, /^Faltam 1 vaga em Anos finais \(3 alunos e 2 vagas\) e 2 vagas em Ensino médio \(2 alunos e 0 vagas\)\. /);
    e = await open(JSON.stringify([{ etapa: 'Anos finais', alunos: 3, vagas: 2, faltam: 1 }]));
    assert.match(e.message, /^Falta 1 vaga em Anos finais/);
    for (const bad of [undefined, '', 'não é json', '[]', JSON.stringify([{ etapa: 'X', alunos: 1, vagas: 1, faltam: 0 }]),
        JSON.stringify([{ etapa: 'a\u0007b', alunos: 2, vagas: 1, faltam: 1 }]), JSON.stringify([{ etapa: 'X', alunos: '2', vagas: 1, faltam: 1 }])]) {
        e = await open(bad);
        assert.equal(e.code, 'ASSISTENTE_VAGAS_INSUFICIENTES'); assert.match(e.message, /^Ainda faltam vagas para todos os alunos de uma etapa\./);
    }
});

async function serve(service) {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => {
        const token = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!token) return next(new HttpError(401, 'AUTH_REQUIRED', 'Entre novamente.'));
        req.auth = { userId: token }; return next();
    };
    app.use('/api/campaign-wizard', campaignWizardRouter({ campaignWizardService: service, authenticate }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message })); // eslint-disable-line no-unused-vars
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api/campaign-wizard`;
    const call = async (method, path, body, token = ACTOR) => {
        const res = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
        return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json().catch(() => null) };
    };
    return { call, close: () => new Promise(r => server.close(r)) };
}

function fakeService() {
    const calls = [];
    const answer = name => async (actor, ...args) => { calls.push({ name, actor, args }); return name === 'open' ? { id: CAMP, estado: 'agendada' } : draft(); };
    return { calls, service: Object.fromEntries(['home', 'create', 'get', 'save', 'createClass', 'copy', 'open'].map(n => [n, answer(n)])) };
}

test('rotas: sem sessão 401; pedidos válidos chegam ao serviço com o ator da sessão; sem cache', async () => {
    const f = fakeService(); const s = await serve(f.service);
    try {
        assert.equal((await s.call('GET', '/', undefined, null)).status, 401);
        assert.equal((await s.call('PUT', `/${CAMP}`, { passo: 2 }, null)).status, 401);
        const home = await s.call('GET', '/'); assert.equal(home.status, 200); assert.equal(home.cache, 'no-store');
        assert.equal((await s.call('POST', '/', { nome: 'TCA 2091', codigo: 'TCA-2091', ano: 2091, descricao: null, origem: CAMP })).status, 201);
        assert.equal((await s.call('PUT', `/${CAMP.toUpperCase()}`, { turmas: [PROF], orientadores: [{ id_professor: PROF, vagas: 10, area: null }], passo: 3 })).status, 200);
        assert.equal((await s.call('POST', `/${CAMP}/turmas`, { etapa: PROF, codigo: '3C', nome: '3º C' })).status, 404);
        assert.equal((await s.call('POST', `/${CAMP}/copiar`, { partes: ['turmas', 'prazos'] })).status, 200);
        assert.equal((await s.call('POST', `/${CAMP}/abrir`, {})).status, 200);
        assert.ok(f.calls.every(c => c.actor.userId === ACTOR));
        assert.deepEqual(f.calls.find(c => c.name === 'save').args, [CAMP, { turmas: [PROF], orientadores: [{ id_professor: PROF, vagas: 10, area: null }], passo: 3 }]);
        assert.deepEqual(f.calls.find(c => c.name === 'create').args[0], { nome: 'TCA 2091', codigo: 'TCA-2091', ano: 2091, descricao: null, origem: CAMP });
    } finally { await s.close(); }
});

test('rotas: chaves desconhecidas, identidade no corpo, tipos e tamanhos errados são recusados antes do serviço', async () => {
    const f = fakeService(); const s = await serve(f.service);
    try {
        const bad = [
            ['POST', '/', { nome: 'TCA', codigo: 'X-1', ano: 2091, userId: ACTOR }], ['POST', '/', { nome: 'TCA', codigo: 'X-1', ano: '2091' }],
            ['POST', '/', { nome: 'TCA', codigo: 'X-1', ano: 2091, origem: 'abc' }], ['POST', '/', { nome: 'x'.repeat(161), codigo: 'X-1', ano: 2091 }],
            ['PUT', `/${CAMP}`, {}], ['PUT', `/${CAMP}`, { papel: 'coordenacao' }], ['PUT', `/${CAMP}`, { passo: 6 }], ['PUT', `/${CAMP}`, { turmas: ['x'] }],
            ['PUT', `/${CAMP}`, { orientadores: [{ id_professor: PROF, vagas: 0 }] }], ['PUT', `/${CAMP}`, { orientadores: [{ id_professor: PROF, vagas: 2, nome: 'X' }] }],
            ['PUT', `/${CAMP}`, { abre_em: 'amanhã' }], ['PUT', '/nao-uuid', { passo: 2 }],
            ['POST', `/${CAMP}/copiar`, { partes: ['inscritos'] }], ['POST', `/${CAMP}/copiar`, { partes: ['turmas', 'turmas'] }], ['POST', `/${CAMP}/copiar`, { partes: [] }],
            ['POST', `/${CAMP}/abrir`, { forcar: true }],
        ];
        for (const [method, path, body] of bad) {
            const r = await s.call(method, path, body);
            assert.equal(r.status, 400, `${method} ${path} ${JSON.stringify(body)}`); assert.ok(r.body.error);
        }
        assert.equal(f.calls.length, 0);
    } finally { await s.close(); }
});

test('validação F4-V: vagas por etapa educacional (uuid → 1 a 100, ao menos uma etapa); a forma antiga (um número) ainda passa', () => {
    const AF = '123e4567-e89b-42d3-a456-4266141740a1', EM = '123e4567-e89b-42d3-a456-4266141740e1';
    const one = vagas => validateSave({ orientadores: [{ id_professor: PROF, vagas }] }).orientadores[0].vagas;
    assert.deepEqual(one({ [AF.toUpperCase()]: 3, [EM]: 100 }), { [AF]: 3, [EM]: 100 });
    assert.equal(one(7), 7);
    const status = (vagas, code) => assert.throws(() => one(vagas), e => e instanceof HttpError && e.status === 400 && e.code === code && !/ASSISTENTE|SGTCA/.test(e.message), JSON.stringify(vagas));
    status({}, 'ASSISTENTE_ORIENTADOR_SEM_VAGAS');
    for (const bad of [{ [AF]: 0 }, { [AF]: 101 }, { [AF]: 2.5 }, 0]) status(bad, 'ASSISTENTE_VAGAS_INVALIDAS');
    for (const bad of [{ [AF]: '3' }, { [AF]: null }, { 'nao-uuid': 3 }, [3], null, '3', { [AF]: 3, [AF.toUpperCase()]: 4 },
        Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`123e4567-e89b-42d3-a456-4266141741${String(i).padStart(2, '0')}`, 1]))]) status(bad, 'WIZARD_INPUT_INVALID');
});

test('validação: datas viram ISO; descrição e área vazias ficam nulas', () => {
    const out = validateSave({ abre_em: '2091-02-01T08:00:00-03:00', encerra_em: null, descricao: null, orientadores: [{ id_professor: PROF.toUpperCase(), vagas: 3 }] });
    assert.equal(out.abre_em, '2091-02-01T11:00:00.000Z'); assert.equal(out.encerra_em, null); assert.equal(out.descricao, null);
    assert.deepEqual(out.orientadores, [{ id_professor: PROF, vagas: 3, area: null }]);
});

test('demonstração: só a coordenação usa; cópia traz estrutura sem alunos; abrir exige vagas para todos e datas', async () => {
    let clock = Date.parse('2026-11-19T12:00:00Z');
    const coord = { userId: 'coord' };
    const { service, pickerSearchService } = createCampaignWizardDemo({ coordinatorId: 'coord', now: () => clock });
    await assert.rejects(service.home({ userId: 'aluno' }), e => e.status === 403);
    const home = await service.home(coord); assert.equal(home.origens[0].id, WIZARD_DEMO.ORIGEM.id);
    let d = await service.create(coord, { nome: 'TCA 2027', codigo: 'tca-2027', ano: 2027, descricao: null, origem: WIZARD_DEMO.ORIGEM.id });
    assert.equal(d.codigo, 'TCA-2027'); assert.equal(d.passo, 2);
    const r = await service.copy(coord, d.id, ['turmas', 'orientadores', 'prazos', 'inscricoes']);
    assert.equal(r.copia.turmas_incluidas, 5); assert.equal(r.copia.prazos_copiados, 3); assert.equal(r.copia.janela_copiada, true);
    assert.ok(r.assistente.prazos.every(p => p.vence_em.startsWith('2027')));
    d = r.assistente; assert.equal(d.totais.alunos, 149); assert.deepEqual(d.pendencias, ['vagas']);
    // F4-V: duas etapas educacionais, cada uma com as suas vagas (a cópia traz as vagas de cada etapa).
    const [AF, EM] = WIZARD_DEMO.ETAPAS.map(e => e.id);
    assert.deepEqual(d.por_etapa.map(e => [e.nome, e.turmas, e.alunos, e.vagas, e.orientadores]), [['Anos finais', 2, 61, 24, 3], ['Ensino médio', 3, 88, 28, 3]]);
    assert.deepEqual(d.orientadores.find(o => o.nome === 'Otávio Siqueira').vagas, { [AF]: 10, [EM]: 4 });
    await assert.rejects(service.open(coord, d.id), e => e.status === 409);
    const found = await pickerSearchService.professors(coord, { campaignId: d.id, q: 'hel' });
    assert.deepEqual(found.itens.map(i => i.rotulo), ['Helena Brandão', 'Hélder Matos', 'Rachel Duarte']);
    // Com 50 vagas em cada etapa (forma antiga) o Ensino médio ainda fica sem vagas para todos; por etapa, fecha.
    const base = d.orientadores.map(o => ({ id_professor: o.id_professor, vagas: o.vagas, area: o.area }));
    d = await service.save(coord, d.id, { orientadores: [...base, { id_professor: found.itens[1].id, vagas: 50, area: null }] });
    assert.deepEqual(d.pendencias, ['vagas']);
    d = await service.save(coord, d.id, { orientadores: [...base, { id_professor: found.itens[1].id, vagas: { [AF]: 40, [EM]: 60 }, area: null }] });
    assert.deepEqual(d.pendencias, []);
    const opened = await service.open(coord, d.id); assert.equal(opened.estado, 'agendada');
    await assert.rejects(service.save(coord, d.id, { passo: 2 }), e => e.code === 'ASSISTENTE_JA_ABERTA');
    await assert.rejects(pickerSearchService.cycles(coord, { q: '' }), e => e.status === 503);
});

test('113: início conserva criação global/ciclo e rascunhos sem criação; capacidade malformada fecha o serviço', async () => {
 const who = { userId: ACTOR };
 for (const value of [
  { rascunhos: [], origens: [], pode_criar: true, criacao: { global: true, anos: [] } },
  { rascunhos: [], origens: [], pode_criar: true, criacao: { global: false, anos: [2091] } },
  { rascunhos: [draft()], origens: [{ id: CAMP }], pode_criar: false, criacao: { global: false, anos: [] } },
 ]) assert.deepEqual(await createCampaignWizardService({ gateway: gw(value).gateway }).home(who), value);
 for (const criacao of [null, {}, { global: 'true', anos: [] }, { global: false, anos: ['2091'] }, { global: false, anos: [2101] }]) {
  await assert.rejects(createCampaignWizardService({ gateway: gw({ rascunhos: [], origens: [], pode_criar: true, criacao }).gateway }).home(who), e => e.status === 503);
 }
});
