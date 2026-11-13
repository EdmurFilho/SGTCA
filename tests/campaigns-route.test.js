'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createCampaignsService } = require('../src/services/campaigns-service');

const userId = '123e4567-e89b-42d3-a456-426614174000';
const campaignId = '123e4567-e89b-42d3-a456-426614174001';
const offerId = '123e4567-e89b-42d3-a456-426614174002';
const clientRequestId = '123e4567-e89b-42d3-a456-426614174003';
const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://supabase.test', supabaseAnonKey: 'anon' };
const logger = { log() {}, error() {} };

test('inscrição em transição retorna 503 sanitizado sem confirmação HTTP', async () => {
    const campaignsService = createCampaignsService({ gateway: { async withActor() {
        throw Object.assign(new Error('SGTCA_INSCRICAO_EM_TRANSICAO tabela privada'), { code: 'P0001', detail: 'segredo' });
    } } });
    await withServer(campaignsService, async base => {
        const response = await fetch(`${base}/api/campaigns/${campaignId}/enroll`, {
            method: 'POST', headers: { authorization: 'Bearer ok', 'content-type': 'application/json' },
            body: JSON.stringify({ offerId, clientRequestId }),
        });
        assert.equal(response.status, 503);
        const payload = await response.json();
        assert.equal(payload.code, 'SGTCA_INSCRICAO_EM_TRANSICAO');
        assert.equal(payload.data, undefined);
        assert.doesNotMatch(JSON.stringify(payload), /tabela privada|segredo/);
        assert.equal(response.headers.get('cache-control'), 'no-store');
    });
});
const service = {
    async getMyNavigation() { return { perfil: { id: userId, funcao: 'aluno' }, itens: [
        { id: 'student-project', enabled: false, href: null }, { id: 'institutional-archive', href: '/archive' },
    ] }; },
    async authenticate(token) {
        if (token !== 'ok') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.');
        return { userId };
    },
    async checkReadiness() {},
};

test('início oferece Inscrições apenas durante campanha aberta consultável, preservando administração', async () => {
    for (const [estado, consultar, gerenciar, expected] of [
        ['agendada', true, false, null], ['encerrada', true, false, null],
        ['cancelada', true, false, null], ['aberta', false, false, null],
        ['aberta', true, false, '/campaigns'], ['rascunho', true, true, '/campaign-admin'],
    ]) {
        await withServer({ async list() { return { campanhas: [{ estado, acoes: { consultar, gerenciar } }] }; } }, async base => {
            const response = await fetch(`${base}/api/navigation`, { headers: { authorization: 'Bearer ok' } });
            assert.equal(response.status, 200);
            const items = (await response.json()).data.itens;
            // Quem administra campanhas também ganha "Relatórios" (065). Meus dados e MFA ficam em Configurações (menu de perfil).
            assert.equal(items.length, expected === '/campaign-admin' ? 4 : expected ? 3 : 2);
            assert.ok(!items.some(item => ['/my-data', '/mfa', '/settings', '/password'].includes(item.href)));
            assert.equal(items.some(item => item.href === '/reports'), expected === '/campaign-admin');
            assert.equal(items.find(item => item.id.includes('campaign'))?.href ?? null, expected);
            if (expected === '/campaigns') assert.equal(items[2].label, 'Inscrições');
        });
    }
});

async function withServer(campaignsService, callback) {
    const app = createApp({ config, service, campaignsService, logger });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); }
    finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test('rotas de participante autenticam, roteiam e ignoram ator forjado no corpo', async () => {
    const calls = [];
    const campaignsService = {
        async list(input) { calls.push(['list', input]); return { campanhas: [] }; },
        async get(input) { calls.push(['get', input]); return { id: campaignId }; },
        async enroll(input) { calls.push(['enroll', input]); return { id_inscricao: clientRequestId, replay: false }; },
    };
    await withServer(campaignsService, async base => {
        const headers = { authorization: 'Bearer ok', 'x-request-id': 'campaign.request-1' };
        const list = await fetch(`${base}/api/campaigns`, { headers });
        const detail = await fetch(`${base}/api/campaigns/${campaignId}`, { headers });
        const enroll = await fetch(`${base}/api/campaigns/${campaignId}/enroll`, {
            method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ offerId, clientRequestId, userId: offerId, actorId: offerId, theme: 'não propagar' }),
        });
        assert.equal(list.status, 200); assert.equal(detail.status, 200); assert.equal(enroll.status, 201);
        assert.equal(list.headers.get('cache-control'), 'no-store');
        assert.deepEqual(calls[2], ['enroll', { userId, requestId: 'campaign.request-1', campaignId, offerId, clientRequestId }]);
        assert.deepEqual(await enroll.json(), { success: true, data: { id_inscricao: clientRequestId, replay: false } });
    });
});

test('rotas administrativas validam payload e chamam ação esperada', async () => {
    let received;
    const campaignsService = { async saveOffer(input) { received = input; return offerId; } };
    await withServer(campaignsService, async base => {
        const response = await fetch(`${base}/api/campaigns/${campaignId}/offers`, {
            method: 'POST', headers: { authorization: 'Bearer ok', 'content-type': 'application/json' },
            body: JSON.stringify({ stageId: offerId, professorId: clientRequestId, professorDisplayName: 'Docente', capacity: 3 }),
        });
        assert.equal(response.status, 201);
        assert.equal(received.userId, userId);
        assert.equal(received.capacity, 3);
    });
});

test('campanhas sem PostgreSQL retornam 503 após autenticação e IDs inválidos retornam 400', async () => {
    await withServer(null, async base => {
        const unavailable = await fetch(`${base}/api/campaigns`, { headers: { authorization: 'Bearer ok' } });
        assert.equal(unavailable.status, 503);
        assert.equal((await unavailable.json()).code, 'CAMPAIGNS_NOT_CONFIGURED');
    });
    await withServer({ async get() { assert.fail('não chamar'); } }, async base => {
        const invalid = await fetch(`${base}/api/campaigns/%27%20OR%20true--`, { headers: { authorization: 'Bearer ok' } });
        assert.equal(invalid.status, 400);
        assert.equal(invalid.headers.get('cache-control'), 'no-store');
    });
});

test('J01B: arquivo de mensagens e trocas validam parâmetros e chegam ao serviço sem ator do corpo', async () => {
    const calls = [];
    const projectId = '123e4567-e89b-42d3-a456-426614174009';
    const campaignsService = {
        async getArchivedMessages(input) { calls.push(['archive', input]); return { id_projeto: projectId, trocas: [], mensagens: [], cursor_anterior: null }; },
        async listAdvisorChanges(input) { calls.push(['changes', input]); return { id_campanha: campaignId, trocas: [] }; },
    };
    await withServer(campaignsService, async base => {
        const get = path => fetch(`${base}${path}`, { headers: { authorization: 'Bearer ok' } });
        let r = await get(`/api/campaigns/projects/${projectId}/archived-messages?limit=10&before=42`);
        assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.deepEqual(calls.at(-1)[1], { userId, requestId: calls.at(-1)[1].requestId, projectId, limit: 10, before: '42' });
        r = await get(`/api/campaigns/projects/${projectId}/archived-messages`);
        assert.equal(calls.at(-1)[1].limit, 30); assert.equal(calls.at(-1)[1].before, null);
        for (const q of ['limit=0', 'limit=51', 'limit=x', 'before=0', 'before=-1', 'before=1e3', 'before=12345678901234567']) {
            r = await get(`/api/campaigns/projects/${projectId}/archived-messages?${q}`);
            assert.equal(r.status, 400, q);
        }
        r = await get('/api/campaigns/projects/nao-uuid/archived-messages');
        assert.equal(r.status, 400);
        r = await get(`/api/campaigns/${campaignId}/advisor-changes`);
        assert.equal(r.status, 200); assert.equal(calls.at(-1)[0], 'changes'); assert.equal(calls.at(-1)[1].campaignId, campaignId);
        r = await fetch(`${base}/api/campaigns/${campaignId}/advisor-changes`);
        assert.equal(r.status, 401);
    });
    assert.equal(calls.filter(c => c[0] === 'archive').length, 2);
});

test('J01B: recusas da troca de orientador viram 409 com mensagem pública, sem detalhes internos', async () => {
    for (const [code, text] of [['SGTCA_TROCA_BANCA_EXISTENTE', /banca preparada/], ['SGTCA_TROCA_PARECER_PENDENTE', /rascunho/],
        ['SGTCA_TROCA_ETAPA_DIVERGENTE', /mesma etapa/], ['SGTCA_TROCA_PROJETO_ENCERRADO', /enviado à banca/], ['CANAL_SEM_ARQUIVO', /não tem mensagens arquivadas/]]) {
        const campaignsService = createCampaignsService({ gateway: { async withActor() {
            throw Object.assign(new Error(`${code} detalhe interno`), { code: 'P0001', detail: 'segredo' });
        } } });
        await withServer(campaignsService, async base => {
            const r = await fetch(`${base}/api/campaigns/${campaignId}/reassign`, { method: 'POST', headers: { authorization: 'Bearer ok', 'content-type': 'application/json' },
                body: JSON.stringify({ enrollmentId: offerId, newOfferId: clientRequestId, reason: 'Troca solicitada pela coordenação' }) });
            const payload = await r.json();
            assert.equal(r.status, 409, code); assert.equal(payload.code, code); assert.match(payload.error, text);
            assert.doesNotMatch(JSON.stringify(payload), /detalhe interno|segredo/);
        });
    }
});

test('J01B: reinscrição valida modo/oferta; arquivo da campanha e projeto arquivado chegam ao serviço', async () => {
    const calls = [];
    const projectId = '123e4567-e89b-42d3-a456-426614174009';
    const campaignsService = {
        async reenroll(input) { calls.push(['reenroll', input]); return { modo: input.mode }; },
        async listArchives(input) { calls.push(['archives', input]); return { id_campanha: campaignId, arquivamentos: [] }; },
        async getArchivedProject(input) { calls.push(['project', input]); return { id_projeto: projectId }; },
    };
    await withServer(campaignsService, async base => {
        const post = body => fetch(`${base}/api/campaigns/${campaignId}/reenroll`, { method: 'POST', headers: { authorization: 'Bearer ok', 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const reason = 'Aluno voltou ao curso neste semestre';
        let r = await post({ enrollmentId: offerId, mode: 'mesmo_projeto', reason });
        assert.equal(r.status, 200); assert.equal(calls.at(-1)[1].offerId, null); assert.equal(calls.at(-1)[1].mode, 'mesmo_projeto');
        r = await post({ enrollmentId: offerId, mode: 'projeto_novo', offerId: clientRequestId, reason });
        assert.equal(r.status, 200); assert.equal(calls.at(-1)[1].offerId, clientRequestId);
        for (const bad of [{ enrollmentId: offerId, mode: 'projeto_novo', reason }, { enrollmentId: offerId, mode: 'outro', reason },
            { enrollmentId: offerId, mode: 'mesmo_projeto' }, { enrollmentId: offerId, mode: 'mesmo_projeto', reason, extra: 1 }, { enrollmentId: 'x', mode: 'mesmo_projeto', reason }]) {
            assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
        }
        r = await fetch(`${base}/api/campaigns/${campaignId}/archives`, { headers: { authorization: 'Bearer ok' } });
        assert.equal(r.status, 200); assert.equal(calls.at(-1)[0], 'archives');
        r = await fetch(`${base}/api/campaigns/projects/${projectId}/archived`, { headers: { authorization: 'Bearer ok' } });
        assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(calls.at(-1)[1].projectId, projectId);
        assert.equal((await fetch(`${base}/api/campaigns/projects/nao-uuid/archived`, { headers: { authorization: 'Bearer ok' } })).status, 400);
        assert.equal((await fetch(`${base}/api/campaigns/projects/${projectId}/archived`)).status, 401);
    });
    assert.equal(calls.filter(c => c[0] === 'reenroll').length, 2);
});

test('J01B: recusas de cancelamento e reinscrição viram 409 com mensagem pública', async () => {
    for (const [code, text] of [['SGTCA_CANCELAMENTO_BANCA_EXISTENTE', /banca preparada/], ['SGTCA_INSCRICAO_NAO_CANCELADA', /inscrição cancelada/],
        ['SGTCA_REINSCRICAO_OFERTA_ORIGINAL', /oferta original/], ['SGTCA_PROJETO_NAO_ARQUIVADO', /não está arquivado/]]) {
        const campaignsService = createCampaignsService({ gateway: { async withActor() { throw Object.assign(new Error(`${code} interno`), { code: 'P0001' }); } } });
        await withServer(campaignsService, async base => {
            const r = await fetch(`${base}/api/campaigns/${campaignId}/reenroll`, { method: 'POST', headers: { authorization: 'Bearer ok', 'content-type': 'application/json' },
                body: JSON.stringify({ enrollmentId: offerId, mode: 'mesmo_projeto', reason: 'Motivo sintético suficiente' }) });
            const payload = await r.json();
            assert.equal(r.status, 409, code); assert.equal(payload.code, code); assert.match(payload.error, text); assert.doesNotMatch(JSON.stringify(payload), /interno/);
        });
    }
});
