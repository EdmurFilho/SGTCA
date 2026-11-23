'use strict';
// F2-E (086): lista de projetos da coordenação — serviço, rota, limite por conta e configuração.
// O que o banco decide (permissão, etapa da Trilha, filtros, paginação) está em database/tests/project-list-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createProjectListService } = require('../src/services/project-list-service');
const { projectListRouter } = require('../src/routes/project-list');
const { loadConfig } = require('../src/config');
const { HttpError } = require('../src/errors');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const OTHER = '123e4567-e89b-42d3-a456-426614174099';
const CAMP = '123e4567-e89b-42d3-a456-426614174001';
const CYCLE = '123e4567-e89b-42d3-a456-426614174002';
const id = n => `123e4567-e89b-42d3-a456-4266141742${String(n).padStart(2, '0')}`;
const pgError = marker => Object.assign(new Error(marker), { code: 'P0001' });
const camp = { id: CAMP, codigo: 'C1', nome: 'Campanha', estado: 'aberta', id_ciclo: CYCLE };
const row = (n, extra = {}) => ({ id_projeto: id(n), aluno: 'Ana', orientador: 'Prof', turma: '3º A', tema: 'Tema', estado_projeto: 'em_producao', etapa: 'producao', versoes: 2, ultimo_envio: '2026-11-10T12:00:00Z', ...extra });
const page = (itens, extra = {}) => ({ campanhas: [camp], campanha: camp, pagina: 1, limite: 20, agora: '2026-11-18T12:00:00Z', total: itens.length,
    contagens: { todas: itens.length, inscricao: 0, tema: 0, producao: itens.length, banca: 0, resultado: 0, acervo: 0, concluido: 0 }, itens, ...extra });

function gw(result) {
    const calls = [];
    return { calls, gateway: { async withActor(who, fn) { calls.push({ who }); return fn({ async query(sql, values) { calls.at(-1).sql = sql; calls.at(-1).values = values;
        if (result instanceof Error) throw result; return { rows: [{ r: result }] }; } }); } } };
}

test('serviço: uma única chamada ao banco por página, com a identidade do ator e os filtros como parâmetros', async () => {
    const g = gw(page([row(1), row(2)]));
    const out = await createProjectListService({ gateway: g.gateway }).list({ userId: ACTOR, requestId: 'r1' },
        { campanha: CAMP, q: 'ana', etapa: 'producao', turma: id(5), orientador: id(6), pagina: 2, limite: 20 });
    assert.equal(g.calls.length, 1, 'não consulta por linha');
    assert.match(g.calls[0].sql, /listar_projetos_coordenacao\(\$1::uuid,\$2::text,\$3::text,\$4::uuid,\$5::uuid,\$6::integer,\$7::integer\)/);
    assert.deepEqual(g.calls[0].values, [CAMP, 'ana', 'producao', id(5), id(6), 2, 20]);
    assert.deepEqual(g.calls[0].who, { userId: ACTOR, requestId: 'r1' });
    assert.equal(out.itens.length, 2); assert.equal(out.total, 2); assert.equal(out.contagens.todas, 2);
    // F4-R2 (I-1): com o id do projeto, a versão de 8 parâmetros (109); o id vai como parâmetro, nunca no texto.
    const g2 = gw(page([row(3)]));
    await createProjectListService({ gateway: g2.gateway }).list({ userId: ACTOR, requestId: 'r2' }, { campanha: CAMP, q: '', pagina: 1, limite: 20, projeto: id(3) });
    assert.match(g2.calls[0].sql, /listar_projetos_coordenacao\(\$1::uuid,\$2::text,\$3::text,\$4::uuid,\$5::uuid,\$6::integer,\$7::integer,\$8::uuid\)/);
    assert.deepEqual(g2.calls[0].values, [CAMP, '', null, null, null, 1, 20, id(3)]);
});

test('serviço: só saem os campos conhecidos; resposta fora do formato vira 503; erros do banco traduzidos', async () => {
    const leaky = page([{ ...row(1), email: 'ana@escola.example', id_aluno: id(9), nota: 9.5 }]);
    const out = await createProjectListService({ gateway: gw(leaky).gateway }).list({ userId: ACTOR }, { pagina: 1, limite: 20 });
    assert.deepEqual(Object.keys(out.itens[0]).sort(), ['aluno', 'estado_projeto', 'etapa', 'id_projeto', 'orientador', 'tema', 'turma', 'ultimo_envio', 'versoes']);
    assert.ok(!JSON.stringify(out).includes('escola.example'));
    const svc = r => createProjectListService({ gateway: gw(r).gateway });
    for (const bad of [null, page([row(1, { etapa: 'inventada' })]), page([row(1, { estado_projeto: 'x' })]), page([row(1, { id_projeto: 'x' })]), { ...page([]), total: 'muitos' }, { ...page([]), campanha: null }])
        await assert.rejects(svc(bad).list({ userId: ACTOR }, { pagina: 1, limite: 20 }), e => e.status === 503 && e.code === 'PROJECTS_UNAVAILABLE');
    const mapped = [['SGTCA_ACESSO_NEGADO', 403, 'PROJECTS_FORBIDDEN'], ['SGTCA_PERMISSAO_NEGADA', 403, 'PROJECTS_FORBIDDEN'], ['SGTCA_ATOR_AUSENTE', 403, 'PROJECTS_FORBIDDEN'],
        ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404, 'PROJECTS_CAMPAIGN_NOT_FOUND'], ['PROJETOS_ENTRADA_INVALIDA', 400, 'PROJECTS_INPUT_INVALID']];
    for (const [marker, status, code] of mapped)
        await assert.rejects(svc(pgError(marker)).list({ userId: ACTOR }, { pagina: 1, limite: 20 }), e => e.status === status && e.code === code && !e.message.includes(marker), marker);
    await assert.rejects(svc(Object.assign(new Error('falha interna com detalhes'), { code: 'ECONNRESET' })).list({ userId: ACTOR }, { pagina: 1, limite: 20 }), e => e.status === 503 && !/detalhes/.test(e.message));
    await assert.rejects(createProjectListService({ gateway: null }).list({ userId: ACTOR }, { pagina: 1, limite: 20 }), e => e.status === 503);
});

async function serve(service, { perMinute } = {}) {
    const app = express();
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => {
        const token = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!token) return next(new HttpError(401, 'AUTH_REQUIRED', 'Entre novamente.'));
        req.auth = { userId: token === 'outro' ? OTHER : ACTOR }; return next();
    };
    app.use('/api', projectListRouter({ projectListService: service, authenticate, perMinute }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (path, token = 'tok') => { const res = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} }); return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json().catch(() => null) }; };
    return { get, close: () => new Promise(r => server.close(r)) };
}
function fake() {
    const calls = [];
    return { calls, service: { list: async (actor, input) => { calls.push({ actor, input }); return page([row(1)]); } } };
}

test('rota: sem token 401; padrões; filtros válidos chegam ao serviço; resposta sem cache', async () => {
    const f = fake(), s = await serve(f.service);
    try {
        assert.equal((await s.get('/api/coordination/projects', null)).status, 401);
        const ok = await s.get('/api/coordination/projects');
        assert.equal(ok.status, 200); assert.equal(ok.cache, 'no-store'); assert.equal(ok.body.data.itens.length, 1);
        assert.deepEqual(f.calls.at(-1), { actor: { userId: ACTOR, requestId: 'req' }, input: { campanha: null, q: '', etapa: null, turma: null, orientador: null, projeto: null, pagina: 1, limite: 20 } });
        const q = new URLSearchParams({ campanha: CAMP.toUpperCase(), q: '  ana  ', etapa: 'banca', turma: id(5), orientador: id(6), pagina: '3', limite: '50' });
        assert.equal((await s.get(`/api/coordination/projects?${q}`)).status, 200);
        assert.deepEqual(f.calls.at(-1).input, { campanha: CAMP, q: 'ana', etapa: 'banca', turma: id(5), orientador: id(6), projeto: null, pagina: 3, limite: 50 });
        // F4-R2 (I-1): filtro pelo id do projeto.
        assert.equal((await s.get(`/api/coordination/projects?campanha=${CAMP}&projeto=${id(7).toUpperCase()}`)).status, 200);
        assert.equal(f.calls.at(-1).input.projeto, id(7));
    } finally { await s.close(); }
});

test('rota: chaves, UUID, etapa, inteiros e texto inválidos são recusados antes do serviço', async () => {
    const f = fake(), s = await serve(f.service);
    try {
        for (const path of ['campanha=x', 'turma=1', 'orientador=../x', 'etapa=inventada', 'pagina=0', 'pagina=abc', 'pagina=1e3', 'pagina=-1', 'limite=0', 'limite=51', 'limite=2.5',
            `q=${'x'.repeat(81)}`, 'q=a%00b', 'papel=admin', 'q=a&q=b', 'pagina=100001', 'projeto=Bruna%20Prado', 'projeto=1', `projeto=${id(1)}&projeto=${id(2)}`]) {
            const r = await s.get(`/api/coordination/projects?${path}`);
            assert.equal(r.status, 400, path); assert.equal(r.body.code, 'PROJECTS_INPUT_INVALID', path);
        }
        assert.equal(f.calls.length, 0, 'nada inválido chega ao serviço');
    } finally { await s.close(); }
});

test('rota: erros do serviço passam em frase; sem serviço 503; limite por conta configurável', async () => {
    const forbid = await serve({ list: async () => { throw new HttpError(403, 'PROJECTS_FORBIDDEN', 'Sua conta não pode ver os projetos desta campanha.'); } });
    try { const r = await forbid.get('/api/coordination/projects'); assert.equal(r.status, 403); assert.match(r.body.error, /não pode ver/); } finally { await forbid.close(); }
    const none = await serve(null);
    try { assert.equal((await none.get('/api/coordination/projects')).status, 503); } finally { await none.close(); }
    const f = fake(), s = await serve(f.service, { perMinute: 10 });
    try {
        for (let i = 0; i < 10; i++) assert.equal((await s.get('/api/coordination/projects')).status, 200);
        const limited = await s.get('/api/coordination/projects'); assert.equal(limited.status, 429); assert.equal(limited.body.code, 'RATE_LIMITED');
        assert.equal((await s.get('/api/coordination/projects', 'outro')).status, 200);
    } finally { await s.close(); }
});

test('PROJECT_LIST_PER_MINUTE: padrão 120; aceita 10 a 5000; valor inválido impede a inicialização', () => {
    const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true',
        CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test',
        SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };
    const cfg = loadConfig(env);
    assert.equal(cfg.projectListPerMinute, 120);
    assert.equal(loadConfig({ ...env, PROJECT_LIST_PER_MINUTE: '600' }).projectListPerMinute, 600);
    for (const value of ['9', '5001', 'abc', '1e3', '-1', '12.5']) assert.throws(() => loadConfig({ ...env, PROJECT_LIST_PER_MINUTE: value }), /PROJECT_LIST_PER_MINUTE/, value);
});

// ───────────── F2-R2 (I-4): exportação auditada pelo servidor ─────────────
async function servePost(service, opts = {}) {
    const app = express();
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => {
        const token = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!token) return next(new HttpError(401, 'AUTH_REQUIRED', 'Entre novamente.'));
        req.auth = { userId: ACTOR }; return next();
    };
    app.use('/api', projectListRouter({ projectListService: service, authenticate, ...opts }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (body, token = 'tok') => {
        const res = await fetch(base + '/api/coordination/projects/export', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body) });
        return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json().catch(() => null) };
    };
    return { post, close: () => new Promise(r => server.close(r)) };
}

test('exportação (serviço): uma chamada ao banco com campanha e ids; só saem campos conhecidos; erros traduzidos', async () => {
    const g = gw({ campanha: camp, agora: '2026-11-18T12:00:00Z', itens: [{ ...row(1), email: 'ana@escola.example' }] });
    const out = await createProjectListService({ gateway: g.gateway }).exportRows({ userId: ACTOR, requestId: 'r1' }, { campanha: CAMP, ids: [id(1), id(2)] });
    assert.equal(g.calls.length, 1);
    assert.match(g.calls[0].sql, /exportar_projetos_coordenacao\(\$1::uuid,\$2::uuid\[\]\)/);
    assert.deepEqual(g.calls[0].values, [CAMP, [id(1), id(2)]]); assert.deepEqual(g.calls[0].who, { userId: ACTOR, requestId: 'r1' });
    assert.equal(out.itens.length, 1); assert.ok(!JSON.stringify(out).includes('escola.example')); assert.equal(out.campanha.id, CAMP);
    const svc = r => createProjectListService({ gateway: gw(r).gateway });
    for (const bad of [null, { campanha: camp, itens: 'x' }, { campanha: null, itens: [] }, { campanha: camp, itens: [row(1, { etapa: 'x' })] }])
        await assert.rejects(svc(bad).exportRows({ userId: ACTOR }, { campanha: CAMP, ids: [id(1)] }), e => e.status === 503);
    await assert.rejects(svc(pgError('SGTCA_PERMISSAO_NEGADA')).exportRows({ userId: ACTOR }, { campanha: CAMP, ids: [id(1)] }), e => e.status === 403 && e.code === 'PROJECTS_FORBIDDEN');
    await assert.rejects(svc(pgError('PROJETOS_ENTRADA_INVALIDA')).exportRows({ userId: ACTOR }, { campanha: CAMP, ids: [id(1)] }), e => e.status === 400);
});

test('exportação (rota): sem token 401; corpo validado antes do serviço; ids repetidos somem; limite configurável de projetos por arquivo', async () => {
    const calls = [];
    const service = { exportRows: async (actor, input) => { calls.push({ actor, input }); return { campanha: camp, agora: null, itens: [row(1)] }; } };
    const s = await servePost(service, { exportMaxRows: 3 });
    try {
        assert.equal((await s.post({ campanha: CAMP, ids: [id(1)] }, null)).status, 401);
        const ok = await s.post({ campanha: CAMP.toUpperCase(), ids: [id(1), id(1).toUpperCase(), id(2)] });
        assert.equal(ok.status, 200); assert.equal(ok.cache, 'no-store'); assert.equal(ok.body.data.itens.length, 1);
        assert.deepEqual(calls.at(-1), { actor: { userId: ACTOR, requestId: 'req' }, input: { campanha: CAMP, ids: [id(1), id(2)] } });
        for (const bad of [{}, { campanha: CAMP }, { campanha: CAMP, ids: [] }, { campanha: 'x', ids: [id(1)] }, { campanha: CAMP, ids: ['x'] }, { campanha: CAMP, ids: id(1) },
            { campanha: CAMP, ids: [id(1)], papel: 'admin' }, [CAMP], { campanha: CAMP, ids: [null] }]) {
            const r = await s.post(bad); assert.equal(r.status, 400, JSON.stringify(bad)); assert.equal(r.body.code, 'PROJECTS_INPUT_INVALID', JSON.stringify(bad));
        }
        const many = await s.post({ campanha: CAMP, ids: [1, 2, 3, 4].map(id) });
        assert.equal(many.status, 400); assert.equal(many.body.code, 'PROJECTS_EXPORT_TOO_MANY'); assert.match(many.body.error, /até 3 projetos/);
        assert.equal(calls.length, 1, 'nada inválido chega ao serviço');
    } finally { await s.close(); }
    const none = await servePost(null);
    try { assert.equal((await none.post({ campanha: CAMP, ids: [id(1)] })).status, 503); } finally { await none.close(); }
});

test('exportação (rota): 1000 projetos cabem no corpo (acima dos 32 KB do leitor geral), e o app não lê esta rota com o leitor geral', async () => {
    const calls = [];
    const service = { exportRows: async (actor, input) => { calls.push(input); return { campanha: camp, agora: null, itens: [] }; } };
    const ids = Array.from({ length: 1000 }, (_, i) => `123e4567-e89b-42d3-a456-${String(426614170000 + i).padStart(12, '0')}`);
    assert.ok(JSON.stringify({ campanha: CAMP, ids }).length > 32 * 1024);
    const s = await servePost(service);
    try { const r = await s.post({ campanha: CAMP, ids }); assert.equal(r.status, 200); assert.equal(calls.at(-1).ids.length, 1000); } finally { await s.close(); }
    // O app inteiro: o leitor geral de JSON (32 KB) não pode recusar este corpo antes da rota.
    const { createApp } = require('../src/app');
    const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: ['https://sgtca.escola.test'], supabaseUrl: 'https://supabase.escola.test',
        supabaseInternalUrl: 'http://127.0.0.1:8000', supabaseAnonKey: 'anon-publica', supabaseServiceRoleKey: 'segredo-do-servidor' };
    const auth = { async authenticate(token) { if (token !== 'tok') throw new HttpError(401, 'INVALID_TOKEN', 'Entre novamente.'); return { userId: ACTOR, email: 'coord@escola.test' }; }, async checkReadiness() {} };
    const app = createApp({ config, service: auth, projectListService: service, logger: { log() {}, error() {} } });
    const server = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    try {
        const r = await fetch(`http://127.0.0.1:${server.address().port}/api/coordination/projects/export`, { method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' }, body: JSON.stringify({ campanha: CAMP, ids }) });
        assert.equal(r.status, 200); assert.equal(calls.at(-1).ids.length, 1000); assert.equal(calls.length, 2);
    } finally { await new Promise(r => server.close(r)); }
});

test('PROJECT_EXPORT_MAX_ROWS: padrão 1000; aceita 1 a 5000; valor inválido impede a inicialização', () => {
    const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true',
        CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test',
        SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };
    assert.equal(loadConfig(env).projectExportMaxRows, 1000);
    assert.equal(loadConfig({ ...env, PROJECT_EXPORT_MAX_ROWS: '5000' }).projectExportMaxRows, 5000);
    for (const value of ['0', '5001', 'abc', '1e3', '-1']) assert.throws(() => loadConfig({ ...env, PROJECT_EXPORT_MAX_ROWS: value }), /PROJECT_EXPORT_MAX_ROWS/, value);
});
