'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/board-evaluation.js', 'utf8');
const boardId = '22222222-2222-4222-8222-222222222222';
class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.textContent = ''; this.hidden = false; this.value = ''; this.disabled = false; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  emit(name, event = {}) { return this.listeners[name]?.(event); }
  focus() {}
}
const base = (extra = {}) => ({ estado: 'nao_iniciada', versao_controle: 0, parecer: null, nota_maxima: 10, casas_decimais: 1, nota_calculada: null, avaliacao_fim: null, confirmada_em: null,
  criterios: [{ ordem: 1, nome: '<b>Clareza</b>', descricao: null, peso: 2, nota_maxima: 10 }, { ordem: 2, nome: 'Método', descricao: 'Descrição', peso: 3, nota_maxima: 5 }], notas: [], ...extra });
function setup({ initial = base(), search = `?banca=${boardId}`, status = 200, responses = [] } = {}, extra = {}) {
  const ids = ['eval-error', 'eval-status', 'eval-panel', 'eval-form', 'eval-criteria', 'eval-opinion', 'eval-save', 'eval-confirm', 'eval-confirm-box',
    'eval-state', 'eval-meta', 'eval-confirm-yes', 'eval-confirm-no'];
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
  nodes['eval-panel'].hidden = true; nodes['eval-confirm-box'].hidden = true; nodes['eval-error'].hidden = true;
  const calls = []; let n = 0; let listener;
  const session = { access_token: 'synthetic-token', user: { id: 'member' } };
  const client = { auth: { async getSession() { return { data: { session } }; }, onAuthStateChange(fn) { listener = fn; } } };
  let clientsCreated = 0;
  const metis = Object.hasOwn(extra, 'metis') ? extra.metis : { pronto: Promise.resolve({ perfil: { nome: 'Avaliadora' }, menu: [], itens: [] }), cliente: client };
  const context = vm.createContext({
    window: { supabase: { createClient: () => { clientsCreated++; return client; } }, metis, location: { search }, addEventListener() {} },
    document: { getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    URLSearchParams, AbortController, setTimeout, clearTimeout,
    crypto: { randomUUID: () => `00000000-0000-4000-8000-00000000000${++n}` },
    fetch: async (path, options = {}) => {
      calls.push({ path, options });
      if (path === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'http://local', supabaseAnon: 'synthetic' }) };
      if (status !== 200) return { ok: false, status, json: async () => ({ code: 'X' }) };
      const next = responses.shift();
      return { ok: true, status: 200, json: async () => ({ data: next || initial }) };
    },
  });
  vm.runInContext(script, context);
  return { nodes, calls, clients: () => clientsCreated, ready: context.window.sgtcaBoardEvaluationReady, logout() { listener('SIGNED_OUT', null); } };
}
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
const criteria = app => app.nodes['eval-criteria'].children;
const input = (app, i) => criteria(app)[i].children.at(-1).children[0].children[1];

test('carrega a avaliação com Bearer, mostra critérios como texto e limita a faixa', async () => {
  const app = setup(); await app.ready;
  const get = app.calls.find(c => c.path === `/api/board/${boardId}/evaluation`);
  assert.equal(get.options.headers.Authorization, 'Bearer synthetic-token');
  assert.equal(get.options.cache, 'no-store');
  assert.equal(app.nodes['eval-panel'].hidden, false);
  assert.equal(criteria(app).length, 2);
  assert.equal(criteria(app)[0].children[0].textContent, '1. <b>Clareza</b>');
  assert.equal(input(app, 0).max, '10'); assert.equal(input(app, 1).max, '5');
  assert.equal(app.nodes['eval-confirm'].disabled, true);
});

test('banca inválida na URL não chama a API de avaliação', async () => {
  const app = setup({ search: '?banca=nao-e-uuid' }); await app.ready;
  assert.equal(app.calls.length, 0);
  assert.ok(app.nodes['eval-error'].textContent);
});

test('salvar envia notas, versão esperada e chave nova; nota fora da faixa não sai do navegador', async () => {
  const saved = base({ estado: 'rascunho', versao_controle: 1, notas: [{ ordem: 1, nota: 8, comentario: null }, { ordem: 2, nota: 4.5, comentario: 'ok' }] });
  const app = setup({ responses: [base(), saved] }); await app.ready;
  input(app, 0).value = '8'; input(app, 1).value = '5.5';
  app.nodes['eval-form'].emit('submit', { preventDefault() {} }); await settle();
  assert.ok(app.nodes['eval-error'].textContent);
  assert.equal(app.calls.filter(c => c.options.method === 'PUT').length, 0);
  app.nodes['eval-error'].textContent = ''; input(app, 1).value = '4.5';
  app.nodes['eval-form'].emit('submit', { preventDefault() {} }); await settle();
  const put = app.calls.find(c => c.options.method === 'PUT');
  const body = JSON.parse(put.options.body);
  assert.deepEqual(body.notas, [{ ordem: 1, nota: 8 }, { ordem: 2, nota: 4.5 }]);
  assert.equal(body.versao_esperada, 0);
  assert.match(body.id_requisicao, /^[0-9a-f-]{36}$/);
  assert.equal(app.nodes['eval-status'].textContent, 'Rascunho salvo.');
  assert.equal(app.nodes['eval-confirm'].disabled, false);
});

test('confirmar exige o segundo passo e, depois de confirmada, os campos ficam bloqueados', async () => {
  const draft = base({ estado: 'rascunho', versao_controle: 2, notas: [{ ordem: 1, nota: 8, comentario: null }, { ordem: 2, nota: 5, comentario: null }] });
  const done = { ...draft, estado: 'confirmada', versao_controle: 3, confirmada_em: '2026-11-05T10:00:00Z' };
  const app = setup({ initial: draft, responses: [draft, done] }); await app.ready;
  app.nodes['eval-confirm'].emit('click');
  assert.equal(app.nodes['eval-confirm-box'].hidden, false);
  assert.equal(app.calls.filter(c => c.options.method === 'POST').length, 0);
  app.nodes['eval-confirm-yes'].emit('click'); await settle();
  const post = app.calls.find(c => c.options.method === 'POST');
  assert.equal(JSON.parse(post.options.body).versao_esperada, 2);
  assert.equal(input(app, 0).disabled, true);
  assert.equal(app.nodes['eval-save'].disabled, true);
  assert.equal(app.nodes['eval-state'].textContent, 'Confirmada');
});

test('403 e logout apagam os dados privados da tela', async () => {
  const denied = setup({ status: 403 }); await denied.ready;
  assert.equal(denied.nodes['eval-panel'].hidden, true);
  assert.equal(criteria(denied).length, 0);
  const app = setup({ initial: base({ estado: 'rascunho', versao_controle: 1, parecer: 'Segredo', notas: [{ ordem: 1, nota: 8, comentario: null }] }) });
  await app.ready; app.logout();
  assert.equal(app.nodes['eval-panel'].hidden, true);
  assert.equal(app.nodes['eval-opinion'].value, '');
  assert.equal(criteria(app).length, 0);
});

test('na moldura: usa o cliente de window.metis; não busca /api/config nem cria outro cliente', async () => {
  const app = setup(); await app.ready;
  assert.equal(app.clients(), 0);
  assert.equal(app.calls.some(c => c.path === '/api/config'), false);
  assert.equal(app.calls.some(c => c.path === `/api/board/${boardId}/evaluation`), true);
});

test('sem o cliente da moldura a página explica e não chama a API', async () => {
  const semCliente = setup({}, { metis: { pronto: Promise.reject(new Error('x')), cliente: null } }); await semCliente.ready;
  assert.match(semCliente.nodes['eval-error'].textContent, /Não foi possível iniciar/);
  const semMoldura = setup({}, { metis: undefined }); await semMoldura.ready;
  assert.match(semMoldura.nodes['eval-error'].textContent, /Não foi possível iniciar/);
  assert.equal(semCliente.calls.length + semMoldura.calls.length, 0);
});

test('com "sem acesso" da moldura a página não chama a API de avaliação', async () => {
  const app = setup({}, { metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [], semAcesso: true }), cliente: {} } }); await app.ready;
  assert.equal(app.calls.length, 0);
  assert.equal(app.nodes['eval-error'].textContent, '');
});

test('confirmação em diálogo: Voltar, Esc e clique no fundo fecham sem enviar nada', async () => {
  const draft = base({ estado: 'rascunho', versao_controle: 2, notas: [{ ordem: 1, nota: 8, comentario: null }, { ordem: 2, nota: 5, comentario: null }] });
  const app = setup({ initial: draft }); await app.ready;
  const box = app.nodes['eval-confirm-box'];
  for (const close of [() => app.nodes['eval-confirm-no'].emit('click'), () => box.emit('keydown', { key: 'Escape', preventDefault() {} }), () => box.emit('click', { target: box })]) {
    app.nodes['eval-confirm'].emit('click');
    assert.equal(box.hidden, false);
    close();
    assert.equal(box.hidden, true);
  }
  assert.equal(app.calls.filter(c => c.options?.method === 'POST').length, 0);
});

test('página: dentro da moldura, sem tema antigo nem topo próprio; o envio continua por formulário', () => {
  const html = fs.readFileSync('avaliacao_banca.html', 'utf8');
  assert.match(html, /<metis-shell atual="" trilha="Minhas bancas \/ Avaliação">/);
  assert.doesNotMatch(html, /my-boards\.css|board-evaluation\.css|SGTCA|site-header|<main|<script(?![^>]*src=)/);
  assert.match(html, /<form id="eval-form"/); assert.match(html, /id="eval-confirm-box" class="scrim"/);
});
