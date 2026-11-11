'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/calendar.js', 'utf8');
const boardId = '22222222-2222-4222-8222-222222222222';
const otherId = '33333333-3333-4333-8333-333333333333';
const entry = id => ({ id_banca: id, versao: 1, inicio: '2026-10-01T13:00:00Z', fim: '2026-10-01T14:00:00Z', local: '<img onerror=alert(1)>', formato: 'hibrido', motivo: 'privado', tema: 'não exibir' });
class Element {
  constructor() { this.children = []; this.textContent = ''; this.listeners = {}; this.hidden = false; this.disabled = false; this.attributes = {}; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  emit(name) { return this.listeners[name]?.(); }
  setAttribute(name, value) { this.attributes[name] = value; }
  focus() {}
}
function reply(status, data) { return { status, ok: status < 400, json: async () => ({ data }) }; }
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function setup({ session = { access_token: 'token', user: { id: 'member' } }, pages = [{ apresentacoes: [entry(boardId)], proximo_cursor: null }], status = 200, pending = null } = {}) {
  const nodes = Object.fromEntries(['calendar-list','calendar-status','calendar-error','calendar-more','calendar-refresh','calendar-panel'].map(id => [id, new Element()]));
  const state = { session }, calls = []; let authListener, index = 0;
  const client = { auth: { getSession: async () => ({ data: { session: state.session } }), onAuthStateChange(callback) { authListener = callback; } } };
  const windowListeners = {};
  const window = { supabase: { createClient: () => client }, addEventListener(name, callback) { windowListeners[name] = callback; } };
  const context = vm.createContext({ window, document: { getElementById: id => nodes[id], createElement: () => new Element() }, Date, AbortController, setTimeout, clearTimeout, fetch: async (url, options) => { calls.push({ url, ...options }); if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'local', supabaseAnon: 'anon' }) }; if (pending) await (typeof pending === 'function' ? pending(index) : pending.promise); return reply(status, pages[Math.min(index++, pages.length - 1)]); } });
  vm.runInContext(script, context);
  return { nodes, state, calls, ready: window.sgtcaCalendarReady, lifecycle(name, event = {}) { return windowListeners[name]?.(event); }, authChange(event, newSession) { state.session = newSession; authListener?.(event, newSession); } };
}
async function settle() { for (let i = 0; i < 5; i++) await new Promise(setImmediate); }
test('calendário mostra somente agenda como texto e horário com fuso', async () => { const app = setup(); await app.ready; const card = app.nodes['calendar-list'].children[0]; assert.equal(card.children[2].textContent, 'Local: <img onerror=alert(1)>'); assert.match(card.children[3].textContent, /Híbrido/); assert.match(card.children[0].textContent, /2026/); assert.ok(card.children[0].textContent.length > 16); assert.doesNotMatch(card.children.map(node => node.textContent).join(' '), /privado|não exibir/); assert.equal(app.calls[1].headers.Authorization, 'Bearer token'); assert.equal(app.nodes['calendar-status'].textContent, '1 apresentação carregada.'); });
test('estado vazio e mais páginas usam cursor sem repetir consulta sem cursor', async () => { const empty = setup({ pages: [{ apresentacoes: [], proximo_cursor: null }] }); await empty.ready; assert.match(empty.nodes['calendar-list'].children[0].textContent, /Nenhuma apresentação/); await empty.nodes['calendar-more'].emit('click'); assert.equal(empty.calls.length, 2); const app = setup({ pages: [{ apresentacoes: [entry(boardId)], proximo_cursor: boardId }, { apresentacoes: [entry(otherId)], proximo_cursor: null }] }); await app.ready; assert.equal(app.nodes['calendar-more'].hidden, false); await app.nodes['calendar-more'].emit('click'); assert.equal(app.calls[2].url, `/api/board/calendar?limit=20&cursor=${boardId}`); assert.equal(app.nodes['calendar-list'].children.length, 2); assert.equal(app.nodes['calendar-more'].hidden, true); await app.nodes['calendar-refresh'].emit('click'); assert.equal(app.calls[3].url, '/api/board/calendar?limit=20'); assert.equal(app.nodes['calendar-list'].children.length, 1); });
test('sem sessão não consulta agenda e saída remove conteúdo', async () => { const anonymous = setup({ session: null }); await anonymous.ready; assert.equal(anonymous.calls.length, 1); assert.match(anonymous.nodes['calendar-error'].textContent, /Entre novamente/); assert.equal(anonymous.nodes['calendar-refresh'].disabled, true); const app = setup(); await app.ready; app.authChange('SIGNED_OUT', null); assert.equal(app.nodes['calendar-list'].children.length, 0); assert.equal(app.nodes['calendar-status'].textContent, ''); assert.equal(app.nodes['calendar-more'].hidden, true); });
test('resposta tardia após troca de usuário não reaparece e token renovado é tolerado', async () => { const gate = deferred(), app = setup({ pending: gate }); await settle(); assert.equal(app.nodes['calendar-refresh'].disabled, true); assert.equal(app.nodes['calendar-panel'].attributes['aria-busy'], 'true'); app.authChange('SIGNED_IN', { access_token: 'other', user: { id: 'other' } }); gate.resolve(); await app.ready; assert.equal(app.nodes['calendar-list'].children.length, 0); assert.equal(app.nodes['calendar-refresh'].disabled, true); const tokenGate = deferred(), refresh = setup({ pending: tokenGate }); await settle(); refresh.authChange('TOKEN_REFRESHED', { access_token: 'renewed', user: { id: 'member' } }); tokenGate.resolve(); await refresh.ready; assert.equal(refresh.nodes['calendar-list'].children.length, 1); assert.equal(refresh.nodes['calendar-error'].textContent, ''); });
test('falha HTTP deixa mensagem recuperável; 403 bloqueia e remove dados', async () => { const failed = setup({ status: 503 }); await failed.ready; assert.match(failed.nodes['calendar-error'].textContent, /consultar a agenda/); assert.equal(failed.nodes['calendar-refresh'].disabled, false); const denied = setup({ status: 403 }); await denied.ready; assert.equal(denied.nodes['calendar-list'].children.length, 0); assert.equal(denied.nodes['calendar-refresh'].disabled, true); });
test('retorno malformado, limite excessivo e cursor repetido falham sem incorporar itens', async () => { for (const page of [{ apresentacoes: [entry(boardId)], proximo_cursor: 'invalido' }, { apresentacoes: Array.from({ length: 21 }, () => entry(boardId)), proximo_cursor: null }, { apresentacoes: [{ ...entry(boardId), fim: null }], proximo_cursor: null }]) { const app = setup({ pages: [page] }); await app.ready; assert.equal(app.nodes['calendar-list'].children.length, 0); assert.match(app.nodes['calendar-error'].textContent, /incompleta/); } const app = setup({ pages: [{ apresentacoes: [entry(boardId)], proximo_cursor: boardId }, { apresentacoes: [entry(otherId)], proximo_cursor: boardId }] }); await app.ready; await app.nodes['calendar-more'].emit('click'); assert.equal(app.nodes['calendar-list'].children.length, 1); assert.match(app.nodes['calendar-error'].textContent, /incompleta/); });

test('restauração BFCache revalida a mesma identidade e carrega agenda nova sem dados antigos', async () => {
  const app = setup({ pages: [{ apresentacoes: [entry(boardId)], proximo_cursor: boardId }, { apresentacoes: [{ ...entry(otherId), local: 'Sala nova' }], proximo_cursor: null }] });
  await app.ready;
  app.lifecycle('pagehide');
  assert.equal(app.nodes['calendar-list'].children.length, 0);
  assert.equal(app.nodes['calendar-refresh'].disabled, true);
  await app.lifecycle('pageshow', { persisted: false });
  assert.equal(app.calls.length, 2);
  app.state.session = { access_token: 'renewed', user: { id: 'member' } };
  await app.lifecycle('pageshow', { persisted: true });
  assert.equal(app.calls.length, 3);
  assert.equal(app.calls[2].url, '/api/board/calendar?limit=20');
  assert.equal(app.calls[2].headers.Authorization, 'Bearer renewed');
  assert.equal(app.nodes['calendar-list'].children[0].children[2].textContent, 'Local: Sala nova');
  assert.equal(app.nodes['calendar-list'].children.length, 1);
  assert.equal(app.nodes['calendar-refresh'].disabled, false);
  assert.equal(app.nodes['calendar-more'].hidden, true);
});
test('restauração BFCache sem sessão ou com outra identidade permanece bloqueada', async () => {
  for (const session of [null, { access_token: 'other', user: { id: 'other' } }]) {
    const app = setup(); await app.ready;
    app.lifecycle('pagehide'); app.state.session = session;
    await app.lifecycle('pageshow', { persisted: true });
    assert.equal(app.calls.length, 2);
    assert.equal(app.nodes['calendar-list'].children.length, 0);
    assert.equal(app.nodes['calendar-refresh'].disabled, true);
    assert.match(app.nodes['calendar-error'].textContent, /Entre novamente/);
    app.state.session = { access_token: 'token', user: { id: 'member' } };
    await app.lifecycle('pageshow', { persisted: true });
    assert.equal(app.calls.length, 2);
  }
});
test('restauração BFCache descarta resposta anterior pendente mesmo após carregar novamente', async () => {
  const gate = deferred(); let request = 0;
  const app = setup({ pending: () => ++request === 1 ? gate.promise : Promise.resolve(), pages: [{ apresentacoes: [entry(otherId)], proximo_cursor: null }, { apresentacoes: [entry(boardId)], proximo_cursor: null }] });
  await settle();
  const oldRequest = app.calls[1];
  app.lifecycle('pagehide');
  assert.equal(oldRequest.signal.aborted, true);
  await app.lifecycle('pageshow', { persisted: true });
  assert.equal(app.nodes['calendar-list'].children.length, 1);
  gate.resolve(); await app.ready;
  assert.equal(app.nodes['calendar-list'].children.length, 1);
  assert.equal(app.nodes['calendar-status'].textContent, '1 apresentação carregada.');
  assert.equal(app.calls.length, 3);
});

test('logout durante suspensão BFCache não pode ser revertido pelo evento pageshow', async () => {
  const app = setup(); await app.ready;
  app.lifecycle('pagehide'); app.authChange('SIGNED_OUT', null);
  app.state.session = { access_token: 'token', user: { id: 'member' } };
  await app.lifecycle('pageshow', { persisted: true });
  assert.equal(app.calls.length, 2);
  assert.equal(app.nodes['calendar-list'].children.length, 0);
  assert.equal(app.nodes['calendar-refresh'].disabled, true);
});
