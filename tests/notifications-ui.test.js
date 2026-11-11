'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const script = readFileSync(join(__dirname, '../public/notifications.js'), 'utf8');

class Element {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.value = 'false'; this.textContent = ''; this.disabled = false; this.hidden = false; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    addEventListener(event, handler) { this.listeners[event] = handler; }
    emit(event) { return this.listeners[event]?.(); }
    setAttribute(key, value) { this.attributes[key] = value; }
    querySelectorAll(tag) { return this.children.flatMap(child => [...(child.tag === tag ? [child] : []), ...child.querySelectorAll(tag)]); }
    focus() { this.focused = true; }
}
const notification = (id, overrides = {}) => ({ id, titulo: `Aviso ${id}`, corpo: 'Dados sintéticos', criado_em: '2026-09-11T12:00:00Z', lida_em: null, link: '/messages', ...overrides });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
async function settle() { for (let i = 0; i < 8; i++) await new Promise(setImmediate); }
function setup(overrides = {}) {
    const ids = ['notifications-panel','notification-list','notification-count','notification-status','notification-error','notification-refresh','notification-more','notification-filter'];
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    const state = { session: { access_token:'token-1', user:{ id:'student' } }, pages: [{ notificacoes:[notification('n1')], naoLidas:1, proximoCursor:null }], ...overrides };
    let listener; const calls = [];
    const client = { auth: { async getSession() { return { data:{ session:state.session } }; }, onAuthStateChange(fn) { listener = fn; } } };
    const window = {};
    vm.runInNewContext(script, { window, document:{ getElementById:id => nodes[id], createElement:tag => new Element(tag) }, URLSearchParams, AbortController, setTimeout, clearTimeout,
        fetch: async (url, options) => {
            calls.push({ url, ...options });
            if (state.gate) await state.gate.promise;
            const status = options.method === 'PATCH' ? state.markStatus || 200 : state.readStatus || 200;
            const data = options.method === 'PATCH' ? { notificacao:{ id:decodeURIComponent(url.split('/').at(-2)), lida_em:'2026-09-11T13:00:00Z' } } : state.pages.length > 1 ? state.pages.shift() : state.pages[0];
            return { ok:status < 400, status, json:async () => ({ data, error:'Falha sintética. Tente novamente.' }) };
        },
    });
    const ready = window.SgtcaNotifications.start(client);
    return { nodes, state, calls, ready, authChange: session => { state.session = session; listener?.('SIGNED_OUT', session); }, read: () => nodes['notification-list'].querySelectorAll('button')[0]?.emit('click') };
}

test('avisos: paginação acrescenta sem duplicar, filtro reinicia e carga simultânea é bloqueada', async () => {
    const app = setup({ pages:[{ notificacoes:[notification('n1')], naoLidas:3, proximoCursor:'next' }, { notificacoes:[notification('n1'),notification('n2')], naoLidas:3, proximoCursor:null }] });
    await app.ready;
    assert.equal(app.nodes['notification-count'].textContent, '3 não lidas');
    const gate = deferred(); app.state.gate = gate;
    app.nodes['notification-more'].emit('click'); app.nodes['notification-more'].emit('click'); app.nodes['notification-refresh'].emit('click');
    await settle(); assert.equal(app.calls.length, 2); gate.resolve(); await settle(); app.state.gate = null;
    assert.match(app.calls[1].url, /cursor=next/); assert.equal(app.nodes['notification-list'].children.length, 2);
    assert.equal(app.nodes['notification-more'].hidden, true);
    app.state.pages = [{ notificacoes:[], naoLidas:0, proximoCursor:null }];
    app.nodes['notification-filter'].value = 'true'; app.nodes['notification-filter'].emit('change'); await settle();
    assert.match(app.calls.at(-1).url, /unread=true/); assert.doesNotMatch(app.calls.at(-1).url, /cursor=/);
    assert.match(app.nodes['notification-list'].children[0].textContent, /Tudo em dia/);
});

test('avisos: falha ao marcar preserva estado; reenvio confirma leitura usando token renovado', async () => {
    const app = setup({ markStatus:503 }); await app.ready;
    await app.read(); assert.equal(app.nodes['notification-count'].textContent, '1 não lida');
    assert.equal(app.nodes['notification-list'].querySelectorAll('button').length, 1);
    assert.match(app.nodes['notification-list'].querySelectorAll('p').at(-1).textContent, /Falha sintética/);
    app.state.markStatus = 200; app.state.session.access_token = 'renewed';
    await app.read(); assert.equal(app.calls.at(-1).headers.Authorization, 'Bearer renewed');
    assert.equal(app.nodes['notification-count'].textContent, '0 não lidas');
    assert.equal(app.nodes['notification-list'].querySelectorAll('button').length, 0);
    assert.equal(app.nodes['notification-error'].textContent, '');
    assert.equal(app.nodes['notification-list'].querySelectorAll('article')[0].focused, true);
});

test('avisos: falha de atualização mantém lista e filtro anteriores sem inventar caixa vazia', async () => {
    const app = setup(); await app.ready; const before = app.nodes['notification-list'].children[0];
    app.state.readStatus = 503; app.nodes['notification-filter'].value = 'true';
    app.nodes['notification-filter'].emit('change'); await settle();
    assert.equal(app.nodes['notification-list'].children[0], before);
    assert.equal(app.nodes['notification-filter'].value, 'false');
    assert.equal(app.nodes['notification-refresh'].disabled, false);
    assert.match(app.nodes['notification-status'].textContent, /anterior foi mantida/);
});

test('avisos: 403, sessão encerrada ou conta trocada removem dados e impedem novas ações', async () => {
    for (const cause of ['denied','logout','switched']) {
        const app = setup(); await app.ready;
        if (cause === 'denied') { app.state.readStatus = 403; app.nodes['notification-refresh'].emit('click'); }
        else if (cause === 'logout') app.authChange(null);
        else { app.state.session = { access_token:'other', user:{ id:'other' } }; await app.read(); }
        await settle();
        assert.equal(app.nodes['notification-list'].children.length, 0);
        assert.equal(app.nodes['notification-count'].textContent, '');
        assert.equal(app.nodes['notification-refresh'].disabled, true);
        const count = app.calls.length; app.nodes['notification-more'].emit('click'); await settle(); assert.equal(app.calls.length, count);
    }
});

test('avisos: resposta em voo não repopula dados depois de logout e novo login', async () => {
    const app = setup(); await app.ready; const original = app.state.session;
    const gate = deferred(); app.state.gate = gate; app.nodes['notification-refresh'].emit('click'); await settle();
    app.authChange(null); app.authChange(original); gate.resolve(); await settle();
    assert.equal(app.nodes['notification-list'].children.length, 0);
});

test('avisos: conteúdo é texto e links externos ou fora das páginas permitidas não são criados', async () => {
    const unsafe = '<img src=x onerror=alert(1)>';
    const app = setup({ pages:[{ notificacoes:[notification('a', { titulo:unsafe, corpo:unsafe, link:'//attacker.test' }), notification('b',{ link:'javascript:alert(1)' }), notification('c',{ link:'/api/config' }), notification('d',{ link:'/review?version=uuid' })], naoLidas:4, proximoCursor:null }] });
    await app.ready;
    const cards = app.nodes['notification-list'].children;
    assert.equal(cards[0].querySelectorAll('h3')[0].textContent, unsafe);
    assert.equal(cards[0].querySelectorAll('p')[0].textContent, unsafe);
    assert.equal(app.nodes['notification-list'].querySelectorAll('a').length, 1);
    assert.equal(app.nodes['notification-list'].querySelectorAll('a')[0].href, '/review?version=uuid');
});
