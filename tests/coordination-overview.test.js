'use strict';
// F2-D: serviço e rota da visão geral da coordenação (GET /api/coordenacao/visao-geral, função 083).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../src/app');
const { createReportsService } = require('../src/services/reports-service');
const { DIAS_SEM_ENVIO } = require('../src/routes/coordination-overview');

const silent = { log() {}, error() {} };
const userId = '11111111-1111-4111-8111-111111111111', campaign = '22222222-2222-4222-8222-222222222222';
const config = { nodeEnv: 'test', serveStatic: true, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };
const overview = (extra = {}) => ({ campanha: { id: campaign, nome: 'Campanha 2026', estado: 'encerrada' }, campanhas: [{ id: campaign, nome: 'Campanha 2026', estado: 'encerrada' }],
    gerado_em: '2026-11-18T11:40:00Z', dias_sem_envio: 14, acesso: { bancas: true, prazos: true },
    etapas: { inscricao: 0, tema: 1, producao: 2, banca: 0, resultado: 0, acervo: 0, banca_com_data: 0, total: 3 },
    atencao: { sem_envio: { n: 0, nomes: [] } }, bancas_semana: { n: 0, itens: [] }, orientadores: { n: 0, pareceres: 0, itens: [] }, prazos: [], ...extra });

test('serviço (083): uma chamada à RPC certa, campanha e dias como parâmetros, formato conferido e erros traduzidos', async () => {
    const calls = [];
    const gw = answer => ({ async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) { calls.push({ sql, values }); return { rows: [{ resultado: answer }] }; } }); } });
    const d = await createReportsService({ gateway: gw(overview()) }).overview({ userId, requestId: 'r1', campaignId: campaign, days: 14 });
    assert.equal(d.etapas.total, 3);
    assert.deepEqual(calls[0], { userId, requestId: 'r1' }, 'a identidade vai para o banco pelo ator, não por parâmetro');
    assert.deepEqual(calls[1], { sql: 'SELECT sgtca.visao_geral_coordenacao($1::uuid,$2::integer) AS resultado', values: [campaign, 14] });
    assert.equal(calls.length, 2, 'uma consulta só');
    await createReportsService({ gateway: gw(overview()) }).overview({ userId });
    assert.deepEqual(calls.at(-1).values, [null, 14], 'sem campanha: o banco escolhe');
    // Sem campanha para mostrar (gerencia, mas nada em andamento) é resposta válida.
    assert.equal((await createReportsService({ gateway: gw({ campanha: null, campanhas: [] }) }).overview({ userId })).campanha, null);
    for (const bad of [{ campanha: { id: campaign } , campanhas: [] }, { etapas: {} }, null, { campanha: null }]) {
        await assert.rejects(createReportsService({ gateway: gw(bad) }).overview({ userId }), e => e.status === 503, JSON.stringify(bad));
    }
    await assert.rejects(createReportsService({}).overview({ userId }), e => e.status === 503);
    for (const [m, st] of [['SGTCA_ACESSO_NEGADO', 403], ['SGTCA_FILTRO_INVALIDO', 400], ['SGTCA_ATOR_NAO_AUTORIZADO', 403], ['outra coisa', 503]]) {
        const failing = { async withActor() { const e = new Error(m); e.code = 'P0001'; throw e; } };
        await assert.rejects(createReportsService({ gateway: failing }).overview({ userId }), e => e.status === st && !/P0001/.test(e.message), m);
    }
});

async function server(reportsService) {
    const service = { async authenticate() { return { userId }; }, async getMyNavigation() { return { perfil: { id: userId }, itens: [] }; } };
    const app = createApp({ config, service, reportsService, logger: silent });
    const s = await new Promise(r => { const v = app.listen(0, '127.0.0.1', () => r(v)); });
    return { base: `http://127.0.0.1:${s.address().port}`, close: () => new Promise(r => s.close(r)) };
}

test('HTTP (083): sem token 401 sem chegar ao banco; campanha inválida 400; ok sem cache; 403 do banco; script servido', async () => {
    const seen = [];
    let deny = false;
    const gateway = { async withActor(who, fn) { seen.push(who); if (deny) { const e = new Error('SGTCA_ACESSO_NEGADO'); e.code = 'P0001'; throw e; }
        return fn({ async query(sql, values) { seen.push(values); return { rows: [{ resultado: overview() }] }; } }); } };
    const { base, close } = await server(createReportsService({ gateway }));
    const auth = { Authorization: 'Bearer x' };
    const url = `${base}/api/coordenacao/visao-geral`;
    try {
        assert.equal((await fetch(url)).status, 401);
        assert.equal(seen.length, 0, 'sem token não chega ao banco');
        for (const bad of ['nao-e-uuid', '1', `${campaign}x`]) assert.equal((await fetch(`${url}?campanha=${bad}`, { headers: auth })).status, 400, bad);
        assert.equal((await fetch(`${url}?campanha=${campaign}&campanha=${campaign}`, { headers: auth })).status, 400, 'parâmetro repetido');
        assert.equal(seen.length, 0);
        const ok = await fetch(url, { headers: auth });
        assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store');
        assert.equal((await ok.json()).data.etapas.producao, 2);
        assert.deepEqual(seen.at(-1), [null, DIAS_SEM_ENVIO]);
        assert.equal(seen.at(-2).userId, userId, 'identidade do token');
        assert.equal((await fetch(`${url}?campanha=${campaign.toUpperCase()}`, { headers: auth })).status, 200);
        assert.deepEqual(seen.at(-1), [campaign, 14], 'id normalizado; os dias são da escola (servidor), nunca do navegador');
        assert.equal((await fetch(`${url}?dias=3`, { headers: auth })).status, 200);
        assert.deepEqual(seen.at(-1), [null, 14]);
        deny = true;
        const no = await fetch(url, { headers: auth });
        assert.equal(no.status, 403);
        assert.equal((await fetch(`${base}/assets/visao-geral.js`)).status, 200);
    } finally { await close(); }
});

test('HTTP (083): limite por conta, 30 por minuto', async () => {
    const { base, close } = await server({ async overview() { return overview(); } });
    const auth = { Authorization: 'Bearer x' };
    try {
        for (let i = 0; i < 30; i++) assert.equal((await fetch(`${base}/api/coordenacao/visao-geral`, { headers: auth })).status, 200, String(i));
        const r = await fetch(`${base}/api/coordenacao/visao-geral`, { headers: auth });
        assert.equal(r.status, 429); assert.equal((await r.json()).code, 'RATE_LIMITED');
    } finally { await close(); }
});

test('migração 083: SECURITY DEFINER, search_path fixo, só sgtca_api executa, sem auditoria e sem editar migração anterior', () => {
    const sql = fs.readFileSync('database/migrations/202611180083_coordination_overview.sql', 'utf8');
    assert.match(sql, /CREATE FUNCTION sgtca\.visao_geral_coordenacao\(p_campanha uuid DEFAULT NULL, p_dias_sem_envio integer DEFAULT 14\) RETURNS jsonb\nLANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp/);
    assert.match(sql, /CREATE FUNCTION sgtca\._visao_projetos_083\(p_campanha uuid\)[\s\S]*?SECURITY DEFINER SET search_path=pg_catalog,pg_temp/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION sgtca\.visao_geral_coordenacao\(uuid,integer\) TO sgtca_api;/);
    assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION sgtca\._visao_projetos_083/);
    assert.doesNotMatch(sql, /_registrar_evento|eventos_auditoria/);
    assert.match(sql, /'campanhas\.gerenciar',ARRAY\['ciclo','campanha'\]/);
    assert.match(sql, /'banca\.gerenciar'/); assert.match(sql, /'prazos\.gerenciar'/);
    assert.doesNotMatch(sql, /email/i);
    assert.match(sql, /^BEGIN;$/m); assert.match(sql, /^COMMIT;\s*$/m);
});
