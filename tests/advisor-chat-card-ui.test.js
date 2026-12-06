'use strict';
// UI-CHAT: cartão "Converse com seu orientador" (Meu TCA). Executa public/advisor-chat-card.js num DOM falso,
// com a mesma API da página Mensagens (/api/message-channel/:projeto/messages).
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const source = fs.readFileSync('public/advisor-chat-card.js', 'utf8');
const html = fs.readFileSync('dashboard_aluno.html', 'utf8');
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };

class Element {
    constructor(tag = 'div') {
        this.tag = tag; this.children = []; this.listeners = {}; this.attrs = {}; this.textContent = ''; this.className = '';
        this.hidden = false; this.disabled = false; this.value = ''; this.href = ''; this.scrollTop = 0; this.scrollHeight = 100; this.parent = null;
    }
    addEventListener(key, fn) { this.listeners[key] = fn; }
    emit(key, event = {}) { return this.listeners[key]?.({ preventDefault() {}, ...event }); }
    setAttribute(k, v) { this.attrs[k] = v; }
    adopt(list) { for (const c of list) { c.parent = this; } return list; }
    replaceChildren(...c) { this.children = this.adopt(c); }
    append(...c) { this.children.push(...this.adopt(c)); }
    appendChild(c) { this.children.push(...this.adopt([c])); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
    focus() { this.focused = (this.focused || 0) + 1; }
    requestSubmit() { return this.emit('submit'); }
}
const walk = (n) => [n, ...n.children.flatMap(walk)];
const allText = (n) => walk(n).map((x) => x.textContent).filter(Boolean).join(' | ');

const PROJECT = '123e4567-e89b-42d3-a456-426614174002', ME = 'aluno-1', ADV = '123e4567-e89b-42d3-b456-426614174001';
let order = 0;
const msg = (conteudo, from = ADV, extra = {}) => ({ id: randomUUID(), id_projeto: PROJECT, id_versao: null, enviado_por: from, conteudo, criado_em: new Date(Date.now() - 60000).toISOString(), ordem_canal: String(++order), autor: { id: from, nome: from === ME ? 'Aluno' : 'Orientador Sintético', funcao: from === ME ? 'aluno' : 'professor' }, ...extra });

function setup(t, { messages = [], listStatus = 200, sendStatus = 201, sendHeaders = {}, sendGate = null } = {}) {
    const ids = ['advisor-chat', 'advisor-chat-status', 'advisor-chat-retry', 'advisor-chat-log', 'advisor-chat-form', 'advisor-chat-input', 'advisor-chat-send', 'advisor-chat-error', 'advisor-chat-open'];
    const n = Object.fromEntries(ids.map((id) => [id, new Element()]));
    const calls = [], timers = new Map(); let nextTimer = 1;
    const state = { messages: [...messages], listStatus, sendStatus, session: { access_token: 'token-A', user: { id: ME } } };
    const document = { visibilityState: 'visible', createElement: (tag) => new Element(tag), addEventListener(k, fn) { document.l = { ...document.l, [k]: fn }; } };
    const window = {};
    const context = vm.createContext({
        window, document, URL, URLSearchParams, AbortController, Date, BigInt, Number, Promise, crypto: { randomUUID },
        setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; }, clearTimeout: (id) => timers.delete(id),
        fetch: async (url, options = {}) => {
            calls.push({ url, ...options });
            let status = 200, payload, headers = {};
            if (options.method === 'POST') {
                if (sendGate) await sendGate.promise;
                status = state.sendStatus; headers = sendHeaders;
                if (status >= 400) payload = { error: status === 429 ? 'Muitas mensagens em pouco tempo. Aguarde um minuto.' : 'Envio recusado.', code: status === 429 ? 'RATE_LIMITED' : 'X' };
                else { const body = JSON.parse(options.body); const m = msg(body.conteudo, ME); state.messages.push(m); payload = { success: true, data: { mensagem: m } }; }
            } else {
                status = state.listStatus;
                payload = status >= 400 ? { error: 'Canal indisponível.' } : { data: { projeto: { id: PROJECT }, mensagens: state.messages.slice(-Number(new URL(url).searchParams.get('limit'))), nao_lidas: 0 } };
            }
            return { ok: status < 400, status, headers: { get: (k) => headers[k] ?? null }, json: async () => payload };
        },
    });
    vm.runInContext(source, context);
    const card = window.SgtcaAdvisorChatCard({
        root: n['advisor-chat'], status: n['advisor-chat-status'], retry: n['advisor-chat-retry'], log: n['advisor-chat-log'], form: n['advisor-chat-form'],
        input: n['advisor-chat-input'], send: n['advisor-chat-send'], error: n['advisor-chat-error'], open: n['advisor-chat-open'],
        getSession: async () => state.session, getOwner: () => ME, apiBase: 'http://local.test',
        contextualUrl: (p) => `http://local.test${p}?project=${PROJECT}`,
    });
    t.after(() => timers.clear());
    const type = (text) => { n['advisor-chat-input'].value = text; n['advisor-chat-input'].emit('input'); };
    return { n, card, calls, state, timers, type, document, submit: () => n['advisor-chat-form'].emit('submit') };
}
const open = (extra = {}) => ({ id: PROJECT, status: 'em_producao', orientador: true, ...extra });

test('o HTML do cartão não tem mais botão desativado nem "Em breve" e o campo tem rótulo', () => {
    assert.doesNotMatch(html, /Bate-papo com orientador|Em breve\. O bate-papo/);
    assert.match(html, /<label for="advisor-chat-input">/);
    assert.match(html, /id="advisor-chat-log" role="log"/);
    assert.match(html, /Abrir conversa completa/);
});

test('carrega as últimas 8 mensagens (UI-DOCS: mais mensagens à vista), com autor, hora e texto, pela API de Mensagens', async (t) => {
    const app = setup(t, { messages: Array.from({ length: 12 }, (_, i) => msg(`Mensagem ${i + 1}`, i % 2 ? ME : ADV)) });
    await app.card.setProject(open());
    const get = app.calls[0];
    assert.equal(new URL(get.url).pathname, `/api/message-channel/${PROJECT}/messages`);
    assert.equal(new URL(get.url).searchParams.get('limit'), '8');
    assert.equal(get.headers.Authorization, 'Bearer token-A');
    assert.equal(app.n['advisor-chat-log'].children.length, 8);
    const first = allText(app.n['advisor-chat-log'].children[0]);
    assert.match(first, /Mensagem 5\b/); assert.match(first, /Orientador Sintético|Você/); assert.match(first, /Hoje, /);
    assert.match(allText(app.n['advisor-chat-log'].children[7]), /Você/);
    assert.equal(app.n['advisor-chat-log'].hidden, false); assert.equal(app.n['advisor-chat-form'].hidden, false);
    assert.equal(app.n['advisor-chat-open'].hidden, false);
    assert.equal(app.n['advisor-chat-open'].href, `http://local.test/messages?project=${PROJECT}`);
    assert.equal(app.n['advisor-chat-log'].attrs['aria-live'], 'off', 'a carga inicial não é anunciada');
    for (const { fn } of app.timers.values()) fn();
    assert.equal(app.n['advisor-chat-log'].attrs['aria-live'], 'polite');
    assert.equal(app.calls.filter((c) => c.method === 'POST').length, 0, 'não confirma leitura nem escreve ao abrir');
});

test('enviar: mostra a mensagem na hora, limpa o campo, devolve o foco e usa o mesmo corpo da página Mensagens', async (t) => {
    const app = setup(t, { messages: [msg('Olá')] });
    await app.card.setProject(open()); await settle();
    app.type('  Posso enviar o capítulo 2?  ');
    assert.equal(app.n['advisor-chat-send'].disabled, false);
    await app.submit(); await settle();
    const post = app.calls.find((c) => c.method === 'POST');
    assert.equal(new URL(post.url).pathname, `/api/message-channel/${PROJECT}/messages`);
    const body = JSON.parse(post.body);
    assert.deepEqual(Object.keys(body).sort(), ['client_request_id', 'conteudo']);
    assert.equal(body.conteudo, 'Posso enviar o capítulo 2?');
    assert.match(body.client_request_id, /^[0-9a-f-]{36}$/);
    assert.equal(app.n['advisor-chat-input'].value, '');
    assert.match(allText(app.n['advisor-chat-log']), /Posso enviar o capítulo 2\?/);
    assert.equal(app.n['advisor-chat-log'].children.length, 2, 'sem duplicar após a atualização');
    assert.equal(app.n['advisor-chat-send'].disabled, true);
    assert.ok(app.n['advisor-chat-input'].focused >= 1);
    assert.equal(app.n['advisor-chat-error'].textContent, '');
});

test('envio duplo em voo é ignorado', async (t) => {
    const { promise, resolve } = (() => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; })();
    const app = setup(t, { messages: [msg('Olá')], sendGate: { promise } });
    await app.card.setProject(open()); await settle();
    app.type('Uma só vez'); const a = app.submit(); await settle(); await app.submit();
    assert.equal(app.n['advisor-chat-send'].textContent, 'Enviando…');
    resolve(); await a; await settle();
    assert.equal(app.calls.filter((c) => c.method === 'POST').length, 1);
});

test('erro de envio: frase clara, texto mantido, mesmo identificador na nova tentativa', async (t) => {
    const app = setup(t, { messages: [msg('Olá')], sendStatus: 500 });
    await app.card.setProject(open()); await settle();
    app.type('Texto importante'); await app.submit(); await settle();
    assert.match(app.n['advisor-chat-error'].textContent, /Envio recusado/);
    assert.equal(app.n['advisor-chat-error'].hidden, false);
    assert.equal(app.n['advisor-chat-input'].value, 'Texto importante');
    assert.equal(app.n['advisor-chat-input'].disabled, false);
    assert.ok(app.n['advisor-chat-input'].focused >= 1);
    app.state.sendStatus = 201; await app.submit(); await settle();
    const posts = app.calls.filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body));
    assert.equal(posts.length, 2); assert.equal(posts[0].client_request_id, posts[1].client_request_id);
    assert.equal(app.n['advisor-chat-input'].value, ''); assert.equal(app.n['advisor-chat-error'].textContent, '');
});

test('429: respeita o limite, mantém o texto e libera o botão depois da espera', async (t) => {
    const app = setup(t, { messages: [msg('Olá')], sendStatus: 429, sendHeaders: { 'Retry-After': '12' } });
    await app.card.setProject(open()); await settle();
    app.type('Muitas'); await app.submit(); await settle();
    assert.match(app.n['advisor-chat-error'].textContent, /Aguarde 12 segundos/);
    assert.equal(app.n['advisor-chat-input'].value, 'Muitas');
    assert.equal(app.n['advisor-chat-send'].disabled, true);
    const wait = [...app.timers.values()].find((x) => x.ms === 12000);
    assert.ok(wait, 'espera de 12 s');
    const posts = app.calls.filter((c) => c.method === 'POST').length;
    await app.submit(); assert.equal(app.calls.filter((c) => c.method === 'POST').length, posts, 'não reenvia durante a espera');
    const realNow = Date.now; Date.now = () => realNow() + 13000;
    try { wait.fn(); } finally { Date.now = realNow; }
    assert.equal(app.n['advisor-chat-error'].textContent, '');
    assert.equal(app.n['advisor-chat-send'].disabled, false);
});

test('429 sem Retry-After usa 30 segundos', async (t) => {
    const app = setup(t, { messages: [msg('Olá')], sendStatus: 429 });
    await app.card.setProject(open()); await settle();
    app.type('x'); await app.submit(); await settle();
    assert.match(app.n['advisor-chat-error'].textContent, /Aguarde 30 segundos/);
});

test('sem orientador: frase explicativa, sem chamar a API, sem campo e sem botão', async (t) => {
    const app = setup(t);
    await app.card.setProject(open({ orientador: false }));
    assert.equal(app.calls.length, 0);
    assert.match(app.n['advisor-chat-status'].textContent, /ainda não tem orientador/);
    assert.equal(app.n['advisor-chat-form'].hidden, true); assert.equal(app.n['advisor-chat-log'].hidden, true);
    assert.equal(app.n['advisor-chat-open'].hidden, true);
});

test('projeto que não permite conversa e conversa ainda não aberta (403) têm frases próprias', async (t) => {
    const a = setup(t);
    await a.card.setProject(open({ status: 'arquivado' }));
    assert.equal(a.calls.length, 0); assert.match(a.n['advisor-chat-status'].textContent, /não permite conversa/);
    const b = setup(t, { listStatus: 403 });
    await b.card.setProject(open());
    assert.match(b.n['advisor-chat-status'].textContent, /ainda não está aberta/);
    assert.equal(b.n['advisor-chat-form'].hidden, true);
});

test('falha de rede ou 500 ao carregar: frase e botão para tentar de novo', async (t) => {
    const app = setup(t, { listStatus: 500 });
    await app.card.setProject(open());
    assert.match(app.n['advisor-chat-status'].textContent, /Não foi possível carregar/);
    assert.equal(app.n['advisor-chat-retry'].hidden, false);
    app.state.listStatus = 200; app.state.messages.push(msg('Voltou'));
    app.n['advisor-chat-retry'].emit('click'); await settle();
    assert.match(allText(app.n['advisor-chat-log']), /Voltou/);
    assert.equal(app.n['advisor-chat-retry'].hidden, true);
});

test('vazio: frase amigável, campo disponível, e o primeiro envio troca a frase pela mensagem', async (t) => {
    const app = setup(t);
    await app.card.setProject(open());
    assert.equal(allText(app.n['advisor-chat-log']), 'Nenhuma mensagem ainda. Escreva para seu orientador.');
    assert.equal(app.n['advisor-chat-form'].hidden, false);
    app.type('Primeira'); await app.submit(); await settle();
    assert.doesNotMatch(allText(app.n['advisor-chat-log']), /Nenhuma mensagem ainda/);
    assert.match(allText(app.n['advisor-chat-log']), /Primeira/);
});

test('texto hostil entra como texto, nunca como HTML', async (t) => {
    const hostile = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const app = setup(t, { messages: [msg(hostile, ADV, { autor: { id: ADV, nome: '<b>Fulano</b>', funcao: 'professor' } })] });
    await app.card.setProject(open());
    const nodes = walk(app.n['advisor-chat-log']);
    assert.ok(nodes.some((x) => x.textContent === hostile), 'texto literal');
    assert.ok(nodes.some((x) => x.textContent === '<b>Fulano</b>'));
    assert.ok(nodes.every((x) => !['img', 'script', 'b'].includes(x.tag)), 'nenhum elemento criado a partir do texto');
    assert.equal(nodes.every((x) => x.innerHTML === undefined), true);
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('resposta com mensagem de outro projeto ou malformada é recusada', async (t) => {
    const app = setup(t, { messages: [msg('x', ADV, { id_projeto: randomUUID() })] });
    await app.card.setProject(open());
    assert.equal(app.n['advisor-chat-log'].hidden, true);
    assert.match(app.n['advisor-chat-status'].textContent, /Não foi possível carregar/);
});

test('sessão de outra conta: não chama a API e pede nova entrada; trocar de projeto descarta a resposta antiga', async (t) => {
    const app = setup(t, { messages: [msg('Olá')] });
    app.state.session = { access_token: 'token-B', user: { id: 'outro' } };
    await app.card.setProject(open());
    assert.equal(app.calls.length, 0); assert.match(app.n['advisor-chat-status'].textContent, /sessão expirou/);
    app.state.session = { access_token: 'token-A', user: { id: ME } };
    app.card.clear(); assert.equal(app.n['advisor-chat-form'].hidden, true);
    await app.card.setProject(open()); assert.equal(app.n['advisor-chat-log'].children.length, 1);
});

test('mensagem nova do orientador entra ao fim sem refazer o que já estava na lista', async (t) => {
    const app = setup(t, { messages: [msg('Um'), msg('Dois')] });
    await app.card.setProject(open());
    const antes = [...app.n['advisor-chat-log'].children];
    for (const { fn } of app.timers.values()) fn();
    app.state.messages.push(msg('Três'));
    app.type('Quatro'); await app.submit(); await settle();
    const depois = app.n['advisor-chat-log'].children;
    assert.equal(depois[0], antes[0]); assert.equal(depois[1], antes[1]);
    assert.match(allText(depois[2]), /Três/); assert.match(allText(depois[3]), /Quatro/);
});
