'use strict';

// F1-K: fuso fixo para o agrupamento por dia ser reproduzível (hoje, ontem, mês).
process.env.TZ = 'America/Sao_Paulo';const test = require('node:test');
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
// F1-K: a lista agora é agrupada por mês; `rows` devolve as apresentações (.prazo) em qualquer nível.
const rows = node => node.children.flatMap(child => (/\bprazo\b/.test(child.className || '') ? [child] : rows(child)));
function reply(status, data) { return { status, ok: status < 400, json: async () => ({ data }) }; }
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function setup({ metis = 'ok', session = { access_token: 'token', user: { id: 'member' } }, pages = [{ apresentacoes: [entry(boardId)], proximo_cursor: null }], status = 200, pending = null, DateImpl = Date, itens = [] } = {}) {
  const nodes = Object.fromEntries(['calendar-list','calendar-status','calendar-error','calendar-more','calendar-refresh','calendar-panel','calendar-filter','agenda-abas'].map(id => [id, new Element()]));
  const state = { session }, calls = []; let authListener, index = 0;
  const client = { auth: { getSession: async () => ({ data: { session: state.session } }), onAuthStateChange(callback) { authListener = callback; } } };
  const windowListeners = {};
  let created = 0;
  // Dentro da moldura: window.metis traz o cliente e a promessa `pronto`; a página não cria cliente nem busca /api/config.
  const window = { supabase: { createClient: () => { created++; return client; } }, addEventListener(name, callback) { windowListeners[name] = callback; } };
  if (metis === 'ok') window.metis = { pronto: Promise.resolve({ perfil: { nome: 'Membro' }, menu: [], itens }), cliente: client };
  if (metis === 'falha') { const pronto = Promise.reject(new Error('menu')); pronto.catch(() => {}); window.metis = { pronto, cliente: client }; }
  if (metis === 'sem-cliente') window.metis = { pronto: Promise.resolve({ semAcesso: false }), cliente: null };
  if (metis === 'sem-acesso') window.metis = { pronto: Promise.resolve({ semAcesso: true }), cliente: client };
  const context = vm.createContext({ window, document: { getElementById: id => nodes[id], createElement: () => new Element() }, Date: DateImpl, AbortController, setTimeout, clearTimeout, fetch: async (url, options) => { calls.push({ url, ...options }); if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'local', supabaseAnon: 'anon' }) }; if (pending) await (typeof pending === 'function' ? pending(index) : pending.promise); return reply(status, pages[Math.min(index++, pages.length - 1)]); } });
  vm.runInContext(script, context);
  return { nodes, state, calls, created: () => created, ready: window.sgtcaCalendarReady, lifecycle(name, event = {}) { return windowListeners[name]?.(event); }, authChange(event, newSession) { state.session = newSession; authListener?.(event, newSession); } };
}
async function settle() { for (let i = 0; i < 5; i++) await new Promise(setImmediate); }
test('calendário mostra somente agenda como texto e horário com fuso', async () => { const app = setup(); await app.ready; const card = rows(app.nodes['calendar-list'])[0], text = card.children[1]; assert.equal(text.children[2].textContent, 'Local: <img onerror=alert(1)>'); assert.match(text.children[1].textContent, /Híbrido/); assert.equal(app.nodes['calendar-list'].children[0].children[0].children[0].textContent, 'Outubro de 2026', 'o mês vem no cabeçalho do grupo'); assert.match(text.children[0].title, /2026/); assert.doesNotMatch(JSON.stringify(app.nodes['calendar-list'], (k, v) => (k === 'listeners' ? undefined : v)), /privado|não exibir/); assert.equal(app.calls[0].headers.Authorization, 'Bearer token'); assert.equal(app.nodes['calendar-status'].textContent, '1 apresentação carregada.'); });
test('estado vazio e mais páginas usam cursor sem repetir consulta sem cursor', async () => { const empty = setup({ pages: [{ apresentacoes: [], proximo_cursor: null }] }); await empty.ready; assert.match(empty.nodes['calendar-list'].children[0].children[1].textContent, /Nenhuma apresentação/); await empty.nodes['calendar-more'].emit('click'); assert.equal(empty.calls.length, 1); const app = setup({ pages: [{ apresentacoes: [entry(boardId)], proximo_cursor: boardId }, { apresentacoes: [entry(otherId)], proximo_cursor: null }] }); await app.ready; assert.equal(app.nodes['calendar-more'].hidden, false); await app.nodes['calendar-more'].emit('click'); assert.equal(app.calls[1].url, `/api/board/calendar?limit=20&cursor=${boardId}`); assert.equal(rows(app.nodes['calendar-list']).length, 2); assert.equal(app.nodes['calendar-more'].hidden, true); await app.nodes['calendar-refresh'].emit('click'); assert.equal(app.calls[2].url, '/api/board/calendar?limit=20'); assert.equal(rows(app.nodes['calendar-list']).length, 1); });
test('sem sessão não consulta agenda e saída remove conteúdo', async () => { const anonymous = setup({ session: null }); await anonymous.ready; assert.equal(anonymous.calls.length, 0); assert.match(anonymous.nodes['calendar-error'].textContent, /Entre novamente/); assert.equal(anonymous.nodes['calendar-refresh'].disabled, true); const app = setup(); await app.ready; app.authChange('SIGNED_OUT', null); assert.equal(app.nodes['calendar-list'].children.length, 0); assert.equal(app.nodes['calendar-status'].textContent, ''); assert.equal(app.nodes['calendar-more'].hidden, true); });
test('resposta tardia após troca de usuário não reaparece e token renovado é tolerado', async () => { const gate = deferred(), app = setup({ pending: gate }); await settle(); assert.equal(app.nodes['calendar-refresh'].disabled, true); assert.equal(app.nodes['calendar-panel'].attributes['aria-busy'], 'true'); app.authChange('SIGNED_IN', { access_token: 'other', user: { id: 'other' } }); gate.resolve(); await app.ready; assert.equal(app.nodes['calendar-list'].children.length, 0); assert.equal(app.nodes['calendar-refresh'].disabled, true); const tokenGate = deferred(), refresh = setup({ pending: tokenGate }); await settle(); refresh.authChange('TOKEN_REFRESHED', { access_token: 'renewed', user: { id: 'member' } }); tokenGate.resolve(); await refresh.ready; assert.equal(rows(refresh.nodes['calendar-list']).length, 1); assert.equal(refresh.nodes['calendar-error'].textContent, ''); });
test('falha HTTP deixa mensagem recuperável; 403 bloqueia e remove dados', async () => { const failed = setup({ status: 503 }); await failed.ready; assert.match(failed.nodes['calendar-error'].textContent, /consultar a agenda/); assert.equal(failed.nodes['calendar-refresh'].disabled, false); const denied = setup({ status: 403 }); await denied.ready; assert.equal(denied.nodes['calendar-list'].children.length, 0); assert.equal(denied.nodes['calendar-refresh'].disabled, true); });
test('retorno malformado, limite excessivo e cursor repetido falham sem incorporar itens', async () => { for (const page of [{ apresentacoes: [entry(boardId)], proximo_cursor: 'invalido' }, { apresentacoes: Array.from({ length: 21 }, () => entry(boardId)), proximo_cursor: null }, { apresentacoes: [{ ...entry(boardId), fim: null }], proximo_cursor: null }]) { const app = setup({ pages: [page] }); await app.ready; assert.equal(app.nodes['calendar-list'].children.length, 0); assert.match(app.nodes['calendar-error'].textContent, /incompleta/); } const app = setup({ pages: [{ apresentacoes: [entry(boardId)], proximo_cursor: boardId }, { apresentacoes: [entry(otherId)], proximo_cursor: boardId }] }); await app.ready; await app.nodes['calendar-more'].emit('click'); assert.equal(rows(app.nodes['calendar-list']).length, 1); assert.match(app.nodes['calendar-error'].textContent, /incompleta/); });

test('restauração BFCache revalida a mesma identidade e carrega agenda nova sem dados antigos', async () => {
  const app = setup({ pages: [{ apresentacoes: [entry(boardId)], proximo_cursor: boardId }, { apresentacoes: [{ ...entry(otherId), local: 'Sala nova' }], proximo_cursor: null }] });
  await app.ready;
  app.lifecycle('pagehide');
  assert.equal(app.nodes['calendar-list'].children.length, 0);
  assert.equal(app.nodes['calendar-refresh'].disabled, true);
  await app.lifecycle('pageshow', { persisted: false });
  assert.equal(app.calls.length, 1);
  app.state.session = { access_token: 'renewed', user: { id: 'member' } };
  await app.lifecycle('pageshow', { persisted: true });
  assert.equal(app.calls.length, 2);
  assert.equal(app.calls[1].url, '/api/board/calendar?limit=20');
  assert.equal(app.calls[1].headers.Authorization, 'Bearer renewed');
  assert.equal(rows(app.nodes['calendar-list'])[0].children[1].children[2].textContent, 'Local: Sala nova');
  assert.equal(rows(app.nodes['calendar-list']).length, 1);
  assert.equal(app.nodes['calendar-refresh'].disabled, false);
  assert.equal(app.nodes['calendar-more'].hidden, true);
});
test('restauração BFCache sem sessão ou com outra identidade permanece bloqueada', async () => {
  for (const session of [null, { access_token: 'other', user: { id: 'other' } }]) {
    const app = setup(); await app.ready;
    app.lifecycle('pagehide'); app.state.session = session;
    await app.lifecycle('pageshow', { persisted: true });
    assert.equal(app.calls.length, 1);
    assert.equal(app.nodes['calendar-list'].children.length, 0);
    assert.equal(app.nodes['calendar-refresh'].disabled, true);
    assert.match(app.nodes['calendar-error'].textContent, /Entre novamente/);
    app.state.session = { access_token: 'token', user: { id: 'member' } };
    await app.lifecycle('pageshow', { persisted: true });
    assert.equal(app.calls.length, 1);
  }
});
test('restauração BFCache descarta resposta anterior pendente mesmo após carregar novamente', async () => {
  const gate = deferred(); let request = 0;
  const app = setup({ pending: () => ++request === 1 ? gate.promise : Promise.resolve(), pages: [{ apresentacoes: [entry(otherId)], proximo_cursor: null }, { apresentacoes: [entry(boardId)], proximo_cursor: null }] });
  await settle();
  const oldRequest = app.calls[0];
  app.lifecycle('pagehide');
  assert.equal(oldRequest.signal.aborted, true);
  await app.lifecycle('pageshow', { persisted: true });
  assert.equal(rows(app.nodes['calendar-list']).length, 1);
  gate.resolve(); await app.ready;
  assert.equal(rows(app.nodes['calendar-list']).length, 1);
  assert.equal(app.nodes['calendar-status'].textContent, '1 apresentação carregada.');
  assert.equal(app.calls.length, 2);
});

test('logout durante suspensão BFCache não pode ser revertido pelo evento pageshow', async () => {
  const app = setup(); await app.ready;
  app.lifecycle('pagehide'); app.authChange('SIGNED_OUT', null);
  app.state.session = { access_token: 'token', user: { id: 'member' } };
  await app.lifecycle('pageshow', { persisted: true });
  assert.equal(app.calls.length, 1);
  assert.equal(app.nodes['calendar-list'].children.length, 0);
  assert.equal(app.nodes['calendar-refresh'].disabled, true);
});
test('na moldura: usa o cliente de window.metis, não cria outro nem busca /api/config', async () => {
  const app = setup(); await app.ready;
  assert.equal(app.created(), 0);
  assert.equal(app.calls.some(call => call.url === '/api/config'), false);
  assert.equal(app.calls[0].url, '/api/board/calendar?limit=20');
  const falha = setup({ metis: 'falha' }); await falha.ready;
  assert.equal(rows(falha.nodes['calendar-list']).length, 1, 'menu indisponível: a página segue e o servidor responde');
});
test('na moldura: sem cliente ou sem moldura mostra erro em frase e não consulta a agenda', async () => {
  for (const metis of ['sem-cliente', null]) {
    const app = setup({ metis }); await app.ready;
    assert.equal(app.calls.length, 0);
    assert.match(app.nodes['calendar-error'].textContent, /Atualize para tentar de novo/);
  }
});
test('na moldura: com semAcesso a página não chama a API', async () => {
  const app = setup({ metis: 'sem-acesso' }); await app.ready;
  assert.equal(app.calls.length, 0);
  assert.equal(app.nodes['calendar-error'].textContent, '');
});

// ───── F1-K: lista cronológica por mês, situação em palavra e abas ─────
const HOJE = Date.parse('2026-11-16T15:00:00Z');
class DataFixa extends Date { constructor(...args) { super(...(args.length ? args : [HOJE])); } static now() { return HOJE; } }
const em = (inicio, id) => ({ ...entry(id), inicio, fim: new Date(Date.parse(inicio) + 3600000).toISOString() });
const ids = ['44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777', boardId];
const chipDe = linha => linha.children[2];
test('F1-K situação da apresentação: Hoje, Amanhã, Em N dias e Realizada, calculada com a data injetada', async () => {
  const app = setup({ DateImpl: DataFixa, pages: [{ apresentacoes: [
    em('2026-11-16T20:00:00Z', ids[0]), em('2026-11-17T15:00:00Z', ids[1]), em('2026-11-22T15:00:00Z', ids[2]), em('2026-11-10T15:00:00Z', ids[3])], proximo_cursor: null }] });
  await app.ready;
  const linhas = rows(app.nodes['calendar-list']);
  // com próximas, o filtro padrão esconde a realizada; a ordem é cronológica
  assert.deepEqual(linhas.map(l => chipDe(l).textContent), ['Hoje', 'Amanhã', 'Em 6 dias']);
  assert.match(chipDe(linhas[2]).className, /chip--action/); assert.match(chipDe(linhas[0]).className, /chip--advance/);
  const filtro = app.nodes['calendar-filter'];
  assert.equal(filtro.hidden, false);
  assert.deepEqual(filtro.children.map(b => b.children[0].textContent), ['3', '1', '4'], 'contagens de Próximas, Realizadas e Todas');
  filtro.children[1].emit('click');  // Realizadas
  assert.deepEqual(rows(app.nodes['calendar-list']).map(l => chipDe(l).textContent), ['Realizada']);
  assert.match(chipDe(rows(app.nodes['calendar-list'])[0]).className, /chip--plain/);
  assert.equal(filtro.children[1].attributes['aria-pressed'], 'true');
  filtro.children[2].emit('click');  // Todas: Realizada primeiro (ordem do tempo)
  assert.deepEqual(rows(app.nodes['calendar-list']).map(l => chipDe(l).textContent), ['Realizada', 'Hoje', 'Amanhã', 'Em 6 dias']);
});
test('F1-K apresentação em andamento e mês agrupado', async () => {
  const app = setup({ DateImpl: DataFixa, pages: [{ apresentacoes: [
    { ...em('2026-11-16T14:30:00Z', ids[0]), fim: '2026-11-16T15:30:00Z' }, em('2026-12-03T15:00:00Z', ids[1]), em('2026-12-09T15:00:00Z', ids[2])], proximo_cursor: null }] });
  await app.ready;
  const grupos = app.nodes['calendar-list'].children;
  assert.deepEqual(grupos.map(g => g.children[0].children[0].textContent), ['Novembro de 2026', 'Dezembro de 2026']);
  assert.deepEqual(grupos.map(g => g.children[0].children[1].textContent), ['1 apresentação', '2 apresentações']);
  assert.equal(chipDe(rows(app.nodes['calendar-list'])[0]).textContent, 'Em andamento');
});
test('F1-K sem apresentações o filtro some e o vazio explica o que acontece', async () => {
  const app = setup({ DateImpl: DataFixa, pages: [{ apresentacoes: [], proximo_cursor: null }] }); await app.ready;
  assert.equal(app.nodes['calendar-filter'].hidden, true);
  assert.equal(app.nodes['calendar-list'].children[0].children[1].textContent, 'Nenhuma apresentação agendada');
  assert.match(app.nodes['calendar-list'].children[0].children[2].textContent, /coordenação/);
});
test('F1-K abas Calendário e Prazos só aparecem para quem tem as duas páginas na agenda', async () => {
  const so = setup({ itens: [{ id: 'calendar' }] }); so.nodes['agenda-abas'].hidden = true; await so.ready;
  assert.equal(so.nodes['agenda-abas'].hidden, true);
  const duas = setup({ itens: [{ id: 'calendar' }, { id: 'my-deadlines' }] }); duas.nodes['agenda-abas'].hidden = true; await duas.ready;
  assert.equal(duas.nodes['agenda-abas'].hidden, false);
});
test('F1-K página da agenda: abas com a página atual marcada e os ids de antes', () => {
  const html = fs.readFileSync('calendario.html', 'utf8');
  assert.match(html, /<nav class="tabs tabs--solta" id="agenda-abas" aria-label="Agenda" hidden>/);
  assert.match(html, /<a class="tab" href="\/calendar" aria-current="page">Calendário<\/a>/);
  assert.match(html, /<a class="tab" href="\/my-deadlines">Prazos<\/a>/);
  for (const id of ['calendar-list', 'calendar-status', 'calendar-error', 'calendar-more', 'calendar-refresh', 'calendar-panel', 'calendar-heading']) assert.ok(html.includes(`id="${id}"`), id);
  assert.doesNotMatch(html, /<script>|\son[a-z]+=|SGTCA/);
});
