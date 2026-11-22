'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/board-result.js', 'utf8');
const html = fs.readFileSync('resultado_banca.html', 'utf8');
const board = '33333333-3333-4333-8333-333333333333';
class El { constructor(t = 'div') { this.tagName = t; this.children = []; this.textContent = ''; this.hidden = false; this.value = ''; this.listeners = {}; }
  append(...x) { this.children.push(...x); } replaceChildren(...x) { this.children = x; } addEventListener(n, f) { this.listeners[n] = f; } focus() {} }
function setup(data, routes = null, calls = [], opts = {}) {
  const nodes = {}; const get = id => (nodes[id] ||= new El());
  const context = vm.createContext({
    window: { metis: opts.semMetis ? undefined : { pronto: Promise.resolve({ perfil: { nome: 'P' }, menu: [], itens: [], semAcesso: opts.semAcesso === true }), cliente: opts.semCliente ? null : { auth: { async getSession() { return { data: { session: { access_token: 't', user: { id: 'p' } } } }; }, onAuthStateChange() {} } } }, location: { search: `?banca=${board}` }, addEventListener() {} },
    document: { getElementById: get, createElement: t => new El(t), querySelectorAll: () => [] }, URLSearchParams,
    fetch: async (url, opts = {}) => {
      if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'x', supabaseAnon: 'y' }) };
      calls.push([opts.method, url, opts.body ? JSON.parse(opts.body) : null]);
      const hit = routes && routes[`${opts.method} ${url}`];
      if (hit) { const r = typeof hit === 'function' ? hit() : hit; return { ok: r.status ? r.status < 400 : true, status: r.status || 200, json: async () => r.body }; }
      return { ok: true, status: 200, json: async () => ({ data }) };
    },
  });
  vm.runInContext(script, context);
  return { get, ready: context.window.sgtcaBoardResultReady };
}
test('orientador antes do dia da banca: mensagem com a data, nenhuma nota nem ação', async () => {
  const app = setup({ disponivel: false, data_banca: '2026-11-20T13:00:00Z', pode_gerenciar: false }); await app.ready;
  assert.match(app.get('res-flags').textContent, /a partir do dia da banca \(20\/11\/2026\)/);
  assert.equal(app.get('res-members').children.length, 0); assert.equal(app.get('res-manage').hidden, true);
  const none = setup({ disponivel: false, data_banca: null, pode_gerenciar: false }); await none.ready;
  assert.match(none.get('res-flags').textContent, /ainda não foi agendado/);
});
test('no dia: mostra nota final e membros', async () => {
  const app = setup({ disponivel: true, modelo_definido: true, casas_decimais: 1, nota_final: 7.5, nota_maxima: 10, membros: [], pode_gerenciar: false, liberado_aluno: false }); await app.ready;
  assert.match(app.get('res-final').textContent, /7,5 de 10,0/);
});

const project = '44444444-4444-4444-8444-444444444444', v1 = '55555555-5555-4555-8555-555555555555', v2 = '66666666-6666-4666-8666-666666666666';
const base = (extra = {}) => ({ disponivel: true, modelo_definido: true, casas_decimais: 1, nota_final: 7.5, nota_maxima: 10, membros: [], criterios: [],
  liberado_aluno: true, situacao: null, pode_gerenciar: true, pode_registrar_aprovacao: true, pode_confirmar_final: true, id_projeto: project,
  conclusao: { estado_projeto: 'enviado_banca', aprovacao_registrada_em: null }, ...extra });
const label = (b) => b.textContent;
test('coordenação: "Registrar aprovação" só com nota liberada, sem situação e com nota final; envia motivo', async () => {
  const calls = [];
  const approved = base({ pode_gerenciar: false, conclusao: { estado_projeto: 'ajustes_requeridos', aprovacao_registrada_em: '2026-11-08T12:00:00Z' } });
  const app = setup(base(), { [`POST /api/board/${board}/approval`]: { body: { data: approved } } }, calls); await app.ready;
  const btn = app.get('res-actions').children.find(b => label(b) === 'Registrar aprovação'); assert.ok(btn);
  assert.equal(app.get('res-conclusion').hidden, true);
  app.get('res-reason').value = 'Aprovação registrada após banca';
  await btn.listeners.click(); await new Promise(r => setImmediate(r));
  assert.deepEqual(calls.at(-1), ['POST', `/api/board/${board}/approval`, { motivo: 'Aprovação registrada após banca' }]);
  assert.equal(app.get('res-conclusion').hidden, false);
  assert.match(app.get('res-conclusion-text').textContent, /Aprovação registrada em 08\/11\/2026/);
  assert.equal(app.get('res-manage').hidden, true, 'resultado fechado após a aprovação');
  for (const d of [base({ liberado_aluno: false }), base({ situacao: 'reprovado' }), base({ nota_final: null }), base({ pode_registrar_aprovacao: false, pode_gerenciar: true })]) {
    const other = setup(d); await other.ready;
    assert.ok(!other.get('res-actions').children.some(b => label(b) === 'Registrar aprovação'));
  }
});
test('versão final: lista candidatas, exige escolha e confirma; depois mostra TCA aprovado', async () => {
  const calls = [];
  const data = base({ pode_gerenciar: false, conclusao: { estado_projeto: 'ajustes_requeridos', aprovacao_registrada_em: '2026-11-08T12:00:00Z' } });
  const app = setup(data, {
    [`GET /api/board/projects/${project}/final-version`]: { body: { data: { versoes: [
      { id: v2, numero_versao: 2, nome_original: 'corrigida.pdf', criado_em: '2026-11-10T12:00:00Z', pos_banca: true },
      { id: v1, numero_versao: 1, nome_original: '<b>v1</b>.pdf', criado_em: '2026-10-01T12:00:00Z', pos_banca: false }] } } },
    [`POST /api/board/projects/${project}/final-version`]: { body: { data: { estado_projeto: 'aprovado', aprovacao_registrada_em: '2026-11-08T12:00:00Z',
      id_versao_final: v2, versao_final_numero: 2, versao_final_confirmada_em: '2026-11-11T12:00:00Z' } } } }, calls);
  await app.ready;
  const pick = app.get('res-conclusion-actions').children[0]; assert.equal(label(pick), 'Escolher a versão final');
  await pick.listeners.click(); await new Promise(r => setImmediate(r));
  const options = app.get('res-candidates').children; assert.equal(options.length, 2);
  assert.match(options[0].children[1].textContent, /Versão 2 — corrigida\.pdf .* enviada após a banca/);
  assert.match(options[1].children[1].textContent, /<b>v1<\/b>\.pdf/, 'nome tratado como texto');
  const confirmBtn = app.get('res-conclusion-actions').children.find(b => label(b) === 'Confirmar versão final');
  await confirmBtn.listeners.click(); await new Promise(r => setImmediate(r));
  assert.match(app.get('res-error').textContent, /Escolha uma versão/);
  assert.ok(!calls.some(c => c[0] === 'POST'));
  options[0].children[0].listeners.change();
  await app.get('res-conclusion-actions').children.find(b => label(b) === 'Confirmar versão final').listeners.click(); await new Promise(r => setImmediate(r));
  assert.deepEqual(calls.at(-1), ['POST', `/api/board/projects/${project}/final-version`, { id_versao: v2 }]);
  assert.match(app.get('res-conclusion-text').textContent, /TCA aprovado\. Versão final: versão 2, confirmada em 11\/11\/2026/);
  assert.equal(app.get('res-conclusion-actions').children.length, 0);
});
test('versão final: sem permissão não mostra botões; sem candidata avisa', async () => {
  const k = { estado_projeto: 'ajustes_requeridos', aprovacao_registrada_em: '2026-11-08T12:00:00Z' };
  const ro = setup(base({ pode_gerenciar: false, pode_confirmar_final: false, conclusao: k })); await ro.ready;
  assert.equal(ro.get('res-conclusion').hidden, false); assert.equal(ro.get('res-conclusion-actions').children.length, 0);
  const empty = setup(base({ pode_gerenciar: false, conclusao: k }), { [`GET /api/board/projects/${project}/final-version`]: { body: { data: { versoes: [] } } } });
  await empty.ready; await empty.get('res-conclusion-actions').children[0].listeners.click(); await new Promise(r => setImmediate(r));
  assert.match(empty.get('res-candidates').children[0].textContent, /Ainda não há versão em PDF/);
});
test('na moldura: usa o cliente da moldura, sem /api/config nem createClient', async () => {
  const calls = []; const app = setup({ disponivel: true, modelo_definido: true, casas_decimais: 1, nota_final: 7.5, nota_maxima: 10, membros: [], pode_gerenciar: false, liberado_aluno: false }, null, calls); await app.ready;
  assert.ok(!calls.some(c => c[1] === '/api/config')); assert.ok(calls.some(c => c[1] === `/api/board/${board}/result`));
});
test('sem a moldura ou sem cliente mostra erro em frase e não chama a API', async () => {
  for (const opts of [{ semMetis: true }, { semCliente: true }]) { const calls = []; const app = setup({}, null, calls, opts); await app.ready; assert.match(app.get('res-error').textContent, /Não foi possível iniciar a página/); assert.equal(calls.length, 0); }
});
test('com semAcesso a página não chama a API', async () => { const calls = []; const app = setup({}, null, calls, { semAcesso: true }); await app.ready; assert.equal(calls.length, 0); assert.equal(app.get('res-error').textContent, ''); });
test('documento na moldura, sem tema antigo, topo próprio nem SGTCA; ids preservados', () => {
  assert.match(html, /<metis-shell atual="" trilha="Bancas \/ Resultado">/); assert.doesNotMatch(html, /my-boards\.css|board-evaluation\.css|evaluation-models\.css|history\.back|SGTCA/);
  for (const id of ['res-error', 'res-status', 'res-manage', 'res-reason', 'res-actions', 'res-conclusion', 'res-conclusion-text', 'res-candidates', 'res-conclusion-actions', 'res-panel', 'res-final', 'res-flags', 'res-members']) assert.match(html, new RegExp(`id="${id}"`));
});
test('coordenação: estado do membro em selo; com a nota liberada não oferece ausência nem alteração (o banco recusaria); abas só para quem gerencia', async () => {
  const member = { posicao: 'especialista', estado: 'confirmada', nota: 8, notas: [], parecer: null };
  const released = setup(base({ membros: [member], liberado_aluno: true })); await released.ready;
  const card = released.get('res-members').children[0];
  assert.equal(card.children[0].textContent, 'Especialista'); assert.equal(card.children[0].children[0].textContent, 'Nota entregue');
  assert.ok(card.children.some(c => /oculte antes a nota/.test(c.textContent)));
  assert.ok(!card.children.some(c => c.className === 'actions'));
  assert.equal(released.get('res-tabs').hidden, false);
  const hidden = setup(base({ membros: [member], liberado_aluno: false })); await hidden.ready;
  assert.ok(hidden.get('res-members').children[0].children.some(c => c.className === 'actions' && c.children.some(b => b.textContent === 'Alterar notas')));
  const advisor = setup(base({ membros: [member], pode_gerenciar: false })); await advisor.ready;
  assert.equal(advisor.get('res-tabs').hidden, true);
});
