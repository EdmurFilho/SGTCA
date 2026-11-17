'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/archived-messages.js', 'utf8');
const html = fs.readFileSync('mensagens_arquivadas.html', 'utf8');
const projectId = '33333333-3333-4333-8333-333333333333';
class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.hidden = false; this.disabled = false; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  emit(name, event = {}) { return this.listeners[name]?.(event); }
  focus() {}
}
const texts = n => [n.textContent, ...n.children.flatMap(texts)];
const msg = (n, conteudo) => ({ id: `m${n}`, id_versao: null, conteudo, criado_em: '2026-11-05T12:00:00Z', ordem_canal: String(n), autor: { nome: 'Aluno', funcao: 'aluno' } });
const page = (mensagens, cursor = null, extra = {}) => ({ id_projeto: projectId, trocas: [{ id: 't', trocado_em: '2026-11-05T13:00:00Z', orientador_anterior: 'Ana', orientador_novo: 'Bruno', justificativa: 'Pedido' }], mensagens, cursor_anterior: cursor, ...extra });
function setup({ search = `?project=${projectId}`, status = 200, responses = [], metis = 'ok' } = {}) {
  const ids = ['arc-error', 'arc-status', 'arc-panel', 'arc-changes-panel', 'arc-older', 'arc-changes', 'arc-messages'];
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
  nodes['arc-panel'].hidden = true; nodes['arc-changes-panel'].hidden = true; nodes['arc-error'].hidden = true;
  const calls = []; let listener;
  const session = { access_token: 'synthetic-token', user: { id: 'coord' } };
  const client = { auth: { async getSession() { return { data: { session } }; }, onAuthStateChange(fn) { listener = fn; } } };
  let created = 0;
  // Dentro da moldura: window.metis traz o cliente e a promessa `pronto`; a página não cria cliente nem busca /api/config.
  const window = { supabase: { createClient: () => { created++; return client; } }, location: { search }, addEventListener() {} };
  if (metis === 'ok') window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente: client };
  if (metis === 'falha') { const pronto = Promise.reject(new Error('menu')); pronto.catch(() => {}); window.metis = { pronto, cliente: client }; }
  if (metis === 'sem-cliente') window.metis = { pronto: Promise.resolve({}), cliente: null };
  if (metis === 'sem-acesso') window.metis = { pronto: Promise.resolve({ semAcesso: true }), cliente: client };
  const context = vm.createContext({
    window,
    document: { getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    URLSearchParams,
    fetch: async (path, options = {}) => {
      calls.push({ path, options });
      if (path === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'http://local', supabaseAnon: 'synthetic' }) };
      if (status !== 200) return { ok: false, status, json: async () => ({ code: 'X', error: 'Este projeto não tem mensagens arquivadas.' }) };
      return { ok: true, status: 200, json: async () => ({ data: responses.shift() }) };
    },
  });
  vm.runInContext(script, context);
  return { nodes, calls, created: () => created, ready: context.window.sgtcaArchivedMessagesReady, logout() { listener('SIGNED_OUT', null); } };
}
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };

test('página usa script externo, regiões de status e aviso de auditoria', () => {
  assert.doesNotMatch(html, /<script(?![^>]*src=)/); assert.match(html, /role="alert"/); assert.match(html, /role="status"/);
  assert.match(html, /registrada na auditoria/);
});

test('carrega com Bearer e no-store, mostra trocas e mensagens como texto e pagina para trás', async () => {
  const app = setup({ responses: [page([msg(3, '<img src=x>'), msg(4, 'Quarta')], '3'), page([msg(1, 'Primeira')], null)] });
  await app.ready;
  const get = app.calls.find(c => c.path.startsWith('/api/campaigns/projects/'));
  assert.equal(get.path, `/api/campaigns/projects/${projectId}/archived-messages?limit=30`);
  assert.equal(get.options.headers.Authorization, 'Bearer synthetic-token'); assert.equal(get.options.cache, 'no-store');
  assert.equal(app.nodes['arc-panel'].hidden, false); assert.equal(app.nodes['arc-older'].hidden, false);
  assert.ok(texts(app.nodes['arc-messages']).includes('<img src=x>'), 'conteúdo inserido como texto');
  assert.ok(texts(app.nodes['arc-changes']).some(t => /Ana → Bruno/.test(t)));
  await app.nodes['arc-older'].emit('click'); await settle();
  assert.equal(app.calls.at(-1).path, `/api/campaigns/projects/${projectId}/archived-messages?limit=30&before=3`);
  assert.deepEqual(app.nodes['arc-messages'].children.map(c => c.children[1].textContent), ['Primeira', '<img src=x>', 'Quarta']);
  assert.equal(app.nodes['arc-older'].hidden, true);
});

test('projeto inválido não chama a API; resposta de outro projeto é rejeitada', async () => {
  const bad = setup({ search: '?project=x' }); await bad.ready;
  assert.equal(bad.calls.length, 0); assert.match(bad.nodes['arc-error'].textContent, /Projeto inválido/);
  const other = setup({ responses: [page([], null, { id_projeto: '44444444-4444-4444-8444-444444444444' })] }); await other.ready;
  assert.match(other.nodes['arc-error'].textContent, /incompleta/); assert.equal(other.nodes['arc-panel'].hidden, true);
});

test('403 limpa e informa; 409 mostra a mensagem do servidor; logout limpa o conteúdo', async () => {
  const forbidden = setup({ status: 403 }); await forbidden.ready;
  assert.match(forbidden.nodes['arc-error'].textContent, /não pode consultar/);
  const conflict = setup({ status: 409 }); await conflict.ready;
  assert.match(conflict.nodes['arc-error'].textContent, /não tem mensagens arquivadas/);
  const app = setup({ responses: [page([msg(1, 'Sigilo')])] }); await app.ready;
  app.logout();
  assert.equal(app.nodes['arc-messages'].children.length, 0); assert.equal(app.nodes['arc-panel'].hidden, true);
});

test('na moldura: usa o cliente de window.metis, sem /api/config nem outro cliente; menu indisponível não impede', async () => {
  const app = setup({ responses: [page([msg(1, 'Primeira')])] }); await app.ready;
  assert.equal(app.created(), 0);
  assert.ok(!app.calls.some(c => c.path === '/api/config'));
  assert.equal(app.nodes['arc-panel'].hidden, false);
  const falha = setup({ metis: 'falha', responses: [page([msg(1, 'Primeira')])] }); await falha.ready;
  assert.equal(falha.nodes['arc-panel'].hidden, false);
});

test('na moldura: sem cliente ou sem moldura mostra erro em frase; semAcesso não chama a API', async () => {
  for (const metis of ['sem-cliente', null]) {
    const app = setup({ metis }); await app.ready;
    assert.equal(app.calls.length, 0); assert.match(app.nodes['arc-error'].textContent, /Atualize para tentar de novo/);
  }
  const semAcesso = setup({ metis: 'sem-acesso' }); await semAcesso.ready;
  assert.equal(semAcesso.calls.length, 0); assert.equal(semAcesso.nodes['arc-error'].textContent, '');
});
