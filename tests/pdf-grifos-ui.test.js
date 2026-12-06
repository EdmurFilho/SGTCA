'use strict';
// UI-GRIFOS: trechos comentados grifados sobre o PDF (public/pdf-grifos.js + public/pdf-preview.js), sincronia
// grifo ↔ correção no aluno (review-corrections.js) e no orientador (review-comments.js).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const grifosSrc = fs.readFileSync('public/pdf-grifos.js', 'utf8'), previewSrc = fs.readFileSync('public/pdf-preview.js', 'utf8');

function loadGrifos(win = {}) { vm.runInNewContext(grifosSrc, { window: win }); return win.SgtcaGrifos; }

// DOM falso mínimo, com o que a folha, a camada de texto e os grifos usam.
class El {
  constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.doc = doc; this.children = []; this.parentElement = null; this.className = ''; this.attrs = {}; this.dataset = {}; this.listeners = {}; this._text = '';
    this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } }; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get firstChild() { return this._text ? { length: this._text.length } : null; }
  appendChild(n) { n.remove(); n.parentElement = this; this.children.push(n); return n; }
  insertBefore(n, ref) { n.remove(); n.parentElement = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, n); return n; }
  remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(c => c !== this); this.parentElement = null; } }
  replaceChildren() { for (const c of this.children) c.parentElement = null; this.children = []; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(k, f) { (this.listeners[k] ||= []).push(f); }
  fire(k, e = {}) { for (const f of this.listeners[k] || []) f({ target: this, preventDefault() { e.prevented = true; }, stopPropagation() {}, ...e }); return e; }
  focus() { this.doc.activeElement = this; }
  contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; }
  closest() { return null; }
  all(pred, out = []) { for (const c of this.children) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
}
function makeDoc() { const doc = { activeElement: null, listeners: {}, createElement: tag => new El(tag, doc), addEventListener(k, f) { (this.listeners[k] ||= []).push(f); } }; return doc; }

// Página A4 (595 × 842) em escala 1; cada item de texto ocupa uma linha, a 20 pt de distância.
function fakePdf(pages) {
  return { numPages: pages.length, destroy: async () => {}, async getPage(n) {
    const linhas = pages[n - 1];
    return { getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale, scale, convertToViewportPoint: (x, y) => [x * scale, (842 - y) * scale] }),
      getTextContent: async () => ({ items: linhas.map((str, i) => ({ str, transform: [10, 0, 0, 10, 50, 800 - i * 20], width: str.length * 5 })) }),
      render: () => ({ promise: Promise.resolve(), cancel() {} }) };
  } };
}
class FakeTextLayer {
  constructor({ textContentSource, container }) { this.items = textContentSource.items; this.container = container; this.textDivs = []; this.textContentItemsStr = []; }
  async render() { for (const it of this.items) { const s = this.container.doc.createElement('span'); s.textContent = it.str; this.textDivs.push(s); this.textContentItemsStr.push(it.str); this.container.appendChild(s); } }
}
function viewerSetup(pages, extra = {}) {
  const doc = makeDoc(), win = { addEventListener() {} };
  loadGrifos(win); vm.runInNewContext(previewSrc, { window: win, Uint8Array, Promise, setTimeout });
  const node = () => ({ hidden: false, disabled: false, value: '', textContent: '', clientWidth: 600, addEventListener() {} });
  const host = new El('div', doc), canvas = new El('canvas', doc); host.appendChild(canvas); canvas.ownerDocument = doc; canvas.getContext = () => ({}); canvas.scrollIntoView = () => {};
  const els = Object.fromEntries(['root', 'previous', 'next', 'indicator', 'zoomOut', 'zoomIn', 'fit', 'query', 'search', 'result'].map(k => [k, node()]));
  const activated = [];
  const lib = { GlobalWorkerOptions: {}, TextLayer: FakeTextLayer, getDocument: () => ({ promise: Promise.resolve(fakePdf(pages)), destroy: async () => {} }) };
  const viewer = win.SgtcaPdfPreview({ ...els, canvas, loadLibrary: async () => lib, onMarkActivate: k => activated.push(k), ...extra });
  const folha = () => host.children[0];
  const botoes = () => folha().all(n => n.tagName === 'BUTTON' && / trecho__n--pdf/.test(n.className));
  const faixas = () => folha().all(n => / trecho--pdf/.test(n.className));
  return { viewer, doc, host, canvas, folha, botoes, faixas, activated, win };
}
const PAG1 = ['Introdução', 'O bairro nasceu com a es-', 'tação, inaugurada em 1911, e dela dependeu.'];
const PAG2 = ['Metodologia', 'entrevistamos moradores antigos e', 'entrevistamos moradores antigos de novo'];

test('âncora: acha o trecho com hifenização, espaços, acentos, aspas e reticências', () => {
  const G = loadGrifos();
  const oc = G.localizar(PAG1, '“nasceu com a  ESTACAO, inaugurada…”');
  assert.equal(JSON.stringify(oc), JSON.stringify({ inicio: { item: 1, pos: 9 }, fim: { item: 2, pos: 17 } }));
  assert.equal(G.localizar(PAG1, 'texto que não está na página'), null);
  assert.equal(G.localizar(PAG1, 'a'), null, 'trecho curto demais não grifa ao acaso');
  assert.equal(G.localizar(PAG1, null), null);
  assert.equal(G.normalizar('ﬁm  Ação-'), 'fimacao', 'ligadura, acento, espaço e hífen');
});

test('âncora: com várias ocorrências, vale a mais perto da região guardada', () => {
  const G = loadGrifos(), centro = k => ({ x: .5, y: k * .1 });
  assert.equal(G.localizar(PAG2, 'entrevistamos moradores antigos').inicio.item, 1);
  assert.equal(G.localizar(PAG2, 'entrevistamos moradores antigos', { x: .1, y: .18, largura: .5, altura: .04 }, centro).inicio.item, 2);
});

test('geometria sem layout divide o item pelos caracteres e junta a linha', () => {
  const G = loadGrifos();
  const rects = G.retangulosGeometria([{ x: .1, y: .1, w: .5, h: .02 }, { x: .1, y: .13, w: .4, h: .02 }], ['abcdefghij', 'klmn'], { inicio: { item: 0, pos: 5 }, fim: { item: 1, pos: 2 } });
  assert.equal(rects.length, 2); assert.ok(Math.abs(rects[0].x - .35) < 1e-9 && Math.abs(rects[0].w - .25) < 1e-9); assert.ok(Math.abs(rects[1].w - .2) < 1e-9);
  assert.equal(G.juntar([{ x: .1, y: .1, w: .1, h: .02 }, { x: .2, y: .101, w: .1, h: .02 }]).length, 1);
});

test('grifos numerados sobre o PDF: âncora achada, região como reserva e comentário antigo sem grifo', async () => {
  const a = viewerSetup([PAG1, PAG2]); await a.viewer.open(new Uint8Array([1]));
  assert.equal(a.folha().className, 'pdf-folha'); assert.equal(a.folha().children[0], a.canvas, 'o canvas fica dentro da folha');
  assert.ok(a.folha().children.some(c => c.className === 'textLayer'), 'camada de texto montada');
  a.viewer.setMarks([
    { key: 'c1', n: 1, pagina: 1, trecho: 'nasceu com a estação', regiao: null, rotulo: 'Correção 1: Fonte?', feito: false },
    { key: 'c2', n: 2, pagina: 1, trecho: 'trecho reescrito, fora do PDF', regiao: { x: .1, y: .5, largura: .3, altura: .05 }, rotulo: 'Correção 2: Região', feito: false },
    { key: 'c3', n: 3, pagina: 1, trecho: 'também fora do PDF', regiao: null, rotulo: 'Correção 3: Antigo', feito: false },
    { key: 'c4', n: 4, pagina: 2, trecho: 'entrevistamos', regiao: null, rotulo: 'Correção 4', feito: false },
  ]);
  assert.deepEqual(a.botoes().map(b => b.textContent), ['1', '2'], 'só a página aberta, em ordem de leitura');
  assert.equal(a.viewer.markStatus('c1'), 'texto'); assert.equal(a.viewer.markStatus('c2'), 'regiao'); assert.equal(a.viewer.markStatus('c3'), null);
  assert.ok(a.faixas().some(f => / trecho--regiao/.test(f.className)));
  assert.equal(a.faixas()[0].getAttribute('aria-hidden'), 'true');
  assert.equal(await a.viewer.selectMark('c3'), null, 'sem grifo: a página abre e a correção fica com "Ver na página N"');
  assert.equal(await a.viewer.selectMark('inexistente'), false);
});

test('sincronia: grifo → correção (clique e Enter) e correção → grifo em outra página', async () => {
  const a = viewerSetup([PAG1, PAG2]); await a.viewer.open(new Uint8Array([1]));
  a.viewer.setMarks([{ key: 'c1', n: 1, pagina: 1, trecho: 'nasceu com a estação', rotulo: 'Correção 1: x' }, { key: 'c4', n: 4, pagina: 2, trecho: 'moradores antigos de novo', rotulo: 'Correção 4: y' }]);
  a.botoes()[0].fire('click'); assert.deepEqual(a.activated, ['c1']);
  assert.match(a.botoes()[0].className, / is-sel/); assert.equal(a.botoes()[0].getAttribute('aria-pressed'), 'true');
  assert.equal(await a.viewer.selectMark('c4'), 'texto'); assert.equal(a.viewer.getCurrentPage(), 2);
  assert.deepEqual(a.botoes().map(b => [b.textContent, b.getAttribute('aria-pressed')]), [['4', 'true']]);
  assert.ok(a.faixas().every(f => / is-sel/.test(f.className)));
});

test('estados: correção feita ou resolvida fica riscada no grifo; rótulo acessível e texto hostil literal', async () => {
  const a = viewerSetup([PAG1]); await a.viewer.open(new Uint8Array([1]));
  const hostil = '<img src=x onerror=alert(1)> & "aspas"';
  a.viewer.setMarks([{ key: 'c1', n: 3, pagina: 1, trecho: 'nasceu com a estação', rotulo: `Correção 3: ${hostil}`, feito: true }]);
  const [b] = a.botoes();
  assert.equal(b.getAttribute('aria-label'), `Correção 3: ${hostil}`); assert.equal(b.textContent, '3'); assert.equal(b.type, 'button');
  assert.match(b.className, / is-done/); assert.ok(a.faixas().every(f => / is-done/.test(f.className)));
  const G = loadGrifos();
  assert.equal(G.rotulo(3, 'Fonte?\n\nCite a obra.'), 'Correção 3: Fonte? Cite a obra.');
  assert.equal(G.rotulo(null, 'x', true), 'Rascunho de correção: x');
  assert.ok(G.rotulo(1, 'a'.repeat(200)).endsWith('…'));
  for (const src of [grifosSrc, previewSrc, fs.readFileSync('public/review-corrections.js', 'utf8'), fs.readFileSync('public/review-comments.js', 'utf8')]) assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
});

test('teclado: setas, Home e End percorrem os grifos da página', async () => {
  const a = viewerSetup([PAG1]); await a.viewer.open(new Uint8Array([1]));
  a.viewer.setMarks([{ key: 'c1', n: 1, pagina: 1, trecho: 'Introdução' }, { key: 'c2', n: 2, pagina: 1, trecho: 'nasceu com' }, { key: 'c3', n: 3, pagina: 1, trecho: 'inaugurada em 1911' }]);
  const [b1, b2, b3] = a.botoes(), camada = b1.parentElement;
  const tecla = (alvo, key) => { for (const f of camada.listeners.keydown) f({ target: alvo, key, preventDefault() {} }); };
  tecla(b1, 'ArrowDown'); assert.equal(a.doc.activeElement, b2);
  tecla(b2, 'ArrowRight'); assert.equal(a.doc.activeElement, b3);
  tecla(b3, 'ArrowDown'); assert.equal(a.doc.activeElement, b1, 'volta ao primeiro');
  tecla(b1, 'ArrowUp'); assert.equal(a.doc.activeElement, b3);
  tecla(b3, 'Home'); assert.equal(a.doc.activeElement, b1); tecla(b1, 'End'); assert.equal(a.doc.activeElement, b3);
});

test('prefers-reduced-motion: rolagem sem animação, só na caixa com barra', () => {
  for (const [reduz, esperado] of [[true, 'auto'], [false, 'smooth']]) {
    const win = { matchMedia: q => ({ matches: reduz && /reduce/.test(q) }), getComputedStyle: n => ({ overflowY: n.scroll ? 'auto' : 'visible' }) };
    const G = loadGrifos(win), chamadas = [];
    const caixa = { scroll: true, scrollHeight: 2000, clientHeight: 500, clientWidth: 400, scrollTop: 100, scrollLeft: 0, getBoundingClientRect: () => ({ top: 0, bottom: 500, left: 0, right: 400 }), scrollTo: o => chamadas.push(o), parentElement: null };
    const alvo = { parentElement: { parentElement: caixa }, getBoundingClientRect: () => ({ top: 900, bottom: 920, left: 10, right: 60, height: 20, width: 50 }), scrollIntoView: () => assert.fail('não rola a janela') };
    G.rolarAte(alvo, win);
    assert.equal(chamadas[0].behavior, esperado); assert.equal(chamadas[0].top, 100 + 900 - 240);
  }
});

test('desempenho: camada de texto só da página aberta e grifos limitados por página', async () => {
  const a = viewerSetup([PAG1, PAG2]); await a.viewer.open(new Uint8Array([1]));
  const muitas = Array.from({ length: 1000 }, (_, i) => ({ key: 'k' + i, n: i + 1, pagina: 1 + (i % 2), trecho: null, regiao: { x: .1, y: .1, largura: .1, altura: .1 } }));
  a.viewer.setMarks(muitas);
  assert.equal(a.botoes().length, 300);
  assert.equal(a.folha().all(n => n.className === 'textLayer').length, 1);
  await a.viewer.move(1); assert.equal(a.folha().all(n => n.className === 'textLayer').length, 1, 'a camada anterior sai');
  a.viewer.clear(); assert.equal(a.folha().all(n => n.className === 'textLayer').length, 0);
});

test('sem TextLayer (outro leitor) não envolve o canvas nem quebra', async () => {
  const a = viewerSetup([PAG1]); const lib = { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve(fakePdf([PAG1])), destroy: async () => {} }) };
  const win = { addEventListener() {} }; loadGrifos(win); vm.runInNewContext(previewSrc, { window: win, Uint8Array, Promise, setTimeout });
  const host = new El('div', a.doc), canvas = new El('canvas', a.doc); host.appendChild(canvas); canvas.ownerDocument = a.doc; canvas.getContext = () => ({});
  const n = () => ({ addEventListener() {} });
  const v = win.SgtcaPdfPreview({ root: n(), canvas, previous: n(), next: n(), indicator: n(), zoomOut: n(), zoomIn: n(), fit: n(), query: n(), search: n(), result: n(), loadLibrary: async () => lib });
  await v.open(new Uint8Array([1])); v.setMarks([{ key: 'c1', n: 1, pagina: 1, trecho: 'Introdução' }]);
  assert.equal(host.children[0], canvas); assert.equal(v.markStatus('c1'), null);
});

// ── Aluno: review-corrections.js ─────────────────────────────────────────────────────────────────────────
function studentSetup() {
  const P = '123e4567-e89b-42d3-a456-426614174001', V = '123e4567-e89b-42d3-a456-426614174002';
  const doc = makeDoc(), nodes = new Map();
  doc.getElementById = id => { if (!nodes.has(id)) nodes.set(id, new El('div', doc)); return nodes.get(id); };
  doc.createElementNS = (_, t) => new El(t, doc);
  const filtro = doc.getElementById('corr-filtro'); filtro.querySelectorAll = () => filtro.children;
  for (const f of ['a_fazer', 'feito', 'todas']) { const b = new El('button', doc); b.dataset.filtro = f; filtro.appendChild(b); }
  const itens = [
    { id: 'c1', publicado_em: '2026-11-14T11:00:00Z', texto: 'Afirmação sem fonte.', estado: 'aberto', versao_controle: 1, ancora: { pagina: 2, regiao: null, trecho: 'nasceu com a estação' }, acoes: {} },
    { id: 'c2', publicado_em: '2026-11-14T12:00:00Z', texto: 'Já resolvido.', estado: 'resolvido', versao_controle: 1, ancora: { pagina: 3, regiao: { x: .1, y: .1, largura: .2, altura: .1 }, trecho: null }, acoes: {} },
    { id: 'c3', publicado_em: '2026-11-14T13:00:00Z', texto: 'Comentário geral.', estado: 'aberto', versao_controle: 1, ancora: { pagina: null, regiao: null, trecho: null }, acoes: {} },
  ];
  const ok = data => ({ ok: true, status: 200, json: async () => ({ data }) });
  const request = async url => url.includes('/review-comments/') ? ok({ projeto: { id: P }, versao: { id: V }, itens, proxima_pagina: null })
    : ok({ papel: 'aluno', versao: { id: V }, marcas: [{ id_comentario: 'c1', estado: 'feito', respostas: [] }] });
  const win = {}; vm.runInNewContext(fs.readFileSync('public/review-corrections.js', 'utf8'), { window: win, document: doc, URLSearchParams, URL, Intl, Date, globalThis: {} });
  const marks = [], located = [];
  const api = win.SgtcaStudentCorrections({ root: doc.getElementById('review-comments'), projectId: P, versionId: V, request, doc, win: {}, onMarks: m => marks.push(m), onLocate: async (a, id) => { located.push([a.pagina, id]); return true; } });
  return { api, doc, marks, located, cards: () => doc.getElementById('review-comments').all(n => n.tagName === 'ARTICLE') };
}

test('aluno: grifos com o mesmo número do cartão, feitas e resolvidas riscadas, geral sem grifo', async () => {
  const s = studentSetup(); await s.api.load();
  const last = s.marks.at(-1);
  assert.equal(JSON.stringify(last.map(m => [m.key, m.n, m.pagina, m.feito])), JSON.stringify([['c1', 1, 2, true], ['c2', 2, 3, true]]));
  assert.equal(last[0].rotulo, 'Correção 1: Afirmação sem fonte.');
  s.api.clear(); assert.equal(s.marks.at(-1).length, 0, 'ao limpar a sessão, os grifos saem');
});

test('aluno: grifo abre a correção (filtro passa a Todas), cartão leva ao grifo', async () => {
  const s = studentSetup(); await s.api.load();
  assert.equal(s.api.filter, 'a_fazer'); assert.deepEqual(s.cards().map(c => c.dataset.id), ['c2', 'c3'], 'c1 (feita) fica fora de A fazer');
  assert.equal(s.api.selecionar('c1'), true); assert.equal(s.api.filter, 'todas');
  const c1 = s.cards().find(c => c.dataset.id === 'c1');
  assert.match(c1.className, /is-sel/); assert.match(c1.className, /is-done/); assert.equal(c1.getAttribute('aria-current'), 'true'); assert.equal(s.doc.activeElement, c1);
  const c2 = s.cards().find(c => c.dataset.id === 'c2'); c2.fire('click'); await new Promise(setImmediate);
  assert.deepEqual(s.located.at(-1), [3, 'c2']); assert.match(c2.className, /is-sel/); assert.doesNotMatch(c1.className, /is-sel/);
  const ver = c2.all(n => n.tagName === 'BUTTON' && n.textContent === 'Ir para o trecho')[0]; await ver.fire('click'); await new Promise(setImmediate);
  assert.deepEqual(s.located.at(-1), [3, 'c2']);
  assert.equal(s.api.selecionar('desconhecida'), false);
});

// ── Orientador: review-comments.js ──────────────────────────────────────────────────────────────────────
function advisorSetup() {
  const project = '11111111-1111-4111-8111-111111111111', version = '22222222-2222-4222-8222-222222222222';
  const doc = makeDoc(); const root = new El('section', doc);
  const itens = [
    { id: 'd1', id_versao: version, id_autor: 'a', nome_autor: 'Ori', texto: 'Rascunho <b>meu</b>', estado: 'aberto', publicado_em: null, versao_controle: 1, ancora: { pagina: 2, regiao: null, trecho: 'nasceu' }, acoes: { editar: true, publicar: true } },
    { id: 'p1', id_versao: version, id_autor: 'a', nome_autor: 'Ori', texto: 'Publicado', estado: 'resolvido', publicado_em: '2026-11-01', versao_controle: 1, ancora: { pagina: 1, regiao: null, trecho: 'Introdução' }, acoes: { responder: true } },
  ];
  const data = { projeto: { id: project }, versao: { id: version, id_projeto: project }, itens, proxima_pagina: null, acoes: { criar_rascunho: true } };
  const ok = d => ({ ok: true, status: 200, json: async () => ({ data: d }) });
  const request = async url => url.includes('/api/review-followup/') ? ok({ papel: 'orientador', versao: { id: version }, marcas: [{ id_comentario: 'p1', estado: 'a_fazer', respostas: [] }] }) : ok(data);
  const win = { addEventListener() {} };
  vm.runInNewContext(fs.readFileSync('public/review-comments.js', 'utf8'), { window: win, document: doc, URLSearchParams, crypto: { randomUUID: () => 'k' }, Date, Intl });
  const marks = [], located = [];
  const api = win.SgtcaReviewComments({ root, projectId: project, versionId: version, request, onMarks: m => marks.push(m), onLocate: async (a, id) => { located.push([a.pagina, id]); return true; } });
  return { api, root, doc, marks, located };
}

test('orientador: rascunhos dele também viram grifo; números iguais aos do aluno; resolvido riscado', async () => {
  const a = advisorSetup(); await a.api.load();
  assert.equal(JSON.stringify(a.marks.at(-1).map(m => [m.key, m.n, m.feito, m.rotulo])), JSON.stringify([['d1', null, false, 'Rascunho de correção: Rascunho <b>meu</b>'], ['p1', 1, true, 'Correção 1: Publicado']]));
  const cards = a.root.all(n => n.tagName === 'ARTICLE');
  assert.match(cards[1].className, /is-done/);
  assert.equal(a.api.selecionarMarca('p1'), true); assert.match(cards[1].className, /is-alvo/); assert.equal(a.doc.activeElement, cards[1]);
  cards[0].fire('click'); await new Promise(setImmediate); assert.deepEqual(a.located.at(-1), [2, 'd1']); assert.match(cards[0].className, /is-alvo/); assert.doesNotMatch(cards[1].className, /is-alvo/);
});

test('orientador: "Comentar este trecho" preenche página, trecho e região da caixa', async () => {
  const a = advisorSetup(); await a.api.load();
  const inputs = () => a.root.all(n => n.tagName === 'INPUT'), area = a.root.all(n => n.tagName === 'TEXTAREA')[0];
  assert.equal(a.api.usarTrecho({ pagina: 2, trecho: 'da escola e investiga', regiao: { x: .15, y: .2, largura: .5, altura: .03 } }), true);
  const v = inputs().map(n => n.value);
  assert.deepEqual(v.slice(0, 6), ['2', 'da escola e investiga', '15.00', '20.00', '50.00', '3.00']);
  assert.equal(a.doc.activeElement, area, 'o foco vai para o comentário');
  assert.equal(a.api.usarTrecho({ pagina: 'x' }), false);
});
