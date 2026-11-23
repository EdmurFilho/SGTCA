'use strict';
// F4-P (migração 111): vagas garantidas e inscrição antecipada — rotas, validação, serviço (formato e erros), busca do
// seletor, chave nova do assistente e frases da auditoria. O banco decide quem pode (ensaio SQL: guaranteed-seats-local).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createCampaignsService, mapDatabaseError } = require('../src/services/campaigns-service');
const { createPickerSearchService } = require('../src/services/picker-search-service');
const { pickerSearchRouter } = require('../src/routes/picker-search');
const { campaignWizardRouter } = require('../src/routes/campaign-wizard');
const { validateGuaranteedSeat, validateEarlyEnrollment } = require('../src/campaigns-validation');
const { frase } = require('../public/audit-phrases.js');

const coord = '123e4567-e89b-42d3-a456-426614174000';
const outro = '123e4567-e89b-42d3-a456-426614174099';
const campaignId = '123e4567-e89b-42d3-a456-426614174001';
const studentId = '123e4567-e89b-42d3-a456-426614174010';
const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://supabase.test', supabaseAnonKey: 'anon' };
const logger = { log() {}, error() {} };
const service = {
    async authenticate(token) { if (token !== 'tok') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.'); return { userId: coord }; },
    async checkReadiness() {},
};
const lista = (extra = {}) => ({ id_campanha: campaignId, estado: 'agendada', abre_em: '2027-02-01T11:00:00Z', encerra_em: '2027-02-05T21:00:00Z',
    inscricao_antecipada_em: '2027-01-30T11:00:00Z', agora_servidor: '2027-01-20T11:00:00Z', pode_marcar: true, pode_definir_data: true,
    alunos: [{ id: studentId, nome: 'Lívia Fictícia', turma: '9º A', etapa: 'Anos finais', marcada_em: '2027-01-20T10:00:00Z', inscrito: false, elegivel: true }], ...extra });

function gateway(handler) {
    const calls = [];
    return { calls, async withActor(context, fn) { calls.push({ context }); return fn({ async query(sql, values) { calls.at(-1).sql = sql; calls.at(-1).values = values; return { rows: [{ resultado: await handler(context, values, sql) }] }; } }); } };
}
async function withServer(campaignsService, callback) {
    const app = createApp({ config, service, campaignsService, logger });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); }
    finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}
const req = (base, method, path, body, token = 'tok') => fetch(`${base}/api/campaigns/${campaignId}${path}`, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined });

test('validação: vaga garantida só com aluno e sim/não; sem motivo nem campo livre; data antecipada ISO ou null', () => {
    assert.deepEqual(validateGuaranteedSeat({ studentId: studentId.toUpperCase(), guaranteed: true }), { studentId, guaranteed: true });
    for (const bad of [null, [], {}, { studentId }, { studentId, guaranteed: 'sim' }, { studentId: 'x', guaranteed: true },
        { studentId, guaranteed: true, motivo: 'qualquer' }, { studentId, guaranteed: true, reason: 'texto' }]) {
        assert.throws(() => validateGuaranteedSeat(bad), e => e.status === 400, JSON.stringify(bad));
    }
    assert.deepEqual(validateEarlyEnrollment({ earlyAt: '2027-01-30T11:00:00Z' }), { earlyAt: '2027-01-30T11:00:00Z' });
    assert.deepEqual(validateEarlyEnrollment({ earlyAt: null }), { earlyAt: null });
    for (const bad of [{}, { earlyAt: 'amanhã' }, { earlyAt: 5 }, { earlyAt: '2027-02-30T11:00:00Z' }, { earlyAt: null, motivo: 'x' }]) {
        assert.throws(() => validateEarlyEnrollment(bad), e => e.status === 400, JSON.stringify(bad));
    }
});

test('rotas: ator só do token; RPCs da 111; resposta conferida campo a campo (campo a mais não sai)', async () => {
    const gw = gateway((context, values, sql) => lista({ extra: 'não sai', alunos: [{ ...lista().alunos[0], motivo: 'nunca', email: 'x@example.test' }],
        ...(/marcar/.test(sql) ? { alterou: true } : {}) }));
    await withServer(createCampaignsService({ gateway: gw }), async base => {
        let r = await req(base, 'GET', '/vagas-garantidas');
        assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
        let { data } = await r.json();
        assert.deepEqual(data, { ...lista(), data_so_recua: false }, 'servidor da 111 (sem data_so_recua): falso');
        assert.equal(gw.calls[0].sql, 'SELECT sgtca.listar_vagas_garantidas($1::uuid) AS resultado');
        r = await req(base, 'POST', '/vagas-garantidas', { studentId, guaranteed: true });
        ({ data } = await r.json());
        assert.equal(r.status, 200); assert.equal(data.alterou, true); assert.doesNotMatch(JSON.stringify(data), /nunca|example/);
        assert.equal(gw.calls[1].sql, 'SELECT sgtca.marcar_vaga_garantida($1::uuid,$2::uuid,$3::boolean) AS resultado');
        assert.deepEqual(gw.calls[1].values, [campaignId, studentId, true]);
        r = await req(base, 'POST', '/inscricao-antecipada', { earlyAt: null });
        assert.equal(r.status, 200);
        assert.equal(gw.calls[2].sql, 'SELECT sgtca.definir_inscricao_antecipada($1::uuid,$2::timestamptz) AS resultado');
        assert.deepEqual(gw.calls[2].values, [campaignId, null]);
        assert.ok(gw.calls.every(c => c.context.userId === coord));
        // ator forjado no corpo é recusado antes do banco; sem token, 401
        assert.equal((await req(base, 'POST', '/vagas-garantidas', { studentId, guaranteed: true, userId: outro })).status, 400);
        assert.equal((await req(base, 'GET', '/vagas-garantidas', undefined, null)).status, 401);
        assert.equal(gw.calls.length, 3);
    });
});

test('serviço: recusas do banco viram frases claras; resposta fora do formato vira 503; CHECK da janela vira 409', async () => {
    const casos = { VAGA_GARANTIDA_SEM_DATA: [409, /Defina primeiro a data/], VAGA_GARANTIDA_FORA_DO_PRAZO: [409, /abertura geral/],
        VAGA_GARANTIDA_ALUNO_INVALIDO: [409, /turma desta campanha/], ANTECIPADA_OBRIGATORIA: [409, /obrigatória/],
        ANTECIPADA_DEPOIS_DA_ABERTURA: [409, /antes da abertura geral/], VAGA_GARANTIDA_INVALIDA: [400, /não são válidos/], SGTCA_ACESSO_NEGADO: [403, /acesso/] };
    for (const [code, [status, text]] of Object.entries(casos)) {
        const svc = createCampaignsService({ gateway: gateway(() => { throw Object.assign(new Error(`${code} detalhe interno`), { code: 'P0001' }); }) });
        await assert.rejects(svc.setGuaranteedSeat({ userId: coord, campaignId, studentId, guaranteed: true }),
            e => e.status === status && e.code === code && text.test(e.message) && !/detalhe interno/.test(e.message), code);
    }
    const check = mapDatabaseError(Object.assign(new Error('new row violates check constraint'), { code: '23514', constraint: 'chk_campanha_antecipada_111' }));
    assert.equal(check.status, 409); assert.equal(check.code, 'ANTECIPADA_DEPOIS_DA_ABERTURA');
    assert.equal(mapDatabaseError(Object.assign(new Error('x'), { code: '23514', constraint: 'outra' })).code, 'CAMPAIGN_CONFLICT');
    for (const bad of [lista({ alunos: [{ ...lista().alunos[0], inscrito: 'não' }] }), lista({ pode_marcar: 1 }), lista({ inscricao_antecipada_em: 'ontem' }),
        lista({ alunos: {} }), lista({ id_campanha: 'x' }), lista({ data_so_recua: 'sim' })]) {
        const svc = createCampaignsService({ gateway: gateway(() => bad) });
        await assert.rejects(svc.listGuaranteedSeats({ userId: coord, campaignId }), e => e.status === 503);
    }
    // F4-R4 (112): depois da abertura geral a data só é apagada ou recuada (data_so_recua passa adiante)
    const depois = await createCampaignsService({ gateway: gateway(() => lista({ estado: 'aberta', pode_marcar: false, data_so_recua: true })) }).listGuaranteedSeats({ userId: coord, campaignId });
    assert.deepEqual([depois.pode_marcar, depois.pode_definir_data, depois.data_so_recua], [false, true, true]);
});

test('busca do seletor (F4-R4, I-2): POST /api/busca/alunos-vaga-garantida com campanha e texto no corpo; GET e consulta no endereço recusados; nada além de id, rótulo e detalhe', async () => {
    const seen = [];
    const svc = createPickerSearchService({ gateway: { async withActor(ctx, fn) { return fn({ async query(sql, values) { seen.push({ ctx, sql, values }); return { rows: [{ r: { itens: [{ id: studentId, rotulo: 'Nina Fictícia', detalhe: '9º A · Anos finais', motivo: 'x' }], mais: false } }] }; } }); } } });
    const app = express();
    app.use(express.json());
    app.use((rq, res, next) => { rq.requestId = 'req'; next(); });
    app.use('/api/busca', pickerSearchRouter({ pickerSearchService: svc, perMinute: 8, authenticate: (rq, res, next) => { rq.auth = { userId: rq.get('x-conta') || coord }; next(); } }));
    app.use((rq, res) => res.status(404).json({ code: 'ROUTE_NOT_FOUND' }));
    app.use((error, rq, res, next) => res.status(error.status || 500).json({ code: error.code })); // eslint-disable-line no-unused-vars
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api/busca/alunos-vaga-garantida`;
    const post = (body, suffix = '', conta) => fetch(base + suffix, { method: 'POST', headers: { 'content-type': 'application/json', ...(conta ? { 'x-conta': conta } : {}) }, body: JSON.stringify(body) });
    try {
        const ok = await post({ campanha: campaignId, q: 'nina' });
        assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store');
        assert.deepEqual((await ok.json()).data, { itens: [{ id: studentId, rotulo: 'Nina Fictícia', detalhe: '9º A · Anos finais' }], mais: false });
        assert.equal(seen[0].sql, 'SELECT sgtca.buscar_alunos_vaga_garantida($1::uuid,$2::text) AS r');
        assert.deepEqual(seen[0].values, [campaignId, 'nina']);
        assert.equal(seen[0].ctx.userId, coord);
        // o texto nunca vai no endereço: GET não existe e POST com consulta no endereço é recusado
        assert.equal((await fetch(`${base}?campanha=${campaignId}&q=nina`)).status, 404);
        assert.equal((await post({ campanha: campaignId, q: 'nina' }, `?q=nina`)).status, 400);
        for (const body of [{ campanha: 'x', q: 'nina' }, { campanha: campaignId, q: 'n' }, { campanha: campaignId, q: 'nina', ciclo: campaignId }, { campanha: campaignId, q: 5 }, [campaignId]]) {
            assert.equal((await post(body)).status, 400, JSON.stringify(body));
        }
        assert.equal(seen.length, 1);
        // limite por conta (o mesmo das outras buscas do seletor): a 9ª busca da mesma conta no minuto é recusada; outra conta não
        const statuses = [];
        for (let i = 0; i < 9; i++) statuses.push((await post({ campanha: campaignId, q: 'nina' }, '', 'conta-limite')).status);
        assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 429]);
        assert.equal((await post({ campanha: campaignId, q: 'nina' }, '', 'outra-conta')).status, 200);
    } finally { await new Promise(r => server.close(r)); }
});

test('assistente: salvar aceita inscricao_antecipada_em (ISO ou null) e recusa data inválida antes do banco', async () => {
    const calls = [];
    const wiz = { async save(actor, id, data) { calls.push(data); return { id, estado: 'rascunho' }; } };
    const app = express(); app.use(express.json());
    app.use((rq, res, next) => { rq.requestId = 'req'; rq.auth = { userId: coord }; next(); });
    app.use('/api/campaign-wizard', campaignWizardRouter({ campaignWizardService: wiz, authenticate: (rq, res, next) => next() }));
    app.use((error, rq, res, next) => res.status(error.status || 500).json({ code: error.code })); // eslint-disable-line no-unused-vars
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const put = body => fetch(`http://127.0.0.1:${server.address().port}/api/campaign-wizard/${campaignId}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
        assert.equal((await put({ inscricao_antecipada_em: '2027-01-30T11:00:00.000Z' })).status, 200);
        assert.equal((await put({ inscricao_antecipada_em: null, passo: 4 })).status, 200);
        assert.deepEqual(calls, [{ inscricao_antecipada_em: '2027-01-30T11:00:00.000Z' }, { inscricao_antecipada_em: null, passo: 4 }]);
        for (const bad of [{ inscricao_antecipada_em: 'amanhã' }, { inscricao_antecipada_em: 5 }, { inscricao_antecipada_em: null, motivo: 'x' }]) {
            assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
        }
        assert.equal(calls.length, 2);
    } finally { await new Promise(r => server.close(r)); }
});

test('auditoria: frases dos três eventos novos, sem nome nem identificador do aluno', () => {
    const m = frase({ acao: 'campanha.vaga_garantida_marcada', metadados: { alunos_marcados: 3 } });
    assert.equal(m.generica, false); assert.match(m.frase, /marcou um aluno com vaga garantida numa campanha \(3 alunos com vaga garantida\)/);
    assert.match(frase({ acao: 'campanha.vaga_garantida_desmarcada', metadados: { alunos_marcados: 1 } }).frase, /tirou a vaga garantida de um aluno numa campanha \(1 aluno continua com vaga garantida\)/);
    assert.match(frase({ acao: 'campanha.inscricao_antecipada_definida', metadados: { definida: true } }).frase, /definiu a data da inscrição antecipada/);
    assert.match(frase({ acao: 'campanha.inscricao_antecipada_definida', metadados: { definida: false } }).frase, /tirou a data da inscrição antecipada/);
    assert.equal(frase({ acao: 'campanha.vaga_garantida_marcada', metadados: {} }).generica, false);
});
