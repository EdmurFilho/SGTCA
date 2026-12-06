'use strict';
// UI-DOCS: comentários como no Google Docs (public/pdf-margem.js, com pdf-preview.js, review-comments.js e
// review-corrections.js): botão flutuante, cartão novo, salvar, empilhamento, seleção, "Ir para o trecho" centralizado,
// aluno, celular (sem margem) e texto hostil.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const margemSrc = fs.readFileSync('public/pdf-margem.js', 'utf8');

// DOM falso: o bastante para mover nós, medir e posicionar.
class El {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.children = []; this.parentElement = null; this.className = ''; this.attrs = {}; this.dataset = {}; this.listeners = {}; this._text = '';
    this.hidden = false; this.value = ''; this.disabled = false; this.offsetHeight = 0; this.scrollTop = 0; this.clientTop = 0; this.clientHeight = 0; this.rect = { top: 0, left: 0, width: 0, height: 0 };
    const props = {}; this.style = { props, setProperty(k, v) { props[k] = v; } };
  }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  appendChild(n) { n.remove(); n.parentElement = this; this.children.push(n); return n; }
  insertBefore(n, ref) { n.remove(); n.parentElement = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, n); return n; }
  remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(c => c !== this); this.parentElement = null; } }
  replaceChildren(...ns) { for (const c of this.children) c.parentElement = null; this.children = []; for (const n of ns) this.appendChild(n); }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; } removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(k, f) { (this.listeners[k] ||= []).push(f); }
  fire(k, e = {}) { const ev = { target: this, preventDefault() { ev.prevented = true; }, stopPropagation() {}, ...e }; for (const f of this.listeners[k] || []) f(ev); return ev; }
  focus() { this.ownerDocument.activeElement = this; }
  contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
  closest(sel) { for (let x = this; x; x = x.parentElement) if (sel.split(',').some(s => s.trim().toUpperCase() === x.tagName)) return x; return null; }
  getBoundingClientRect() { const r = this.rect; return { top: r.top, left: r.left, width: r.width, height: r.height, bottom: r.top + r.height, right: r.left + r.width }; }
  all(pred, out = []) { for (const c of this.children) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
  scrollBy(o) { (this.rolagens ||= []).push(o); }
}
function makeDoc() { const doc = { activeElement: null, listeners: {}, createElement: tag => new El(tag, doc), createElementNS: (_, tag) => new El(tag, doc), getSelection: () => null, addEventListener(k, f) { (this.listeners[k] ||= []).push(f); } }; return doc; }
function loadMargem(win) { vm.runInNewContext(margemSrc, { window: win }); return win.SgtcaMargem; }

// Mesa de 600 px de altura a partir de y = 300; a margem começa em y = 290; a folha tem 1000 px e começa 20 px abaixo do
// topo do conteúdo da mesa. Um grifo em y = 0,2 fica, portanto, a 220 px do topo do conteúdo.
function montar({ largo = true, reduz = false } = {}) {
  const doc = makeDoc(), mq = { matches: largo, addEventListener(k, f) { this.f = f; } };
  const win = { document: doc, matchMedia: q => /reduce/.test(q) ? { matches: reduz } : mq, addEventListener() {} };
  const M = loadMargem(win);
  const ws = new El('div', doc); ws.className = 'ws';
  const margem = new El('div', doc), mesa = new El('div', doc), lista = new El('div', doc), folha = new El('div', doc);
  ws.appendChild(mesa); ws.appendChild(margem); ws.appendChild(lista); mesa.appendChild(folha);
  margem.rect = { top: 290, left: 900, width: 400, height: 500 }; margem.clientHeight = 500;
  mesa.rect = { top: 300, left: 0, width: 800, height: 600 }; mesa.clientHeight = 600;
  folha.rect = { top: 320, left: 20, width: 600, height: 1000 };
  const m = M.criar({ ws, margem, mesa, win, vazio: 'Nenhuma correção nesta página.' });
  const cartao = (key, altura = 100) => { const c = new El('article', doc); c.className = 'card corr'; c.dataset.id = key; c.offsetHeight = altura; lista.appendChild(c); return c; };
  return { doc, win, mq, M, m, ws, margem, mesa, lista, folha, cartao, trilho: margem.children.find(c => c.className === 'margem__trilho') };
}

test('empilhamento: sem seleção desce só o necessário; com seleção o escolhido fica no trecho e os vizinhos abrem espaço', () => {
  const { empilhar } = loadMargem({});
  const itens = [{ key: 'a', alvo: 100, altura: 80 }, { key: 'b', alvo: 120, altura: 80 }, { key: 'c', alvo: 400, altura: 50 }, { key: 'd', alvo: 410, altura: 50 }];
  const livre = empilhar(itens, { gap: 8 });
  assert.equal(JSON.stringify([...livre]), JSON.stringify([['a', 100], ['b', 188], ['c', 400], ['d', 458]]));
  const sel = empilhar(itens, { gap: 8, selecionado: 'b' });
  assert.equal(sel.get('b'), 120, 'o selecionado fica alinhado ao trecho');
  assert.equal(sel.get('a'), 32, 'o de cima sobe');
  // nenhum par se sobrepõe, nos dois casos
  for (const tops of [livre, sel]) {
    const ord = itens.map(i => [tops.get(i.key), tops.get(i.key) + i.altura]).sort((x, y) => x[0] - y[0]);
    for (let i = 1; i < ord.length; i++) assert.ok(ord[i][0] >= ord[i - 1][1] + 8, 'sem sobreposição');
  }
  assert.equal(empilhar([{ key: 'x', alvo: -50, altura: 10 }], { topo: 4 }).get('x'), 4, 'não sai pelo topo sem seleção');
  assert.equal(empilhar([]).size, 0);
});

test('margem: cartões da página aberta vão para o lado do trecho; os outros ficam na lista, no mesmo lugar', () => {
  const t = montar();
  const c1 = t.cartao('c1'), geral = t.cartao('geral'), c2 = t.cartao('c2', 60);
  t.m.setCartoes(new Map([['c1', c1], ['geral', geral], ['c2', c2]]));
  t.m.setGrifos({ folha: t.folha, pagina: 1, itens: [{ key: 'c1', y: .2, h: .02 }, { key: 'c2', y: .5, h: .02 }] });
  assert.match(t.ws.className, /\bis-margem\b/);
  assert.equal(c1.parentElement, t.trilho); assert.equal(c2.parentElement, t.trilho); assert.equal(geral.parentElement, t.lista, 'comentário geral continua na lista');
  assert.match(c1.className, /corr--margem/);
  assert.equal(c1.style.top, '220px', 'alinhado ao grifo (20 px da folha + 0,2 × 1000)'); assert.equal(c2.style.top, '520px');
  assert.equal(t.trilho.style.transform, 'translateY(10px)', 'a faixa compensa a diferença de topo entre mesa e margem');
  assert.equal(t.m.contem('c1'), true); assert.equal(t.m.contem('geral'), false);
  // troca de página: os cartões voltam exatamente para onde estavam na lista
  t.m.setGrifos({ folha: t.folha, pagina: 2, itens: [] });
  assert.deepEqual(t.lista.children.filter(n => n.tagName === 'ARTICLE').map(n => n.dataset.id), ['c1', 'geral', 'c2']);
  assert.doesNotMatch(c1.className, /corr--margem/); assert.equal(c1.style.top, '');
  const aviso = t.margem.children.find(c => c.className === 'margem__vazio');
  assert.equal(aviso.hidden, false); assert.equal(aviso.textContent, 'Nenhuma correção nesta página.');
});

test('empilhamento na tela: comentários próximos não se sobrepõem; o selecionado fica no trecho e é revelado', () => {
  const t = montar();
  const cs = ['a', 'b', 'c'].map(k => t.cartao(k, 120));
  t.m.setCartoes(new Map(cs.map(c => [c.dataset.id, c])));
  t.m.setGrifos({ folha: t.folha, pagina: 1, itens: [{ key: 'a', y: .1, h: .02 }, { key: 'b', y: .11, h: .02 }, { key: 'c', y: .12, h: .02 }] });
  assert.deepEqual(cs.map(c => c.style.top), ['120px', '248px', '376px']);
  t.m.selecionar('c');
  assert.equal(cs[2].style.top, '140px', 'o selecionado fica na altura do trecho');
  assert.deepEqual(cs.map(c => c.style.top), ['-116px', '12px', '140px'], 'os de cima sobem sem sobrepor');
  // fora da parte visível: rola o documento o mínimo para o cartão caber
  t.mesa.rolagens = []; t.margem.clientHeight = t.margem.rect.height = 200; t.m.selecionar('c');
  assert.equal(t.mesa.rolagens.length, 1); assert.equal(t.mesa.rolagens[0].behavior, 'smooth');
  t.mesa.rolagens = []; t.m.selecionar('c', { revelar: false }); assert.equal(t.mesa.rolagens.length, 0);
  // cartões além do fim da folha: a mesa ganha espaço para rolar até eles
  cs[2].offsetHeight = 2000; t.m.recalcular();
  assert.ok(parseInt(t.mesa.style.props['--margem-extra'], 10) > 0);
});

test('desempenho: a rolagem só desloca a faixa; nenhuma medição de cartão', () => {
  const t = montar(); let frames = [];
  t.win.requestAnimationFrame = f => { frames.push(f); return frames.length; };
  // recria com requestAnimationFrame disponível
  const t2 = (() => { const M = loadMargem(t.win); return M.criar({ ws: t.ws, margem: t.margem, mesa: t.mesa, win: t.win }); })();
  const c = t.cartao('a', 100); let leituras = 0;
  Object.defineProperty(c, 'offsetHeight', { get() { leituras++; return 100; } });
  t2.setCartoes(new Map([['a', c]])); t2.setGrifos({ folha: t.folha, pagina: 1, itens: [{ key: 'a', y: .2, h: .02 }] });
  const antes = leituras; frames = [];
  for (let i = 0; i < 50; i++) { t.mesa.scrollTop = i * 10; t.mesa.fire('scroll'); }
  assert.equal(frames.length, 1, 'muitos eventos de rolagem, um só quadro');
  frames[0](); assert.equal(leituras, antes, 'rolar não mede cartões');
  const trilho2 = t.margem.children.filter(c => c.className === 'margem__trilho').at(-1);
  assert.equal(trilho2.style.transform, `translateY(${10 - 490}px)`);
});

test('celular: sem margem (a lista e as abas de sempre); voltar ao computador recoloca os cartões', () => {
  const t = montar({ largo: false });
  const c = t.cartao('a');
  t.m.setCartoes(new Map([['a', c]])); t.m.setGrifos({ folha: t.folha, pagina: 1, itens: [{ key: 'a', y: .2, h: .02 }] });
  assert.equal(c.parentElement, t.lista); assert.doesNotMatch(t.ws.className, /is-margem/); assert.equal(t.m.ativo(), false);
  assert.equal(t.m.abrirNovo(new El('article', t.doc), { pagina: 1, y: .2 }), false, 'cartão novo não abre sem margem');
  t.mq.matches = true; t.m.recalcular();
  assert.equal(c.parentElement, t.trilho); assert.match(t.ws.className, /is-margem/);
  t.mq.matches = false; t.m.recalcular();
  assert.equal(c.parentElement, t.lista);
});

// ── pdf-preview: botão flutuante, grifo provisório, posições para a margem e "Ir para o trecho" centralizado ──
function viewer(extra = {}) {
  const doc = makeDoc(), win = { addEventListener() {} };
  vm.runInNewContext(fs.readFileSync('public/pdf-grifos.js', 'utf8'), { window: win });
  vm.runInNewContext(fs.readFileSync('public/pdf-preview.js', 'utf8'), { window: win, Uint8Array, Promise, setTimeout });
  const node = () => ({ hidden: false, disabled: false, value: '', textContent: '', clientWidth: 600, addEventListener() {} });
  const host = new El('div', doc), canvas = new El('canvas', doc); host.appendChild(canvas); canvas.getContext = () => ({}); canvas.scrollIntoView = () => {};
  const linhas = ['Introdução', 'O bairro nasceu com a estação, inaugurada em 1911.'];
  const pdf = { numPages: 1, destroy: async () => {}, async getPage() { return { getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale, scale, convertToViewportPoint: (x, y) => [x * scale, (842 - y) * scale] }), getTextContent: async () => ({ items: linhas.map((str, i) => ({ str, transform: [10, 0, 0, 10, 50, 800 - i * 20], width: str.length * 5 })) }), render: () => ({ promise: Promise.resolve(), cancel() {} }) }; } };
  class TL { constructor({ textContentSource, container }) { this.items = textContentSource.items; this.container = container; this.textDivs = []; this.textContentItemsStr = []; } async render() { for (const it of this.items) { const s = doc.createElement('span'); s.textContent = it.str; this.textDivs.push(s); this.textContentItemsStr.push(it.str); this.container.appendChild(s); } } }
  const lib = { GlobalWorkerOptions: {}, TextLayer: TL, getDocument: () => ({ promise: Promise.resolve(pdf), destroy: async () => {} }) };
  const layouts = [];
  const v = win.SgtcaPdfPreview({ root: node(), canvas, previous: node(), next: node(), indicator: node(), zoomOut: node(), zoomIn: node(), fit: node(), query: node(), search: node(), result: node(), loadLibrary: async () => lib, onLayout: l => layouts.push(l), ...extra(doc) });
  return { v, doc, win, host, layouts, folha: () => host.children[0] };
}

test('leitor: posições dos grifos para a margem, grifo provisório do comentário novo e centralização do trecho inteiro', async () => {
  const a = viewer(() => ({})); await a.v.open(new Uint8Array([1]));
  assert.equal(a.layouts.at(-1).pagina, 1); assert.equal(a.layouts.at(-1).itens.length, 0);
  a.v.setMarks([{ key: 'c1', n: 1, pagina: 1, trecho: 'nasceu com a estação', rotulo: 'Correção 1: x' }]);
  const l = a.layouts.at(-1); assert.equal(l.folha, a.folha()); assert.equal(l.itens[0].key, 'c1'); assert.ok(l.itens[0].y > 0 && l.itens[0].h > 0);
  a.v.setPendente({ pagina: 1, trecho: 'Introdução', regiao: null });
  assert.equal(a.folha().all(n => / trecho--novo/.test(n.className)).length, 1, 'trecho escolhido grifado enquanto o comentário é escrito');
  a.v.setPendente(null); assert.equal(a.folha().all(n => / trecho--novo/.test(n.className)).length, 0);
  // "Ir para o trecho": centraliza a caixa que junta as linhas do grifo
  let pedido = null; a.win.SgtcaGrifos.rolarAte = (el, w, caixa) => { pedido = caixa; };
  const faixas = a.folha().all(n => / trecho--pdf/.test(n.className) && !/trecho--novo/.test(n.className));
  faixas.forEach((f, i) => { f.rect = { top: 500 + i * 20, left: 10, width: 100, height: 16 }; });
  assert.equal(await a.v.selectMark('c1'), 'texto');
  assert.ok(pedido && pedido.top === 500, 'a caixa do grifo inteiro vai para a rolagem');
  a.v.clear(); assert.equal(a.layouts.at(-1), null, 'documento fechado: margem desligada');
});

test('rolagem centralizada: com caixa, o centro da caixa vai ao centro da mesa; sem caixa com barra, scrollIntoView no centro', () => {
  const win = { matchMedia: () => ({ matches: false }), getComputedStyle: n => ({ overflowY: n.scroll ? 'auto' : 'visible' }) };
  vm.runInNewContext(fs.readFileSync('public/pdf-grifos.js', 'utf8'), { window: win });
  const chamadas = [], caixa = { scroll: true, scrollHeight: 2000, clientHeight: 600, clientWidth: 400, scrollTop: 0, scrollLeft: 0, getBoundingClientRect: () => ({ top: 100, bottom: 700, left: 0, right: 400 }), scrollTo: o => chamadas.push(o), parentElement: null };
  const alvo = { parentElement: caixa, getBoundingClientRect: () => ({ top: 900, bottom: 910, left: 10, right: 60, height: 10, width: 50 }) };
  win.SgtcaGrifos.rolarAte(alvo, win, { top: 900, bottom: 960, left: 10, right: 60, height: 60, width: 50 });
  assert.equal(chamadas[0].top, 900 - 100 - (600 - 60) / 2, 'o centro do grifo (todas as linhas) fica no centro da mesa');
  let pedido = null; win.SgtcaGrifos.rolarAte({ parentElement: null, scrollIntoView: o => { pedido = o; } }, win);
  assert.equal(pedido.block, 'center', 'celular: o documento volta com o trecho no meio da tela');
});

test('botão flutuante "Comentar" à direita da seleção, com rótulo acessível; clique entrega a âncora', async () => {
  let escolhido = null;
  const a = viewer(doc => ({ selectionAction: { label: 'Comentar este trecho', short: 'Comentar', onChoose: x => { escolhido = x; } } }));
  await a.v.open(new Uint8Array([1]));
  const folha = a.folha(), camada = folha.children.find(c => c.className === 'textLayer'), span = camada.children[1];
  folha.rect = { top: 0, left: 0, width: 600, height: 800 };
  const range = { commonAncestorContainer: span, getClientRects: () => [{ left: 100, top: 200, right: 300, bottom: 216, width: 200, height: 16 }] };
  a.doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => range, toString: () => 'nasceu com a estação', removeAllRanges() {} });
  for (const f of a.doc.listeners.selectionchange || []) f(); // o leitor escuta selectionchange no documento
  await new Promise(r => setTimeout(r, 5));
  const botao = folha.all(n => n.tagName === 'BUTTON' && / pdf-selecao/.test(n.className))[0];
  assert.ok(botao, 'botão aparece junto da seleção');
  assert.equal(botao.getAttribute('aria-label'), 'Comentar este trecho'); assert.match(botao.textContent, /Comentar/);
  assert.equal(botao.style.left, '50.00%', 'na margem direita da seleção');
  botao.fire('click');
  assert.equal(escolhido.pagina, 1); assert.equal(escolhido.trecho, 'nasceu com a estação'); assert.ok(escolhido.regiao.y > .24 && escolhido.regiao.y < .26);
});

// ── Orientador: cartão novo na margem ───────────────────────────────────────────────────────────────────────
const PROJ = '11111111-1111-4111-8111-111111111111', VER = '22222222-2222-4222-8222-222222222222';
function orientador({ largo = true, itens = null, post = null } = {}) {
  const t = montar({ largo });
  const root = new El('section', t.doc), posts = [];
  const lista = itens || [
    { id: 'p1', id_versao: VER, id_autor: 'a', nome_autor: 'Ori', texto: 'Publicado <b>x</b>', estado: 'aberto', publicado_em: '2026-11-01T10:00:00Z', versao_controle: 1, ancora: { pagina: 1, regiao: null, trecho: 'Introdução' }, acoes: { responder: true } },
    { id: 'd1', id_versao: VER, id_autor: 'a', nome_autor: 'Ori', texto: 'Rascunho meu', estado: 'aberto', publicado_em: null, versao_controle: 2, ancora: { pagina: 1, regiao: null, trecho: 'nasceu' }, acoes: { editar: true, publicar: true } },
  ];
  const ok = d => ({ ok: true, status: 200, json: async () => ({ data: d }) });
  const request = async (url, options) => {
    if (options?.method === 'POST') { const body = JSON.parse(options.body); posts.push(body); if (post) return post(body); return ok({ id_comentario: body.id_comentario || 'novo1', id_evento: null, versao_controle: 1, estado: 'aberto', publicado_em: null }); }
    if (url.includes('/api/review-followup/')) return ok({ papel: 'orientador', versao: { id: VER }, marcas: [{ id_comentario: 'p1', estado: 'a_fazer', respostas: [] }] });
    return ok({ projeto: { id: PROJ }, versao: { id: VER, id_projeto: PROJ }, itens: lista, proxima_pagina: null, acoes: { criar_rascunho: true } });
  };
  const win = { addEventListener() {} };
  vm.runInNewContext(fs.readFileSync('public/review-comments.js', 'utf8'), { window: win, document: t.doc, URLSearchParams, crypto: { randomUUID: () => '33333333-3333-4333-8333-333333333333' }, Date, Intl, globalThis: {} });
  const pendentes = [], escolhidos = [];
  const api = win.SgtcaReviewComments({ root, projectId: PROJ, versionId: VER, request, margem: t.m, autor: () => 'Renata <Orientadora>', onPendente: a => pendentes.push(a), onSelect: k => escolhidos.push(k), onLocate: async () => true });
  return { ...t, api, root, posts, pendentes, escolhidos, cards: () => [...root.all(n => n.tagName === 'ARTICLE'), ...t.trilho.all(n => n.tagName === 'ARTICLE')] };
}
const botao = (raiz, texto) => raiz.all(n => n.tagName === 'BUTTON' && n.textContent === texto)[0];

test('orientador: cartão novo preso ao topo do leitor, com nome, trecho, foco no campo, Cancelar e Comentar; Comentar salva rascunho com a âncora', async () => {
  const o = orientador(); await o.api.load();
  o.m.setGrifos({ folha: o.folha, pagina: 1, itens: [{ key: 'p1', y: .1, h: .02 }, { key: 'd1', y: .3, h: .02 }] });
  const anchor = { pagina: 1, trecho: 'da escola e investiga', regiao: { x: .15, y: .5, largura: .5, altura: .03 } };
  assert.equal(o.api.comentarNaMargem(anchor), true);
  const novo = o.margem.children.find(n => / corr--novo/.test(n.className));
  assert.ok(novo, 'cartão novo na margem, fora da faixa que rola'); assert.equal(o.trilho.all(n => / corr--novo/.test(n.className)).length, 0);
  assert.equal(novo.style.top, '10px', 'topo do cartão = topo do leitor (mesa em 300, margem em 290), não a altura do trecho');
  assert.match(novo.textContent, /Renata <Orientadora>/, 'nome literal, sem HTML');
  assert.match(novo.textContent, /“da escola e investiga”/, 'o cartão repete o trecho'); assert.equal(o.doc.activeElement.tagName, 'TEXTAREA', 'foco no campo');
  assert.deepEqual(JSON.parse(JSON.stringify(o.pendentes.at(-1))), { pagina: 1, trecho: 'da escola e investiga', regiao: { x: .15, y: .5, largura: .5, altura: .03 } });
  assert.ok(botao(novo, 'Cancelar') && botao(novo, 'Comentar'));
  const area = novo.all(n => n.tagName === 'TEXTAREA')[0];
  area.value = 'oi'; botao(novo, 'Comentar').fire('click'); await new Promise(setImmediate);
  assert.equal(o.posts.length, 0); assert.match(novo.textContent, /5 a 2000/);
  area.value = '<img src=x onerror=alert(1)> Cite a fonte.'; botao(novo, 'Comentar').fire('click');
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(o.posts[0])), { id_comentario: null, acao: 'rascunho', requisicao_cliente: '33333333-3333-4333-8333-333333333333', versao_esperada: 0, texto: '<img src=x onerror=alert(1)> Cite a fonte.', ancora: { pagina: 1, regiao: { x: .15, y: .5, largura: .5, altura: .03 }, trecho: 'da escola e investiga' } });
  assert.equal(o.margem.all(n => / corr--novo/.test(n.className)).length, 0, 'o cartão novo fecha depois de salvar');
  assert.equal(o.pendentes.at(-1), null);
});

test('orientador: Esc cancela o cartão novo; no celular (sem margem) o trecho vai para a caixa de sempre', async () => {
  const o = orientador(); await o.api.load();
  o.m.setGrifos({ folha: o.folha, pagina: 1, itens: [] });
  o.api.comentarNaMargem({ pagina: 1, trecho: 'Introdução', regiao: { x: .1, y: .1, largura: .2, altura: .02 } });
  const novo = o.margem.children.find(n => / corr--novo/.test(n.className));
  novo.all(n => n.tagName === 'TEXTAREA')[0].value = 'texto descartado';
  const ev = novo.fire('keydown', { key: 'Escape' });
  assert.equal(ev.prevented, true); assert.equal(o.margem.all(n => / corr--novo/.test(n.className)).length, 0); assert.equal(o.posts.length, 0);
  assert.equal(o.pendentes.at(-1), null);
  const c = orientador({ largo: false }); await c.api.load();
  c.m.setGrifos({ folha: c.folha, pagina: 1, itens: [] });
  assert.equal(c.api.comentarNaMargem({ pagina: 1, trecho: 'x y', regiao: null }), false, 'no celular a página usa a caixa "Novo comentário"');
  assert.equal(c.api.usarTrecho({ pagina: 1, trecho: 'x y', regiao: null }), true);
});

test('orientador: clicar no cartão ou no grifo seleciona (cartão elevado, grifo forte); rascunho publica direto do cartão', async () => {
  const o = orientador(); await o.api.load();
  o.m.setGrifos({ folha: o.folha, pagina: 1, itens: [{ key: 'p1', y: .1, h: .02 }, { key: 'd1', y: .3, h: .02 }] });
  const [p1, d1] = ['p1', 'd1'].map(k => o.cards().find(c => c.getAttribute('aria-label')?.includes(k === 'p1' ? 'Publicado' : 'Rascunho meu')));
  assert.equal(p1.parentElement, o.trilho); assert.equal(p1.tabIndex, 0);
  assert.equal(p1.getAttribute('aria-label'), 'Correção 1: Publicado <b>x</b>'); assert.equal(d1.getAttribute('aria-label'), 'Rascunho de correção: Rascunho meu');
  p1.fire('click'); assert.match(p1.className, /is-alvo/); assert.equal(p1.getAttribute('aria-current'), 'true'); assert.deepEqual(o.escolhidos, ['p1']);
  assert.equal(o.api.selecionarMarca('d1'), true, 'grifo → cartão'); assert.match(d1.className, /is-alvo/); assert.doesNotMatch(p1.className, /is-alvo/);
  assert.equal(d1.fire('keydown', { key: 'Enter' }).prevented, true, 'Enter no cartão seleciona');
  assert.ok(botao(p1, 'Ir para o trecho'));
  botao(d1, 'Publicar rascunho').fire('click'); for (let i = 0; i < 10; i++) await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(o.posts[0])), { id_comentario: 'd1', acao: 'publicar', requisicao_cliente: '33333333-3333-4333-8333-333333333333', versao_esperada: 2, texto: null, ancora: null });
});

// ── Aluno: as mesmas correções na margem, só com as ações dele ─────────────────────────────────────────────
test('aluno: correções publicadas na margem ao lado do trecho; clicar seleciona; "Ir para o trecho" leva ao grifo', async () => {
  const t = montar(); const nodes = new Map();
  t.doc.getElementById = id => { if (!nodes.has(id)) nodes.set(id, new El('div', t.doc)); return nodes.get(id); };
  const filtro = t.doc.getElementById('corr-filtro'); filtro.querySelectorAll = () => filtro.children;
  for (const f of ['a_fazer', 'feito', 'todas']) { const b = new El('button', t.doc); b.dataset.filtro = f; filtro.appendChild(b); }
  const itens = [
    { id: 'c1', publicado_em: '2026-11-14T11:00:00Z', texto: '<script>alert(1)</script> Cite a fonte.', nome_autor: 'Ori', estado: 'aberto', versao_controle: 1, ancora: { pagina: 1, regiao: null, trecho: 'nasceu' }, acoes: { responder: true } },
    { id: 'c2', publicado_em: '2026-11-14T12:00:00Z', texto: 'Geral.', nome_autor: 'Ori', estado: 'aberto', versao_controle: 1, ancora: { pagina: null, regiao: null, trecho: null }, acoes: { responder: true } },
  ];
  const ok = d => ({ ok: true, status: 200, json: async () => ({ data: d }) });
  const request = async url => url.includes('/review-comments/') ? ok({ projeto: { id: PROJ }, versao: { id: VER }, itens, proxima_pagina: null }) : ok({ papel: 'aluno', versao: { id: VER }, marcas: [] });
  const win = {}; vm.runInNewContext(fs.readFileSync('public/review-corrections.js', 'utf8'), { window: win, document: t.doc, URLSearchParams, URL, Intl, Date, globalThis: {} });
  const root = t.doc.getElementById('review-comments'); t.lista.appendChild(root);
  const located = [], escolhidos = [];
  const api = win.SgtcaStudentCorrections({ root, projectId: PROJ, versionId: VER, request, doc: t.doc, win: {}, margem: t.m, onSelect: k => escolhidos.push(k), onLocate: async (a, id) => { located.push(id); return true; } });
  await api.load();
  t.m.setGrifos({ folha: t.folha, pagina: 1, itens: [{ key: 'c1', y: .25, h: .02 }] });
  const c1 = t.trilho.children.find(n => n.dataset?.id === 'c1');
  assert.ok(c1, 'correção da página aberta na margem'); assert.equal(c1.style.top, '270px');
  assert.ok(root.all(n => n.dataset?.id === 'c2').length, 'comentário geral fica na lista');
  assert.equal(c1.getAttribute('aria-label'), 'Correção 1: <script>alert(1)</script> Cite a fonte.');
  assert.ok(c1.all(n => n.textContent === '<script>alert(1)</script> Cite a fonte.').length, 'texto hostil literal');
  assert.ok(botao(c1, 'Marcar como feita') && botao(c1, 'Ir para o trecho'), 'só as ações do aluno');
  assert.equal(botao(c1, 'Publicar rascunho'), undefined);
  c1.fire('click'); assert.match(c1.className, /is-sel/); assert.match(c1.className, /corr--margem/, 'continua na margem'); assert.deepEqual(escolhidos, ['c1']); assert.deepEqual(located, [], 'clicar não rola');
  await botao(c1, 'Ir para o trecho').fire('click'); await new Promise(setImmediate);
  assert.deepEqual(located, ['c1']);
  assert.equal(api.selecionar('c1'), true); assert.equal(t.doc.activeElement, c1);
});

test('páginas: margem nas duas telas de revisão, script carregado e sem HTML montado com texto', () => {
  for (const f of ['revisao_orientador.html', 'revisao_versao.html']) {
    const html = fs.readFileSync(f, 'utf8');
    assert.match(html, /<div class="margem" id="margem"><\/div>\s*<div class="painel__lista">/, f);
    assert.match(html, /<script src="\/assets\/pdf-margem.js"><\/script>/, f);
  }
  for (const src of [margemSrc, fs.readFileSync('public/review-comments.js', 'utf8'), fs.readFileSync('public/review-corrections.js', 'utf8'), fs.readFileSync('public/pdf-preview.js', 'utf8')]) assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
  const css = fs.readFileSync('public/metis.css', 'utf8');
  assert.match(css, /@media \(min-width: 861px\) and \(prefers-reduced-motion: no-preference\) \{ \.corr--margem \{ transition: transform/, 'deslocamento só com movimento permitido');
});

// ── FIX-DOCS: botão "Comentar" que não foge do ponteiro e cartão novo preso ao topo do leitor ─────────────────
async function comSelecao() {
  const escolhidos = [];
  const a = viewer(() => ({ selectionAction: { label: 'Comentar este trecho', short: 'Comentar', onChoose: x => escolhidos.push(x) } }));
  await a.v.open(new Uint8Array([1]));
  const folha = a.folha(), camada = folha.children.find(c => c.className === 'textLayer'), span = camada.children[1];
  folha.rect = { top: 0, left: 0, width: 600, height: 800 };
  const texto = span.children.length ? span : span; // nó de início/fim do intervalo
  let atual = null, removidas = 0;
  const selecionar = ({ inicio = 0, fim = 20, rect = { left: 100, top: 200, right: 300, bottom: 216 }, str = 'nasceu com a estação' } = {}) => {
    atual = { isCollapsed: false, rangeCount: 1, toString: () => str, removeAllRanges() { removidas++; atual = null; },
      getRangeAt: () => ({ commonAncestorContainer: span, startContainer: texto, startOffset: inicio, endContainer: texto, endOffset: fim, getClientRects: () => [{ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top }] }) };
  };
  const recolher = () => { atual = { isCollapsed: true, rangeCount: 0, toString: () => '', removeAllRanges() {} }; };
  a.doc.getSelection = () => atual;
  const mudou = async () => { for (const f of a.doc.listeners.selectionchange || []) f(); await new Promise(r => setTimeout(r, 5)); };
  const soltarNoDoc = async tipo => { for (const f of a.doc.listeners[tipo] || []) f({}); await new Promise(r => setTimeout(r, 5)); };
  const botaoSel = () => folha.all(n => n.tagName === 'BUTTON' && / pdf-selecao/.test(n.className))[0];
  return { ...a, folha, escolhidos, selecionar, recolher, mudou, soltarNoDoc, botaoSel, removidas: () => removidas };
}

test('FIX-DOCS botão Comentar: pointerdown e mousedown não mexem na seleção nem reposicionam o botão', async () => {
  const s = await comSelecao();
  s.selecionar(); await s.mudou();
  const b = s.botaoSel(); assert.ok(b);
  const pos = () => [b.style.left, b.style.top, b.className];
  const antes = pos();
  const pd = b.fire('pointerdown', { pointerType: 'mouse', button: 0 }); assert.equal(pd.prevented, true, 'pointerdown com preventDefault');
  const md = b.fire('mousedown', { button: 0 }); assert.equal(md.prevented, true, 'mousedown com preventDefault');
  assert.equal(s.removidas(), 0, 'a seleção continua');
  // enquanto apertado, uma mudança de seleção (o navegador recolhendo ou estendendo) não move nem esconde o botão
  s.selecionar({ fim: 30, rect: { left: 100, top: 400, right: 500, bottom: 416 } }); await s.mudou();
  assert.deepEqual(pos(), antes, 'apertado: posição congelada'); assert.equal(s.botaoSel(), b);
  s.recolher(); await s.mudou();
  assert.equal(s.botaoSel(), b, 'apertado: o botão não some antes do clique');
  b.fire('click');
  assert.equal(s.escolhidos.length, 1, 'o clique abre o cartão');
  assert.equal(s.escolhidos[0].trecho, 'nasceu com a estação', 'com a âncora de quando o botão apareceu');
  assert.ok(s.escolhidos[0].regiao.y > .24 && s.escolhidos[0].regiao.y < .26);
  assert.equal(s.botaoSel(), undefined, 'depois do clique o botão sai');
});

test('FIX-DOCS botão Comentar: sobre o botão a posição fica parada; só a seleção que muda de fato reposiciona', async () => {
  const s = await comSelecao();
  s.selecionar(); await s.mudou();
  const b = s.botaoSel(), pos = () => [b.style.left, b.style.top];
  const antes = pos();
  // mesmo intervalo, caixas diferentes (o navegador reavisando a mesma seleção): não se move
  s.selecionar({ rect: { left: 100, top: 260, right: 340, bottom: 276 } }); await s.mudou();
  assert.deepEqual(pos(), antes, 'mesmo intervalo: o botão não pula');
  // ponteiro sobre o botão: uma seleção nova não o desloca até o ponteiro sair
  b.fire('pointerenter', { pointerType: 'mouse' });
  s.selecionar({ inicio: 5, fim: 40, rect: { left: 50, top: 400, right: 450, bottom: 416 } }); await s.mudou();
  assert.deepEqual(pos(), antes, 'com o ponteiro em cima, fica parado');
  b.fire('pointerleave', { pointerType: 'mouse' }); await new Promise(r => setTimeout(r, 5));
  assert.notDeepEqual(pos(), antes, 'saiu de cima: segue a seleção nova');
  assert.equal(b.style.left, '75.00%');
  b.fire('click');
  assert.equal(s.escolhidos.at(-1).regiao.y, .5, 'âncora da seleção nova');
});

test('FIX-DOCS botão Comentar com toque: o toque não recolhe a seleção antes do clique, e a âncora é a da seleção', async () => {
  const s = await comSelecao();
  s.selecionar(); await s.mudou();
  const b = s.botaoSel(), antes = [b.style.left, b.style.top];
  b.fire('pointerenter', { pointerType: 'touch' });
  assert.equal(b.fire('pointerdown', { pointerType: 'touch' }).prevented, true);
  s.recolher(); await s.mudou(); // o navegador do celular recolhe a seleção no toque
  b.fire('pointerup', { pointerType: 'touch' }); await s.soltarNoDoc('pointerup');
  b.fire('pointerleave', { pointerType: 'touch' });
  assert.equal(s.botaoSel(), b); assert.deepEqual([b.style.left, b.style.top], antes);
  b.fire('click');
  assert.equal(s.escolhidos.length, 1); assert.equal(s.escolhidos[0].trecho, 'nasceu com a estação');
  // apertar e soltar fora do botão (sem clique): volta a seguir a seleção, que já não existe
  s.selecionar(); await s.mudou(); const b2 = s.botaoSel();
  b2.fire('pointerdown', { pointerType: 'mouse' }); s.recolher(); await s.mudou(); assert.equal(s.botaoSel(), b2);
  await s.soltarNoDoc('pointerup');
  assert.equal(s.botaoSel(), undefined, 'soltou fora: sem seleção, o botão sai');
});

test('FIX-DOCS cartão novo: topo no topo do leitor, inteiro, ligado ao trecho; os outros seguem os grifos; salvo, vai para o grifo', async () => {
  const itens = [{ id: 'p1', id_versao: VER, id_autor: 'a', nome_autor: 'Ori', texto: 'Publicado', estado: 'aberto', publicado_em: '2026-11-01T10:00:00Z', versao_controle: 1, ancora: { pagina: 1, regiao: null, trecho: 'Introdução' }, acoes: { responder: true } }];
  const o = orientador({ itens, post: body => { itens.push({ id: 'novo1', id_versao: VER, id_autor: 'a', nome_autor: 'Ori', texto: body.texto, estado: 'aberto', publicado_em: null, versao_controle: 1, ancora: body.ancora, acoes: { editar: true, publicar: true } }); return { ok: true, status: 200, json: async () => ({ data: { id_comentario: 'novo1', versao_controle: 1 } }) }; } });
  await o.api.load();
  o.m.setGrifos({ folha: o.folha, pagina: 1, itens: [{ key: 'p1', y: .1, h: .02 }] });
  assert.equal(o.ws.style.props['--margem-topo'], '300px', 'a coluna mede onde começa o leitor (cabeçalho só na faixa da barra)');
  // trecho na metade de baixo da página: y = 0,4 (420 px no conteúdo da mesa; a margem mostra 500 px)
  assert.equal(o.api.comentarNaMargem({ pagina: 1, trecho: 'fim da página', regiao: { x: .1, y: .4, largura: .5, altura: .02 } }), true);
  const novo = o.margem.children.find(n => / corr--novo/.test(n.className));
  novo.offsetHeight = 230; o.m.recalcular();
  assert.equal(novo.style.top, '10px', 'topo do cartão = topo do leitor, não a altura do trecho');
  assert.match(novo.className, /corr--fixo/);
  assert.equal(o.margem.style.minHeight, '248px', 'a margem cresce para o cartão caber inteiro (o painel de baixo encolhe)');
  const p1 = o.trilho.children.find(n => n.getAttribute?.('aria-label')?.startsWith('Correção 1'));
  assert.equal(p1.style.top, '120px', 'o cartão existente continua alinhado ao grifo');
  // linha leve do cartão até a altura do trecho
  const elo = o.margem.children.find(n => n.className === 'margem__elo');
  assert.equal(elo.hidden, false); assert.equal(elo.style.top, '240px', 'sai do pé do cartão');
  assert.equal(elo.style.height, '200px', 'termina no meio da linha do trecho (20 + 0,41 × 1000 + 10 de diferença − 240)');
  // rolar o documento move os cartões e a ponta da linha, não o cartão novo
  o.mesa.scrollTop = 100; o.mesa.fire('scroll');
  assert.equal(novo.style.top, '10px'); assert.equal(o.trilho.style.transform, 'translateY(-90px)');
  assert.equal(elo.style.height, '100px');
  o.mesa.scrollTop = 250; o.mesa.fire('scroll');
  assert.deepEqual([elo.hidden, elo.style.top, elo.style.height], [false, '190px', '0px'], 'trecho ao lado do cartão: só o ponto na borda, na altura dele');
  o.mesa.scrollTop = 500; o.mesa.fire('scroll'); assert.equal(elo.hidden, true, 'trecho fora da vista: sem ligação, fica o grifo realçado');
  o.mesa.scrollTop = 0; o.mesa.fire('scroll'); o.margem.clientHeight = o.margem.rect.height = 300; o.m.recalcular();
  assert.equal(elo.hidden, true, 'trecho abaixo da parte visível da margem: sem linha');
  // salvar: o cartão novo sai do topo e o comentário salvo vai para o lugar normal, alinhado ao grifo
  novo.all(n => n.tagName === 'TEXTAREA')[0].value = 'Conclusão sem dados.';
  botao(novo, 'Comentar').fire('click'); for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  assert.equal(o.margem.all(n => / corr--novo/.test(n.className)).length, 0);
  assert.equal(o.margem.style.minHeight, '', 'a margem volta ao tamanho normal'); assert.equal(elo.hidden, true);
  o.mesa.scrollTop = 0;
  o.m.setGrifos({ folha: o.folha, pagina: 1, itens: [{ key: 'p1', y: .1, h: .02 }, { key: 'novo1', y: .4, h: .02 }] });
  const salvo = o.trilho.children.find(n => n.getAttribute?.('aria-label')?.startsWith('Rascunho de correção'));
  assert.ok(salvo, 'o salvo está na faixa dos cartões'); assert.equal(salvo.style.top, '420px', 'alinhado ao grifo');
});

test('FIX-DOCS margem: a roda do mouse sobre a área dos cartões rola o documento; no campo de texto, não', () => {
  const t = montar(); const c = t.cartao('a');
  t.m.setCartoes(new Map([['a', c]])); t.m.setGrifos({ folha: t.folha, pagina: 1, itens: [{ key: 'a', y: .9, h: .02 }] });
  t.mesa.rolagens = [];
  const ev = t.margem.fire('wheel', { deltaY: 120, deltaMode: 0, target: c });
  assert.equal(ev.prevented, true); assert.deepEqual(JSON.parse(JSON.stringify(t.mesa.rolagens)), [{ top: 120, behavior: 'auto' }]);
  const campo = new El('textarea', t.doc); c.appendChild(campo); campo.closest = sel => sel === 'textarea' ? campo : null;
  t.margem.fire('wheel', { deltaY: 120, deltaMode: 0, target: campo }); assert.equal(t.mesa.rolagens.length, 1);
});

test('FIX-DOCS páginas e CSS: cabeçalho da coluna alinhado à barra do leitor; botão posicionado por translate', () => {
  const html = fs.readFileSync('revisao_orientador.html', 'utf8');
  assert.match(html, /<aside class="painel painel--aba painel--alinhado" id="painel-revisao"/);
  const css = fs.readFileSync('public/metis.css', 'utf8');
  assert.match(css, /\.ws\.is-margem \.painel--alinhado > \.painel__head \{[^}]*height: var\(--margem-topo\)/);
  assert.match(css, /\.pdf-selecao, \.pdf-selecao:active \{ transform: none; \}/, 'o :active do .btn não desloca o botão');
  assert.doesNotMatch(css, /\.pdf-selecao[^{]*\{[^}]*transform: translate\(/, 'nenhuma regra do botão posiciona por transform');
});
