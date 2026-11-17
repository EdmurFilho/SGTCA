'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/my-published.js', 'utf8');
const html = fs.readFileSync('meus_tcas_publicados.html', 'utf8');
const proj = '22222222-2222-4222-8222-222222222222', item = '33333333-3333-4333-8333-333333333333', pedido = '44444444-4444-4444-8444-444444444444';
class El { constructor(t = 'div') { this.tagName = t; this.children = []; this.listeners = {}; this.textContent = ''; this.hidden = false; this.checked = false; this.disabled = false; }
  append(...x) { this.children.push(...x); } replaceChildren(...x) { this.children = x; } addEventListener(n, f) { this.listeners[n] = f; } focus() {}
  all() { return this.children.flatMap(c => [c, ...c.all()]); } }
const texts = n => [n.textContent, ...n.children.flatMap(texts)].join(' ');
const termo = { versao: 3, texto: 'Texto do termo', minuta: true };
function setup(routes, metisOverride) {
  const nodes = {}; const get = id => (nodes[id] ||= new El());
  get('mp-error').hidden = true;
  const calls = [];
  // meus_tcas_publicados.html está dentro da moldura: o cliente vem de window.metis (a moldura já buscou /api/config).
  const client = { auth: { async getSession() { return { data: { session: { access_token: 't', user: { id: 'a' } } } }; }, onAuthStateChange() {} } };
  let clientsCreated = 0;
  const metis = metisOverride ? metisOverride.metis : { pronto: Promise.resolve({ perfil: { nome: 'Aluna' }, menu: [], itens: [] }), cliente: client };
  const context = vm.createContext({
    window: { metis, supabase: { createClient: () => { clientsCreated++; return client; } }, addEventListener() {} },
    document: { getElementById: get, createElement: t => new El(t), querySelectorAll: () => [] },
    fetch: async (url, opts = {}) => {
      if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'x', supabaseAnon: 'y' }) };
      calls.push([opts.method, url, opts.body ? JSON.parse(opts.body) : null]);
      const r = routes[`${opts.method} ${url}`]; const body = typeof r === 'function' ? r() : r;
      return { ok: true, status: 200, json: async () => ({ data: body }) };
    },
  });
  vm.runInContext(script, context);
  return { get, calls, clients: () => clientsCreated, ready: context.window.sgtcaMyPublishedReady };
}
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(setImmediate); };
const buttons = n => n.all().filter(e => e.tagName === 'button');
const tca = extra => ({ id_projeto: proj, titulo: '<b>TCA</b>', ano: 2026, autorizacao: 'autoriza', item: null, pedido: null, ...extra });
const LIST = 'GET /api/aluno/acervo/meus-tcas';

test('menu do perfil: "Meus TCAs no acervo"; publicado: caminho longo para pedir a retirada e cancelar', async () => {
  // Na moldura o menu da conta não traz este item: o painel do aluno oferece o atalho para /my-published.
  assert.match(fs.readFileSync('dashboard_aluno.html', 'utf8'), /<a class="btn btn--ghost" href="\/my-published">Meus TCAs no acervo<\/a>/);
  assert.doesNotMatch(fs.readFileSync('dashboard_aluno.html', 'utf8'), /id="profile-menu"/);
  assert.match(html, /<h1 class="h-page">Meus TCAs no acervo<\/h1>/);
  assert.match(html, /<metis-shell atual="" trilha="Meus TCAs no acervo">/);
  assert.doesNotMatch(html, /my-boards\.css|board-evaluation\.css|SGTCA|site-header|<main/);
  assert.doesNotMatch(html, /<script(?![^>]*src=)/);
  let state = { termo, tcas: [tca({ item: { id: item, estado: 'publicado', publicado_em: '2026-11-08T12:00:00Z' } })] };
  const app = setup({
    [LIST]: () => state,
    [`POST /api/aluno/acervo/itens/${item}/retirada`]: () => { state = { termo, tcas: [{ ...state.tcas[0], pedido: { id: pedido, estado: 'pendente', efetivo_em: '2026-11-09T03:00:00Z', pode_cancelar: true } }] }; return state.tcas[0].pedido; },
    [`POST /api/aluno/acervo/retiradas/${pedido}/cancelar`]: () => { state = { termo, tcas: [{ ...state.tcas[0], pedido: { id: pedido, estado: 'cancelado', pode_cancelar: false } }] }; return state.tcas[0].pedido; },
  });
  await app.ready;
  const list = app.get('mp-list');
  assert.ok(texts(list).includes('<b>TCA</b>'), 'título como texto');
  assert.deepEqual(buttons(list).map(x => x.textContent), ['Revogar permissão de publicação / retirar do acervo']);
  buttons(list)[0].listeners.click();
  assert.match(texts(list), /00:00 de amanhã/);
  const confirm = buttons(list).find(x => x.textContent === 'Confirmar retirada');
  await confirm.listeners.click(); await settle();
  assert.match(app.get('mp-error').textContent, /Marque que leu o aviso/);
  assert.ok(!app.calls.some(c => c[0] === 'POST'));
  list.all().find(e => e.tagName === 'input').checked = true;
  await confirm.listeners.click(); await settle();
  assert.deepEqual(app.calls.find(c => c[0] === 'POST'), ['POST', `/api/aluno/acervo/itens/${item}/retirada`, { confirmacao: 'RETIRAR' }]);
  assert.match(texts(list), /Pedido de retirada registrado\. Ele vale a partir de 09\/11\/2026/);
  await buttons(list).find(x => x.textContent === 'Cancelar o pedido de retirada').listeners.click(); await settle();
  assert.equal(app.calls.at(-2)[1], `/api/aluno/acervo/retiradas/${pedido}/cancelar`);
  assert.match(app.get('mp-status').textContent, /Pedido cancelado/);
});

test('recusou no início: permitir pelo mesmo caminho (termo, marcação e confirmação) envia a versão do termo', async () => {
  let state = { termo, tcas: [tca({ autorizacao: 'nao_autoriza' })] };
  const app = setup({ [LIST]: () => state,
    [`POST /api/aluno/acervo/projetos/${proj}/permitir`]: () => { state = { termo, tcas: [tca()] }; return { autorizacao: 'autoriza' }; },
    [`POST /api/aluno/acervo/projetos/${proj}/retirar-autorizacao`]: () => { state = { termo, tcas: [tca({ autorizacao: 'revoga' })] }; return { autorizacao: 'revoga' }; } });
  await app.ready;
  const list = app.get('mp-list');
  assert.match(texts(list), /você não autorizou a publicação/);
  buttons(list).find(b => b.textContent === 'Permitir a publicação no acervo').listeners.click();
  assert.match(texts(list), /Minuta/); assert.match(texts(list), /Texto do termo/); assert.match(texts(list), /nota final e os pareceres da banca/);
  list.all().find(e => e.tagName === 'input').checked = true;
  await buttons(list).find(b => b.textContent === 'Autorizar a publicação').listeners.click(); await settle();
  assert.deepEqual(app.calls.find(c => c[0] === 'POST'), ['POST', `/api/aluno/acervo/projetos/${proj}/permitir`, { versao_termo: 3 }]);
  assert.match(app.get('mp-status').textContent, /Publicação autorizada/);
  assert.match(texts(list), /A coordenação decide quando publicar/);
  // autorizado e não publicado: retirar a autorização (imediato), também com confirmação
  buttons(list).find(b => b.textContent === 'Retirar a autorização de publicação').listeners.click();
  list.all().find(e => e.tagName === 'input').checked = true;
  await buttons(list).find(b => b.textContent === 'Confirmar').listeners.click(); await settle();
  assert.equal(app.calls.at(-2)[1], `/api/aluno/acervo/projetos/${proj}/retirar-autorizacao`);
  assert.match(texts(list), /você retirou a autorização/);
});

test('retirado: mostra a data e permite autorizar de novo; sem TCA concluído: mensagem', async () => {
  const app = setup({ [LIST]: { termo, tcas: [tca({ autorizacao: 'revoga', item: { id: item, estado: 'retirado', retirado_em: '2026-11-09T03:00:00Z' }, pedido: { id: pedido, estado: 'aplicado' } })] } });
  await app.ready;
  assert.match(texts(app.get('mp-list')), /Fora do acervo desde 09\/11\/2026/);
  assert.deepEqual(buttons(app.get('mp-list')).map(b => b.textContent), ['Permitir a publicação no acervo']);
  const empty = setup({ [LIST]: { termo, tcas: [] } }); await empty.ready;
  assert.match(texts(empty.get('mp-list')), /ainda não tem TCA concluído/);
});

test('na moldura: usa o cliente de window.metis; não busca /api/config nem cria outro cliente', async () => {
  const app = setup({ [LIST]: { termo, tcas: [] } }); await app.ready;
  assert.equal(app.clients(), 0);
  assert.equal(app.calls.some(c => c[1] === '/api/config'), false);
  assert.equal(app.calls.some(c => c[1] === '/api/aluno/acervo/meus-tcas'), true);
});

test('sem o cliente da moldura a página explica e não chama a API', async () => {
  const sem = setup({}, { metis: { pronto: Promise.reject(new Error('x')), cliente: null } }); await sem.ready;
  assert.match(sem.get('mp-error').textContent, /Não foi possível iniciar a página/);
  const semMoldura = setup({}, { metis: undefined }); await semMoldura.ready;
  assert.match(semMoldura.get('mp-error').textContent, /Não foi possível iniciar a página/);
  assert.equal(sem.calls.length + semMoldura.calls.length, 0);
});

test('com "sem acesso" da moldura a página não chama a API de TCAs', async () => {
  const app = setup({}, { metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [], semAcesso: true }), cliente: {} } }); await app.ready;
  assert.equal(app.calls.length, 0); assert.equal(app.get('mp-error').textContent, '');
});
