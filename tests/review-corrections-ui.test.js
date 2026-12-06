'use strict';
// F1-G: interface das correções do aluno (public/review-corrections.js) e abas do leitor no celular (revisao_versao.html).
const test = require('node:test'); const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs'); const { join } = require('node:path'); const vm = require('node:vm');
const source = readFileSync(join(__dirname, '..', 'public', 'review-corrections.js'), 'utf8');
const html = readFileSync(join(__dirname, '..', 'revisao_versao.html'), 'utf8');
const P = '123e4567-e89b-42d3-a456-426614174001', V = '123e4567-e89b-42d3-a456-426614174002';
const C1 = '123e4567-e89b-42d3-a456-426614174011', C2 = '123e4567-e89b-42d3-a456-426614174012';

function node(tag = 'div') {
    const n = { tagName: tag.toUpperCase(), children: [], attributes: {}, dataset: {}, listeners: {}, hidden: false, disabled: false, value: '', className: '',
        style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
        get textContent() { return (this._text || '') + this.children.map(c => c.textContent).join(''); },
        set textContent(v) { this._text = String(v); this.children = []; },
        get firstElementChild() { return this.children[0] || null; },
        appendChild(c) { c.parent = this; this.children.push(c); return c; },
        replaceChildren(...c) { this.children = c; this._text = ''; },
        setAttribute(k, v) { this.attributes[k] = String(v); }, getAttribute(k) { return this.attributes[k] ?? null; },
        removeAttribute(k) { delete this.attributes[k]; },
        addEventListener(e, f) { (this.listeners[e] ||= []).push(f); },
        async fire(e, ev = {}) { for (const f of this.listeners[e] || []) await f({ preventDefault() {}, ...ev }); },
        querySelectorAll(sel) { const m = /\[data-([a-z]+)\]/.exec(sel); const out = []; const walk = x => { for (const c of x.children) { if (m && c.dataset[m[1]] !== undefined) out.push(c); walk(c); } }; walk(this); return out; },
    };
    return n;
}
function all(root, pred, out = []) { for (const c of root.children) { if (pred(c)) out.push(c); all(c, pred, out); } return out; }
const byText = (root, text) => all(root, n => n.tagName === 'BUTTON' && n.textContent === text)[0];

function setup({ marks = { [C1]: 'a_fazer', [C2]: 'feito' }, followupStatus = 200, comments = null, responder = true } = {}) {
    const nodes = new Map();
    const doc = { getElementById(id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); }, createElement: tag => node(tag), createElementNS: (_, tag) => node(tag) };
    const filter = doc.getElementById('corr-filtro');
    for (const f of ['a_fazer', 'feito', 'todas']) { const b = node('button'); b.dataset.filtro = f; filter.appendChild(b); }
    const state = { marks: { ...marks }, requests: [], replies: [], seen: 0 };
    const items = comments || [
        { id: C2, publicado_em: '2026-11-14T12:00:00Z', texto: 'Liste cada entrevista como fonte oral.', nome_autor: 'Renato Vasques', estado: 'aberto', versao_controle: 1, ancora: { pagina: 37, regiao: null, trecho: 'Entrevista com morador' }, acoes: { responder } },
        { id: C1, publicado_em: '2026-11-14T11:00:00Z', texto: 'Afirmação forte sem fonte.', nome_autor: 'Renato Vasques', estado: 'aberto', versao_controle: 3, ancora: { pagina: 3, regiao: null, trecho: 'O bairro nasceu com a estação' }, acoes: { responder } },
    ];
    const ok = data => ({ ok: true, status: 200, json: async () => ({ data }) });
    async function request(url, options = {}) {
        state.requests.push({ url, method: options.method || 'GET', body: options.body });
        const path = new URL(url, 'http://x').pathname;
        if (path.startsWith('/api/review-comments/')) {
            if (options.method === 'POST') { state.replies.push(JSON.parse(options.body)); return ok({ id_comentario: JSON.parse(options.body).id_comentario }); }
            return ok({ projeto: { id: P }, versao: { id: V, id_projeto: P }, itens: items, proxima_pagina: null });
        }
        if (path.endsWith('/seen')) { state.seen++; return ok({ parecer: { numero_revisao: 1, visto_em: '2026-11-17T10:00:00Z' }, registrado_agora: state.seen === 1 }); }
        if (path.includes('/comments/')) { const id = path.split('/').at(-1); const { estado } = JSON.parse(options.body); state.marks[id] = estado; return ok({ id_comentario: id, estado, marcado_em: '2026-11-17T10:00:00Z' }); }
        if (followupStatus !== 200) return { ok: false, status: followupStatus, json: async () => ({}) };
        return ok({ papel: 'aluno', versao: { id: V, id_projeto: P, numero_versao: 1 }, parecer: null,
            marcas: Object.entries(state.marks).map(([id, estado]) => ({ id_comentario: id, estado, marcado_em: null, respostas: id === C2 ? [{ id: C1, texto: 'Já listei.', criado_em: '2026-11-17T09:00:00Z', do_aluno: true, nome_autor: 'Aluno' }] : [] })) });
    }
    const window = {};
    vm.runInNewContext(source, { window, document: doc, URLSearchParams, URL, Intl, Date, Number, String, Array, Map, Set, Math, JSON, globalThis: { crypto: { randomUUID: () => '123e4567-e89b-42d3-a456-4266141740ff' } } });
    const root = doc.getElementById('review-comments');
    const located = [];
    const api = window.SgtcaStudentCorrections({ root, projectId: P, versionId: V, request, doc, onLocate: async a => { located.push(a.pagina); return true; } });
    return { api, root, nodes, state, filter, located, cards: () => all(root, n => n.tagName === 'ARTICLE') };
}

test('cartões .corr numerados na ordem de publicação, com trecho citado, autor e estado; filtro começa em "A fazer"', async () => {
    const s = setup(); await s.api.load();
    let cards = s.cards();
    assert.equal(cards.length, 1, 'só a correção a fazer');
    assert.match(cards[0].className, /\bcard corr\b/);
    assert.equal(cards[0].getAttribute('aria-label'), 'Correção 1: Afirmação forte sem fonte.', 'UI-DOCS: rótulo "Correção N: …"');
    assert.equal(cards[0].tabIndex, 0, 'cartão alcançável pelo teclado');
    assert.match(cards[0].textContent, /Página 3/); assert.match(cards[0].textContent, /“O bairro nasceu com a estação”/);
    assert.match(cards[0].textContent, /Renato Vasques/); assert.match(cards[0].textContent, /A fazer/);
    assert.equal(s.nodes.get('corr-feitas').textContent, '1 de 2');
    assert.equal(s.nodes.get('corr-meter').getAttribute('aria-valuenow'), '1');
    assert.equal(s.nodes.get('corr-n-a_fazer').textContent, ' 1'); assert.equal(s.nodes.get('corr-n-feito').textContent, ' 1'); assert.equal(s.nodes.get('corr-n-todas').textContent, ' 2');
    assert.equal(s.nodes.get('aba-correcoes-n').textContent, '1');
    await s.filter.children[1].fire('click');
    cards = s.cards(); assert.equal(cards.length, 1); assert.match(cards[0].className, /is-done/); assert.match(cards[0].textContent, /Feita/);
    assert.match(cards[0].textContent, /Você/); assert.match(cards[0].textContent, /Já listei\./);
    assert.equal(s.filter.children[1].getAttribute('aria-pressed'), 'true'); assert.equal(s.filter.children[0].getAttribute('aria-pressed'), 'false');
    await s.filter.children[2].fire('click'); assert.equal(s.cards().length, 2);
});

test('marcar como feita envia só o estado, atualiza contador e filtro; voltar para a fazer também', async () => {
    const s = setup(); await s.api.load();
    await byText(s.cards()[0], 'Marcar como feita').fire('click');
    const put = s.state.requests.find(r => r.method === 'PUT');
    assert.match(put.url, new RegExp(`/api/review-followup/projects/${P}/versions/${V}/comments/${C1}$`));
    assert.deepEqual(JSON.parse(put.body), { estado: 'feito' });
    assert.equal(s.cards().length, 0); assert.match(s.root.textContent, /Nada a fazer nesta versão/);
    assert.equal(s.nodes.get('corr-feitas').textContent, '2 de 2'); assert.match(s.nodes.get('corr-status').textContent, /Correção 1 marcada como feita/);
    await s.filter.children[2].fire('click');
    await byText(s.cards()[0], 'Voltar para a fazer').fire('click');
    assert.equal(s.state.marks[C1], 'a_fazer'); assert.equal(s.nodes.get('corr-feitas').textContent, '1 de 2');
});

test('responder: 5 a 500 caracteres, envia ação "responder" com a versão de controle e recarrega', async () => {
    const s = setup(); await s.api.load();
    const form = all(s.cards()[0], n => n.tagName === 'FORM')[0]; const input = all(form, n => n.tagName === 'INPUT')[0];
    assert.equal(input.maxLength, 500);
    input.value = 'ok'; await form.fire('submit');
    assert.equal(s.state.replies.length, 0); assert.match(s.cards()[0].textContent, /Escreva de 5 a 500 caracteres/);
    input.value = 'x'.repeat(501); await form.fire('submit'); assert.equal(s.state.replies.length, 0);
    input.value = 'Acrescentei a referência do relatório.'; await form.fire('submit');
    assert.deepEqual(s.state.replies[0], { id_comentario: C1, acao: 'responder', requisicao_cliente: '123e4567-e89b-42d3-a456-4266141740ff', versao_esperada: 3, texto: 'Acrescentei a referência do relatório.', ancora: null });
    assert.match(s.nodes.get('corr-status').textContent, /Resposta enviada na correção 1/);
    const sem = setup({ responder: false }); await sem.api.load();
    assert.equal(all(sem.root, n => n.tagName === 'FORM').length, 0, 'sem permissão do servidor, sem caixa de resposta');
});

test('visto: aviso discreto aparece e a primeira abertura é enviada uma vez por página', async () => {
    const s = setup(); await s.api.load();
    s.nodes.get('seen-notice').hidden = true;
    await s.api.seen(); await s.api.seen();
    assert.equal(s.state.seen, 1);
    assert.equal(s.nodes.get('seen-notice').hidden, false);
    assert.equal(s.state.requests.filter(r => r.url.endsWith('/seen'))[0].method, 'POST');
    s.api.clear(); assert.equal(s.nodes.get('seen-notice').hidden, true); assert.equal(s.cards().length, 0);
});

test('sem marcas (076 indisponível): correções aparecem sem botões de marcar e com aviso; sem correções: frase de vazio', async () => {
    const s = setup({ followupStatus: 503 }); await s.api.load();
    assert.equal(s.cards().length, 2);
    assert.equal(all(s.root, n => n.dataset.acao === 'marcar').length, 0);
    assert.equal(s.nodes.get('corr-filtro-linha').hidden, true);
    assert.match(s.nodes.get('corr-status').textContent, /não foi possível carregar o que você já marcou/);
    const v = setup({ comments: [] }); await v.api.load();
    assert.match(v.nodes.get('corr-status').textContent, /ainda não publicou correções/);
});

test('localizar leva à página do trecho ("Ir para o trecho")', async () => {
    const s = setup(); await s.api.load();
    await byText(s.cards()[0], 'Ir para o trecho').fire('click');
    assert.deepEqual(s.located, [3]);
});

test('página: abas Documento / Correções com papéis de aba, painel lateral e aviso de visto', () => {
    assert.match(html, /role="tablist"/);
    assert.match(html, /id="aba-documento"[^>]*aria-controls="painel-documento"[^>]*aria-selected="true"/);
    assert.match(html, /id="aba-correcoes"[^>]*aria-controls="painel-correcoes"/);
    assert.match(html, /<aside class="painel painel--aba" id="painel-correcoes" role="tabpanel"/);
    assert.match(readFileSync(join(__dirname, '../public/metis.css'), 'utf8'), /\.ws > \[data-aba-oculta\] \{ display: none; \}/, 'só no celular a aba oculta some');
    assert.match(html, /veem quando você abre este parecer pela primeira vez/);
    assert.match(html, /data-filtro="a_fazer"[\s\S]*data-filtro="feito"[\s\S]*data-filtro="todas"/);
    assert.doesNotMatch(html, /review-comments\.js/, 'o editor do orientador não carrega na página do aluno');
});

// F1-R2 (achado 3): "visto pelo aluno" só quando o parecer fica de fato visível.
function vigia({ comObserver = true } = {}) {
    const window = {};
    vm.runInNewContext(source, { window, document: {}, URLSearchParams, URL, Intl, Date, Number, String, Array, Map, Set, Math, JSON, setTimeout, globalThis: {} });
    const observers = [];
    class FakeObserver { constructor(cb) { this.cb = cb; this.alvos = []; observers.push(this); } observe(t) { this.alvos.push(t); } disconnect() { this.desligado = true; }
        mostrar(sim) { this.cb([{ isIntersecting: sim, intersectionRect: { height: sim ? 120 : 0 } }]); } }
    const target = { rects: [], getClientRects() { return this.rects; } };
    const abaCorrecoes = node('button'), abaDocumento = node('button'), parecer = node('details'); parecer.open = true;
    let vistos = 0;
    const ctl = window.SgtcaQuandoVisivel({ target, onVisible: () => { vistos++; }, pronto: () => parecer.open,
        triggers: [[abaCorrecoes, 'click'], [abaDocumento, 'keydown'], [parecer, 'toggle']], Observer: comObserver ? FakeObserver : undefined });
    const tick = () => new Promise(r => setTimeout(r, 1));
    return { ctl, target, abaCorrecoes, parecer, observers, tick, get vistos() { return vistos; } };
}

test('visto (celular): sem abrir a aba Correções, nada é registrado; ao abrir a aba e o parecer entrar na tela, registra', async () => {
    const v = vigia();
    assert.equal(v.observers[0].alvos[0], v.target, 'observa o conteúdo do parecer');
    v.observers[0].mostrar(false); // aba Documento ativa: o painel não tem caixa
    await v.abaCorrecoes.fire('click'); await v.tick();
    assert.equal(v.vistos, 0, 'o clique sozinho não basta: precisa entrar na tela');
    v.observers[0].mostrar(true);
    assert.equal(v.vistos, 1);
    v.ctl.stop(); v.observers[0].mostrar(true);
    assert.equal(v.vistos, 1, 'depois de parar (sessão trocada), nada mais sai');
    assert.equal(v.observers[0].desligado, true);
});

test('visto (computador): com o painel aberto e o parecer não recolhido registra ao carregar; recolhido, só ao abrir', async () => {
    const aberto = vigia(); aberto.observers[0].mostrar(true); assert.equal(aberto.vistos, 1);
    const recolhido = vigia(); recolhido.parecer.open = false;
    recolhido.observers[0].mostrar(true);
    assert.equal(recolhido.vistos, 0, 'parecer recolhido: o texto não está à vista');
    recolhido.parecer.open = true; await recolhido.parecer.fire('toggle'); await recolhido.tick();
    assert.equal(recolhido.vistos, 1);
    const sem = vigia({ comObserver: false });
    assert.equal(sem.vistos, 0, 'sem IntersectionObserver e sem caixa (aba oculta): nada');
    sem.target.rects = [{ height: 100 }]; await sem.abaCorrecoes.fire('click'); await sem.tick();
    assert.equal(sem.vistos, 1);
});

test('visto: a página do aluno não registra ao carregar; o aviso vem antes do parecer', () => {
    const page = readFileSync(join(__dirname, '..', 'public', 'review-version.js'), 'utf8');
    assert.doesNotMatch(page, /await comments\?\.load\(\);\s*(\/\/[^\n]*\n\s*)*if \(review\?\.concluida[^\n]*\) await comments\?\.seen/, 'nada de seen() logo depois de load()');
    assert.match(page, /SgtcaQuandoVisivel\?\.\(\{ target: document\.getElementById\('feedback-content'\)/);
    assert.match(page, /onVisible: \(\) => \{ if \(epoch === sessionEpoch\) comments\?\.seen\?\.\(\); \}/);
    assert.ok(html.indexOf('id="seen-notice"') < html.indexOf('id="parecer"'), 'o aviso fica antes do parecer');
});
