'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/archived-project.js', 'utf8');
const html = fs.readFileSync('projeto_arquivado.html', 'utf8');
const projectId = '33333333-3333-4333-8333-333333333333';
class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.textContent = ''; this.hidden = false; this.href = ''; }
  append(...items) { this.children.push(...items); } replaceChildren(...items) { this.children = items; } focus() {}
}
const texts = n => [n.textContent, ...n.children.flatMap(texts)];
const data = (extra = {}) => ({ id_projeto: projectId, tema: '<script>x</script>', estado: 'em_producao', arquivado_em: '2026-11-06T12:00:00Z', aluno: 'Bia', orientador: 'Ana',
  historico: [{ acao: 'cancelamento', registrado_em: '2026-11-06T12:00:00Z', justificativa: 'Trancou' }],
  versoes: [{ numero_versao: 1, nome_original: 'tca.pdf', estado: 'pronto', inspecao_estado: 'aprovado', criado_em: '2026-10-01T12:00:00Z' }],
  pareceres: [{ numero_versao: 1, numero_revisao: 1, parecer: 'Bom trabalho', professor: 'Ana', publicada_em: '2026-10-02T12:00:00Z' }],
  comentarios: [], ...extra });
function setup({ search = `?project=${projectId}`, status = 200, body = { data: data() } } = {}, extra = {}) {
  const ids = ['ap-error', 'ap-status', 'ap-content', 'ap-summary', 'ap-messages', 'ap-history', 'ap-versions', 'ap-reviews', 'ap-comments'];
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()])); nodes['ap-content'].hidden = true; nodes['ap-error'].hidden = true;
  const calls = [];
  const client = { auth: { async getSession() { return { data: { session: { access_token: 'synthetic', user: { id: 'coord' } } } }; }, onAuthStateChange() {} } };
  // projeto_arquivado.html está dentro da moldura: o cliente vem de window.metis (a moldura já buscou /api/config).
  let clientsCreated = 0;
  const metis = Object.hasOwn(extra, 'metis') ? extra.metis : { pronto: Promise.resolve({ perfil: { nome: 'Coordenação' }, menu: [], itens: [] }), cliente: client };
  const context = vm.createContext({ window: { metis, supabase: { createClient: () => { clientsCreated++; return client; } }, location: { search }, addEventListener() {} },
    document: { getElementById: id => nodes[id], createElement: tag => new Element(tag) }, URLSearchParams,
    fetch: async (path, options = {}) => { calls.push({ path, options });
      if (path === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'http://local', supabaseAnon: 'synthetic' }) };
      return { ok: status === 200, status, json: async () => body }; } });
  vm.runInContext(script, context);
  return { nodes, calls, clients: () => clientsCreated, ready: context.window.sgtcaArchivedProjectReady };
}
test('página: script externo, aviso de somente leitura e auditoria', () => {
  assert.doesNotMatch(html, /<script(?![^>]*src=)/); assert.match(html, /somente leitura/); assert.match(html, /auditoria/);
});
test('carrega com Bearer/no-store e mostra tudo como texto, com link para as mensagens', async () => {
  const app = setup(); await app.ready;
  const call = app.calls.at(-1); assert.equal(call.path, `/api/campaigns/projects/${projectId}/archived`);
  assert.equal(call.options.headers.Authorization, 'Bearer synthetic'); assert.equal(call.options.cache, 'no-store');
  assert.equal(app.nodes['ap-content'].hidden, false);
  assert.ok(texts(app.nodes['ap-summary']).includes('<script>x</script>'));
  assert.ok(texts(app.nodes['ap-reviews']).includes('Bom trabalho'));
  assert.ok(texts(app.nodes['ap-comments']).includes('Nenhum comentário publicado.'));
  assert.equal(app.nodes['ap-messages'].href, `/archived-messages?project=${projectId}`);
});
test('projeto inválido, resposta de outro projeto, 403 e 409 não mostram conteúdo', async () => {
  const bad = setup({ search: '?project=1' }); await bad.ready; assert.equal(bad.calls.length, 0); assert.match(bad.nodes['ap-error'].textContent, /inválido/);
  const other = setup({ body: { data: data({ id_projeto: '44444444-4444-4444-8444-444444444444' }) } }); await other.ready;
  assert.equal(other.nodes['ap-content'].hidden, true); assert.match(other.nodes['ap-error'].textContent, /incompleta/);
  const forbidden = setup({ status: 403, body: { error: 'x' } }); await forbidden.ready; assert.match(forbidden.nodes['ap-error'].textContent, /não pode consultar/);
  const conflict = setup({ status: 409, body: { error: 'Este projeto não está arquivado.' } }); await conflict.ready; assert.match(conflict.nodes['ap-error'].textContent, /não está arquivado/);
});
test('na moldura: usa o cliente de window.metis; não busca /api/config nem cria outro cliente', async () => {
  const app = setup(); await app.ready;
  assert.equal(app.clients(), 0);
  assert.equal(app.calls.some(c => c.path === '/api/config'), false);
  assert.equal(app.calls.some(c => c.path === `/api/campaigns/projects/${projectId}/archived`), true);
});
test('sem o cliente da moldura a página explica e não chama a API', async () => {
  const sem = setup({}, { metis: { pronto: Promise.reject(new Error('x')), cliente: null } }); await sem.ready;
  assert.match(sem.nodes['ap-error'].textContent, /Não foi possível iniciar a página/);
  const semMoldura = setup({}, { metis: undefined }); await semMoldura.ready;
  assert.match(semMoldura.nodes['ap-error'].textContent, /Não foi possível iniciar a página/);
  assert.equal(sem.calls.length + semMoldura.calls.length, 0);
});
test('com "sem acesso" da moldura a página não chama a API do arquivo', async () => {
  const app = setup({}, { metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [], semAcesso: true }), cliente: {} } }); await app.ready;
  assert.equal(app.calls.length, 0); assert.equal(app.nodes['ap-error'].textContent, ''); assert.equal(app.nodes['ap-content'].hidden, true);
});
test('página: dentro da moldura, sem tema antigo nem topo próprio', () => {
  assert.match(html, /<metis-shell atual="" trilha="Coordenação \/ Projeto arquivado">/);
  assert.doesNotMatch(html, /my-boards\.css|board-evaluation\.css|SGTCA|site-header|<main/);
  for (const id of ['ap-summary', 'ap-history', 'ap-versions', 'ap-reviews', 'ap-comments', 'ap-messages']) assert.match(html, new RegExp(`id="${id}"`));
});
