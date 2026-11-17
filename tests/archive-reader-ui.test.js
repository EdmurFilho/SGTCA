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
      const data = url.startsWith('/api/archive?') ? { items: [{ id, title: 'T' }], page: 1, totalPages: 1, total: 1 }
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
