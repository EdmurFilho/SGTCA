'use strict';

// F1-K: fuso fixo para o tempo relativo e as datas curtas serem reproduzíveis.
process.env.TZ = 'America/Sao_Paulo';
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
    vm.runInNewContext(script, { window, ...(state.DateImpl ? { Date: state.DateImpl } : {}), document:{ getElementById:id => nodes[id], createElement:tag => new Element(tag) }, URLSearchParams, AbortController, setTimeout, clearTimeout,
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
    assert.equal(app.nodes['notification-list'].children[0].children[1].textContent, 'Tudo em dia'); // título do estado vazio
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

// ───── F1-K: tempo relativo, ícone por tipo, aviso não lido em destaque ─────
const AGORA = new Date('2026-11-16T15:00:00-03:00');
const antes = (ms) => new Date(AGORA.getTime() - ms).toISOString();
const MIN = 60000, H = 3600000, D = 86400000;
class DataFixa extends Date { constructor(...args) { super(...(args.length ? args : [AGORA.getTime()])); } static now() { return AGORA.getTime(); } }
const flat = node => [node, ...node.children.flatMap(flat)];

test('F1-K tempo relativo: agora, minutos, horas, ontem, dias e data curta', () => {
    const vm1 = {}; vm.runInNewContext(script, { window: vm1 });
    const rel = ms => vm1.SgtcaNotifications.relativeTime(antes(ms), AGORA);
    assert.equal(rel(20 * 1000), 'agora');
    assert.equal(rel(5 * MIN), 'há 5 min');
    assert.equal(rel(59 * MIN), 'há 59 min');
    assert.equal(rel(2 * H), 'há 2 h');
    assert.equal(rel(23 * H), 'há 23 h');
    assert.equal(rel(30 * H), 'ontem');                // 30 h antes cai no dia 15/11, que é "ontem"
    assert.equal(rel(3 * D), 'há 3 dias');
    assert.equal(rel(10 * D), '6 nov');
    assert.equal(vm1.SgtcaNotifications.relativeTime('2025-03-09T12:00:00Z', AGORA), '9 mar 2025');
    assert.equal(rel(-5 * MIN), 'agora', 'relógio adiantado não vira "daqui a"');
    assert.equal(vm1.SgtcaNotifications.relativeTime('não é data', AGORA), '');
});

test('F1-K cartão do aviso: ícone do tipo, tempo relativo com a data completa no title, não lido em destaque', async () => {
    const app = setup({ DateImpl: DataFixa, pages: [{ notificacoes: [
        notification('a', { tipo: 'nova_mensagem', criado_em: antes(2 * H) }),
        notification('b', { tipo: 'revisao_concluida', criado_em: antes(3 * D), lida_em: antes(2 * D), link: null }),
        notification('c', { tipo: 'aviso', link: '/calendar', criado_em: antes(30 * MIN) }),
        notification('d', { tipo: 'aviso', link: '/project', criado_em: antes(40 * D) })], naoLidas: 3, proximoCursor: null }] });
    await app.ready;
    const cards = app.nodes['notification-list'].children;
    const info = card => ({ time: flat(card).find(n => n.tag === 'time'), icon: flat(card).find(n => /feed__icon\b/.test(n.className || '')) });
    assert.equal(info(cards[0]).time.textContent, 'há 2 h');
    assert.match(info(cards[0]).time.title, /2026/);        // data completa por extenso
    assert.equal(info(cards[0]).time.dateTime, antes(2 * H));
    assert.match(info(cards[0]).icon.innerHTML, /#message-square/);
    assert.match(info(cards[1]).icon.innerHTML, /#clipboard-check/);
    assert.match(info(cards[2]).icon.innerHTML, /#calendar-clock/, 'aviso sem tipo conhecido que leva à agenda');
    assert.match(info(cards[3]).icon.innerHTML, /#bell/);
    assert.equal(info(cards[1]).time.textContent, 'há 3 dias');
    assert.equal(info(cards[3]).time.textContent, '7 out');
    // não lido: borda roxa (n-unread), ícone roxo e chip "Não lida"; lido: sem destaque
    assert.match(cards[0].className, /n-unread/); assert.match(info(cards[0]).icon.className, /feed__icon--advance/);
    assert.doesNotMatch(cards[1].className, /n-unread/); assert.doesNotMatch(info(cards[1]).icon.className, /advance/);
    const chip = card => flat(card).find(n => /\bn-state\b/.test(n.className || '')).textContent;
    assert.deepEqual(cards.map(chip), ['Não lida', 'Lida', 'Não lida', 'Não lida']);
    assert.ok(!flat(cards[1]).some(n => n.tag === 'button'), 'aviso lido não tem "Marcar como lida"');
    assert.equal(flat(cards[0]).filter(n => n.tag === 'button').length, 1);
});

test('F1-K vazio com frase: sem avisos e sem avisos não lidos', async () => {
    const app = setup({ pages: [{ notificacoes: [], naoLidas: 0, proximoCursor: null }] }); await app.ready;
    const [vazio] = app.nodes['notification-list'].children;
    assert.match(vazio.className, /empty/); assert.equal(vazio.children[1].textContent, 'Nenhum aviso por enquanto');
    assert.match(vazio.children[2].textContent, /mensagens, versões e pareceres/);
    assert.equal(app.nodes['notification-count'].textContent, '0 não lidas');
});

test('F1-K marcar como lida mantém o foco no cartão e o contador no formato que a moldura lê', async () => {
    const app = setup({ DateImpl: DataFixa, pages: [{ notificacoes: [notification('a', { criado_em: antes(H) }), notification('b', { criado_em: antes(2 * H) })], naoLidas: 2, proximoCursor: null }] });
    await app.ready;
    assert.match(app.nodes['notification-count'].textContent, /^\d+\s/);
    await app.read();
    assert.equal(app.nodes['notification-count'].textContent, '1 não lida');
    assert.equal(app.nodes['notification-list'].querySelectorAll('article')[0].focused, true);
    assert.equal(app.nodes['notification-list'].querySelectorAll('button').length, 1);
});
