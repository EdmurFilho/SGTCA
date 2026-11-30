'use strict';
// UI-MENSAGENS-2 (migração 124): lista de conversas da página de Mensagens. Serviço (DTO mínimo, cursor opaco, erros) e
// rota (consulta fechada, limite por conta configurável). A regra de acesso em si é a do banco: ver
// database/tests/message-channel-list-local.cjs (ensaio em PostgreSQL 16). Aqui a simulação em memória só imita o contrato.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { randomUUID } = require('node:crypto');
const { createMessageChannelService } = require('../src/services/message-channel-service');
const { messageChannelRouter } = require('../src/routes/message-channel');
const { loadConfig } = require('../src/config');
const { createMemoryAdmin, ids } = require('./helpers/active-accounts-admin.cjs');
const { createMessageMemory } = require('./helpers/message-history-memory.cjs');

function fixture() {
    const memory = createMemoryAdmin(); const synthetic = createMessageMemory(memory); const calls = [];
    const gateway = { async withActor(actor, operation) { calls.push({ actor }); return operation({ async query(sql, values) { calls.push({ sql, values }); return synthetic.query(actor.userId, sql, values); } }); } };
    return { memory, calls, service: createMessageChannelService({ gateway }) };
}
function fixed(row) { return createMessageChannelService({ gateway: { async withActor(actor, op) { return op({ async query() { return { rows: [{ resultado: row }] }; } }); } } }); }
const item = (over = {}) => ({ projeto: { id: ids.project, tema: 'Tema sintético', estado: 'em_producao' }, contraparte: { nome: 'Aluno sintético' }, ultima_mensagem: { trecho: 'Olá', em: '2026-11-30T12:00:00.123456+00:00', minha: false }, nao_lidas: 2, estado_canal: 'aberto', ...over });

test('serviço: aluno e professor veem só os próprios canais; outra conta não vê; coordenação recebe lista vazia', async () => {
    const f = fixture();
    const professor = await f.service.channels({ userId: ids.professor, requestId: 'r1' });
    assert.deepEqual(professor.canais.map(c => c.projeto.id), [ids.project]);
    assert.equal(professor.canais[0].contraparte.nome, 'Aluno sintético');
    assert.equal(professor.canais[0].projeto.tema, 'Pesquisa com dados sintéticos');
    assert.equal(professor.proximo_cursor, null);
    const student = await f.service.channels({ userId: ids.student });
    assert.deepEqual(student.canais.map(c => c.projeto.id), [ids.project]);
    assert.equal(student.canais[0].contraparte.nome, 'Orientadora sintética');
    assert.equal(student.canais[0].ultima_mensagem.minha, false); assert.equal(student.canais[0].nao_lidas, 1);
    assert.deepEqual((await f.service.channels({ userId: ids.otherProfessor })).canais.map(c => c.projeto.id), [ids.otherProject]);
    assert.deepEqual((await f.service.channels({ userId: ids.otherStudent, projectId: ids.project })).canais, []);
    f.memory.tables.usuarios.push({ id: randomUUID(), nome: 'Coordenação', funcao: 'admin', ativo: true });
    assert.deepEqual(await f.service.channels({ userId: f.memory.tables.usuarios.at(-1).id }), { canais: [], proximo_cursor: null });
    const sql = f.calls.find(call => call.sql)?.sql;
    assert.match(sql, /sgtca\.listar_canais_mensagens\(\$1::integer,\$2::timestamptz,\$3::uuid,\$4::uuid\)/);
    assert.deepEqual(f.calls.find(call => call.sql).values, [30, null, null, null]);
    assert.ok(f.calls.filter(call => call.actor).every(call => call.actor.userId));
});

test('serviço: a lista não grava recibo nem confirma leitura', async () => {
    const f = fixture(); const synthetic = createMessageMemory(f.memory);
    const gateway = { async withActor(actor, operation) { return operation({ query: (sql, values) => synthetic.query(actor.userId, sql, values) }); } };
    const service = createMessageChannelService({ gateway });
    await service.channels({ userId: ids.student }); await service.channels({ userId: ids.student });
    assert.equal(synthetic.receipts.size, 0); assert.equal(synthetic.acknowledgements.size, 0);
    assert.equal((await service.channels({ userId: ids.student })).canais[0].nao_lidas, 1);
});

test('serviço: paginação com cursor opaco percorre todos os canais, sem repetir, e o cursor preserva microssegundos', async () => {
    const f = fixture();
    const extra = [1, 2, 3].map(n => ({ id: randomUUID(), id_aluno: randomUUID(), id_professor: ids.professor, status: 'em_producao', tema_proposto: `Tema ${n}` }));
    f.memory.tables.projetos_tca.push(...extra);
    extra.forEach((p, n) => f.memory.tables.mensagens_projeto.push({ id: randomUUID(), id_projeto: p.id, enviado_por: ids.professor, conteudo: `Mensagem ${n}`, criado_em: `2026-11-2${n}T10:00:00Z` }));
    const seen = []; let cursor = null; let pages = 0;
    do { const page = await f.service.channels({ userId: ids.professor, limit: 1, cursor }); seen.push(...page.canais.map(c => c.projeto.id)); cursor = page.proximo_cursor; pages++; assert.ok(cursor === null || /^[A-Za-z0-9_-]+$/.test(cursor)); } while (cursor && pages < 10);
    assert.equal(seen.length, 4); assert.equal(new Set(seen).size, 4);
    assert.deepEqual(seen.slice(0, 3), [extra[2].id, extra[1].id, extra[0].id], 'mais recente primeiro');
    const values = [];
    const spy = createMessageChannelService({ gateway: { async withActor(actor, op) { return op({ async query(sql, v) { values.push(v); return { rows: [{ resultado: { canais: [], proximo_cursor: null } }] }; } }); } } });
    const precise = Buffer.from(`2026-11-30T12:00:00.123456+00:00|${ids.project}`).toString('base64url');
    await spy.channels({ userId: ids.professor, limit: 5, cursor: precise });
    assert.deepEqual(values[0], [5, '2026-11-30T12:00:00.123456+00:00', ids.project, null]);
    await spy.channels({ userId: ids.professor, cursor: Buffer.from(`-infinity|${ids.project}`).toString('base64url') });
    assert.equal(values[1][1], '-infinity');
});

test('serviço: entradas inválidas viram 400 sem tocar o banco; erros do banco viram 400/401/403/503 sem detalhe', async () => {
    let touched = 0;
    const service = createMessageChannelService({ gateway: { async withActor() { touched++; return { canais: [], proximo_cursor: null }; } } });
    const bad = ['', 'a|b', '***', Buffer.from('amanhã|' + ids.project).toString('base64url'), Buffer.from('2026-11-30T12:00:00Z|nao-uuid').toString('base64url'), Buffer.from(`2026-11-30T12:00:00Z|${ids.project}|x`).toString('base64url'), 'x'.repeat(121)];
    for (const cursor of bad) await assert.rejects(service.channels({ userId: ids.student, cursor }), { status: 400, code: 'INVALID_CHANNEL_PAGE' }, cursor);
    // R8-FIX M-1: data impossível que Date.parse aceita e o PostgreSQL recusa (22008) é 400, não 503.
    for (const em of ['2026-02-30T00:00:00Z', '0000-01-01T00:00:00Z', '2026-13-01T00:00:00Z', '2026-04-31T10:00:00Z', '2026-11-30T24:00:00Z', '2026-11-30T12:60:00Z', '2025-02-29T12:00:00Z']) {
        await assert.rejects(service.channels({ userId: ids.student, cursor: Buffer.from(`${em}|${ids.project}`).toString('base64url') }), { status: 400, code: 'INVALID_CHANNEL_PAGE' }, em);
    }
    for (const limit of [0, 51, 1.5, '10']) await assert.rejects(service.channels({ userId: ids.student, limit }), { status: 400 });
    await assert.rejects(service.channels({ userId: ids.student, projectId: 'x' }), { status: 400, code: 'INVALID_PROJECT_ID' });
    await assert.rejects(service.channels({ userId: ids.student, projectId: ids.project, cursor: Buffer.from(`-infinity|${ids.project}`).toString('base64url') }), { status: 400 });
    assert.equal(touched, 0);
    for (const [message, status] of [['CANAL_LIMITE_INVALIDO', 400], ['CANAL_CURSOR_INVALIDO', 400], ['SGTCA_ATOR_AUSENTE', 401], ['SGTCA_ATOR_NAO_AUTORIZADO', 403], ['segredo interno', 503]]) {
        const failing = createMessageChannelService({ gateway: { async withActor() { throw Object.assign(new Error(message), { code: 'P0001' }); } } });
        await assert.rejects(failing.channels({ userId: ids.student }), error => error.status === status && !error.message.includes('segredo'));
    }
});

test('serviço: resposta adulterada do banco falha fechada (503) e campos a mais não passam adiante', async () => {
    const valid = { canais: [item()], proximo_cursor: null };
    const projected = await fixed({ ...valid, segredo: 1, canais: [{ ...item(), email: 'x@example.test', projeto: { ...item().projeto, id_aluno: ids.student }, contraparte: { nome: 'Aluno sintético', email: 'x' }, ultima_mensagem: { ...item().ultima_mensagem, conteudo: 'texto inteiro' } }] }).channels({ userId: ids.professor });
    assert.deepEqual(projected, valid);
    const alterations = [
        r => r.canais.push(item({ projeto: { ...item().projeto, id: randomUUID() } })), // limit 1 excedido
        r => { r.canais[0].projeto.id = 'nao-uuid'; }, r => { r.canais[0].projeto.estado = 'arquivado'; }, r => { r.canais[0].projeto.tema = 'x'.repeat(301); },
        r => { r.canais[0].contraparte = null; }, r => { r.canais[0].nao_lidas = -1; }, r => { r.canais[0].nao_lidas = '2'; }, r => { r.canais[0].estado_canal = 'bloqueado'; },
        r => { r.canais[0].ultima_mensagem.trecho = 'x'.repeat(81); }, r => { r.canais[0].ultima_mensagem.em = 'ontem'; }, r => { r.canais[0].ultima_mensagem.minha = 'sim'; },
        r => { r.proximo_cursor = { em: '2026-11-30T12:00:00Z', id: randomUUID() }; }, r => { r.canais = 'x'; },
    ];
    for (const alter of alterations) {
        const row = structuredClone(valid); alter(row);
        await assert.rejects(fixed(row).channels({ userId: ids.professor, limit: 1 }), { status: 503 });
    }
    const dup = { canais: [item(), item()], proximo_cursor: null };
    await assert.rejects(fixed(dup).channels({ userId: ids.professor }), { status: 503 });
    const other = { canais: [item()], proximo_cursor: null };
    await assert.rejects(fixed(other).channels({ userId: ids.professor, projectId: ids.otherProject }), { status: 503 });
    assert.deepEqual(await fixed({ canais: [item({ ultima_mensagem: null, contraparte: { nome: null }, projeto: { id: ids.project, tema: null, estado: 'aprovado' } })], proximo_cursor: null }).channels({ userId: ids.professor }),
        { canais: [{ projeto: { id: ids.project, tema: null, estado: 'aprovado' }, contraparte: { nome: null }, ultima_mensagem: null, nao_lidas: 2, estado_canal: 'aberto' }], proximo_cursor: null });
});

async function serve(service, listPerMinute = 60) {
    const app = express();
    const authenticate = (req, res, next) => { req.requestId = 'req-list'; req.auth = { userId: req.headers.authorization === 'Bearer outro' ? ids.otherProfessor : ids.professor }; next(); };
    app.use('/api/message-channel', messageChannelRouter({ service, authenticate, listPerMinute }));
    app.use((error, req, res, next) => { res.status(error.status || 500).json({ error: error.message, code: error.code }); }); // eslint-disable-line no-unused-vars
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api/message-channel/channels`;
    return { get: (q = '', token = 'tok') => fetch(base + q, { headers: { Authorization: `Bearer ${token}` } }), close: () => new Promise(r => server.close(r)) };
}

test('rota: consulta fechada, ator derivado da sessão, sem cache; projeto e cursor repassados', async t => {
    const calls = [];
    const s = await serve({ listMessageChannels: async input => { calls.push(input); return { canais: [], proximo_cursor: null }; } });
    t.after(() => s.close());
    let response = await s.get();
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { data: { canais: [], proximo_cursor: null } });
    assert.deepEqual(calls[0], { userId: ids.professor, requestId: 'req-list', limit: 30, cursor: null, projectId: null });
    await s.get(`?limit=5&cursor=abc_DEF-1`); assert.deepEqual(calls[1], { userId: ids.professor, requestId: 'req-list', limit: 5, cursor: 'abc_DEF-1', projectId: null });
    await s.get(`?project=${ids.project.toUpperCase()}`); assert.equal(calls[2].projectId, ids.project);
    for (const q of ['?limit=0', '?limit=51', '?limit=abc', '?limit=05', '?limit=1&limit=2', '?cursor=a%7Cb', `?cursor=x&project=${ids.project}`, '?project=nao-uuid', '?user=outro', `?actor=${ids.student}`]) {
        response = await s.get(q); assert.equal(response.status, 400, q);
    }
    assert.equal(calls.length, 3, 'consultas inválidas não chegam ao serviço');
});

test('rota: limite por conta configurável (429 com Retry-After) não afeta outra conta; serviço ausente responde 503', async t => {
    const s = await serve({ listMessageChannels: async () => ({ canais: [], proximo_cursor: null }) }, 3);
    t.after(() => s.close());
    for (let i = 0; i < 3; i++) assert.equal((await s.get()).status, 200);
    const limited = await s.get(); assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.equal((await limited.json()).code, 'RATE_LIMITED');
    assert.equal((await s.get('', 'outro')).status, 200);
    const missing = await serve({});
    try { assert.equal((await missing.get()).status, 503); } finally { await missing.close(); }
});

test('MESSAGE_CHANNEL_LIST_PER_MINUTE: padrão 60; de 10 a 5000; inválido impede a inicialização', () => {
    const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true', CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test', SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };
    assert.equal(loadConfig(env).messageChannelListPerMinute, 60);
    assert.equal(loadConfig({ ...env, MESSAGE_CHANNEL_LIST_PER_MINUTE: '240' }).messageChannelListPerMinute, 240);
    for (const value of ['9', '5001', 'abc', '1e3', '-1']) assert.throws(() => loadConfig({ ...env, MESSAGE_CHANNEL_LIST_PER_MINUTE: value }), /MESSAGE_CHANNEL_LIST_PER_MINUTE/, value);
});
