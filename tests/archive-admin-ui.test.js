'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/archive-admin.js', 'utf8');
const html = fs.readFileSync('acervo.html', 'utf8');
const itemId = '33333333-3333-4333-8333-333333333333';
class El {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.hidden = false; this.disabled = false; this.value = ''; this.checked = false; this.className = ''; this.elements = {}; this.dataset = {}; }
  append(...x) { this.children.push(...x); } replaceChildren(...x) { this.children = x; }
  addEventListener(n, f) { this.listeners[n] = f; } async emit(n, e = {}) { return this.listeners[n]?.({ preventDefault() {}, currentTarget: this, ...e }); }
  querySelectorAll() { const all = []; const walk = n => { for (const c of n.children) { if (c.tagName === 'button') all.push(c); walk(c); } }; walk(this); return all; }
  focus() {} reset() {} reportValidity() { return true; } setAttribute() {}
}
const texts = n => [n.textContent, ...n.children.flatMap(texts)];
function setup(items, ready = null, metisOverride = undefined) {
  const nodes = {}; const get = id => (nodes[id] ||= new El());
  for (const id of ['catalog-workspace', 'catalog-error', 'catalog-batch-preview', 'catalog-files', 'catalog-pagination', 'catalog-action', 'catalog-action-publish', 'catalog-action-confirm-label']) get(id).hidden = true;
  get('catalog-filter').elements = {};
  const calls = []; let state = { items, ready };
  const session = { access_token: 't', user: { id: 'coord' } };
  const client = { auth: { async getSession() { return { data: { session } }; }, onAuthStateChange() {} } };
  let clientsCreated = 0;
  // acervo.html está dentro da moldura: o cliente vem de window.metis (a moldura já buscou /api/config).
  const metis = metisOverride !== undefined ? metisOverride.metis : { pronto: Promise.resolve({ perfil: { nome: 'Coordenação' }, menu: [], itens: [] }), cliente: client };
  const context = vm.createContext({
    window: { metis, supabase: { createClient: () => { clientsCreated++; return client; } } },
    document: { getElementById: get, createElement: t => new El(t) },
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' }, URLSearchParams, AbortController, setTimeout, clearTimeout,
    FormData: class { constructor() { this.v = {}; } get(k) { return this.v[k] ?? ''; } },
    fetch: async (url, opts = {}) => {
      calls.push({ url, opts });
      if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'x', supabaseAnon: 'y' }) };
      if (url.startsWith('/api/archive/administration/ready?')) return { ok: true, status: 200, json: async () => ({ data: state.ready || { items: [], page: 1, totalPages: 0, total: 0 } }) };
      if (url.startsWith('/api/archive/administration?')) return { ok: true, status: 200, json: async () => ({ data: { items: state.items, page: 1, totalPages: 1, total: state.items.length } }) };
      return { ok: true, status: 200, json: async () => ({ data: { id: itemId } }) };
    },
  });
  vm.runInContext(script, context);
  return { nodes, get, calls, clients: () => clientsCreated, setItems: x => { state.items = x; } };
}
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };
const item = (state, extra = {}) => ({ id: itemId, title: 'Trabalho <b>antigo</b>', year: 2015, theme: 'Tema', state, hasFile: true, authors: ['Ana'], advisor: 'Bruno', ...extra });

test('página: filtro por estado e painel de ação com confirmação EXCLUIR', () => {
  assert.match(html, /name="state"/); assert.match(html, /value="excluido"/); assert.match(html, /Digite EXCLUIR para confirmar/);
  assert.doesNotMatch(html, /<script(?![^>]*src=)/);
});

test('botões por estado: rascunho, publicado, retirado e excluído', async () => {
  for (const [st, expected] of [['rascunho', ['Editar rascunho', 'Arquivo PDF', 'Publicar', 'Excluir de vez']],
    ['publicado', ['Substituir PDF', 'Retirar do acervo', 'Excluir de vez']], ['retirado', ['Editar', 'Arquivo PDF', 'Republicar', 'Excluir de vez']], ['excluido', []]]) {
    const app = setup([item(st)]); await settle();
    const labels = app.get('catalog-list').querySelectorAll().map(b => b.textContent);
    assert.deepEqual(labels, expected, st);
    assert.ok(texts(app.get('catalog-list')).includes('Trabalho <b>antigo</b>'), 'título como texto');
  }
});

test('126: com menos de duas avaliações, a opção de exibir a avaliação fica desativada, com o motivo, e não é enviada', async () => {
  for (const [status, disabled, phrase] of [['um_avaliador', true, /Só uma pessoa da banca avaliou/], ['sem_avaliacao', true, /não tem uma avaliação de banca completa/], ['disponivel', false, null], [undefined, false, null]]) {
    const app = setup([item('rascunho', { origin: 'sgtca', evaluationStatus: status })]); await settle();
    await app.get('catalog-list').querySelectorAll().find(b => b.textContent === 'Publicar').emit('click');
    const box = app.get('catalog-action-evaluation'), why = app.get('catalog-action-evaluation-why');
    assert.equal(box.disabled, disabled, status); assert.equal(box.checked, !disabled); assert.equal(why.hidden, !disabled);
    if (phrase) assert.match(why.textContent, phrase); else assert.equal(why.textContent, '');
    app.get('catalog-action-reason').value = 'Autorização arquivada na secretaria';
    await app.get('catalog-action-go').emit('click'); await settle();
    assert.equal(JSON.parse(app.calls.find(c => c.url.endsWith('/publish')).opts.body).showEvaluation, !disabled);
  }
});

test('publicar envia autoria/orientação e motivo; excluir exige digitar EXCLUIR', async () => {
  const app = setup([item('rascunho')]); await settle();
  const buttons = () => app.get('catalog-list').querySelectorAll();
  await buttons().find(b => b.textContent === 'Publicar').emit('click');
  assert.equal(app.get('catalog-action').hidden, false); assert.equal(app.get('catalog-action-publish').hidden, false);
  app.get('catalog-action-authors').checked = true; app.get('catalog-action-reason').value = 'Autorização arquivada na secretaria';
  await app.get('catalog-action-go').emit('click'); await settle();
  const post = app.calls.find(c => c.url.endsWith('/publish'));
  assert.equal(post.url, `/api/archive/administration/${itemId}/publish`);
  assert.deepEqual(JSON.parse(post.opts.body), { showAuthors: true, showAdvisor: false, showEvaluation: false, reason: 'Autorização arquivada na secretaria' });
  assert.equal(app.get('catalog-action').hidden, true);
  await buttons().find(b => b.textContent === 'Excluir de vez').emit('click');
  assert.equal(app.get('catalog-action-confirm-label').hidden, false);
  app.get('catalog-action-reason').value = 'Registro duplicado no acervo'; app.get('catalog-action-confirm').value = 'excluir';
  await app.get('catalog-action-go').emit('click'); await settle();
  assert.equal(app.calls.filter(c => c.url.endsWith('/delete')).length, 0, 'sem EXCLUIR exato não envia');
  assert.match(app.get('catalog-action-error').textContent, /digite EXCLUIR/); // com o diálogo aberto, o erro aparece dentro dele
  app.get('catalog-action-confirm').value = 'EXCLUIR';
  await app.get('catalog-action-go').emit('click'); await settle();
  assert.deepEqual(JSON.parse(app.calls.find(c => c.url.endsWith('/delete')).opts.body), { reason: 'Registro duplicado no acervo', confirmation: 'EXCLUIR' });
});

test('motivo curto não envia; retirar envia só o motivo', async () => {
  const app = setup([item('publicado')]); await settle();
  await app.get('catalog-list').querySelectorAll().find(b => b.textContent === 'Retirar do acervo').emit('click');
  app.get('catalog-action-reason').value = 'curto';
  await app.get('catalog-action-go').emit('click'); await settle();
  assert.equal(app.calls.filter(c => c.url.endsWith('/withdraw')).length, 0);
  app.get('catalog-action-reason').value = 'Pedido formal do autor';
  await app.get('catalog-action-go').emit('click'); await settle();
  assert.deepEqual(JSON.parse(app.calls.find(c => c.url.endsWith('/withdraw')).opts.body), { reason: 'Pedido formal do autor' });
});

test('prontos para o acervo (062): lista como texto, preparar por projeto e copiar a versão final do item do sistema', async () => {
  const projectId = '44444444-4444-4444-8444-444444444444';
  const ready = { items: [{ projectId, title: '<i>TCA</i>', student: 'Ana', advisor: 'Bruno', year: 2026, finalVersion: 3 }], page: 1, totalPages: 1, total: 1 };
  const sys = item('rascunho', { origin: 'sgtca', consent: 'autoriza', hasFile: false, sourceReference: `SGTCA-${itemId}`, withdrawalRequestedFor: '2026-11-09T03:00:00Z' });
  const app = setup([sys], ready); await settle();
  const row = app.get('catalog-ready-list').children[0];
  assert.ok(texts(row).includes('<i>TCA</i>')); assert.ok(texts(row).some(t => /Ana · orientação: Bruno · 2026 · versão final 3/.test(t)));
  assert.match(app.get('catalog-ready-status').textContent, /1 TCA pronto/);
  await row.children.find(c => c.tagName === 'button').emit('click'); await settle();
  assert.ok(app.calls.some(c => c.url === `/api/archive/administration/ready/${projectId}/prepare` && c.opts.method === 'POST'));
  const card = app.get('catalog-list').children[0];
  assert.ok(texts(card).some(t => /TCA do sistema · autorização do aluno: autoriza/.test(t)));
  assert.ok(!texts(card).some(t => /Referência de origem/.test(t)));
  assert.ok(texts(card).some(t => /O autor pediu a retirada: vale a partir de 09\/11\/2026,? 00:00/.test(t)));
  const copy = app.get('catalog-list').querySelectorAll().find(b => b.textContent === 'Copiar versão final');
  await copy.emit('click'); await settle();
  const call = app.calls.find(c => c.url.endsWith('/files/copy-final'));
  assert.equal(call.opts.method, 'POST'); assert.deepEqual(JSON.parse(call.opts.body), { id_requisicao: '11111111-1111-4111-8111-111111111111' });
  // item histórico não ganha o botão
  const hist = setup([item('rascunho')]); await settle();
  assert.ok(!hist.get('catalog-list').querySelectorAll().some(b => b.textContent === 'Copiar versão final'));
  assert.match(html, /name="origin"/); assert.match(html, /Prontos para o acervo/);
});

test('na moldura: usa o cliente de window.metis; não busca /api/config nem cria outro cliente', async () => {
  const app = setup([item('rascunho')]); await settle();
  assert.equal(app.clients(), 0);
  assert.equal(app.calls.some(c => c.url === '/api/config'), false);
  assert.equal(app.calls.some(c => c.url.startsWith('/api/archive/administration?')), true);
});

test('sem o cliente da moldura a página explica e não chama a API', async () => {
  const sem = setup([], null, { metis: { pronto: Promise.reject(new Error('x')), cliente: null } }); await settle();
  assert.match(sem.get('catalog-error').textContent, /Não foi possível iniciar a catalogação/);
  const semMoldura = setup([], null, { metis: undefined }); await settle();
  assert.match(semMoldura.get('catalog-error').textContent, /Não foi possível iniciar a catalogação/);
  assert.equal(sem.calls.length + semMoldura.calls.length, 0);
});

test('com "sem acesso" da moldura a página não chama a API do catálogo', async () => {
  const app = setup([item('rascunho')], null, { metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [], semAcesso: true }), cliente: {} } }); await settle();
  assert.equal(app.calls.length, 0);
  assert.equal(app.get('catalog-error').textContent, '');
});

test('diálogo de ação: Esc e clique no fundo cancelam sem enviar; durante a operação não fecham', async () => {
  const app = setup([item('publicado')]); await settle();
  const dialog = app.get('catalog-action');
  const retirar = () => app.get('catalog-list').querySelectorAll().find(b => b.textContent === 'Retirar do acervo').emit('click');
  await retirar(); assert.equal(dialog.hidden, false);
  await dialog.emit('keydown', { key: 'Escape' }); assert.equal(dialog.hidden, true);
  await retirar(); assert.equal(dialog.hidden, false);
  await dialog.emit('click', { target: dialog }); assert.equal(dialog.hidden, true);
  assert.equal(app.calls.filter(c => c.opts?.method === 'POST').length, 0);
  assert.equal(app.get('catalog-action-go').className, 'btn btn--primary');
  await app.get('catalog-list').querySelectorAll().find(b => b.textContent === 'Excluir de vez').emit('click');
  assert.equal(app.get('catalog-action-go').className, 'btn btn--danger');
});

test('página: dentro da moldura, sem tema antigo nem topo próprio; ação em diálogo', () => {
  assert.match(html, /<metis-shell atual="acervo" trilha="Acervo">/);
  assert.doesNotMatch(html, /archive-admin\.css|SGTCA|site-header|<main|<script(?![^>]*src=)/);
  assert.match(html, /id="catalog-action" class="scrim"/);
});
