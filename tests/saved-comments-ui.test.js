'use strict';
// F1-I: comentários salvos junto da caixa de comentário (public/saved-comments.js), num DOM falso mínimo.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');

class Element {
  constructor(tag, doc) { this.tag = tag; this.tagName = tag.toUpperCase(); this.doc = doc; this.value = ''; this.textContent = ''; this.children = []; this.listeners = {}; this.attrs = {}; this.className = ''; this.hidden = false; this.disabled = false; }
  appendChild(n) { this.children.push(n); n.parent = this; return n; }
  replaceChildren() { this.children = []; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k]; }
  addEventListener(k, f) { (this.listeners[k] ||= []).push(f); }
  emit(k, event = {}) { return Promise.all((this.listeners[k] || []).map(f => f({ target: this, preventDefault() {}, stopPropagation() {}, ...event }))); }
  focus() { this.doc.activeElement = this; }
  contains(n) { for (let x = n; x; x = x.parent) if (x === this) return true; return false; }
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
}
const id = n => `${n}`.padStart(8, '0') + '-0000-4000-8000-000000000000';
function setup({ items = [{ id: id(1), texto: 'Falta a fonte desta figura.' }, { id: id(2), texto: 'Revise a concordância verbal.' }, { id: id(3), texto: 'Explique o método escolhido.' }], post, valid = async () => true } = {}) {
  const doc = { activeElement: null, listeners: {}, createElement: tag => new Element(tag, doc), addEventListener(k, f) { this.listeners[k] = f; } };
  const calls = [];
  let rows = items.map(x => ({ ...x }));
  const reply = (data, status = 200) => ({ ok: status < 300, status, json: async () => (status < 300 ? { data } : { error: data }) });
  const window = {};
  vm.runInNewContext(fs.readFileSync('public/saved-comments.js', 'utf8'), { window, document: doc, setTimeout: f => f(), Promise });
  const textarea = new Element('textarea', doc); textarea.maxLength = 2000;
  const slot = new Element('div', doc);
  const api = window.SgtcaSavedComments({ textarea, slot, doc, isSessionValid: valid, request: async (url, options = {}) => {
    calls.push({ url, ...options });
    if (!options.method) return reply({ limite: 30, tamanho_maximo: 300, itens: rows });
    if (post) return post(url, options);
    const body = options.body ? JSON.parse(options.body) : null;
    if (options.method === 'POST') { const same = rows.find(r => r.texto === body.texto); if (same) return reply({ ...same, ja_existia: true }); const row = { id: id(rows.length + 10), texto: body.texto }; rows.unshift(row); return reply({ ...row, ja_existia: false }); }
    if (options.method === 'PUT') { const r = rows.find(x => url.endsWith(x.id)); r.texto = body.texto; return reply({ ...r, ja_existia: true }); }
    if (options.method === 'DELETE') { rows = rows.filter(x => !url.endsWith(x.id)); return reply({ id: url.split('/').at(-1), removido: true }); }
  } });
  const nodes = () => { const out = []; (function walk(n) { out.push(n); n.children.forEach(walk); })(slot); return out; };
  const button = text => nodes().find(n => n.tag === 'button' && (n.textContent === text || n.children.some(c => c.textContent === text)));
  const use = () => nodes().filter(n => n.tag === 'button' && /salvos__usar/.test(n.className));
  const pop = () => nodes().find(n => /salvos__pop/.test(n.className));
  const search = () => nodes().find(n => n.tag === 'input');
  const status = () => nodes().find(n => /salvos__status/.test(n.className)).textContent;
  const tick = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };
  return { api, doc, textarea, slot, calls, nodes, button, use, pop, search, status, tick, get rows() { return rows; } };
}

test('abre o menu, carrega só ao abrir e insere a frase na posição do cursor, com espaço e foco de volta', async () => {
  const a = setup();
  assert.equal(a.calls.length, 0, 'nada é pedido antes de abrir');
  assert.equal(a.pop().hidden, true);
  await a.button('Comentários salvos').emit('click'); await a.tick();
  assert.equal(a.pop().hidden, false); assert.equal(a.button('Comentários salvos').attrs['aria-expanded'], 'true');
  assert.equal(a.calls.length, 1); assert.equal(a.calls[0].url, '/api/saved-comments');
  assert.deepEqual(a.use().map(b => b.textContent), ['Falta a fonte desta figura.', 'Revise a concordância verbal.', 'Explique o método escolhido.']);
  assert.ok(a.nodes().some(n => n.textContent === '3 de 30'));
  a.textarea.value = 'Na figura 2.Veja abaixo.'; a.textarea.selectionStart = a.textarea.selectionEnd = 12;
  await a.use()[0].emit('click');
  assert.equal(a.textarea.value, 'Na figura 2. Falta a fonte desta figura. Veja abaixo.');
  assert.equal(a.textarea.selectionStart, 'Na figura 2. Falta a fonte desta figura.'.length);
  assert.equal(a.doc.activeElement, a.textarea); assert.equal(a.pop().hidden, true);
  // substitui a seleção
  a.textarea.value = 'trocar ISTO aqui'; a.textarea.selectionStart = 7; a.textarea.selectionEnd = 11;
  await a.button('Comentários salvos').emit('click'); await a.tick(); await a.use()[1].emit('click');
  assert.equal(a.textarea.value, 'trocar Revise a concordância verbal. aqui');
  assert.equal(a.calls.length, 1, 'a lista já carregada não é pedida de novo');
});

test('pesquisa sem acento e sem caixa; Enter na busca insere o primeiro resultado; sem resultado mostra aviso', async () => {
  const a = setup(); await a.button('Comentários salvos').emit('click'); await a.tick();
  a.search().value = 'CONCORDANCIA'; await a.search().emit('input');
  assert.deepEqual(a.use().map(b => b.textContent), ['Revise a concordância verbal.']);
  a.search().value = 'nada parecido'; await a.search().emit('input');
  assert.equal(a.use().length, 0); assert.ok(a.nodes().some(n => n.textContent === 'Nenhum comentário salvo com esse texto.'));
  a.search().value = 'método'; await a.search().emit('input');
  await a.search().emit('keydown', { key: 'Enter' });
  assert.equal(a.textarea.value, 'Explique o método escolhido.');
});

test('teclado: setas percorrem as frases a partir da busca e voltam; Esc fecha e devolve o foco ao botão', async () => {
  const a = setup(); await a.button('Comentários salvos').emit('click'); await a.tick();
  assert.equal(a.doc.activeElement, a.search());
  await a.pop().emit('keydown', { key: 'ArrowDown' }); assert.equal(a.doc.activeElement, a.use()[0]);
  await a.pop().emit('keydown', { key: 'ArrowDown' }); assert.equal(a.doc.activeElement, a.use()[1]);
  await a.pop().emit('keydown', { key: 'ArrowDown' }); await a.pop().emit('keydown', { key: 'ArrowDown' }); assert.equal(a.doc.activeElement, a.use()[2], 'para na última');
  await a.pop().emit('keydown', { key: 'ArrowUp' }); assert.equal(a.doc.activeElement, a.use()[1]);
  await a.pop().emit('keydown', { key: 'ArrowUp' }); await a.pop().emit('keydown', { key: 'ArrowUp' }); assert.equal(a.doc.activeElement, a.search(), 'volta para a busca');
  await a.pop().emit('keydown', { key: 'Escape' });
  assert.equal(a.pop().hidden, true); assert.equal(a.doc.activeElement, a.button('Comentários salvos'));
  // clique fora fecha
  await a.button('Comentários salvos').emit('click'); await a.tick();
  a.doc.listeners.pointerdown({ target: new Element('div', a.doc) }); assert.equal(a.pop().hidden, true);
});

test('"Salvar este comentário": guarda o trecho selecionado ou o texto inteiro; repetido e limites dão aviso sem chamar a API', async () => {
  const a = setup();
  await a.button('Salvar este comentário').emit('click');
  assert.match(a.status(), /Escreva o comentário/); assert.equal(a.calls.length, 0);
  a.textarea.value = 'x'.repeat(301); await a.button('Salvar este comentário').emit('click');
  assert.match(a.status(), /até 300 caracteres/); assert.equal(a.calls.length, 0);
  a.textarea.value = 'Começo. Inclua a referência completa. Fim.'; a.textarea.selectionStart = 8; a.textarea.selectionEnd = 37;
  await a.button('Salvar este comentário').emit('click');
  const post = a.calls.find(c => c.method === 'POST'); assert.deepEqual(JSON.parse(post.body), { texto: 'Inclua a referência completa.' });
  assert.match(a.status(), /^Comentário salvo/);
  a.textarea.value = '  Falta a fonte desta figura.\r\n'; a.textarea.selectionStart = a.textarea.selectionEnd = 0;
  await a.button('Salvar este comentário').emit('click');
  assert.equal(JSON.parse(a.calls.filter(c => c.method === 'POST').at(-1).body).texto, 'Falta a fonte desta figura.');
  assert.equal(a.status(), 'Este comentário já estava salvo.');
  await a.button('Comentários salvos').emit('click'); await a.tick();
  assert.equal(a.use()[0].textContent, 'Inclua a referência completa.');
});

test('limite do servidor e sessão encerrada: mensagem do servidor, nada é inserido nem mostrado', async () => {
  const a = setup({ post: async () => ({ ok: false, status: 409, json: async () => ({ error: 'Você já tem 30 comentários salvos. Remova um para guardar outro.' }) }) });
  a.textarea.value = 'Frase nova.'; await a.button('Salvar este comentário').emit('click');
  assert.equal(a.status(), 'Você já tem 30 comentários salvos. Remova um para guardar outro.');
  let alive = true; const b = setup({ valid: async () => alive }); alive = false;
  await b.button('Comentários salvos').emit('click'); await b.tick();
  assert.equal(b.calls.length, 0); assert.equal(b.use().length, 0);
});

test('criar, editar e remover dentro do menu', async () => {
  const a = setup(); await a.button('Comentários salvos').emit('click'); await a.tick();
  await a.button('Novo comentário salvo').emit('click');
  let box = a.nodes().find(n => n.tag === 'textarea'); box.value = 'Use a voz ativa.';
  await a.button('Salvar').emit('click'); await a.tick();
  assert.deepEqual(JSON.parse(a.calls.find(c => c.method === 'POST').body), { texto: 'Use a voz ativa.' });
  assert.equal(a.use()[0].textContent, 'Use a voz ativa.'); assert.equal(a.status(), 'Comentário salvo.');
  const edit = a.nodes().filter(n => n.attrs['aria-label'] === 'Editar comentário salvo')[1];
  await edit.emit('click'); box = a.nodes().find(n => n.tag === 'textarea'); assert.equal(box.value, 'Falta a fonte desta figura.');
  box.value = 'Falta a fonte desta figura (autor, ano).'; await a.button('Salvar').emit('click'); await a.tick();
  const put = a.calls.find(c => c.method === 'PUT'); assert.match(put.url, new RegExp(`/api/saved-comments/${id(1)}$`));
  assert.ok(a.use().some(b => b.textContent === 'Falta a fonte desta figura (autor, ano).'));
  const del = a.nodes().filter(n => n.attrs['aria-label'] === 'Remover comentário salvo')[0];
  await del.emit('click'); assert.ok(a.nodes().some(n => n.textContent === 'Remover este comentário salvo?'));
  await a.button('Remover').emit('click'); await a.tick();
  assert.equal(a.calls.filter(c => c.method === 'DELETE').length, 1);
  assert.equal(a.use().some(b => b.textContent === 'Use a voz ativa.'), false); assert.equal(a.status(), 'Comentário salvo removido.');
});

test('caixa bloqueada não recebe inserção; clear esquece a lista e fecha', async () => {
  const a = setup(); await a.button('Comentários salvos').emit('click'); await a.tick();
  a.textarea.disabled = true; await a.use()[0].emit('click');
  assert.equal(a.textarea.value, ''); assert.match(a.status(), /bloqueada/);
  a.api.clear(); assert.equal(a.pop().hidden, true); assert.equal(a.use().length, 0);
  a.textarea.disabled = false; await a.button('Comentários salvos').emit('click'); await a.tick();
  assert.equal(a.calls.filter(c => !c.method).length, 2, 'depois de clear a lista é pedida de novo');
});
