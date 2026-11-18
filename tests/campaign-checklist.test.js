'use strict';
// F1-J: lista de conferência antes do envio da versão (serviço e rotas). O banco é simulado; a regra real
// (falta um item -> recusa, permissões) está provada no ensaio SQL database/tests/campaign-checklist-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createDocumentPreparationService } = require('../src/services/document-preparation-service');
const { createCampaignsService } = require('../src/services/campaigns-service');

const student = randomUUID(), project = randomUUID(), attempt = randomUUID(), request = randomUUID(), campaign = randomUUID();
const items = [randomUUID(), randomUUID(), randomUUID()];
const now = () => new Date().toISOString();
function confirmedRow() {
    return { id: attempt, id_projeto: project, nome_original: 'tca.pdf', tipo_original: 'application/pdf', tamanho_original: 20, estado: 'confirmada', criada_em: now(),
        expira_em: new Date(Date.now() + 86400000).toISOString(), versao_controle: 3, versao_confirmada: { id: attempt, numero_versao: 2 }, previa: null,
        acoes: { visualizar_previa: false, confirmar: false, descartar: false } };
}
function prepFixture({ error = null, checklist = null } = {}) {
    const calls = [];
    const gateway = { async withActor(actor, run) {
        assert.equal(actor.userId, student);
        return run({ async query(sql, args) {
            calls.push({ sql, args });
            if (error) throw error;
            if (sql.includes('lista_conferencia_projeto')) return { rows: [{ resultado: checklist || { id_projeto: project, itens: items.map((id, i) => ({ id, ordem: i + 1, texto: 'Item ' + (i + 1) })) } }] };
            return { rows: [{ resultado: { tentativa: confirmedRow(), replay: false } }] };
        } });
    } };
    return { service: createDocumentPreparationService({ gateway, storage: null }), calls };
}
const base = { studentId: student, projectId: project, attemptId: attempt, idempotencyKey: request, expectedVersion: 2 };

test('confirmação com itens marcados usa a RPC com lista e envia os ids; sem o campo, a antiga (que também exige a lista no banco)', async () => {
    const f = prepFixture();
    const r = await f.service.confirmStudentDocumentPreparation({ ...base, checkedItems: items.map(i => i.toUpperCase()) });
    assert.equal(r.tentativa.estado, 'confirmada');
    assert.match(f.calls[0].sql, /confirmar_tentativa_conferida/);
    assert.deepEqual(f.calls[0].args, [project, attempt, request, 2, items]);
    const g = prepFixture();
    await g.service.confirmStudentDocumentPreparation({ ...base, checkedItems: [] });
    assert.deepEqual(g.calls[0].args.at(-1), []);
    const h = prepFixture();
    await h.service.confirmStudentDocumentPreparation(base);
    assert.match(h.calls[0].sql, /sgtca\.confirmar_tentativa_documento\(/);
    assert.deepEqual(h.calls[0].args, [project, attempt, request, 2]);
    for (const bad of [['x'], 'abc', Array(9).fill(randomUUID())]) {
        const k = prepFixture();
        await assert.rejects(k.service.confirmStudentDocumentPreparation({ ...base, checkedItems: bad }), e => e.status === 400);
        assert.equal(k.calls.length, 0);
    }
    // descarte ignora a lista
    const d = prepFixture();
    await d.service.discardStudentDocumentPreparation({ ...base, checkedItems: items });
    assert.match(d.calls[0].sql, /descartar_tentativa_documento/); assert.deepEqual(d.calls[0].args, [project, attempt, request, 2]);
});

test('recusas da lista chegam como 422 com frase; nada de texto interno', async () => {
    for (const [code, re] of [['CONFERENCIA_INCOMPLETA', /Marque todos os itens/], ['CONFERENCIA_DESATUALIZADA', /mudou desde que você a abriu/], ['CONFERENCIA_INVALIDA', /inválidos/]]) {
        const f = prepFixture({ error: Object.assign(new Error(code), { code: 'P0001', detail: 'tabela privada' }) });
        await assert.rejects(f.service.confirmStudentDocumentPreparation({ ...base, checkedItems: items }), e => e.status === 422 && e.code === code && re.test(e.message) && !/tabela/.test(e.message));
    }
    const f = prepFixture({ error: Object.assign(new Error('TENTATIVA_ACESSO_NEGADO'), { code: 'P0001' }) });
    await assert.rejects(f.service.confirmStudentDocumentPreparation({ ...base, checkedItems: items }), e => e.status === 403);
});

test('lista do aluno: formato conferido e só id, ordem e texto', async () => {
    const f = prepFixture();
    const r = await f.service.getStudentChecklist(base);
    assert.deepEqual(r.itens.map(i => Object.keys(i).sort()), items.map(() => ['id', 'ordem', 'texto']));
    assert.match(f.calls[0].sql, /lista_conferencia_projeto/);
    assert.deepEqual(f.calls[0].args, [project]);
    for (const checklist of [{ id_projeto: randomUUID(), itens: [] }, { id_projeto: project, itens: [{ id: 'x', ordem: 1, texto: 'a' }] },
        { id_projeto: project, itens: Array(9).fill(0).map((_, i) => ({ id: randomUUID(), ordem: 1, texto: 'a' + i })) },
        { id_projeto: project, itens: [{ id: items[0], ordem: 1, texto: 'x'.repeat(121) }] }])
        await assert.rejects(prepFixture({ checklist }).service.getStudentChecklist(base), e => e.status === 503);
    await assert.rejects(prepFixture({ error: Object.assign(new Error('TENTATIVA_ACESSO_NEGADO'), { code: 'P0001' }) }).service.getStudentChecklist(base), e => e.status === 403);
});

async function server(options, run) {
    const app = createApp({ config: { corsOrigins: [], supabaseUrl: 'http://localhost', supabaseAnonKey: 'synthetic', maxUploadBytes: 1024, serveStatic: false },
        service: { async authenticate(token) { if (token !== 'ok') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.'); return { userId: student }; }, ...options.service },
        campaignsService: options.campaignsService || null, logger: { log() {}, info() {}, error() {} } });
    const s = app.listen(0, '127.0.0.1'); await new Promise(r => s.once('listening', r));
    try { await run('http://127.0.0.1:' + s.address().port); } finally { await new Promise(r => s.close(r)); }
}
const json = (method, body, extra = {}) => ({ method, headers: { authorization: 'Bearer ok', 'content-type': 'application/json', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });

test('HTTP do aluno: lista pelo token, confirmação aceita itens_conferidos só na confirmação e devolve a frase do servidor', async () => {
    const seen = [];
    await server({ service: {
        async getStudentChecklist(i) { seen.push(['list', i]); return { id_projeto: i.projectId, itens: [] }; },
        async confirmStudentDocumentPreparation(i) { seen.push(['confirm', i]); if (i.checkedItems?.length !== 3) throw new HttpError(422, 'CONFERENCIA_INCOMPLETA', 'Marque todos os itens da lista de conferência antes de confirmar a versão oficial.'); return { tentativa: confirmedRow(), replay: false }; },
        async discardStudentDocumentPreparation(i) { seen.push(['discard', i]); return { tentativa: confirmedRow(), replay: false }; },
    } }, async url => {
        const list = await fetch(`${url}/api/aluno/projetos/${project}/preparacoes/conferencia`, { headers: { authorization: 'Bearer ok' } });
        assert.equal(list.status, 200); assert.equal(list.headers.get('cache-control'), 'no-store');
        assert.equal(seen[0][1].studentId, student); assert.equal(seen[0][1].projectId, project);
        assert.equal((await fetch(`${url}/api/aluno/projetos/${project}/preparacoes/conferencia`)).status, 401);
        const path = `${url}/api/aluno/projetos/${project}/preparacoes/${attempt}`;
        const key = { 'idempotency-key': request };
        const ok = await fetch(path + '/confirmacao', json('POST', { versao_esperada: 2, itens_conferidos: items }, key));
        assert.equal(ok.status, 200); assert.deepEqual(seen.at(-1)[1].checkedItems, items);
        const missing = await fetch(path + '/confirmacao', json('POST', { versao_esperada: 2, itens_conferidos: items.slice(1) }, key));
        assert.equal(missing.status, 422);
        const payload = await missing.json();
        assert.equal(payload.code, 'CONFERENCIA_INCOMPLETA'); assert.match(payload.error, /Marque todos os itens/);
        const before = seen.length;
        for (const body of [{ versao_esperada: 2, itens_conferidos: ['nao-uuid'] }, { versao_esperada: 2, itens_conferidos: 'x' },
            { versao_esperada: 2, itens_conferidos: Array(9).fill(0).map(() => randomUUID()) }, { versao_esperada: 2, itens_conferidos: [items[0], items[0]] },
            { versao_esperada: 2, itens_conferidos: items, aluno: student }])
            assert.equal((await fetch(path + '/confirmacao', json('POST', body, key))).status, 400);
        assert.equal((await fetch(path + '/descarte', json('POST', { versao_esperada: 2, itens_conferidos: items }, key))).status, 400);
        assert.equal(seen.length, before);
        assert.equal((await fetch(path + '/confirmacao', json('POST', { versao_esperada: 2 }, key))).status, 422);   // sem lista: o servidor decide
        assert.equal(seen.at(-1)[1].checkedItems, undefined);
    });
});

function campaignsFixture(error = null) {
    const calls = [];
    const gateway = { async withActor(actor, run) { calls.push({ actor }); return run({ async query(sql, args) {
        calls.push({ sql, args }); if (error) throw error;
        return { rows: [{ resultado: { id_campanha: campaign, limite: 8, tamanho_maximo: 120, itens: [] } }] };
    } }); } };
    return { service: createCampaignsService({ gateway }), calls };
}

test('HTTP da coordenação: rotas chamam as RPCs certas com o ator do token e validam o corpo', async () => {
    const f = campaignsFixture();
    await server({ campaignsService: f.service }, async url => {
        const b = `${url}/api/campaigns/${campaign}/checklist`;
        assert.equal((await fetch(b, { headers: { authorization: 'Bearer ok' } })).status, 200);
        assert.equal((await fetch(b, json('POST', { texto: 'Formatação ABNT conferida' }))).status, 201);
        assert.equal((await fetch(`${b}/${items[0]}`, json('PATCH', { texto: 'Texto novo' }))).status, 200);
        assert.equal((await fetch(`${b}/${items[0]}/remove`, json('POST', {}))).status, 200);
        assert.equal((await fetch(`${b}/order`, json('PUT', { itens: items }))).status, 200);
        const sqls = f.calls.filter(c => c.sql).map(c => c.sql.match(/sgtca\.(\w+)/)[1]);
        assert.deepEqual(sqls, ['listar_conferencia_campanha', 'criar_item_conferencia', 'alterar_item_conferencia', 'remover_item_conferencia', 'ordenar_itens_conferencia']);
        assert.ok(f.calls.filter(c => c.actor).every(c => c.actor.userId === student));
        assert.deepEqual(f.calls.at(-1).args, [campaign, items]);
        const n = f.calls.length;
        for (const [method, path, body] of [['POST', b, { texto: 5 }], ['POST', b, { texto: 'ok', extra: 1 }], ['POST', b, { texto: 'x'.repeat(501) }],
            ['PUT', `${b}/order`, { itens: ['x'] }], ['PUT', `${b}/order`, { itens: Array(9).fill(items[0]) }], ['PATCH', `${b}/nao-uuid`, { texto: 'ok ok' }],
            ['POST', `${b}/${items[0]}/remove`, { id: 1 }]])
            assert.equal((await fetch(path, json(method, body))).status, 400, method + ' ' + path);
        assert.equal(f.calls.length, n);
        assert.equal((await fetch(b)).status, 401);
    });
});

test('coordenação: recusas do banco viram frase (limite, tamanho, lista mudou) e acesso negado vira 403', async () => {
    for (const [code, status, re] of [['CONFERENCIA_LIMITE', 409, /8 itens/], ['CONFERENCIA_TEXTO_INVALIDO', 422, /3 a 120 caracteres/],
        ['CONFERENCIA_LISTA_MUDOU', 409, /mudou/], ['CONFERENCIA_ITEM_NAO_ENCONTRADO', 409, /não está mais/], ['SGTCA_ACESSO_NEGADO', 403, /acesso/],
        ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404, /não foi encontrado/]]) {
        const f = campaignsFixture(Object.assign(new Error(code), { code: 'P0001' }));
        await assert.rejects(f.service.createChecklistItem({ userId: student, campaignId: campaign, text: 'abc' }), e => e.status === status && e.code === code && re.test(e.message), code);
    }
});
