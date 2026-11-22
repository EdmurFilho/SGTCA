'use strict';
// F2-R2 (M-1): limites por conta que estavam fixos no código passam a vir da configuração (princípio do dono: o servidor
// de teste não molda a plataforma). Padrões = os valores de antes; valores fora da faixa impedem a inicialização.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { loadConfig } = require('../src/config');
const { HttpError } = require('../src/errors');
const { coordinationOverviewRouter } = require('../src/routes/coordination-overview');
const { campaignsRouter } = require('../src/routes/campaigns');
const { boardRouter } = require('../src/routes/board');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const CAMP = '123e4567-e89b-42d3-a456-426614174001';
const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true',
    CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test',
    SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };

test('COORDINATION_OVERVIEW_PER_MINUTE, CAMPAIGN_OPENING_PER_MINUTE e BOARD_COORDINATION_PER_MINUTE: padrões de antes; 5 a 5000; inválido impede a inicialização', () => {
    const cfg = loadConfig(env);
    assert.equal(cfg.coordinationOverviewPerMinute, 30); assert.equal(cfg.campaignOpeningPerMinute, 20); assert.equal(cfg.boardCoordinationPerMinute, 60);
    for (const [name, key] of [['COORDINATION_OVERVIEW_PER_MINUTE', 'coordinationOverviewPerMinute'], ['CAMPAIGN_OPENING_PER_MINUTE', 'campaignOpeningPerMinute'],
        ['BOARD_COORDINATION_PER_MINUTE', 'boardCoordinationPerMinute']]) {
        assert.equal(loadConfig({ ...env, [name]: '240' })[key], 240, name);
        for (const value of ['4', '5001', 'abc', '1e3', '-1', '12.5']) assert.throws(() => loadConfig({ ...env, [name]: value }), new RegExp(name), `${name}=${value}`);
    }
});

async function serve(mount) {
    const app = express();
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => (req.headers.authorization ? (req.auth = { userId: req.headers.authorization.endsWith('outro') ? CAMP : ACTOR }, next()) : next(new HttpError(401, 'AUTH_REQUIRED', 'Entre.')));
    mount(app, authenticate);
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (path, token = 'tok') => (await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } })).status;
    return { get, close: () => new Promise(r => server.close(r)) };
}
async function exhausts(s, path, n) {
    for (let i = 0; i < n; i++) assert.equal(await s.get(path), 200, `${path} #${i + 1}`);
    assert.equal(await s.get(path), 429, `${path} passa de ${n}`);
    assert.equal(await s.get(path, 'outro'), 200, 'outra conta não é afetada');
}

test('as rotas usam o limite configurado (Início da coordenação, abertura ao vivo, lista de bancas)', async () => {
    const s = await serve((app, authenticate) => {
        app.use('/api/coordenacao', coordinationOverviewRouter({ reportsService: { overview: async () => ({}) }, authenticate, perMinute: 5 }));
        app.use('/api/campaigns', campaignsRouter({ campaignsService: { getOpeningLive: async () => ({}) }, authenticate, openingPerMinute: 6 }));
        app.use('/api/board', boardRouter({ boardService: { listCoordination: async () => ({ itens: [] }) }, authenticate, coordinationPerMinute: 7 }));
    });
    try {
        await exhausts(s, '/api/coordenacao/visao-geral', 5);
        await exhausts(s, `/api/campaigns/${CAMP}/abertura`, 6);
        await exhausts(s, '/api/board/coordination?filtro=agendadas', 7);
    } finally { await s.close(); }
});

test('BOARD_EVALUATION_CALC_PER_MINUTE (F3-C): padrão 120; 10 a 5000; inválido impede a inicialização', () => {
    assert.equal(loadConfig(env).boardEvaluationCalcPerMinute, 120);
    assert.equal(loadConfig({ ...env, BOARD_EVALUATION_CALC_PER_MINUTE: '300' }).boardEvaluationCalcPerMinute, 300);
    for (const value of ['9', '5001', 'abc', '1e3', '-1', '12.5']) {
        assert.throws(() => loadConfig({ ...env, BOARD_EVALUATION_CALC_PER_MINUTE: value }), /BOARD_EVALUATION_CALC_PER_MINUTE/, value);
    }
});

test('nota ao vivo da avaliação usa o limite configurado, em balde próprio, sem gastar o do rascunho', async () => {
    const app = express();
    app.use(express.json());
    const authenticate = (req, res, next) => { req.requestId = 'req'; req.auth = { userId: req.headers.authorization.endsWith('outro') ? CAMP : ACTOR }; next(); };
    app.use('/api/board', boardRouter({ boardService: { calculateMyGrade: async () => ({}), getMyEvaluation: async () => ({}) }, authenticate, evaluationCalcPerMinute: 4 }));
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api/board/${CAMP}/evaluation`;
    const calc = (token = 'tok') => fetch(base + '/calculation', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{"notas":[]}' }).then(r => r.status);
    try {
        for (let i = 0; i < 4; i++) assert.equal(await calc(), 200);
        assert.equal(await calc(), 429);
        assert.equal(await calc('outro'), 200, 'outra conta não é afetada');
        assert.equal((await fetch(base, { headers: { Authorization: 'Bearer tok' } })).status, 200, 'o balde da avaliação continua inteiro');
    } finally { await new Promise(r => server.close(r)); }
});

test('lista de bancas da coordenação não gasta o balde das ações de avaliação (balde próprio)', async () => {
    const s = await serve((app, authenticate) => {
        app.use('/api/board', boardRouter({ boardService: { listCoordination: async () => ({ itens: [] }), listEvaluationModels: async () => [] }, authenticate, coordinationPerMinute: 5 }));
    });
    try {
        for (let i = 0; i < 5; i++) assert.equal(await s.get('/api/board/coordination?filtro=agendadas'), 200);
        assert.equal(await s.get('/api/board/coordination?filtro=agendadas'), 429);
        assert.notEqual(await s.get('/api/board/evaluation-models'), 429, 'o balde de avaliação continua inteiro');
    } finally { await s.close(); }
});
