'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/archive-tabs.js', 'utf8');
class El { constructor(t = 'div') { this.tagName = t; this.attrs = {}; this.listeners = {}; this.hidden = false; this.children = []; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(n, f) { this.listeners[n] = f; } focus() { this.focused = true; } append(...x) { this.children.push(...x); } }

async function page({ pathname = '/archive', hash = '', ready }) {
  const nodes = {}; const get = k => (nodes[k] ||= new El());
  const scripts = []; const urls = [];
  const document = { getElementById: get, createElement: t => new El(t), body: { append: s => scripts.push(s.src) } };
  const window = { location: { pathname, search: '', hash }, history: { replaceState: (_a, _b, u) => urls.push(u), pushState: (_a, _b, u) => urls.push(u) }, metis: { pronto: Promise.resolve(ready) } };
  vm.runInContext(script, vm.createContext({ document, window }));
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  return { get, scripts, urls };
}
const coord = { perfil: {}, menu: [{ id: 'principal', itens: [{ id: 'acervo' }, { id: 'catalogacao' }] }], itens: [] };
const aluno = { perfil: {}, menu: [{ id: 'principal', itens: [{ id: 'acervo' }] }], itens: [] };

test('abas do Acervo: quem não cataloga vê só Consultar e o script do catálogo nunca é carregado, nem pelo endereço /archive-admin', async () => {
  for (const [pathname, hash] of [['/archive', ''], ['/archive-admin', ''], ['/archive', '#catalogar']]) {
    const p = await page({ pathname, hash, ready: aluno });
    assert.equal(p.get('acervo-aba-catalogar').hidden, true);
    assert.equal(p.get('acervo-painel-consultar').hidden, false);
    assert.equal(p.get('acervo-painel-catalogar').hidden, true);
    assert.deepEqual(p.scripts, []);
  }
});

test('abas do Acervo: quem cataloga vê a aba; o catálogo só carrega ao abrir e uma vez só', async () => {
  const p = await page({ ready: coord });
  assert.equal(p.get('acervo-aba-catalogar').hidden, false);
  assert.deepEqual(p.scripts, []);
  await p.get('acervo-aba-catalogar').listeners.click();
  assert.equal(p.get('acervo-painel-catalogar').hidden, false); assert.equal(p.get('acervo-painel-consultar').hidden, true);
  assert.equal(p.get('acervo-aba-catalogar').getAttribute('aria-selected'), 'true');
  await p.get('acervo-aba-consultar').listeners.click(); await p.get('acervo-aba-catalogar').listeners.click();
  assert.deepEqual(p.scripts, ['/assets/archive-admin.js']);
});

test('abas do Acervo: /archive-admin e #catalogar abrem direto na aba para quem cataloga; o menu de itens também libera', async () => {
  for (const [pathname, hash] of [['/archive-admin', ''], ['/archive', '#catalogar']]) {
    const p = await page({ pathname, hash, ready: coord });
    assert.equal(p.get('acervo-painel-catalogar').hidden, false);
    assert.deepEqual(p.scripts, ['/assets/archive-admin.js']);
  }
  const p = await page({ ready: { perfil: {}, menu: [], itens: [{ id: 'archive-catalog' }] } });
  assert.equal(p.get('acervo-aba-catalogar').hidden, false);
});

test('abas do Acervo: setas do teclado trocam de aba só entre as visíveis', async () => {
  const p = await page({ ready: coord });
  let prevented = false;
  await p.get('acervo-aba-consultar').listeners.keydown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
  assert.ok(prevented); assert.equal(p.get('acervo-aba-catalogar').getAttribute('aria-selected'), 'true'); assert.equal(p.get('acervo-aba-catalogar').focused, true);
  const q = await page({ ready: aluno });
  await q.get('acervo-aba-consultar').listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(q.get('acervo-painel-catalogar').hidden, true);
});
