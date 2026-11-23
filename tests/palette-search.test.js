'use strict';
// F4-A (101): busca de pessoas e trabalhos da paleta "Ir para…" — serviço, rota, limites e configuração.
// O que o banco decide (quem acha o quê, por perfil, e a equivalência com as telas) está no ensaio SQL
// database/tests/palette-search-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createPaletteSearchService, destination } = require('../src/services/palette-search-service');
const { paletteSearchRouter } = require('../src/routes/palette-search');
const { loadConfig } = require('../src/config');
const { HttpError } = require('../src/errors');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const OTHER = '123e4567-e89b-42d3-a456-426614174099';
const CAMP = '123e4567-e89b-42d3-a456-426614174001';
const id = n => `123e4567-e89b-42d3-a456-4266141742${String(n).padStart(2, '0')}`;
const pgError = marker => Object.assign(new Error(marker), { code: 'P0001' });
const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true',
    CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test',
    SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };

function gw(result) {
    const calls = [];
    return { calls, gateway: { async withActor(who, fn) { calls.push({ who }); return fn({ async query(sql, values) { calls.at(-1).sql = sql; calls.at(-1).values = values; if (result instanceof Error) throw result; return { rows: [{ r: result }] }; } }); } } };
}

test('serviço: chama buscar_paleta com a identidade do ator e o teto; só sai o mínimo, com o endereço da tela certa', async () => {
    const g = gw({ itens: [
        { tipo: 'orientando', id: id(1).toUpperCase(), rotulo: 'Bruno Lima', detalhe: 'Tema', email: 'bruno@escola.example' },
        { tipo: 'projeto', id: id(2), rotulo: 'Ana Prado', detalhe: 'Orientação: Helena · Campanha', campanha: CAMP, id_aluno: id(9) },
        { tipo: 'conta', id: id(3), rotulo: 'Carla Dias', detalhe: 'Estudante · ca***@escola.example', funcao: 'aluno' },
    ], mais: true });
    const out = await createPaletteSearchService({ gateway: g.gateway }).search({ userId: ACTOR, requestId: 'req-1' }, { q: 'bru', limit: 8 });
    assert.deepEqual(g.calls[0].who, { userId: ACTOR, requestId: 'req-1' });
    assert.match(g.calls[0].sql, /sgtca\.buscar_paleta\(\$1::text,\$2::integer\)/); assert.deepEqual(g.calls[0].values, ['bru', 8]);
    assert.deepEqual(out, { mais: true, itens: [
        { tipo: 'orientando', id: id(1), rotulo: 'Bruno Lima', detalhe: 'Tema', href: `/teacher?projeto=${id(1)}` },
        { tipo: 'projeto', id: id(2), rotulo: 'Ana Prado', detalhe: 'Orientação: Helena · Campanha', campanha: CAMP, href: `/projects-admin?campanha=${CAMP}&projeto=${id(2)}` },
        { tipo: 'conta', id: id(3), rotulo: 'Carla Dias', detalhe: 'Estudante · ca***@escola.example', href: `/accounts?conta=${id(3)}` },
    ] });
    assert.ok(!JSON.stringify(out).includes('bruno@'), 'campo extra do banco não sai');
    // O endereço leva só identificadores: nunca o nome nem o texto buscado.
    const U = '[0-9a-f-]{36}';
    for (const i of out.itens) assert.match(i.href, new RegExp(`^/(teacher\\?projeto=${U}|projects-admin\\?campanha=${U}&projeto=${U}|accounts\\?conta=${U})$`), i.href);
    assert.equal(destination({ tipo: 'conta', id: id(4) }), `/accounts?conta=${id(4)}`);
});

test('serviço: resposta fora do formato vira 503; erros do banco traduzidos sem vazar o marcador', async () => {
    const svc = r => createPaletteSearchService({ gateway: gw(r).gateway });
    const actor = { userId: ACTOR };
    const many = { itens: Array.from({ length: 9 }, (_, n) => ({ tipo: 'conta', id: id(n), rotulo: 'P', detalhe: null })), mais: true };
    for (const bad of [many, { itens: [{ tipo: 'banca', id: id(1), rotulo: 'P' }], mais: false }, { itens: [{ tipo: 'conta', id: 'x', rotulo: 'P' }], mais: false },
        { itens: [{ tipo: 'projeto', id: id(1), rotulo: 'P' }], mais: false }, { itens: [{ tipo: 'conta', id: id(1), rotulo: ' ' }], mais: false }, { itens: [], mais: 'sim' }, null])
        await assert.rejects(svc(bad).search(actor, { q: 'abc', limit: 8 }), e => e.status === 503 && e.code === 'SEARCH_UNAVAILABLE', JSON.stringify(bad));
    for (const [marker, status, code] of [['BUSCA_TEXTO_INVALIDO', 400, 'SEARCH_TEXT_INVALID'], ['BUSCA_LIMITE_INVALIDO', 400, 'SEARCH_TEXT_INVALID'],
        ['SGTCA_ATOR_AUSENTE', 403, 'SEARCH_FORBIDDEN'], ['SGTCA_ATOR_INVALIDO', 403, 'SEARCH_FORBIDDEN'], ['OUTRO_ERRO', 503, 'SEARCH_UNAVAILABLE']])
        await assert.rejects(svc(pgError(marker)).search(actor, { q: 'abc', limit: 8 }), e => e.status === status && e.code === code && !e.message.includes(marker), marker);
    await assert.rejects(createPaletteSearchService({ gateway: null }).search(actor, { q: 'abc', limit: 8 }), e => e.status === 503);
    await assert.rejects(svc({ itens: [], mais: false }).search(actor, { q: 'abc', limit: 21 }), e => e.status === 503, 'teto acima de 20 nem chega ao banco');
});

async function serve(options) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, _res, next) => (req.headers.authorization ? (req.auth = { userId: req.headers.authorization.endsWith('outro') ? OTHER : ACTOR }, next()) : next(new HttpError(401, 'AUTH_REQUIRED', 'Entre.')));
    app.use('/api/paleta', paletteSearchRouter({ authenticate, ...options }));
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (body, { token = 'tok', path = '/api/paleta/busca', method = 'POST' } = {}) => {
        const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: method === 'POST' ? JSON.stringify(body) : undefined });
        return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json().catch(() => ({})) };
    };
    return { post, close: () => new Promise(r => server.close(r)) };
}

test('rota: POST com { q } (o nome não vai para o endereço); sessão obrigatória; mínimo de letras sem contar espaço; teto configurado', async () => {
    const calls = [];
    const paletteSearchService = { search: async (actor, input) => { calls.push({ actor, input }); return { itens: [], mais: false }; } };
    const s = await serve({ paletteSearchService, minChars: 4, maxResults: 5 });
    try {
        assert.equal((await s.post({ q: 'bruno' }, { token: null })).status, 401);
        const ok = await s.post({ q: 'Bruno' });
        assert.equal(ok.status, 200); assert.equal(ok.cache, 'no-store');
        assert.deepEqual(ok.body, { data: { itens: [], mais: false, minimo: 4 } });
        assert.deepEqual(calls[0], { actor: { userId: ACTOR, requestId: 'req' }, input: { q: 'Bruno', limit: 5 } });
        for (const q of ['bru', 'b r u', ' á é ', 'x'.repeat(81)]) {
            const r = await s.post({ q }); assert.equal(r.status, 400, q); assert.equal(r.body.code, 'SEARCH_TEXT_INVALID'); assert.match(r.body.error, /pelo menos 4 letras/);
        }
        for (const body of [{}, { q: 5 }, { q: 'bruno', extra: 1 }, ['bruno'], { q: 'y'.repeat(201) }]) assert.equal((await s.post(body)).body.code, 'SEARCH_INPUT_INVALID', JSON.stringify(body));
        assert.equal((await s.post(null, { path: '/api/paleta/busca?q=bruno', method: 'GET' })).status, 404, 'GET com o nome no endereço não existe');
        assert.equal((await s.post({ q: 'bruno' }, { path: '/api/paleta/busca?q=bruno' })).body.code, 'SEARCH_INPUT_INVALID', 'nada pelo endereço');
        assert.equal(calls.length, 1, 'entrada inválida não chega ao serviço');
    } finally { await s.close(); }
    const sem = await serve({});
    try { assert.equal((await sem.post({ q: 'bruno' })).status, 503); } finally { await sem.close(); }
});

test('rota: limite por conta por minuto e por hora, configuráveis; outra conta não é afetada', async () => {
    const paletteSearchService = { search: async () => ({ itens: [], mais: false }) };
    const porMinuto = await serve({ paletteSearchService, perMinute: 5, perHour: 100 });
    try {
        for (let i = 0; i < 5; i++) assert.equal((await porMinuto.post({ q: 'bruno' })).status, 200, `#${i + 1}`);
        const barrada = await porMinuto.post({ q: 'bruno' });
        assert.equal(barrada.status, 429); assert.equal(barrada.body.code, 'RATE_LIMITED'); assert.match(barrada.body.error, /Aguarde/);
        assert.equal((await porMinuto.post({ q: 'bruno' }, { token: 'tok-outro' })).status, 200);
    } finally { await porMinuto.close(); }
    const porHora = await serve({ paletteSearchService, perMinute: 100, perHour: 3 });
    try {
        for (let i = 0; i < 3; i++) assert.equal((await porHora.post({ q: 'bruno' })).status, 200);
        assert.equal((await porHora.post({ q: 'bruno' })).status, 429, 'teto por hora');
        // Texto curto também conta: tentar letra a letra não escapa do limite.
        assert.equal((await porHora.post({ q: 'b' })).status, 429);
    } finally { await porHora.close(); }
});

test('configuração: PALETTE_SEARCH_* com padrões, faixas e erro que impede a inicialização', () => {
    const cfg = loadConfig(env);
    assert.equal(cfg.paletteSearchPerMinute, 30); assert.equal(cfg.paletteSearchPerHour, 300);
    assert.equal(cfg.paletteSearchMinChars, 3); assert.equal(cfg.paletteSearchMaxResults, 8);
    const faixas = [['PALETTE_SEARCH_PER_MINUTE', 'paletteSearchPerMinute', '5', '5000', ['4', '5001']], ['PALETTE_SEARCH_PER_HOUR', 'paletteSearchPerHour', '10', '100000', ['9', '100001']],
        ['PALETTE_SEARCH_MIN_CHARS', 'paletteSearchMinChars', '3', '20', ['2', '21']], ['PALETTE_SEARCH_MAX_RESULTS', 'paletteSearchMaxResults', '1', '20', ['0', '21']]];
    for (const [name, key, min, max, fora] of faixas) {
        assert.equal(loadConfig({ ...env, [name]: min })[key], Number(min), name);
        assert.equal(loadConfig({ ...env, [name]: max })[key], Number(max), name);
        for (const value of [...fora, 'abc', '1e3', '-1', '2.5']) assert.throws(() => loadConfig({ ...env, [name]: value }), new RegExp(name), `${name}=${value}`);
    }
});
