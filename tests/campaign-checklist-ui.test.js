'use strict';
// F1-J: lista de conferência no card de envio (document-preparations.js com checklist:true), contra DOM falso.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const source = fs.readFileSync('public/document-preparations.js', 'utf8');
class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.value = ''; this.files = []; this.textContent = ''; this.dataset = {}; this.attrs = {}; }
    append(...n) { for (const x of n) { if (x.parent) x.parent.children = x.parent.children.filter(c => c !== x); x.parent = this; } this.children.push(...n); }
    prepend(...n) { this.children.unshift(...n); }
    replaceChildren(...n) { this.children = n; for (const x of n) x.parent = this; }
    setAttribute(k, v) { this.attrs[k] = v; } addEventListener(k, f) { this.listeners[k] = f; } focus() {}
    async click() { if (!this.disabled) await this.listeners.click?.(); }
}
const settle = async () => { for (let i = 0; i < 15; i++) await new Promise(setImmediate); };
const row = (c = {}) => ({ id: 'attempt', id_projeto: 'project', nome_original: 'Trabalho.pdf', estado: 'pronta_previa', expira_em: new Date(Date.now() + 60000).toISOString(), versao_controle: 2, versao_confirmada: null, acoes: { visualizar_previa: true, confirmar: true, descartar: true }, ...c });
const response = (data, status = 200, extra = {}) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => (status === 200 ? { data } : extra) });
const ITEMS = [{ id: 'i1', ordem: 1, texto: 'Formatação ABNT conferida' }, { id: 'i2', ordem: 2, texto: 'Referências completas' }];
const confirmed = () => ({ tentativa: row({ estado: 'confirmada', versao_confirmada: { id: 'attempt', numero_versao: 2 }, acoes: { visualizar_previa: false, confirmar: false, descartar: false } }), replay: false });

async function setup({ items = ITEMS, post = () => response(confirmed()), list = () => response({ id_projeto: 'project', itens: items }) } = {}) {
    const root = new Element('root'), form = new Element('form'), input = new Element('input'), submit = new Element('button'), feedback = new Element('p'), calls = [];
    const state = { confirmed: 0 };
    const window = { addEventListener() {}, SgtcaPdfPreview: () => ({ clear() {}, async open() {} }) };
    const document = { hidden: false, createElement: t => new Element(t), addEventListener() {} };
    const context = { window, document, Uint8Array, AbortController, Date, crypto: { randomUUID: () => 'request-1' }, setTimeout: () => 0, clearTimeout() {},
        fetch: async (url, options) => { calls.push({ url, options });
            if (options.method === 'POST') return post(url, options, calls);
            if (url.endsWith('/conferencia')) return list(calls);
            return response({ projeto: { id: 'project' }, itens: [row()], proxima_pagina: null }); } };
    vm.runInNewContext(source, context);
    const app = window.SgtcaDocumentPreparations({ root, form, input, submit, feedback, getSession: async () => ({ access_token: 't', user: { id: 'A' } }), getOwner: () => 'A', onConfirmed: async () => state.confirmed++, checklist: true });
    app.setProject('project'); await settle();
    const all = (n = root) => [n, ...n.children.flatMap(x => all(x))];
    const button = text => all().find(n => n.tag === 'button' && n.textContent === text);
    const boxes = () => all().filter(n => n.tag === 'input' && n.type === 'checkbox');
    const fieldset = () => all().find(n => n.tag === 'fieldset');
    const tick = async box => { box.checked = !box.checked; box.listeners.change?.(); await settle(); };
    return { calls, feedback, state, all, button, boxes, fieldset, tick };
}
const CONFIRM = 'Confirmar como versão oficial';

test('a lista aparece antes do botão, com o porquê; o botão só libera com todos marcados', async () => {
    const a = await setup();
    assert.equal(a.calls.filter(c => c.url.endsWith('/preparacoes/conferencia')).length, 1);
    const fs = a.fieldset(); assert.ok(fs); assert.equal(fs.hidden, false);
    const article = a.all().find(n => n.tag === 'article');
    assert.ok(article.children.indexOf(fs) >= 0 && article.children.indexOf(fs) < article.children.indexOf(a.button(CONFIRM)), 'lista antes do botão');
    assert.ok(a.all().some(n => /registrado junto com a versão/.test(n.textContent)));
    assert.deepEqual(a.boxes().map(b => b.parent.textContent || b.parent.children[1].textContent), ['Formatação ABNT conferida', 'Referências completas']);
    assert.ok(a.boxes().every(b => b.parent.className === 'check'));
    assert.equal(a.button(CONFIRM).disabled, true);
    assert.ok(a.all().some(n => n.textContent === 'Falta marcar 2 de 2.'));
    await a.tick(a.boxes()[0]); assert.equal(a.button(CONFIRM).disabled, true);
    await a.tick(a.boxes()[1]); assert.equal(a.button(CONFIRM).disabled, false);
    assert.ok(a.all().some(n => /Tudo conferido/.test(n.textContent)));
    await a.tick(a.boxes()[1]); assert.equal(a.button(CONFIRM).disabled, true);
    await a.button(CONFIRM).click();   // travado: nada acontece
    assert.equal(a.calls.filter(c => c.options.method === 'POST').length, 0);
});

test('com tudo marcado, envia os itens conferidos e desmarca depois da confirmação', async () => {
    const a = await setup();
    for (const b of a.boxes()) await a.tick(b);
    await a.button(CONFIRM).click(); await settle();
    const post = a.calls.find(c => c.options.method === 'POST');
    assert.match(post.url, /\/preparacoes\/attempt\/confirmacao$/);
    assert.deepEqual(JSON.parse(post.options.body), { versao_esperada: 2, itens_conferidos: ['i1', 'i2'] });
    assert.equal(a.state.confirmed, 1); assert.match(a.feedback.textContent, /2 confirmada/);
    assert.ok(a.boxes().every(b => b.checked === false));
});

test('recusa do servidor aparece em frase e a lista é recarregada', async () => {
    let lists = 0;
    const a = await setup({
        list: () => response({ id_projeto: 'project', itens: ++lists === 1 ? ITEMS : [...ITEMS, { id: 'i3', ordem: 3, texto: 'Resumo revisado' }] }),
        post: () => response(null, 422, { code: 'CONFERENCIA_INCOMPLETA', error: 'Marque todos os itens da lista de conferência antes de confirmar a versão oficial.' }),
    });
    for (const b of a.boxes()) await a.tick(b);
    await a.button(CONFIRM).click(); await settle();
    assert.equal(a.feedback.textContent, 'Marque todos os itens da lista de conferência antes de confirmar a versão oficial.');
    assert.equal(lists, 2);
    assert.equal(a.boxes().length, 3);
    assert.deepEqual(a.boxes().map(b => b.checked), [true, true, false]);   // marcações antigas mantidas; o item novo não
    assert.equal(a.button(CONFIRM).disabled, true);
    assert.equal(a.button('Tentar novamente a mesma operação'), undefined);
    assert.ok(a.all().some(n => n.tag === 'p' && /^Marque todos os itens.*Falta marcar 1 de 3\.$/.test(n.textContent)), 'frase do servidor junto da lista');
});

test('campanha sem itens: sem lista, botão como antes e corpo sem itens', async () => {
    const a = await setup({ items: [] });
    assert.equal(a.fieldset(), undefined);
    assert.equal(a.button(CONFIRM).disabled, false);
    await a.button(CONFIRM).click(); await settle();
    assert.equal(a.calls.find(c => c.options.method === 'POST').options.body, '{"versao_esperada":2}');
});

test('se a lista não carrega, o botão fica travado e a pessoa sabe o que fazer', async () => {
    const a = await setup({ list: () => response(null, 503, { code: 'X', error: 'x' }) });
    assert.equal(a.button(CONFIRM).disabled, true);
    assert.ok(a.all().some(n => /Atualizar preparações/.test(n.textContent) && n.tag === 'p'));
});

// ---------------------------------------------------------------- coordenação (campaign-admin.js)
const adminScript = fs.readFileSync('public/campaign-admin.js', 'utf8');
const adminHtml = fs.readFileSync('coordenacao_campanhas.html', 'utf8');
class Node2 {
    constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.nodeType = 1; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.textContent = ''; this.value = ''; this.hidden = false; this.disabled = false;
        this.elements = new Proxy({}, { get: (t, k) => (typeof k === 'string' ? (t[k] ||= Object.assign(new Node2('input'), { name: k })) : undefined) }); }
    append(...n) { this.children.push(...n); } replaceChildren(...n) { this.children = n; }
    addEventListener(n, h) { this.listeners[n] = h; } emit(n, e = {}) { return this.listeners[n]?.({ preventDefault() {}, currentTarget: this, target: this, ...e }); }
    dispatchEvent(e) { return this.emit(e.type); } setAttribute(n, v) { this.attributes[n] = String(v); } focus() { this.focused = true; }
    querySelectorAll(sel) { const tags = sel.split(',').map(s => s.trim().toUpperCase()); return this.children.flatMap(c => [...(tags.includes(c.tagName) ? [c] : []), ...c.querySelectorAll(sel)]); }
    querySelector() { return null; }
}
async function adminSetup({ checklistStatus = 200, failNext = null } = {}) {
    const nodes = {}; const calls = []; let items = [{ id: 'i1', ordem: 1, texto: 'Formatação ABNT conferida' }, { id: 'i2', ordem: 2, texto: 'Referências completas' }];
    const document = new Node2('document'); document.createElement = t => new Node2(t); document.getElementById = id => (nodes[id] ||= new Node2(id.endsWith('-form') ? 'form' : 'div'));
    const checklistForm = document.getElementById('checklist-form'); const textInput = new Node2('input'); const addBtn = new Node2('button'); checklistForm.append(textInput, addBtn);
    checklistForm.elements.texto; checklistForm.elements = { texto: textInput };
    const reply = (status, payload) => ({ ok: status < 400, status, json: async () => payload });
    const list = () => ({ id_campanha: 'campaign-1', limite: 8, tamanho_maximo: 120, itens: items });
    const campaign = { id: 'campaign-1', id_ciclo: 'cycle-1', codigo: 'TCA26', nome: 'TCA 2026', estado: 'aberta', acoes: { gerenciar: true } };
    const fetch = async (url, o = {}) => { calls.push({ url, ...o }); const write = o.method && o.method !== 'GET';
        if (url === '/api/campaigns') return reply(200, { data: { campanhas: [campaign] } });
        if (url.endsWith('/administration')) return reply(200, { data: { ...campaign, ofertas: [], inscricoes: [], elegibilidades: [], acoes: { gerenciar: true, intervir: false } } });
        if (url.includes('/catalog/')) return reply(200, { data: { unidades: [], turmas: [] } });
        if (url.includes('/checklist')) {
            if (failNext && write) { const f = failNext; failNext = null; return reply(f.status, { code: f.code, error: f.error }); }
            if (!write) return checklistStatus === 200 ? reply(200, { data: list() }) : reply(checklistStatus, { error: 'Sua conta não possui acesso a esta ação.' });
            const body = JSON.parse(o.body || '{}');
            if (o.method === 'POST' && url.endsWith('/checklist')) items = [...items, { id: 'i' + (items.length + 1), ordem: items.length + 1, texto: body.texto }];
            if (o.method === 'PUT') items = body.itens.map((id, i) => ({ ...items.find(x => x.id === id), ordem: i + 1 }));
            if (o.method === 'POST' && url.endsWith('/remove')) items = items.filter(x => !url.includes('/' + x.id + '/')).map((x, i) => ({ ...x, ordem: i + 1 }));
            if (o.method === 'PATCH') { const id = url.split('/').at(-1); items = items.map(x => (x.id === id ? { id: id + 'b', ordem: x.ordem, texto: body.texto } : x)); }
            return reply(200, { data: list() });
        }
        return reply(200, { data: {} });
    };
    const client = { auth: { async getSession() { return { data: { session: { access_token: 't', user: { id: 'coord' } } } }; }, onAuthStateChange() {} } };
    const ctx = vm.createContext({ window: { metis: { pronto: Promise.resolve({}), cliente: client } }, document, AbortController, Date, Event: class { constructor(t) { this.type = t; } },
        FormData: class { constructor(f) { this.f = f; } get(n) { return this.f.elements[n]?.value ?? ''; } }, setTimeout, clearTimeout, crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' }, fetch });
    vm.runInContext(adminScript, ctx); await ctx.window.sgtcaCampaignAdminReady; await settle();
    await nodes['admin-campaign-list'].querySelectorAll('button')[0].emit('click'); await settle();
    const rows = () => nodes['checklist-list'].children.filter(c => c.className?.includes('checklist-item'));
    const btn = (row, text) => row.children[1].children.find(b => b.textContent === text);
    return { nodes, calls, rows, btn, textInput, addBtn, checklistForm, items: () => items };
}

test('coordenação: seção na página com .field, .list e .btn; sem script embutido', () => {
    assert.match(adminHtml, /id="checklist"[^>]*class="card"/); assert.match(adminHtml, /<h3 class="h-sec" id="checklist-title">Lista de conferência<\/h3>/);
    assert.match(adminHtml, /id="checklist-list" class="list"/); assert.match(adminHtml, /<label class="label" for="checklist-text">Novo item<\/label><input class="input" id="checklist-text" name="texto" maxlength="120"/);
    assert.match(adminHtml, /id="camp-aba-producao"[^>]*>Produção</); assert.ok(adminHtml.indexOf('id="checklist"') > adminHtml.indexOf('id="camp-painel-producao"')); /* F2-C: a seção está na aba Produção; #checklist continua abrindo essa aba */ assert.doesNotMatch(adminHtml, /<script(?![^>]*src=)/);
});

test('coordenação: lista carregada, inclui, reordena, edita e remove pelas rotas da campanha', async () => {
    const a = await adminSetup();
    assert.ok(a.calls.some(c => c.url === "/api/campaigns/campaign-1/checklist" && c.method === 'GET'), JSON.stringify(a.calls.map(c => c.url)) + a.nodes["admin-error"].textContent);
    assert.equal(a.nodes['checklist-count'].textContent, '2 de 8');
    assert.equal(a.rows().length, 2);
    assert.equal(a.btn(a.rows()[0], 'Subir').disabled, true); assert.equal(a.btn(a.rows()[1], 'Descer').disabled, true);
    a.textInput.value = '  Resumo   revisado '; await a.checklistForm.emit('submit'); await settle();
    const post = a.calls.find(c => c.method === 'POST' && c.url.endsWith('/checklist'));
    assert.deepEqual(JSON.parse(post.body), { texto: 'Resumo revisado' }); assert.equal(a.textInput.value, ''); assert.equal(a.rows().length, 3);
    await a.btn(a.rows()[2], 'Subir').emit('click'); await settle();
    assert.deepEqual(JSON.parse(a.calls.find(c => c.method === 'PUT').body), { itens: ['i1', 'i3', 'i2'] });
    await a.btn(a.rows()[0], 'Editar').emit('click');
    const input = a.rows()[0].children[0].children[0].children[1]; input.value = 'Formatação ABNT completa';
    await a.rows()[0].children[1].children[0].emit('click'); await settle();
    assert.deepEqual(JSON.parse(a.calls.find(c => c.method === 'PATCH').body), { texto: 'Formatação ABNT completa' });
    await a.btn(a.rows()[1], 'Remover').emit('click'); await settle();
    assert.ok(a.calls.some(c => c.method === 'POST' && c.url === '/api/campaigns/campaign-1/checklist/i3/remove'));
    assert.deepEqual(a.items().map(i => i.texto), ['Formatação ABNT completa', 'Referências completas']);
    assert.ok(a.calls.filter(c => c.method !== 'GET').every(c => !/coord|userId|role/.test(c.body || '')));
});

test('coordenação: limites na tela (texto curto/longo, 8 itens) e recusa do servidor em frase', async () => {
    const a = await adminSetup();
    for (const t of ['ab', 'x'.repeat(121)]) { a.textInput.value = t; await a.checklistForm.emit('submit'); await settle(); assert.match(a.nodes['checklist-error'].textContent, /3 a 120 caracteres/); }
    assert.equal(a.calls.filter(c => c.method !== 'GET').length, 0);
    for (let i = 3; i <= 8; i++) { a.textInput.value = 'Item número ' + i; await a.checklistForm.emit('submit'); await settle(); }
    assert.equal(a.nodes['checklist-count'].textContent, '8 de 8');
    assert.equal(a.addBtn.disabled, true); assert.equal(a.textInput.disabled, true); assert.match(a.nodes['checklist-hint'].textContent, /máximo/);
    const b = await adminSetup({ failNext: { status: 409, code: 'CONFERENCIA_LISTA_MUDOU', error: 'A lista de conferência mudou enquanto você editava. Ela foi atualizada; confira e tente de novo.' } });
    await b.btn(b.rows()[1], 'Subir').emit('click'); await settle();
    assert.match(b.nodes['checklist-error'].textContent, /mudou enquanto você editava/);
    assert.equal(b.calls.filter(c => c.url.endsWith('/checklist') && c.method === 'GET').length, 2);   // recarregou
});

test('coordenação: sem acesso à lista, a seção mostra o erro e não oferece inclusão', async () => {
    const a = await adminSetup({ checklistStatus: 403 });
    assert.match(a.nodes['checklist-error'].textContent, /não possui acesso/);
    assert.equal(a.addBtn.disabled, true); assert.equal(a.rows().length, 0);
});
