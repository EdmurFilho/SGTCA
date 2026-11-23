'use strict';
// F2-H: abertura ao vivo (GET /api/campaigns/:id/abertura → sgtca.consultar_abertura_campanha, migração 089).
// Só coordenação (o banco decide); identidade só do token; formato conferido no serviço; limite por conta.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createCampaignsService } = require('../src/services/campaigns-service');

const coord = '123e4567-e89b-42d3-a456-426614174000';
const aluno = '123e4567-e89b-42d3-a456-426614174099';
const campaignId = '123e4567-e89b-42d3-a456-426614174001';
const offerId = '123e4567-e89b-42d3-a456-426614174002';
const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://supabase.test', supabaseAnonKey: 'anon' };
const logger = { log() {}, error() {} };
const tokens = { 'tok-c': coord, 'tok-a': aluno };
const service = {
    async authenticate(token) { if (!tokens[token]) throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.'); return { userId: tokens[token] }; },
    async checkReadiness() {},
};
const oferta = (extra = {}) => ({ id: offerId, professor: 'Helena Brandão', etapa: 'Etapa 1', capacidade: 3, ocupadas: 3, vagas_restantes: 0, visivel: true,
    ultima_em: '2027-02-01T11:02:07.4Z', esgotou_em: '2027-02-01T11:02:07.4Z', ...extra });
const rpcResult = (extra = {}) => ({ id: campaignId, codigo: 'TCA-2027', nome: 'TCA 2027', estado: 'aberta', abre_em: '2027-02-01T11:00:00Z', encerra_em: '2027-02-05T21:00:00Z',
    agora_servidor: '2027-02-01T11:03:10Z', inscricao_antecipada_em: '2027-01-31T11:00:00Z',
    // F4-P (111): subtotais por etapa educacional.
    por_etapa: [{ id: '123e4567-e89b-42d3-a456-426614174077', nome: 'Etapa 1', ofertas: 1, capacidade: 3, ocupadas: 3, vagas_restantes: 0, ofertas_esgotadas: 1, elegiveis: 40, sem_inscricao: 37 }],
    totais: { ofertas: 1, capacidade: 3, ocupadas: 3, vagas_restantes: 0, ofertas_esgotadas: 1, elegiveis: 40, sem_inscricao: 37, inscritos: 3, ultima_em: '2027-02-01T11:02:07.4Z' },
    por_minuto: [{ minuto: '2027-02-01T11:02:00Z', inscricoes: 3 }, { minuto: '2027-02-01T11:03:00Z', inscricoes: 0 }],
    ofertas: [oferta()], ...extra });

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
const get = (base, token, id = campaignId, extra = '') => fetch(`${base}/api/campaigns/${id}/abertura${extra}`, { headers: token ? { authorization: `Bearer ${token}`, 'x-user-id': aluno } : {} });

test('abertura: ator vem só do token; RPC da 089; resposta só com os campos conferidos (campo a mais não sai)', async () => {
    const gw = gateway(() => rpcResult({ extra: 'não sai', ofertas: [oferta({ id_professor: aluno, email: 'x@example.test' })] }));
    await withServer(createCampaignsService({ gateway: gw }), async base => {
        const r = await get(base, 'tok-c', campaignId, `?userId=${aluno}`);
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('cache-control'), 'no-store');
        const { data } = await r.json();
        const esperado = rpcResult(); delete esperado.extra;
        assert.deepEqual(data, esperado);
        assert.equal(gw.calls[0].context.userId, coord);
        assert.equal(gw.calls[0].sql, 'SELECT sgtca.consultar_abertura_campanha($1::uuid) AS resultado');
        assert.deepEqual(gw.calls[0].values, [campaignId]);
    });
});

test('abertura: sem token 401, id inválido 400, aluno (ACESSO_NEGADO no banco) 403, campanha inexistente 404', async () => {
    const gw = gateway(context => {
        if (context.userId === aluno) throw Object.assign(new Error('SGTCA_ACESSO_NEGADO'), { code: 'P0001' });
        throw Object.assign(new Error('SGTCA_CAMPANHA_NAO_ENCONTRADA'), { code: 'P0001' });
    });
    await withServer(createCampaignsService({ gateway: gw }), async base => {
        assert.equal((await get(base, null)).status, 401);
        assert.equal((await get(base, 'inventado')).status, 401);
        assert.equal((await get(base, 'tok-c', 'nao-e-id')).status, 400);
        const negado = await get(base, 'tok-a');
        assert.equal(negado.status, 403);
        assert.doesNotMatch(JSON.stringify(await negado.json()), /por_minuto|totais/);
        assert.equal((await get(base, 'tok-c')).status, 404);
        assert.equal(gw.calls.length, 2, 'sem token e id inválido nem chegam ao banco');
    });
});

test('abertura: resposta do banco fora do formato vira 503 (falha fechada), sem repassar o conteúdo', async () => {
    const r0 = rpcResult();
    for (const bad of [[], rpcResult({ id: 'x' }), rpcResult({ agora_servidor: 'ontem' }),
        rpcResult({ totais: { ...r0.totais, inscritos: -1 } }), rpcResult({ totais: { ...r0.totais, elegiveis: undefined } }),
        rpcResult({ por_minuto: [{ minuto: 'x', inscricoes: 1 }] }), rpcResult({ por_minuto: Array.from({ length: 61 }, () => r0.por_minuto[0]) }),
        rpcResult({ ofertas: [oferta({ id: 'x' })] }), rpcResult({ ofertas: [oferta({ visivel: 'sim' })] }),
        rpcResult({ ofertas: [oferta({ professor: 'x'.repeat(301) })] }), rpcResult({ ofertas: [oferta({ esgotou_em: 'ontem' })] }),
        rpcResult({ inscricao_antecipada_em: 'ontem' }), rpcResult({ por_etapa: {} }), rpcResult({ por_etapa: [{ ...r0.por_etapa[0], id: 'x' }] }),
        rpcResult({ por_etapa: [{ ...r0.por_etapa[0], sem_inscricao: -1 }] }), rpcResult({ por_etapa: [{ ...r0.por_etapa[0], elegiveis: undefined }] })]) {
        await withServer(createCampaignsService({ gateway: gateway(() => bad) }), async base => {
            const r = await get(base, 'tok-c');
            assert.equal(r.status, 503, JSON.stringify(bad)?.slice(0, 200));
            const body = await r.json();
            assert.equal(body.code, 'CAMPAIGNS_UNAVAILABLE');
            assert.doesNotMatch(JSON.stringify(body), /Helena/);
        });
    }
});

test('abertura (F4-P): resposta de antes da 111, sem por_etapa nem data antecipada, sai com lista vazia e data nula', async () => {
    const antigo = rpcResult(); delete antigo.por_etapa; delete antigo.inscricao_antecipada_em;
    await withServer(createCampaignsService({ gateway: gateway(() => antigo) }), async base => {
        const { data } = await (await get(base, 'tok-c')).json();
        assert.deepEqual(data.por_etapa, []); assert.equal(data.inscricao_antecipada_em, null);
        // campo a mais numa etapa não sai
        assert.equal(data.totais.inscritos, 3);
    });
    const extra = rpcResult({ por_etapa: [{ ...rpcResult().por_etapa[0], alunos: ['Lívia'] }] });
    await withServer(createCampaignsService({ gateway: gateway(() => extra) }), async base => {
        const { data } = await (await get(base, 'tok-c')).json();
        assert.doesNotMatch(JSON.stringify(data), /Lívia/);
    });
});

test('abertura: limite por conta (20/min) com Retry-After; outra conta não é afetada', async () => {
    const gw = gateway(() => rpcResult());
    await withServer(createCampaignsService({ gateway: gw }), async base => {
        for (let i = 0; i < 20; i++) assert.equal((await get(base, 'tok-c')).status, 200);
        const limited = await get(base, 'tok-c');
        assert.equal(limited.status, 429);
        assert.ok(Number(limited.headers.get('retry-after')) > 0, 'Retry-After presente');
        assert.equal((await limited.json()).code, 'RATE_LIMITED');
        tokens['tok-c2'] = '123e4567-e89b-42d3-a456-426614174055';
        assert.equal((await get(base, 'tok-c2')).status, 200);
        assert.equal(gw.calls.length, 21);
    });
});
