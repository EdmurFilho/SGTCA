'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createApp } = require('../src/app');
const { createArchiveConsentService } = require('../src/services/archive-consent-service');

const actor = '123e4567-e89b-42d3-a456-426614174001';
const project = '123e4567-e89b-42d3-a456-426614174002';
const termo = { versao: 1, texto: 'Texto <b>do termo</b> com mais de cinquenta caracteres para a minuta.', minuta: true };

test('serviço: decisão exige booleano e versão; erros do banco viram mensagens', async () => {
    const calls = [];
    const gateway = rows => ({ async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) { calls.push({ sql, values }); return { rows }; } }); } });
    const ok = createArchiveConsentService({ gateway: gateway([{ resultado: { decisao: 'autorizada', termo } }]) });
    assert.equal((await ok.decide({ userId: actor, projectId: project, authorize: true, termVersion: 1 })).decisao, 'autorizada');
    assert.deepEqual(calls[1].values, [project, true, 1]);
    assert.throws(() => ok.decide({ userId: actor, projectId: project, authorize: 'sim', termVersion: 1 }), e => e.status === 400);
    const failing = marker => ({ async withActor() { const e = new Error(marker); e.code = 'P0001'; throw e; } });
    assert.throws(() => ok.authorizeLater({ userId: actor, projectId: project, termVersion: 0 }), e => e.status === 400);
    assert.equal((await ok.authorizeLater({ userId: actor, projectId: project, termVersion: 1 })).decisao, 'autorizada');
    assert.match(calls.at(-1).sql, /autorizar_acervo_depois/); assert.deepEqual(calls.at(-1).values, [project, 1]);
    for (const [m, s] of [['ACERVO_AUTORIZACAO_JA_VIGENTE', 409], ['ACERVO_AUTORIZACAO_PENDENTE', 409], ['ACERVO_AUTORIZACAO_JA_REGISTRADA', 409], ['ACERVO_TERMO_DESATUALIZADO', 409], ['ACERVO_AUTORIZACAO_NAO_AUTORIZADA', 403], ['ACERVO_AUTORIZACAO_NAO_VIGENTE', 409]]) {
        await assert.rejects(createArchiveConsentService({ gateway: failing(m) }).revoke({ userId: actor, projectId: project }), e => e.status === s);
    }
    await assert.rejects(createArchiveConsentService({ gateway: gateway([{ resultado: { decisao: 'talvez', termo } }]) }).status({ userId: actor, projectId: project }), e => e.status === 503);
});

test('HTTP: envio de documento recusado (409) sem decisão; liberado após decidir', async () => {
    let decided = null; const prepared = [];
    const archiveConsentService = { async status() { return { decisao: decided, termo }; },
        async decide(i) { decided = i.authorize ? 'autorizada' : 'nao_autorizada'; return { decisao: decided, termo }; },
        async revoke() { decided = 'revogada'; return { decisao: decided, termo }; },
        async authorizeLater(i) { assert.equal(i.termVersion, 1); decided = 'autorizada'; return { decisao: decided, termo }; } };
    const service = { async authenticate() { return { userId: actor }; }, async prepareStudentDocument(i) { prepared.push(i); return { ok: true }; } };
    const app = createApp({ service, archiveConsentService, logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false, trustProxy: false,
        corsOrigins: [], supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/aluno/projetos/${project}`;
    const auth = { Authorization: 'Bearer synthetic' };
    const upload = () => fetch(`${base}/preparacoes`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/pdf', 'X-File-Name': 'a.pdf',
        'Idempotency-Key': '123e4567-e89b-42d3-a456-426614174009' }, body: Buffer.from('%PDF-1.4\n%%EOF\n') });
    try {
        const blocked = await upload();
        assert.equal(blocked.status, 409); assert.equal((await blocked.json()).code, 'ACERVO_AUTORIZACAO_PENDENTE');
        assert.equal(prepared.length, 0);
        assert.equal((await fetch(`${base}/autorizacao-acervo`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ autoriza: true, versao_termo: 1, extra: 1 }) })).status, 400);
        assert.equal((await fetch(`${base}/autorizacao-acervo`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ autoriza: true, versao_termo: 1 }) })).status, 200);
        assert.notEqual((await upload()).status, 409);
        assert.equal(prepared.length, 1);
        assert.equal((await (await fetch(`${base}/autorizacao-acervo/revogar`, { method: 'POST', headers: auth })).json()).data.decisao, 'revogada');
        assert.notEqual((await upload()).status, 409, 'revogar não bloqueia novos envios');
        const later = body => fetch(`${base}/autorizacao-acervo/autorizar`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        assert.equal((await later({ versao_termo: 1, autoriza: false })).status, 400);
        assert.equal((await (await later({ versao_termo: 1 })).json()).data.decisao, 'autorizada');
        assert.equal((await fetch(`${base}/autorizacao-acervo`)).status, 401);
    } finally { await new Promise(r => server.close(r)); }
});

class El { constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.hidden = false; this.disabled = false; this.attrs = {}; }
    append(...n) { for (const x of n) this.children.push(typeof x === 'string' ? { textContent: x } : x); } replaceChildren(...n) { this.children = []; this.append(...n); }
    addEventListener(e, f) { this.listeners[e] = f; } setAttribute(k, v) { this.attrs[k] = v; } remove() { this.removed = true; }
    all() { return this.children.flatMap(c => c instanceof El ? [c, ...c.all()] : []); }
    querySelectorAll(sel) { return this.all().filter(e => sel === 'button' ? e.tagName === 'button' : false); }
    querySelector(sel) { if (sel.includes(':checked')) return this.all().find(e => e.tagName === 'input' && e.checked) || null; return this.all().find(e => sel === '.consent-confirm' && e.className === 'consent-confirm' && !e.removed) || null; }
    get text() { return [this.textContent, ...this.children.map(c => (c instanceof El ? c.text : c.textContent))].join(''); } }
test('UI: sem decisão o envio fica oculto e o termo aparece como texto; autorizado mostra o link de revogar', async () => {
    const script = fs.readFileSync('public/archive-consent.js', 'utf8');
    const ctx = vm.createContext({ window: {}, document: { createElement: t => new El(t), createTextNode: t => t }, Math, JSON, encodeURIComponent, fetch: null });
    vm.runInContext(script, ctx);
    const requests = []; let state = { decisao: null, termo };
    ctx.fetch = async (url, opts) => { requests.push([url, opts.method, opts.body]);
        if (opts.method === 'POST' && url.endsWith('/revogar')) state = { decisao: 'revogada', termo };
        else if (opts.method === 'POST' && url.endsWith('/autorizar')) state = { decisao: 'autorizada', termo };
        else if (opts.method === 'POST') state = { decisao: JSON.parse(opts.body).autoriza ? 'autorizada' : 'nao_autorizada', termo };
        return { ok: true, status: 200, json: async () => ({ data: state }) }; };
    const root = new El('div'), form = new El('form');
    const c = ctx.window.SgtcaArchiveConsent({ root, uploadForm: form, getSession: async () => ({ access_token: 't', user: { id: 'u' } }), getOwner: () => 'u' });
    await c.setProject(project);
    assert.equal(form.hidden, true);
    assert.ok(root.text.includes('<b>do termo</b>'), 'texto do termo inserido como texto');
    const buttons = () => root.querySelectorAll('button');
    await buttons()[0].listeners.click();
    assert.match(root.text, /Escolha uma das opções/);
    const radios = root.all().filter(e => e.tagName === 'input'); radios[0].checked = true;
    await buttons()[0].listeners.click(); await new Promise(setImmediate);
    assert.deepEqual(JSON.parse(requests.at(-1)[2]), { autoriza: true, versao_termo: 1 });
    assert.equal(form.hidden, false);
    const revoke = buttons().find(b => b.textContent === 'Revogar autorização de publicação no acervo');
    assert.ok(revoke);
    revoke.listeners.click();
    const confirm = buttons().find(b => b.textContent === 'Confirmar revogação');
    await confirm.listeners.click(); await new Promise(setImmediate);
    assert.ok(requests.at(-1)[0].endsWith('/autorizacao-acervo/revogar'));
    assert.match(root.text, /revogou/);
    assert.equal(buttons().some(b => b.textContent.startsWith('Revogar')), false);
    // depois de revogar (ou de não autorizar) pode autorizar de novo, relendo o termo
    buttons().find(b => b.textContent === 'Autorizar a publicação no acervo').listeners.click();
    assert.ok(root.text.includes('<b>do termo</b>'));
    await buttons().find(b => b.textContent === 'Autorizo a disponibilização no acervo').listeners.click(); await new Promise(setImmediate);
    assert.ok(requests.at(-1)[0].endsWith('/autorizacao-acervo/autorizar')); assert.deepEqual(JSON.parse(requests.at(-1)[2]), { versao_termo: 1 });
    assert.match(root.text, /Você autorizou/);
});

test('UI (063): TCA publicado não mostra o link simples de revogar; aponta para "Meus TCAs no acervo"', async () => {
    const script = fs.readFileSync('public/archive-consent.js', 'utf8');
    const ctx = vm.createContext({ window: {}, document: { createElement: t => new El(t), createTextNode: t => t }, Math, JSON, encodeURIComponent, fetch: null });
    vm.runInContext(script, ctx);
    ctx.fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: { decisao: 'autorizada', termo, publicado_no_acervo: true } }) });
    const root = new El('div'), form = new El('form');
    const c = ctx.window.SgtcaArchiveConsent({ root, uploadForm: form, getSession: async () => ({ access_token: 't', user: { id: 'u' } }), getOwner: () => 'u' });
    await c.setProject(project);
    assert.match(root.text, /Meus TCAs no acervo/);
    assert.equal(root.querySelectorAll('button').some(b => /Revogar/.test(b.textContent)), false);
});

test('serviço (063/064): meus TCAs no acervo, permitir, retirar autorização, pedir e cancelar retirada', async () => {
    const proj = '123e4567-e89b-42d3-a456-426614174012', item = '123e4567-e89b-42d3-a456-426614174010', pedido = '123e4567-e89b-42d3-a456-426614174011';
    const calls = [];
    const answers = [
        { termo: { versao: 1, texto: 'Termo', minuta: true }, tcas: [{ id_projeto: proj, titulo: 'T', ano: 2026, autorizacao: 'nao_autoriza', item: { id: item, estado: 'publicado', publicado_em: 'a', chave: 'x' }, pedido: null, extra: 'x' }] },
        { autorizacao: 'autoriza' }, { autorizacao: 'revoga' },
        { id: pedido, estado: 'pendente', solicitado_em: 'a', efetivo_em: 'b', pode_cancelar: true, id_aluno: 'não expor' },
        { id: pedido, estado: 'cancelado', cancelado_em: 'c', pode_cancelar: false }];
    const gateway = { async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) { calls.push({ sql, values }); return { rows: [{ resultado: answers.shift() }] }; } }); } };
    const s = createArchiveConsentService({ gateway });
    const mine = await s.myArchive({ userId: actor });
    assert.equal(calls[1].sql, 'SELECT sgtca.listar_meus_tcas_acervo() AS resultado');
    assert.ok(!JSON.stringify(mine).includes('"chave"') && !JSON.stringify(mine).includes('extra'));
    assert.equal(mine.termo.versao, 1); assert.equal(mine.tcas[0].item.estado, 'publicado');
    await assert.rejects(s.allowPublication({ userId: actor, projectId: proj, termVersion: '1' }), e => e.status === 400);
    assert.deepEqual(await s.allowPublication({ userId: actor, projectId: proj.toUpperCase(), termVersion: 1 }), { autorizacao: 'autoriza' });
    assert.deepEqual(calls.at(-1).values, [proj, 1]);
    assert.deepEqual(await s.revokeAuthorization({ userId: actor, projectId: proj }), { autorizacao: 'revoga' });
    assert.equal(calls.at(-1).sql, 'SELECT sgtca.retirar_autorizacao_acervo_titular($1::uuid) AS resultado');
    await assert.rejects(s.requestWithdrawal({ userId: actor, itemId: item, confirmation: 'sim' }), e => e.status === 400);
    const p = await s.requestWithdrawal({ userId: actor, itemId: item.toUpperCase(), confirmation: 'RETIRAR' });
    assert.deepEqual(calls.at(-1).values, [item, 'RETIRAR']); assert.equal(p.pode_cancelar, true); assert.ok(!JSON.stringify(p).includes('não expor'));
    assert.equal((await s.cancelWithdrawal({ userId: actor, withdrawalId: pedido })).estado, 'cancelado');
    await assert.rejects(s.cancelWithdrawal({ userId: actor, withdrawalId: 'x' }), e => e.status === 400);
    const failing = m => ({ async withActor() { const e = new Error(m); e.code = 'P0001'; throw e; } });
    for (const [m, st] of [['ACERVO_RETIRADA_JA_EFETIVA', 409], ['ACERVO_RETIRADA_NAO_AUTORIZADA', 403], ['ACERVO_REVOGACAO_PELO_ACERVO', 409], ['ACERVO_TERMO_DESATUALIZADO', 409], ['ACERVO_AUTORIZACAO_JA_VIGENTE', 409]]) {
        await assert.rejects(createArchiveConsentService({ gateway: failing(m) }).allowPublication({ userId: actor, projectId: proj, termVersion: 1 }), e => e.status === st && e.code === m);
    }
    const bad = r => ({ async withActor(_w, fn) { return fn({ async query() { return { rows: [{ resultado: r }] }; } }); } });
    await assert.rejects(createArchiveConsentService({ gateway: bad({ termo: { versao: 1 }, tcas: [{ id_projeto: proj, autorizacao: 'talvez' }] }) }).myArchive({ userId: actor }), e => e.status === 503);
    await assert.rejects(createArchiveConsentService({ gateway: bad({ autorizacao: 'revoga' }) }).allowPublication({ userId: actor, projectId: proj, termVersion: 1 }), e => e.status === 503);
});

test('HTTP (063): rotas de "Meus TCAs no acervo" autenticam e validam corpo e identificadores', async () => {
    const item = '123e4567-e89b-42d3-a456-426614174010', pedido = '123e4567-e89b-42d3-a456-426614174011';
    const calls = [];
    const archiveConsentService = { async myArchive(i) { calls.push(['mine', i]); return { tcas: [] }; },
        async allowPublication(i) { calls.push(['allow', i]); return { autorizacao: 'autoriza' }; },
        async revokeAuthorization(i) { calls.push(['revoke', i]); return { autorizacao: 'revoga' }; },
        async requestWithdrawal(i) { calls.push(['request', i]); return { id: pedido, estado: 'pendente' }; },
        async cancelWithdrawal(i) { calls.push(['cancel', i]); return { id: pedido, estado: 'cancelado' }; } };
    const service = { async authenticate() { return { userId: actor }; } };
    const app = createApp({ service, archiveConsentService, logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false, trustProxy: false,
        corsOrigins: [], supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/aluno/acervo`;
    const auth = { Authorization: 'Bearer synthetic', 'Content-Type': 'application/json' };
    try {
        assert.equal((await fetch(`${base}/meus-tcas`)).status, 401);
        const proj = '123e4567-e89b-42d3-a456-426614174012';
        assert.equal((await fetch(`${base}/projetos/${proj}/permitir`, { method: 'POST', headers: auth, body: JSON.stringify({ versao_termo: 1, x: 1 }) })).status, 400);
        assert.equal((await fetch(`${base}/projetos/x/permitir`, { method: 'POST', headers: auth, body: JSON.stringify({ versao_termo: 1 }) })).status, 400);
        assert.equal((await fetch(`${base}/projetos/${proj}/permitir`, { method: 'POST', headers: auth, body: JSON.stringify({ versao_termo: 1 }) })).status, 200);
        assert.deepEqual([calls.at(-1)[1].projectId, calls.at(-1)[1].termVersion], [proj, 1]);
        assert.equal((await fetch(`${base}/projetos/${proj}/retirar-autorizacao`, { method: 'POST', headers: auth, body: JSON.stringify({ a: 1 }) })).status, 400);
        assert.equal((await fetch(`${base}/projetos/${proj}/retirar-autorizacao`, { method: 'POST', headers: auth, body: '{}' })).status, 200);
        assert.equal(calls.at(-1)[0], 'revoke');
        const r = await fetch(`${base}/meus-tcas`, { headers: auth });
        assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.equal((await fetch(`${base}/itens/x/retirada`, { method: 'POST', headers: auth, body: JSON.stringify({ confirmacao: 'RETIRAR' }) })).status, 400);
        assert.equal((await fetch(`${base}/itens/${item}/retirada`, { method: 'POST', headers: auth, body: JSON.stringify({ confirmacao: 'RETIRAR', extra: 1 }) })).status, 400);
        assert.equal((await fetch(`${base}/itens/${item}/retirada`, { method: 'POST', headers: auth, body: JSON.stringify({ confirmacao: 'RETIRAR' }) })).status, 201);
        assert.deepEqual([calls.at(-1)[1].itemId, calls.at(-1)[1].confirmation], [item, 'RETIRAR']);
        assert.equal((await fetch(`${base}/retiradas/x/cancelar`, { method: 'POST', headers: auth, body: '{}' })).status, 400);
        assert.equal((await fetch(`${base}/retiradas/${pedido}/cancelar`, { method: 'POST', headers: auth, body: '{}' })).status, 200);
        assert.equal(calls.at(-1)[1].withdrawalId, pedido);
    } finally { await new Promise(r => server.close(r)); }
});
