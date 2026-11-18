'use strict';
// F1-C: leitura leve das vagas (GET /api/campaigns/:id/vagas → sgtca.consultar_vagas_campanha, migração 077).
// Identidade só do token; formato conferido no serviço (nada além de contagens e janela); limite por conta.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createCampaignsService } = require('../src/services/campaigns-service');

const alunoA = '123e4567-e89b-42d3-a456-426614174000';
const alunoB = '123e4567-e89b-42d3-a456-426614174099';
const campaignId = '123e4567-e89b-42d3-a456-426614174001';
const offerId = '123e4567-e89b-42d3-a456-426614174002';
const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://supabase.test', supabaseAnonKey: 'anon' };
const logger = { log() {}, error() {} };
const tokens = { 'tok-a': alunoA, 'tok-b': alunoB };
const service = {
    async authenticate(token) { if (!tokens[token]) throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.'); return { userId: tokens[token] }; },
    async checkReadiness() {},
};
const rpcResult = (extra = {}) => ({ id: campaignId, estado: 'aberta', abre_em: '2027-02-01T11:00:00Z', encerra_em: '2027-02-05T21:00:00Z',
    agora_servidor: '2027-02-01T11:00:03.250Z', inscricao_estado: null, ofertas: [{ id: offerId, capacidade: 10, vagas_restantes: 7 }], ...extra });

function gateway(handler) {
    const calls = [];
    return { calls, async withActor(context, fn) { calls.push({ context }); return fn({ async query(sql, values) { calls.at(-1).sql = sql; calls.at(-1).values = values; return { rows: [{ resultado: await handler(context, values) }] }; } }); } };
}

async function withServer(campaignsService, callback) {
    const app = createApp({ config, service, campaignsService, logger });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); }
    finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test('vagas: ator vem do token (nunca da URL ou do cabeçalho), RPC leve e resposta só com contagens e janela', async () => {
    const gw = gateway(() => rpcResult({ nome: 'não deveria sair', ofertas: [{ id: offerId, capacidade: 10, vagas_restantes: 7, nome_professor: 'X', id_professor: alunoB }] }));
    await withServer(createCampaignsService({ gateway: gw }), async base => {
        const r = await fetch(`${base}/api/campaigns/${campaignId}/vagas?userId=${alunoB}`, { headers: { authorization: 'Bearer tok-a', 'x-user-id': alunoB } });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('cache-control'), 'no-store');
        const { data } = await r.json();
        assert.deepEqual(data, { id: campaignId, estado: 'aberta', abre_em: '2027-02-01T11:00:00Z', encerra_em: '2027-02-05T21:00:00Z',
            agora_servidor: '2027-02-01T11:00:03.250Z', inscricao_estado: null, ofertas: [{ id: offerId, capacidade: 10, vagas_restantes: 7 }] });
        assert.equal(gw.calls[0].context.userId, alunoA);
        assert.equal(gw.calls[0].sql, 'SELECT sgtca.consultar_vagas_campanha($1::uuid) AS resultado');
        assert.deepEqual(gw.calls[0].values, [campaignId]);
    });
});

test('vagas: sem token 401, id inválido 400, aluno de outra turma (ACESSO_NEGADO no banco) 403, campanha inexistente 404', async () => {
    const gw = gateway((context) => {
        if (context.userId === alunoB) throw Object.assign(new Error('SGTCA_ACESSO_NEGADO'), { code: 'P0001' });
        throw Object.assign(new Error('SGTCA_CAMPANHA_NAO_ENCONTRADA'), { code: 'P0001' });
    });
    await withServer(createCampaignsService({ gateway: gw }), async base => {
        assert.equal((await fetch(`${base}/api/campaigns/${campaignId}/vagas`)).status, 401);
        assert.equal((await fetch(`${base}/api/campaigns/${campaignId}/vagas`, { headers: { authorization: 'Bearer outro' } })).status, 401);
        assert.equal((await fetch(`${base}/api/campaigns/nao-e-id/vagas`, { headers: { authorization: 'Bearer tok-a' } })).status, 400);
        const negado = await fetch(`${base}/api/campaigns/${campaignId}/vagas`, { headers: { authorization: 'Bearer tok-b' } });
        assert.equal(negado.status, 403);
        assert.doesNotMatch(JSON.stringify(await negado.json()), /SGTCA_ACESSO_NEGADO.*segredo|vagas_restantes/);
        assert.equal((await fetch(`${base}/api/campaigns/${campaignId}/vagas`, { headers: { authorization: 'Bearer tok-a' } })).status, 404);
        assert.equal(gw.calls.length, 2, 'sem token e id inválido nem chegam ao banco');
    });
});

test('vagas: resposta do banco fora do formato vira 503 (falha fechada), sem repassar o conteúdo', async () => {
    for (const bad of [[], rpcResult({ id: 'x' }), rpcResult({ ofertas: [{ id: 'x', capacidade: 1, vagas_restantes: 1 }] }),
        rpcResult({ ofertas: [{ id: offerId, capacidade: -1, vagas_restantes: 1 }] }), rpcResult({ inscricao_estado: 'outra' }), rpcResult({ agora_servidor: 'ontem' })]) {
        await withServer(createCampaignsService({ gateway: gateway(() => bad) }), async base => {
            const r = await fetch(`${base}/api/campaigns/${campaignId}/vagas`, { headers: { authorization: 'Bearer tok-a' } });
            assert.equal(r.status, 503, JSON.stringify(bad));
            assert.equal((await r.json()).code, 'CAMPAIGNS_UNAVAILABLE');
        });
    }
});

test('vagas: limite por conta (20/min) com Retry-After; outra conta não é afetada', async () => {
    const gw = gateway(() => rpcResult());
    await withServer(createCampaignsService({ gateway: gw }), async base => {
        for (let i = 0; i < 20; i++) assert.equal((await fetch(`${base}/api/campaigns/${campaignId}/vagas`, { headers: { authorization: 'Bearer tok-a' } })).status, 200);
        const limited = await fetch(`${base}/api/campaigns/${campaignId}/vagas`, { headers: { authorization: 'Bearer tok-a' } });
        assert.equal(limited.status, 429);
        assert.ok(Number(limited.headers.get('retry-after')) > 0, 'Retry-After presente');
        assert.equal((await limited.json()).code, 'RATE_LIMITED');
        assert.equal((await fetch(`${base}/api/campaigns/${campaignId}/vagas`, { headers: { authorization: 'Bearer tok-b' } })).status, 200);
        assert.equal(gw.calls.length, 21);
    });
});

test('consulta completa: repassa linha_interesse e foto_versao da 077 e nada muda na inscrição', async () => {
    const detail = { id: campaignId, estado: 'aberta', agora_servidor: '2027-02-01T11:00:00Z', inscricao: null, acoes: { inscrever: true },
        ofertas: [{ id: offerId, nome_professor: 'Helena Brandão', linha_interesse: 'Ecologia urbana e hortas', foto_versao: '0123456789abcdef', vagas_restantes: 7, capacidade: 10 }] };
    const gw = gateway(() => detail);
    await withServer(createCampaignsService({ gateway: gw }), async base => {
        const r = await fetch(`${base}/api/campaigns/${campaignId}`, { headers: { authorization: 'Bearer tok-a' } });
        const { data } = await r.json();
        assert.equal(data.ofertas[0].linha_interesse, 'Ecologia urbana e hortas');
        assert.equal(data.ofertas[0].foto_versao, '0123456789abcdef');
        assert.equal(gw.calls[0].sql, 'SELECT sgtca.consultar_campanha($1::uuid) AS resultado');
    });
});
