'use strict';
// F2-G: telas do lembrete (Relatórios), do comunicado no Início e da página Comunicados, num DOM falso.
// Confere: texto só por textContent, botão desligado durante o envio (clique duplo = um pedido), a mesma chave de envio
// para o mesmo conteúdo (repetir não duplica) e chave nova para conteúdo novo, validação antes do servidor e erros em frase.
process.env.TZ = 'America/Sao_Paulo';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { webcrypto } = require('node:crypto');
const src = name => readFileSync(join(__dirname, '../public', name), 'utf8');

// ---------- DOM falso mínimo
class El {
    constructor(tag = 'div', doc = null) { this.tagName = tag.toUpperCase(); this.tag = tag; this.children = []; this.parent = null; this.listeners = {}; this.attributes = {}; this.dataset = {};
        this.textContent = ''; this.value = ''; this.hidden = false; this.disabled = false; this.className = ''; this.id = ''; this.doc = doc; }
    get isConnected() { let n = this; while (n.parent) n = n.parent; return n === this.doc?.body; }
    get lastElementChild() { return this.children.at(-1) || null; }
    append(...nodes) { for (const n of nodes) { if (n && typeof n === 'object') { n.parent = this; this.children.push(n); } } }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    insertBefore(n, ref) { n.parent = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
    setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'class') this.className = String(v); if (k === 'id') this.id = String(v); }
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
    removeAttribute(k) { delete this.attributes[k]; }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    async emit(ev, extra = {}) { const e = { type: ev, target: this, preventDefault() { this.prevented = true; }, ...extra }; for (const fn of this.listeners[ev] || []) await fn(e); return e; }
    focus() { if (this.doc) this.doc.activeElement = this; }
    closest(sel) { let n = this; while (n) { if (matches(n, sel)) return n; n = n.parent; } return null; }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    querySelectorAll(sel) { return this.all().filter(n => matches(n, sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    reset() { for (const n of this.all()) if (['textarea', 'input'].includes(n.tag)) n.value = ''; else if (n.tag === 'select') n.value = n.children[0]?.value ?? ''; this.listeners.reset?.forEach(fn => fn()); }
    get text() { return [this.textContent, ...this.children.map(c => c.text)].filter(Boolean).join(' '); }
}
function matches(n, sel) {
    if (sel === 'button' || sel === 'form' || sel === 'tr') return n.tag === sel;
    const attr = sel.match(/^(\w+)?\[([\w-]+)="([^"]*)"\]$/);
    if (attr) { const [, tag, k, v] = attr; if (tag && n.tag !== tag) return false; const val = k.startsWith('data-') ? n.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] : n.getAttribute(k); return val === v; }
    return false;
}
function makeDoc() {
    const doc = { activeElement: null, byId: new Map() };
    doc.body = new El('body', doc);
    doc.createElement = tag => new El(tag, doc);
    doc.createElementNS = (_ns, tag) => new El(tag, doc);
    doc.createTextNode = text => Object.assign(new El('#text', doc), { textContent: String(text) });
    doc.getElementById = id => doc.byId.get(id) || doc.body.all().find(n => n.id === id) || null;
    doc.add = (id, tag = 'div', parent = doc.body) => { const n = new El(tag, doc); n.id = id; parent.append(n); doc.byId.set(id, n); return n; };
    return doc;
}
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
const client = (token = 't1', user = 'coord') => ({ auth: { async getSession() { return { data: { session: { access_token: token, user: { id: user } } } }; }, onAuthStateChange() {} } });
const reply = (status, data, extra = {}) => ({ ok: status < 400, status, json: async () => (status < 400 ? { data } : { error: extra.error || 'Falha sintética.', code: extra.code }) });

// ---------- lembrete (Relatórios)
function reminderSetup(routes) {
    const doc = makeDoc(), calls = [], window = {};
    const fetch = async (url, opt = {}) => { calls.push({ url, ...opt }); const r = routes[`${opt.method || 'GET'} ${url.replace(/^\/api/, '')}`]; return typeof r === 'function' ? r(opt) : r; };
    vm.runInNewContext(src('enrollment-reminder.js'), { window, document: doc, fetch, Intl, Date, JSON, Promise, String, Number, Object, Array });
    const slot = doc.add('slot');
    return { doc, calls, slot, api: window.SgtcaEnrollmentReminder };
}
const CAMP = '123e4567-e89b-42d3-a456-426614174009';
const status = over => ({ campanha: { id: CAMP, nome: 'Campanha <b>Ágora</b>', codigo: 'AGO', estado: 'aberta', encerra_em: '2026-11-26T02:59:00Z' }, aberta: true, sem_inscricao: 2,
    enviado_hoje: null, ultimo_envio: null, limite_conta_dia: 10, enviados_pela_conta_hoje: 0, ...over });

test('lembrete: campanha fechada, todos inscritos e envio do dia já feito não mostram botão', async () => {
    for (const [over, re] of [[{ aberta: false }, /inscrições abertas/], [{ sem_inscricao: 0 }, /já se inscreveram/],
        [{ enviado_hoje: { enviado_em: '2026-11-19T13:32:00Z', destinatarios: 2, por_voce: false, frase: null } }, /Saiu às 10:32 para 2 alunos\. Eles veem em Avisos/]]) {
        const app = reminderSetup({ [`GET /coordenacao/lembretes/${CAMP}`]: reply(200, status(over)) });
        await app.api.mount(app.slot, { campaignId: CAMP, client: client() });
        assert.match(app.slot.text, re); assert.equal(app.slot.querySelectorAll('button').length, 0);
    }
    const denied = reminderSetup({ [`GET /coordenacao/lembretes/${CAMP}`]: reply(403, null, { error: 'Só a coordenação responsável pode fazer isso.' }) });
    await denied.api.mount(denied.slot, { campaignId: CAMP, client: client() });
    assert.match(denied.slot.text, /Só a coordenação da campanha envia lembretes/);
});

test('lembrete: abrir, prévia por textContent, frase inválida não sai, clique duplo vira um pedido só', async () => {
    const gate = deferred();
    const app = reminderSetup({ [`GET /coordenacao/lembretes/${CAMP}`]: reply(200, status()),
        [`POST /coordenacao/lembretes/${CAMP}`]: async () => { await gate.promise; return reply(200, { id: 'x', ja_enviado: false, destinatarios: 2, enviado_em: '2026-11-19T13:00:00Z', por_voce: true }); } });
    await app.api.mount(app.slot, { campaignId: CAMP, client: client() });
    const [open] = app.slot.querySelectorAll('button');
    assert.match(app.slot.text, /2 alunos\s+ainda sem inscrição/);
    await open.emit('click');
    const form = app.slot.querySelector('form'), input = form.all().find(n => n.tag === 'input');
    assert.equal(form.hidden, false); assert.equal(open.getAttribute('aria-expanded'), 'true');
    assert.match(form.text, /Campanha <b>Ágora<\/b>" estão abertas até 25\/11 às 23h59/); // texto literal, nunca HTML
    input.value = 'Primeira frase. Segunda frase.'; await input.emit('input');
    await form.emit('submit');
    assert.match(form.text, /no máximo uma frase/); assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(app.calls.filter(c => c.method === 'POST').length, 0);
    input.value = '  Procurem a secretaria! '; await input.emit('input');
    assert.match(form.text, /Recado da coordenação: Procurem a secretaria!/);
    const submit = form.querySelectorAll('button')[0];
    const first = form.emit('submit'); await settle();
    assert.equal(submit.disabled, true); assert.equal(submit.textContent, 'Enviando…');
    await form.emit('submit'); await settle();
    gate.resolve(); await first; await settle();
    const posts = app.calls.filter(c => c.method === 'POST');
    assert.equal(posts.length, 1); assert.deepEqual(JSON.parse(posts[0].body), { frase: 'Procurem a secretaria!' });
    assert.equal(posts[0].headers.Authorization, 'Bearer t1');
    assert.match(app.slot.text, /Lembrete enviado\./); assert.match(app.slot.text, /por você/);
});

test('lembrete: servidor diz que o do dia já saiu ou recusa — mensagem certa e botão volta', async () => {
    const again = reminderSetup({ [`GET /coordenacao/lembretes/${CAMP}`]: reply(200, status()),
        [`POST /coordenacao/lembretes/${CAMP}`]: reply(200, { id: 'x', ja_enviado: true, destinatarios: 2, enviado_em: '2026-11-19T13:00:00Z', por_voce: false }) });
    await again.api.mount(again.slot, { campaignId: CAMP, client: client() });
    await again.slot.querySelectorAll('button')[0].emit('click'); await again.slot.querySelector('form').emit('submit'); await settle();
    assert.match(again.slot.text, /O lembrete de hoje já tinha saído/); assert.doesNotMatch(again.slot.text, /por você/);
    const closed = reminderSetup({ [`GET /coordenacao/lembretes/${CAMP}`]: reply(200, status()),
        [`POST /coordenacao/lembretes/${CAMP}`]: reply(409, null, { error: 'As inscrições desta campanha não estão abertas.' }) });
    await closed.api.mount(closed.slot, { campaignId: CAMP, client: client() });
    await closed.slot.querySelectorAll('button')[0].emit('click');
    const form = closed.slot.querySelector('form'); await form.emit('submit'); await settle();
    assert.match(form.text, /não estão abertas/); assert.equal(form.querySelectorAll('button')[0].disabled, false);
});

// ---------- comunicado no Início
test('Início: até 3 comunicados como .callout, texto literal; vazio ou falha deixam a área escondida', async () => {
    const run = async (res) => {
        const doc = makeDoc(), window = {}, root = doc.add('comunicados-inicio'); root.hidden = true;
        vm.runInNewContext(src('notices-home.js'), { window, document: doc, fetch: async () => res, Date, Promise, String, Array });
        await window.SgtcaNoticesHome.start(client());
        return root;
    };
    const itens = [1, 2, 3, 4].map(i => ({ id: `n${i}`, texto: `<img src=x onerror=alert(${i})> Aviso ${i}`, publicado_em: '2026-11-19T10:00:00Z', exibir_ate: '2026-11-26T03:00:00Z' }));
    const root = await run(reply(200, { itens }));
    assert.equal(root.hidden, false); assert.equal(root.children.length, 3);
    assert.equal(root.children[0].className, 'callout');
    assert.match(root.children[0].text, /Comunicado da coordenação <img src=x onerror=alert\(1\)> Aviso 1 Fica aqui até 25 de novembro\./);
    assert.equal((await run(reply(200, { itens: [] }))).hidden, true);
    assert.equal((await run(reply(503, null))).hidden, true);
});

// ---------- página Comunicados
function pageSetup({ routes, campanhas = [{ id: CAMP, id_ciclo: 'c1', nome: 'Campanha Ágora', codigo: 'AGO', acoes: { gerenciar: true } }] } = {}) {
    const doc = makeDoc(), calls = [], window = { crypto: webcrypto, location: { href: '/comunicados' } };
    const ids = ['com-erro', 'com-erro-t', 'com-status', 'com-conteudo', 'com-texto', 'com-conta', 'com-campanha-campo', 'com-campanha', 'com-turma-campo', 'com-turma-picker',
        'com-ate', 'com-form-erro', 'com-publicar', 'com-limite', 'com-previa-texto', 'com-previa-quem', 'com-recorte-dica', 'com-lista-secao', 'com-lista-titulo', 'com-atualizar',
        'com-tabela', 'com-linhas', 'com-vazio', 'com-turma-busca'];
    const form = doc.add('com-form', 'form');
    for (const id of ids) doc.add(id, id === 'com-texto' ? 'textarea' : id === 'com-campanha' ? 'select' : id === 'com-ate' ? 'input' : id === 'com-publicar' ? 'button' : 'div', ['com-texto', 'com-ate', 'com-publicar', 'com-campanha'].includes(id) ? form : doc.body);
    for (const [g, vals] of [['com-publico', ['alunos', 'orientadores', 'todos']], ['com-recorte', ['geral', 'campanha', 'turma']]]) {
        const grp = doc.add(g, 'div', form);
        for (const v of vals) { const b = new El('button', doc); b.dataset.v = v; b.setAttribute('aria-pressed', 'false'); grp.append(b); }
    }
    for (const id of ['com-erro', 'com-conteudo', 'com-turma-campo', 'com-lista-secao', 'com-tabela', 'com-vazio']) doc.getElementById(id).hidden = true; // como no HTML
    let picked = null;
    window.MetisPicker = { attach: () => ({ value: () => picked?.id || '', item: () => picked, clear: () => { picked = null; } }) };
    window.metis = { pronto: Promise.resolve({}), cliente: client() };
    const state = { list: { pode_geral: true, limite_conta_dia: 10, publicados_pela_conta_hoje: 0, itens: [] } };
    const fetch = async (url, opt = {}) => {
        calls.push({ url, ...opt, headers: { ...(opt.headers || {}) } });
        const key = `${opt.method || 'GET'} ${url}`;
        if (routes?.[key]) return routes[key](opt, state);
        if (key === 'GET /api/campaigns') return reply(200, { campanhas });
        if (key === 'GET /api/coordenacao/comunicados') return reply(200, state.list);
        return reply(404, null);
    };
    vm.runInNewContext(src('coordination-notices.js'), { window, document: doc, fetch, Date, Intl, JSON, Promise, String, Number, Object, Array, Uint8Array });
    // Um <select> de verdade fica com a primeira opção escolhida; o DOM falso imita isso depois de a página preencher a lista.
    const ready = window.sgtcaComunicadosReady.then(() => { const sel = doc.getElementById('com-campanha'); if (!sel.value && sel.children[0]) sel.value = sel.children[0].value; });
    return { doc, calls, state, form, $: id => doc.getElementById(id), pick: v => { picked = v; }, ready };
}
const notice = over => ({ id: 'a1', texto: 'Aviso', publico: 'alunos', recorte: 'campanha', campanha: { id: CAMP, nome: 'Campanha Ágora' }, turma: null,
    exibir_ate: '2026-11-26T03:00:00Z', criado_em: '2026-11-19T10:00:00Z', situacao: 'em_exibicao', escrito_por_voce: true, ...over });

test('Comunicados: validação antes do servidor; contador e prévia por textContent', async () => {
    const app = pageSetup(); await app.ready;
    assert.equal(app.$('com-conteudo').hidden, false);
    await app.form.emit('submit');
    assert.match(app.$('com-form-erro').textContent, /Escreva o texto/);
    app.$('com-texto').value = '<b>Prova</b>   amanhã'; await app.$('com-texto').emit('input');
    assert.equal(app.$('com-previa-texto').textContent, '<b>Prova</b> amanhã'); assert.equal(app.$('com-conta').textContent, '19 de 280');
    app.$('com-texto').value = 'x'.repeat(281); await app.form.emit('submit');
    assert.match(app.$('com-form-erro').textContent, /passa de 280/);
    app.$('com-texto').value = 'Ok'; app.$('com-ate').value = '2099-01-01'; await app.form.emit('submit');
    assert.match(app.$('com-form-erro').textContent, /de hoje a 60 dias/);
    await app.$('com-recorte').emit('click', { target: app.$('com-recorte').children[2] });
    assert.equal(app.$('com-turma-campo').hidden, false);
    app.$('com-ate').value = new Date(Date.now() + 86400e3).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    await app.form.emit('submit');
    assert.match(app.$('com-form-erro').textContent, /Escolha a turma/);
    assert.equal(app.calls.filter(c => c.method === 'POST').length, 0);
});

test('Comunicados: clique duplo = um pedido; falha e repetição usam a MESMA chave; conteúdo novo, chave nova', async () => {
    const gate = deferred(); let fail = true;
    const app = pageSetup({ routes: { 'POST /api/coordenacao/comunicados': async (opt, state) => {
        await gate.promise;
        if (fail) { fail = false; return reply(503, null); }
        state.list.itens = [notice({ texto: JSON.parse(opt.body).texto })];
        return reply(200, { ...notice(), ja_existia: false });
    } } });
    await app.ready;
    app.$('com-texto').value = 'Reunião na sexta.';
    const first = app.form.emit('submit'); await settle();
    assert.equal(app.$('com-publicar').disabled, true);
    await app.form.emit('submit'); gate.resolve(); await first; await settle();
    let posts = app.calls.filter(c => c.method === 'POST');
    assert.equal(posts.length, 1, 'o segundo clique durante o envio não sai');
    assert.match(app.$('com-form-erro').textContent, /indisponível/); assert.equal(app.$('com-publicar').disabled, false);
    const k1 = posts[0].headers['Idempotency-Key']; assert.match(k1, /^[0-9a-f-]{36}$/);
    await app.form.emit('submit'); await settle();
    posts = app.calls.filter(c => c.method === 'POST');
    assert.equal(posts[1].headers['Idempotency-Key'], k1, 'repetir o mesmo conteúdo usa a mesma chave');
    assert.deepEqual(JSON.parse(posts[1].body), { texto: 'Reunião na sexta.', publico: 'alunos', recorte: 'campanha', ate: JSON.parse(posts[0].body).ate, campanha: CAMP });
    assert.match(app.$('com-status').textContent, /Comunicado publicado/);
    assert.equal(app.$('com-linhas').children.length, 1);
    app.$('com-texto').value = 'Outro aviso.'; await app.form.emit('submit'); await settle();
    posts = app.calls.filter(c => c.method === 'POST');
    assert.notEqual(posts[2].headers['Idempotency-Key'], k1, 'conteúdo novo depois do sucesso: chave nova');
});

test('Comunicados: encerrar pede confirmação, "Manter" desfaz; sem alcance geral o botão fica desligado', async () => {
    const app = pageSetup({ routes: { 'POST /api/coordenacao/comunicados/a1/encerrar': (opt, state) => { state.list.itens = [notice({ situacao: 'encerrado' })]; return reply(200, { ...notice({ situacao: 'encerrado' }), ja_encerrado: false }); } } });
    app.state.list = { pode_geral: false, limite_conta_dia: 10, publicados_pela_conta_hoje: 3, itens: [notice({ texto: '<i>x</i>' }), notice({ id: 'a2', situacao: 'expirado' })] };
    await app.ready;
    assert.equal(app.$('com-recorte').children[0].disabled, true);
    assert.match(app.$('com-limite').textContent, /3 de 10/);
    const rows = app.$('com-linhas').children;
    assert.equal(rows[0].children[0].textContent, '<i>x</i>');
    assert.equal(rows[1].querySelectorAll('button').length, 0, 'expirado não tem Encerrar');
    const cell = rows[0].children[5], enc = cell.querySelectorAll('button')[0];
    await enc.emit('click');
    const [sim, nao] = cell.querySelectorAll('button');
    assert.equal(sim.textContent, 'Confirmar');
    await nao.emit('click'); assert.equal(cell.children[0], enc);
    await enc.emit('click'); await cell.querySelectorAll('button')[0].emit('click'); await settle();
    assert.equal(app.calls.filter(c => c.method === 'POST').length, 1);
    assert.match(app.$('com-status').textContent, /encerrado/);
    assert.equal(app.$('com-linhas').children[0].children[4].text.includes('Encerrado'), true);
});

test('Comunicados: conta sem acesso vê a frase da coordenação, sem formulário', async () => {
    const app = pageSetup({ campanhas: [], routes: { 'GET /api/coordenacao/comunicados': () => reply(403, null, { error: 'Só a coordenação responsável pode fazer isso.' }) } });
    await app.ready;
    assert.equal(app.$('com-conteudo').hidden, true); assert.equal(app.$('com-lista-secao').hidden, true);
    assert.equal(app.$('com-erro').hidden, false);
    assert.match(app.$('com-erro-t').textContent, /Só a coordenação publica comunicados/);
});
