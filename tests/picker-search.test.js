'use strict';
// F2-A (082): buscas do seletor (.picker) — serviço, rotas, limite por conta e configuração.
// O que o banco decide (quem pode buscar, candidatos, teto, sem acento) está no ensaio SQL database/tests/picker-search-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createPickerSearchService, normalize } = require('../src/services/picker-search-service');
const { pickerSearchRouter } = require('../src/routes/picker-search');
const { loadConfig } = require('../src/config');
const { HttpError } = require('../src/errors');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const OTHER = '123e4567-e89b-42d3-a456-426614174099';
const CAMP = '123e4567-e89b-42d3-a456-426614174001';
const CYCLE = '123e4567-e89b-42d3-a456-426614174002';
const id = n => `123e4567-e89b-42d3-a456-4266141742${String(n).padStart(2, '0')}`;
const pgError = marker => Object.assign(new Error(marker), { code: 'P0001' });

function gw(result) {
    const calls = [];
    return { calls, gateway: { async withActor(who, fn) { calls.push({ who }); return fn({ async query(sql, values) { calls.at(-1).sql = sql; calls.at(-1).values = values; if (result instanceof Error) throw result; return { rows: [{ r: result }] }; } }); } } };
}

test('serviço: cada busca chama a função da 082 com a identidade do ator e só devolve id, rótulo e detalhe', async () => {
    const leaky = { itens: [{ id: id(1).toUpperCase(), rotulo: 'Helena Brandão', detalhe: 'he***@escola.example', email: 'helena@escola.example', funcao: 'professor' }], mais: false };
    const cases = [
        ['professors', { campaignId: CAMP, q: 'hel' }, /buscar_professores_oferta\(\$1::uuid,\$2::text\)/, [CAMP, 'hel']],
        ['students', { cycleId: CYCLE, q: 'ana' }, /buscar_alunos_ciclo\(\$1::uuid,\$2::text\)/, [CYCLE, 'ana']],
        ['cycles', { q: '' }, /buscar_ciclos\(\$1::text\)/, ['']],
    ];
    for (const [method, input, sql, values] of cases) {
        const g = gw(leaky);
        const out = await createPickerSearchService({ gateway: g.gateway })[method]({ userId: ACTOR, requestId: 'req-1' }, input);
        assert.deepEqual(out, { itens: [{ id: id(1), rotulo: 'Helena Brandão', detalhe: 'he***@escola.example' }], mais: false }, method);
        assert.deepEqual(g.calls[0].who, { userId: ACTOR, requestId: 'req-1' });
        assert.match(g.calls[0].sql, sql); assert.deepEqual(g.calls[0].values, values);
    }
    const proj = await createPickerSearchService({ gateway: gw({ itens: [{ id: id(2), rotulo: 'Ana', detalhe: 'Orientação: X', aluno: { id: id(3), nome: 'Ana', email: 'x' } }], mais: true }).gateway })
        .exceptionProjects({ userId: ACTOR }, { campaignId: CAMP, q: 'an' });
    assert.deepEqual(proj, { itens: [{ id: id(2), rotulo: 'Ana', detalhe: 'Orientação: X', aluno: { id: id(3), nome: 'Ana' } }], mais: true });
    const rec = await createPickerSearchService({ gateway: gw({ itens: [{ id: id(4), rotulo: 'Ana', detalhe: 'Conta · an***@x', tipo: 'conta' }], mais: false }).gateway }).auditRecords({ userId: ACTOR }, { q: 'an' });
    assert.equal(rec.itens[0].tipo, 'conta');
});

test('serviço: resposta fora do formato (mais de 20, id inválido, tipo desconhecido) vira 503; erros do banco traduzidos', async () => {
    const svc = r => createPickerSearchService({ gateway: gw(r).gateway });
    const many = { itens: Array.from({ length: 21 }, (_, n) => ({ id: id(n), rotulo: 'P', detalhe: null })), mais: true };
    for (const bad of [many, { itens: [{ id: 'x', rotulo: 'P' }], mais: false }, { itens: [], mais: 'sim' }, null])
        await assert.rejects(svc(bad).professors({ userId: ACTOR }, { campaignId: CAMP, q: 'pp' }), e => e.status === 503 && e.code === 'SEARCH_UNAVAILABLE');
    await assert.rejects(svc({ itens: [{ id: id(1), rotulo: 'P', tipo: 'banca' }], mais: false }).auditRecords({ userId: ACTOR }, { q: 'pp' }), e => e.status === 503);
    const mapped = [['BUSCA_TEXTO_INVALIDO', 400, 'SEARCH_TEXT_INVALID'], ['SGTCA_ACESSO_NEGADO', 403, 'SEARCH_FORBIDDEN'], ['SGTCA_ATOR_AUSENTE', 403, 'SEARCH_FORBIDDEN'],
        ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404, 'SEARCH_CONTEXT_NOT_FOUND'], ['SGTCA_CAMPANHA_INVALIDA', 400, 'SEARCH_INPUT_INVALID']];
    for (const [marker, status, code] of mapped)
        await assert.rejects(svc(pgError(marker)).professors({ userId: ACTOR }, { campaignId: CAMP, q: 'pp' }), e => e.status === status && e.code === code && !e.message.includes(marker), marker);
    await assert.rejects(svc(Object.assign(new Error('falha interna com detalhes'), { code: 'ECONNRESET' })).cycles({ userId: ACTOR }, { q: '' }), e => e.status === 503 && !/detalhes/.test(e.message));
    await assert.rejects(createPickerSearchService({ gateway: null }).cycles({ userId: ACTOR }, { q: '' }), e => e.status === 503);
});

test('serviço: catálogo filtra unidade, etapa e turma sem acento, só turmas ativas, teto de 20 e "mais"', async () => {
    const seen = [];
    const catalog = { unidades: [{ id: id(1), codigo: 'EM', nome: 'Ensino Médio', etapas: [{ id: id(2), codigo: 'E3', nome: '3ª série' }] }],
        turmas: [{ id: id(3), id_etapa: id(2), codigo: '3A', nome: '3º A', ativa: true }, { id: id(4), id_etapa: id(2), codigo: '3B', nome: '3º B', ativa: false },
            ...Array.from({ length: 25 }, (_, n) => ({ id: id(10 + n), id_etapa: id(2), codigo: `T${n}`, nome: `Turma Extra ${n}`, ativa: true }))],
        vinculos_alunos: [{ id_aluno: id(90) }] };
    const campaignsService = { async getCatalog(i) { seen.push(i); return catalog; } };
    const svc = createPickerSearchService({ gateway: gw(null).gateway, campaignsService });
    const actor = { userId: ACTOR, requestId: 'r' };
    assert.deepEqual(await svc.catalog(actor, { cycleId: CYCLE, kind: 'unidades', q: 'medio' }), { itens: [{ id: id(1), rotulo: 'Ensino Médio', detalhe: 'EM' }], mais: false });
    assert.deepEqual(await svc.catalog(actor, { cycleId: CYCLE, kind: 'etapas', q: 'SÉRIE' }), { itens: [{ id: id(2), rotulo: '3ª série', detalhe: 'E3 · Ensino Médio' }], mais: false });
    assert.deepEqual(await svc.catalog(actor, { cycleId: CYCLE, kind: 'turmas', q: '3º' }), { itens: [{ id: id(3), rotulo: '3º A', detalhe: '3A · 3ª série' }], mais: false }, 'turma inativa fora');
    const all = await svc.catalog(actor, { cycleId: CYCLE, kind: 'turmas', q: '' });
    assert.equal(all.itens.length, 20); assert.equal(all.mais, true);
    assert.ok(!JSON.stringify(all).includes(id(90)), 'vínculos de alunos não saem');
    assert.deepEqual(seen[0], { userId: ACTOR, requestId: 'r', cycleId: CYCLE });
    const denied = createPickerSearchService({ gateway: gw(null).gateway, campaignsService: { async getCatalog() { throw new HttpError(403, 'SGTCA_ACESSO_NEGADO', 'x'); } } });
    await assert.rejects(denied.catalog(actor, { cycleId: CYCLE, kind: 'turmas', q: '' }), e => e.status === 403 && e.code === 'SEARCH_FORBIDDEN');
    assert.equal(normalize('  Hélder   MATOS '), 'helder matos');
});

async function serve(service, { perMinute } = {}) {
    const app = express();
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => {
        const token = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!token) return next(new HttpError(401, 'AUTH_REQUIRED', 'Entre novamente.'));
        req.auth = { userId: token === 'outro' ? OTHER : ACTOR }; return next();
    };
    app.use('/api/busca', pickerSearchRouter({ pickerSearchService: service, authenticate, perMinute }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (path, token = 'tok') => { const res = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} }); return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json().catch(() => null) }; };
    return { get, close: () => new Promise(r => server.close(r)) };
}

function fakeService() {
    const calls = [];
    const answer = name => async (actor, input) => { calls.push({ name, actor, input }); return { itens: [{ id: id(1), rotulo: 'Fulano', detalhe: null }], mais: false }; };
    return { calls, service: { professors: answer('professors'), students: answer('students'), exceptionProjects: answer('exceptionProjects'), cycles: answer('cycles'), auditRecords: answer('auditRecords'), catalog: answer('catalog') } };
}

test('rotas: sem token 401; chaves, UUID e texto validados antes do serviço; resposta sem cache', async () => {
    const f = fakeService(); const s = await serve(f.service);
    try {
        assert.equal((await s.get(`/api/busca/professores?campanha=${CAMP}&q=hel`, null)).status, 401);
        const ok = await s.get(`/api/busca/professores?campanha=${CAMP}&q=hel`);
        assert.equal(ok.status, 200); assert.equal(ok.cache, 'no-store'); assert.deepEqual(ok.body.data.itens[0].rotulo, 'Fulano');
        assert.deepEqual(f.calls.at(-1), { name: 'professors', actor: { userId: ACTOR, requestId: 'req' }, input: { campaignId: CAMP, q: 'hel' } });
        const before = f.calls.length;
        for (const path of [`/api/busca/professores?campanha=${CAMP}&q=h`, `/api/busca/professores?campanha=${CAMP}&q=%20%20`, `/api/busca/professores?campanha=${CAMP}`,
            `/api/busca/professores?campanha=${CAMP}&q=${'x'.repeat(81)}`, `/api/busca/alunos?ciclo=${CYCLE}&q=a`, `/api/busca/registros-auditoria?q=a`]) {
            const r = await s.get(path); assert.equal(r.status, 400, path); assert.equal(r.body.code, 'SEARCH_TEXT_INVALID', path); assert.match(r.body.error, /2 letras/);
        }
        for (const path of [`/api/busca/professores?campanha=x&q=hel`, `/api/busca/professores?q=hel`, `/api/busca/professores?campanha=${CAMP}&q=hel&papel=admin`,
            `/api/busca/professores?campanha=${CAMP}&q=hel&q=ana`, `/api/busca/alunos?ciclo=../x&q=ana`, `/api/busca/catalogo/turmas?q=`]) {
            const r = await s.get(path); assert.equal(r.status, 400, path); assert.equal(r.body.code, 'SEARCH_INPUT_INVALID', path);
        }
        assert.equal(f.calls.length, before, 'nada inválido chega ao serviço');
        assert.equal((await s.get(`/api/busca/catalogo/vinculos?ciclo=${CYCLE}`)).status, 404);
        // Texto vazio só onde a lista é curta (ciclos e catálogo); acento contado como uma letra.
        assert.equal((await s.get('/api/busca/ciclos')).status, 200);
        assert.equal((await s.get(`/api/busca/catalogo/turmas?ciclo=${CYCLE}`)).status, 200);
        assert.deepEqual(f.calls.at(-1).input, { cycleId: CYCLE, kind: 'turmas', q: '' });
        assert.equal((await s.get(`/api/busca/alunos?ciclo=${CYCLE}&q=${encodeURIComponent('Jú')}`)).status, 200);
        assert.equal((await s.get(`/api/busca/projetos-excecao?campanha=${CAMP}&q=an`)).status, 200);
        assert.equal((await s.get('/api/busca/registros-auditoria?q=an')).status, 200);
        assert.deepEqual(f.calls.slice(-3).map(c => c.name), ['students', 'exceptionProjects', 'auditRecords']);
    } finally { await s.close(); }
});

test('rotas: 403 do banco passa como 403 em frase; sem serviço configurado 503', async () => {
    const s = await serve({ professors: async () => { throw new HttpError(403, 'SEARCH_FORBIDDEN', 'Sua conta não pode fazer esta busca.'); } });
    try { const r = await s.get(`/api/busca/professores?campanha=${CAMP}&q=hel`); assert.equal(r.status, 403); assert.equal(r.body.error, 'Sua conta não pode fazer esta busca.'); }
    finally { await s.close(); }
    const none = await serve(null);
    try { assert.equal((await none.get('/api/busca/ciclos')).status, 503); } finally { await none.close(); }
});

test('rotas: limite de buscas por conta (configurável); outra conta não é afetada', async () => {
    const f = fakeService(); const s = await serve(f.service, { perMinute: 10 });
    try {
        for (let i = 0; i < 10; i++) assert.equal((await s.get('/api/busca/ciclos')).status, 200);
        const limited = await s.get('/api/busca/ciclos'); assert.equal(limited.status, 429); assert.equal(limited.body.code, 'RATE_LIMITED');
        assert.equal((await s.get('/api/busca/ciclos', 'outro')).status, 200);
    } finally { await s.close(); }
});

test('PICKER_SEARCH_PER_MINUTE: padrão 120; aceita 10 a 5000; valor inválido impede a inicialização', () => {
    const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true',
        CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test',
        SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };
    assert.equal(loadConfig(env).pickerSearchPerMinute, 120);
    assert.equal(loadConfig({ ...env, PICKER_SEARCH_PER_MINUTE: '600' }).pickerSearchPerMinute, 600);
    for (const value of ['9', '5001', 'abc', '1e3', '-1', '12.5'])
        assert.throws(() => loadConfig({ ...env, PICKER_SEARCH_PER_MINUTE: value }), /PICKER_SEARCH_PER_MINUTE/, value);
});
