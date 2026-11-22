'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/archive.js', 'utf8');
const id = '33333333-3333-4333-8333-333333333333';
class El { constructor(t = 'div') { this.tagName = t; this.children = []; this.listeners = {}; this.textContent = ''; this.hidden = false; this.value = ''; this.disabled = false; }
  append(...x) { this.children.push(...x); } replaceChildren(...x) { this.children = x; } addEventListener(n, f) { this.listeners[n] = f; } focus() {}
  querySelector() { return this.submit ||= new El('button'); } all() { return this.children.flatMap(c => [c, ...c.all()]); } }
const texts = n => [n.textContent, ...n.children.flatMap(texts)];
async function open(detail) {
  const nodes = {}; const get = k => (nodes[k] ||= new El());
  const cliente = { auth: { async getSession() { return { data: { session: { access_token: 't', user: { id: 'u' } } } }; }, onAuthStateChange() {} } };
  const context = vm.createContext({ URLSearchParams, AbortController, setTimeout, clearTimeout,
    window: { metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente }, supabase: { createClient: () => { throw new Error('a página da moldura não cria cliente'); } } },
    document: { getElementById: get, createElement: t => new El(t) },
    fetch: async url => {
      if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'x', supabaseAnon: 'y' }) };
      const data = url.startsWith('/api/archive/search?') ? { items: [{ id, title: 'T' }], page: 1, totalPages: 1, total: 1 }
        : url.endsWith('/file-access') ? { disponivel: false } : detail;
      return { ok: true, status: 200, json: async () => ({ data }) };
    } });
  vm.runInContext(script, context);
  for (let i = 0; i < 8; i++) await new Promise(setImmediate);
  await get('archive-results').all().find(e => e.tagName === 'button').listeners.click();
  for (let i = 0; i < 8; i++) await new Promise(setImmediate);
  return get('archive-detail-content');
}

test('detalhe do acervo (064): nota final, pareceres e comentários por critério, membros só pela função, tudo como texto', async () => {
  const content = await open({ id, title: 'T', evaluation: { nota_final: 7.5, nota_maxima: 10, casas_decimais: 1, membros: [
    { funcao: 'orientador', parecer: '<img src=x onerror=alert(1)>', comentarios: [{ criterio: 'Clareza', comentario: 'Bom' }] },
    { funcao: 'especialista', parecer: null, alterado_pela_coordenacao: true, comentarios: [{ criterio: 'Método', comentario: 'Ajustar' }] }] } });
  const t = texts(content);
  assert.ok(t.includes('Avaliação da banca'));
  assert.ok(t.includes('Nota final: 7,5 de 10,0'));
  assert.ok(t.includes('Orientador') && t.includes('Especialista (texto alterado pela coordenação)'));
  assert.ok(t.includes('<img src=x onerror=alert(1)>'), 'parecer como texto');
  assert.ok(t.includes('Clareza: Bom') && t.includes('Método: Ajustar'));
});

test('detalhe do acervo (064): sem avaliação publicada não mostra a seção', async () => {
  const content = await open({ id, title: 'T', evaluation: null });
  assert.ok(!texts(content).includes('Avaliação da banca'));
});

// Página dentro da moldura: o cliente vem de window.metis; sem cliente ou sem acesso, a página não chama a API.
async function abrirSemApi(metis) {
  const nodes = {}; const get = k => (nodes[k] ||= new El()); const calls = [];
  const context = vm.createContext({ URLSearchParams, AbortController, setTimeout, clearTimeout, window: { metis, supabase: { createClient: () => { throw new Error('não deve criar cliente'); } } },
    document: { getElementById: get, createElement: t => new El(t) }, fetch: async url => { calls.push(url); throw new Error(`inesperado ${url}`); } });
  vm.runInContext(script, context);
  for (let i = 0; i < 8; i++) await new Promise(setImmediate);
  return { get, calls };
}
test('acervo na moldura: sem cliente da moldura explica e não chama a API', async () => {
  const sem = await abrirSemApi({ pronto: Promise.reject(new Error('x')), cliente: null });
  assert.match(sem.get('archive-error').textContent, /Não foi possível iniciar o acervo/);
  const semMoldura = await abrirSemApi(undefined);
  assert.match(semMoldura.get('archive-error').textContent, /Não foi possível iniciar o acervo/);
  assert.equal(sem.calls.length + semMoldura.calls.length, 0);
});
test('acervo na moldura: com "sem acesso" a página não consulta o acervo', async () => {
  const app = await abrirSemApi({ pronto: Promise.resolve({ perfil: {}, menu: [], itens: [], semAcesso: true }), cliente: {} });
  assert.equal(app.calls.length, 0); assert.equal(app.get('archive-error').textContent, '');
});
test('página do acervo: dentro da moldura, sem tema antigo nem topo próprio', () => {
  const html = fs.readFileSync('acervo.html', 'utf8');
  assert.match(html, /<metis-shell atual="acervo" trilha="Acervo">/);
  assert.doesNotMatch(html, /archive\.css|SGTCA|site-header|<main|<script(?![^>]*src=)/);
  for (const id of ['archive-search', 'archive-results', 'archive-detail', 'archive-file-open', 'archive-pdf-canvas']) assert.match(html, new RegExp(`id="${id}"`));
});

// F3-E: filtros com contagem do servidor, gaveta e "Como citar".
const citeLib = require('../public/archive-cite.js');
const searchData = { items: [{ id, title: 'Hortas verticais', year: 2025, area: 'Ciências da Natureza', authors: ['Marina Tavares'], advisor: 'Helena Brandão', abstract: 'Resumo <b>x</b>' }],
  page: 1, totalPages: 1, total: 1,
  facets: { years: [{ value: 2025, count: 1 }, { value: 2024, count: 0 }], areas: [{ value: 'Ciências da Natureza', count: 1 }], advisors: [{ value: 'Helena Brandão', count: 1 }] },
  overall: { total: 214, firstYear: 2019, lastYear: 2025 } };
async function reader(detail = { id, title: 'Hortas verticais', year: 2025, authors: ['Marina Tavares'], advisor: 'Helena Brandão', area: 'Ciências da Natureza', abstract: 'R', keywords: ['a', 'b'] }) {
  const nodes = {}; const get = k => (nodes[k] ||= new El()); const calls = [];
  const cliente = { auth: { async getSession() { return { data: { session: { access_token: 't', user: { id: 'u' } } } }; }, onAuthStateChange() {} } };
  const context = vm.createContext({ URLSearchParams, AbortController, setTimeout, clearTimeout,
    window: { MetisCitacao: citeLib, metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente } },
    document: { getElementById: get, createElement: t => new El(t) },
    fetch: async url => {
      calls.push(url);
      const data = url.startsWith('/api/archive/search?') ? searchData : url.endsWith('/file-access') ? { disponivel: false } : detail;
      return { ok: true, status: 200, json: async () => ({ data }) };
    } });
  vm.runInContext(script, context);
  for (let i = 0; i < 8; i++) await new Promise(setImmediate);
  return { get, calls };
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };

test('acervo (F3-E): a pesquisa usa o servidor, mostra o total geral e as contagens por opção; opção sem trabalhos fica desativada', async () => {
  const app = await reader();
  assert.match(app.calls[0], /^\/api\/archive\/search\?/);
  assert.equal(app.get('archive-summary').textContent, '214 trabalhos de 2019 a 2025');
  const years = app.get('archive-filter-years').children;
  assert.deepEqual(years.map(l => l.children[0].value), ['2025', '2024']);
  assert.deepEqual(years.map(l => l.children[2].textContent), ['1', '0']);
  assert.deepEqual(years.map(l => l.children[0].disabled), [false, true]);
  assert.equal(app.get('archive-advisor-field').hidden, false);
  assert.ok(texts(app.get('archive-results')).includes('Orientação de Helena Brandão'));
  assert.ok(texts(app.get('archive-results')).includes('Resumo <b>x</b>'), 'resumo como texto');
});

test('acervo (F3-E): marcar ano e área pede de novo ao servidor com os filtros repetidos e a ordem; a opção da ordem muda o pedido', async () => {
  const app = await reader();
  const year = app.get('archive-filter-years').children[0].children[0]; year.checked = true; await year.listeners.change(); await flush();
  const area = app.get('archive-filter-areas').children[0].children[0]; area.checked = true; await area.listeners.change(); await flush();
  let q = new URLSearchParams(app.calls.filter(u => u.startsWith('/api/archive/search?')).at(-1).split('?')[1]);
  assert.deepEqual(q.getAll('year'), ['2025']); assert.deepEqual(q.getAll('area'), ['Ciências da Natureza']); assert.equal(q.get('order'), 'ano');
  await app.get('archive-order-titulo').listeners.click(); await flush();
  q = new URLSearchParams(app.calls.filter(u => u.startsWith('/api/archive/search?')).at(-1).split('?')[1]);
  assert.equal(q.get('order'), 'titulo');
  const select = app.get('archive-advisor'); select.value = 'Helena Brandão'; await select.listeners.change(); await flush();
  q = new URLSearchParams(app.calls.filter(u => u.startsWith('/api/archive/search?')).at(-1).split('?')[1]);
  assert.equal(q.get('advisor'), 'Helena Brandão');
  await app.get('archive-clear').listeners.click(); await flush();
  q = new URLSearchParams(app.calls.filter(u => u.startsWith('/api/archive/search?')).at(-1).split('?')[1]);
  assert.deepEqual([q.getAll('year'), q.getAll('area'), q.get('advisor')], [[], [], null]);
});

test('acervo (F3-E): a gaveta abre com os dados do trabalho e "Como citar" em ABNT; Esc e Fechar fecham', async () => {
  const app = await reader();
  const open = app.get('archive-results').all().filter(e => e.tagName === 'button');
  assert.deepEqual(open.map(b => texts(b).join('')), ['Hortas verticais', 'Ler', 'Citar']);
  await open[2].listeners.click(); await flush();
  assert.equal(app.get('archive-detail').hidden, false); assert.equal(app.get('archive-scrim').hidden, false);
  assert.equal(app.get('archive-detail-title').textContent, 'Hortas verticais');
  assert.equal(app.get('archive-cite').hidden, false);
  assert.equal(texts(app.get('archive-cite-text')).join(''), 'TAVARES, Marina. Hortas verticais. Orientação: Helena Brandão. 2025. Trabalho de Conclusão de Ano (Ensino Médio) – TCA 2025. Disponível no Acervo METIS.');
  assert.ok(texts(app.get('archive-detail-content')).includes('Marina Tavares'));
  await app.get('archive-detail').listeners.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(app.get('archive-detail').hidden, true); assert.equal(app.get('archive-scrim').hidden, true);
});

test('acervo (F3-E): copiar a referência usa a área de transferência e avisa', async () => {
  let copied = null;
  const nodes = {}; const get = k => (nodes[k] ||= new El());
  const cliente = { auth: { async getSession() { return { data: { session: { access_token: 't', user: { id: 'u' } } } }; }, onAuthStateChange() {} } };
  const context = vm.createContext({ URLSearchParams, AbortController, setTimeout, clearTimeout, navigator: { clipboard: { writeText: async t => { copied = t; } } },
    window: { MetisCitacao: citeLib, metis: { pronto: Promise.resolve({}), cliente } }, document: { getElementById: get, createElement: t => new El(t) },
    fetch: async url => ({ ok: true, status: 200, json: async () => ({ data: url.startsWith('/api/archive/search?') ? searchData : url.endsWith('/file-access') ? { disponivel: false } : { id, title: 'T', year: 2024, authors: [] } }) }) });
  vm.runInContext(script, context); await flush();
  await get('archive-results').all().find(e => e.tagName === 'button').listeners.click(); await flush();
  await get('archive-cite-copy').listeners.click(); await flush();
  assert.match(copied, /^T\. 2024\. Trabalho de Conclusão de Ano/);
  assert.equal(get('archive-toast').hidden, false);
});

test('acervo (F3-E): a página tem abas, filtros, gaveta e a catalogação dentro do Acervo, sem script embutido', () => {
  const page = fs.readFileSync('acervo.html', 'utf8');
  for (const k of ['acervo-aba-consultar', 'acervo-aba-catalogar', 'acervo-painel-catalogar', 'archive-filter-years', 'archive-filter-areas', 'archive-advisor', 'archive-cite-copy', 'archive-scrim', 'catalog-workspace', 'catalog-action'])
    assert.match(page, new RegExp(`id="${k}"`), k);
  assert.doesNotMatch(page, /<script(?![^>]*src=)|\son[a-z]+=|style=/);
  assert.doesNotMatch(page, /archive-admin\.js/, 'o catálogo só é carregado quando a aba abre');
});
