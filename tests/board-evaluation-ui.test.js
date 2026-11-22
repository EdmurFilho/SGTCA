'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/board-evaluation.js', 'utf8');
const boardId = '22222222-2222-4222-8222-222222222222';
const versionId = '33333333-3333-4333-8333-333333333333';
class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.attributes = {}; this.textContent = ''; this.hidden = false; this.value = ''; this.disabled = false; this.className = ''; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  emit(name, event = {}) { return this.listeners[name]?.(event); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() {} click() {} remove() {}
}
const text = el => (typeof el === 'string' ? el : el.textContent + el.children.map(text).join(''));
function find(root, predicate) {
  for (const child of root.children || []) {
    if (typeof child === 'string') continue;
    if (predicate(child)) return child;
    const inner = find(child, predicate); if (inner) return inner;
  }
  return null;
}
const base = (extra = {}) => ({ estado: 'nao_iniciada', versao_controle: 0, parecer: null, nota_maxima: 10, casas_decimais: 1, nota_calculada: null, avaliacao_fim: null, confirmada_em: null,
  equacao_avaliador: '(c1*p1 + c2*p2) / (p1 + p2)',
  criterios: [{ ordem: 1, nome: '<b>Clareza</b>', descricao: null, peso: 2, nota_maxima: 10 }, { ordem: 2, nome: 'Método', descricao: 'Descrição', peso: 3, nota_maxima: 5 }], notas: [], ...extra });
const mineItem = { id_banca: boardId, posicao: 'especialista', estado_acesso: 'avaliacao_liberada', tema: 'Tema fictício da banca', id_versao: versionId };
function pdfResponse(bytes = new Uint8Array([37, 80, 68, 70]), mime = 'application/pdf') {
  let sent = false;
  return { ok: true, status: 200, headers: { get: name => (name === 'content-length' ? String(bytes.byteLength) : name === 'content-type' ? mime : null) },
    body: { async cancel() {}, getReader: () => ({ async read() { if (sent) return { done: true }; sent = true; return { done: false, value: bytes }; }, async cancel() {}, releaseLock() {} }) } };
}
function setup({ initial = base(), search = `?banca=${boardId}`, status = 200, responses = [], calc = [], mine = [mineItem], documentResponse = () => pdfResponse() } = {}, extra = {}) {
  const ids = ['eval-error', 'eval-status', 'eval-panel', 'eval-form', 'eval-criteria', 'eval-opinion', 'eval-save', 'eval-confirm', 'eval-confirm-box',
    'eval-state', 'eval-meta', 'eval-confirm-yes', 'eval-confirm-no', 'eval-heading', 'eval-scale', 'eval-partial', 'eval-score', 'eval-formula', 'eval-calc-note',
    'eval-saved', 'eval-confirm-summary', 'aba-documento', 'aba-avaliacao', 'painel-documento', 'document-empty', 'document-message', 'document-open',
    'document-viewer', 'document-download', 'pdf-canvas', 'pdf-previous', 'pdf-next', 'pdf-indicator', 'pdf-zoom-out', 'pdf-zoom-in', 'pdf-fit', 'pdf-query', 'pdf-search', 'pdf-result'];
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
  nodes['eval-panel'].hidden = true; nodes['eval-confirm-box'].hidden = true; nodes['eval-error'].hidden = true; nodes['document-viewer'].hidden = true;
  const calls = []; let n = 0; let listener;
  const session = { access_token: 'synthetic-token', user: { id: 'member' } };
  const client = { auth: { async getSession() { return { data: { session } }; }, onAuthStateChange(fn) { listener = fn; } } };
  let clientsCreated = 0;
  const opened = [];
  const viewer = { async open(bytes) { opened.push(bytes); }, clear() {} };
  const metis = Object.hasOwn(extra, 'metis') ? extra.metis : { pronto: Promise.resolve({ perfil: { nome: 'Avaliadora' }, menu: [], itens: [] }), cliente: client };
  const json = data => ({ ok: true, status: 200, json: async () => ({ data }) });
  const context = vm.createContext({
    window: { supabase: { createClient: () => { clientsCreated++; return client; } }, metis, location: { search }, addEventListener() {},
      SgtcaPdfPreview: extra.noViewer ? undefined : () => viewer },
    document: { getElementById: id => nodes[id], createElement: tag => new Element(tag), body: new Element('body'), activeElement: null },
    URLSearchParams, AbortController, Blob, Uint8Array, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms === 600 ? 0 : ms), // a espera da nota ao vivo vira imediata no teste
    crypto: { randomUUID: () => `00000000-0000-4000-8000-00000000000${++n}` },
    fetch: async (path, options = {}) => {
      calls.push({ path, options });
      if (path === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'http://local', supabaseAnon: 'synthetic' }) };
      if (status !== 200) return { ok: false, status, json: async () => ({ code: 'X' }) };
      if (path.startsWith('/api/board/mine')) return json({ bancas: mine, proximo_cursor: null });
      if (path.includes('/versions/')) return documentResponse(path);
      if (path.endsWith('/evaluation/calculation')) { const next = calc.shift(); return next?.ok === false ? next : json(next || { completa: false, faltam: 1, nota_calculada: null, calculo_invalido: false }); }
      if ((options.method || 'GET') === 'GET') return json(initial);
      return json(responses.shift() || initial);
    },
  });
  vm.runInContext(script, context);
  return { nodes, calls, opened, clients: () => clientsCreated, ready: context.window.sgtcaBoardEvaluationReady, logout() { listener('SIGNED_OUT', null); } };
}
// A espera da nota ao vivo vira setTimeout(0), que só roda depois de ~1 ms: espera um pouco de verdade e esvazia as promessas.
const settle = async () => { for (let i = 0; i < 3; i++) { await new Promise(resolve => setTimeout(resolve, 3)); for (let j = 0; j < 8; j++) await new Promise(setImmediate); } };
const criteria = app => app.nodes['eval-criteria'].children;
const input = (app, ordem) => find(app.nodes['eval-criteria'], el => el.id === `eval-nota-${ordem}`);
const comment = (app, ordem) => find(app.nodes['eval-criteria'], el => el.id === `eval-com-${ordem}`);
const type = (app, ordem, value) => { const el = input(app, ordem); el.value = value; el.emit('input'); };
const calcCalls = app => app.calls.filter(c => c.path.endsWith('/evaluation/calculation'));

test('carrega a avaliação com Bearer, mostra critérios como texto e limita a faixa', async () => {
  const app = setup(); await app.ready;
  const get = app.calls.find(c => c.path === `/api/board/${boardId}/evaluation`);
  assert.equal(get.options.headers.Authorization, 'Bearer synthetic-token');
  assert.equal(get.options.cache, 'no-store');
  assert.equal(app.nodes['eval-panel'].hidden, false);
  assert.equal(criteria(app).length, 2);
  assert.equal(find(criteria(app)[0], el => el.tagName === 'h3').textContent, '<b>Clareza</b>');
  assert.equal(input(app, 1).dataset.max, '10'); assert.equal(input(app, 2).dataset.max, '5');
  assert.equal(input(app, 1).inputMode, 'decimal');
  assert.equal(app.nodes['eval-confirm'].disabled, true, 'sem todas as notas não há o que confirmar');
  assert.match(app.nodes['eval-scale'].textContent, /2 critérios/);
  assert.equal(text(app.nodes['eval-formula']).includes('(c1*p1 + c2*p2) / (p1 + p2)'), true);
  assert.equal(calcCalls(app).length, 0, 'sem notas na tela não há cálculo a pedir');
  assert.match(app.nodes['eval-calc-note'].textContent, /Faltam 2 critérios/);
});

test('banca inválida na URL não chama a API de avaliação', async () => {
  const app = setup({ search: '?banca=nao-e-uuid' }); await app.ready;
  assert.equal(app.calls.length, 0);
  assert.ok(app.nodes['eval-error'].textContent);
});

test('salvar envia notas, versão esperada e chave nova; nota fora da faixa não sai do navegador; vírgula vale como decimal', async () => {
  const saved = base({ estado: 'rascunho', versao_controle: 1, nota_calculada: 6.7, notas: [{ ordem: 1, nota: 8, comentario: null }, { ordem: 2, nota: 4.5, comentario: 'ok' }] });
  const app = setup({ responses: [saved] }); await app.ready;
  input(app, 1).value = '8'; input(app, 2).value = '5.5';
  app.nodes['eval-form'].emit('submit', { preventDefault() {} }); await settle();
  assert.ok(app.nodes['eval-error'].textContent);
  assert.equal(app.calls.filter(c => c.options.method === 'PUT').length, 0);
  app.nodes['eval-error'].textContent = ''; input(app, 2).value = '4,5'; comment(app, 2).value = ' ok ';
  app.nodes['eval-form'].emit('submit', { preventDefault() {} }); await settle();
  const put = app.calls.find(c => c.options.method === 'PUT');
  const body = JSON.parse(put.options.body);
  assert.deepEqual(body.notas, [{ ordem: 1, nota: 8 }, { ordem: 2, nota: 4.5, comentario: 'ok' }]);
  assert.equal(body.versao_esperada, 0);
  assert.match(body.id_requisicao, /^[0-9a-f-]{36}$/);
  assert.equal(app.nodes['eval-status'].textContent, 'Rascunho salvo.');
  assert.match(app.nodes['eval-saved'].textContent, /^Rascunho salvo às \d\dh\d\d\.$/);
  assert.equal(input(app, 2).value, '4,5');
  assert.equal(app.nodes['eval-confirm'].disabled, false);
  assert.equal(text(app.nodes['eval-score']).startsWith('6,7'), true, 'a nota mostrada é a que o servidor devolveu');
});

test('nota ao vivo: pede o cálculo ao servidor só com ordem e nota, mostra a resposta e não repete o mesmo pedido', async () => {
  const app = setup({ calc: [{ completa: false, faltam: 1, nota_calculada: null, calculo_invalido: false }, { completa: true, faltam: 0, nota_calculada: 6.7, calculo_invalido: false }] });
  await app.ready;
  comment(app, 1).value = 'Comentário que não vai ao cálculo';
  type(app, 1, '8'); await settle();
  assert.equal(calcCalls(app).length, 1);
  assert.deepEqual(JSON.parse(calcCalls(app)[0].options.body), { notas: [{ ordem: 1, nota: 8 }] });
  assert.equal(calcCalls(app)[0].options.method, 'POST');
  assert.match(app.nodes['eval-calc-note'].textContent, /Falta 1 critério/);
  assert.equal(app.nodes['eval-confirm'].disabled, true);
  type(app, 2, '4,5'); await settle();
  assert.deepEqual(JSON.parse(calcCalls(app)[1].options.body), { notas: [{ ordem: 1, nota: 8 }, { ordem: 2, nota: 4.5 }] });
  assert.equal(text(app.nodes['eval-score']), '6,7 de 10');
  assert.equal(app.nodes['eval-partial'].textContent, '6,7');
  assert.equal(app.nodes['eval-confirm'].disabled, false);
  type(app, 2, '4.5'); await settle();
  assert.equal(calcCalls(app).length, 2, 'as mesmas notas não geram outro pedido');
  type(app, 2, '7'); await settle();
  assert.equal(calcCalls(app).length, 2, 'nota fora da faixa não sai do navegador');
  assert.match(app.nodes['eval-calc-note'].textContent, /Corrija a nota do critério 2/);
  assert.equal(input(app, 2).attributes['aria-invalid'], 'true');
  assert.equal(app.nodes['eval-confirm'].disabled, true);
});

test('régua e setas: clique na régua e seta para cima ou para baixo mudam a nota dentro da faixa', async () => {
  const app = setup(); await app.ready;
  const ruler = find(criteria(app)[1], el => el.className === 'regua');
  assert.equal(ruler.attributes['aria-hidden'], 'true');
  assert.equal(ruler.children.length, 11, 'critério de 0 a 5, de meio em meio ponto');
  assert.ok(ruler.children.every(b => b.tabIndex === -1), 'a régua não recebe foco; o campo é o controle de teclado');
  ruler.children[7].emit('click');
  assert.equal(input(app, 2).value, '3,5');
  assert.match(ruler.children[7].className, /is-val/);
  const key = k => input(app, 2).emit('keydown', { key: k, preventDefault() {} });
  key('ArrowUp'); assert.equal(input(app, 2).value, '4');
  key('ArrowUp'); key('ArrowUp'); key('ArrowUp'); assert.equal(input(app, 2).value, '5', 'não passa da nota máxima');
  input(app, 1).value = ''; input(app, 1).emit('keydown', { key: 'ArrowUp', preventDefault() {} }); assert.equal(input(app, 1).value, '0');
  input(app, 1).emit('keydown', { key: 'ArrowDown', preventDefault() {} }); assert.equal(input(app, 1).value, '0', 'não fica negativa');
});

test('nota ao vivo: cálculo inválido do modelo e limite de pedidos aparecem como aviso, sem apagar as notas', async () => {
  const app = setup({ calc: [{ completa: true, faltam: 0, nota_calculada: null, calculo_invalido: true }, { ok: false, status: 429, json: async () => ({ code: 'RATE_LIMITED' }) }] });
  await app.ready;
  type(app, 1, '8'); type(app, 2, '5'); await settle();
  assert.match(app.nodes['eval-calc-note'].textContent, /não pode ser calculada/);
  assert.equal(app.nodes['eval-confirm'].disabled, true, 'com cálculo inválido não se confirma');
  type(app, 2, '4'); await settle();
  assert.match(app.nodes['eval-calc-note'].textContent, /pausou por um minuto/);
  assert.equal(input(app, 1).value, '8');
  assert.equal(app.nodes['eval-panel'].hidden, false);
});

test('confirmar exige o segundo passo e, depois de confirmada, os campos ficam bloqueados', async () => {
  const draft = base({ estado: 'rascunho', versao_controle: 2, nota_calculada: 6.2, notas: [{ ordem: 1, nota: 8, comentario: null }, { ordem: 2, nota: 5, comentario: null }] });
  const done = { ...draft, estado: 'confirmada', versao_controle: 3, confirmada_em: '2026-11-05T10:00:00Z' };
  const app = setup({ initial: draft, responses: [done] }); await app.ready;
  app.nodes['eval-confirm'].emit('click');
  assert.equal(app.nodes['eval-confirm-box'].hidden, false);
  assert.equal(app.calls.filter(c => c.options.method === 'POST' || c.options.method === 'PUT').length, 0);
  const summary = app.nodes['eval-confirm-summary'].children.map(text);
  assert.deepEqual(summary, ['<b>Clareza</b> · peso 28', 'Método · peso 35', 'Sua nota6,2 de 10']);
  app.nodes['eval-confirm-yes'].emit('click'); await settle();
  const post = app.calls.find(c => c.options.method === 'POST' && c.path.endsWith('/evaluation/confirm'));
  assert.equal(JSON.parse(post.options.body).versao_esperada, 2);
  assert.equal(input(app, 1).disabled, true);
  assert.equal(app.nodes['eval-save'].disabled, true);
  assert.equal(app.nodes['eval-confirm'].disabled, true);
  assert.equal(app.nodes['eval-confirm'].hidden, true); assert.equal(app.nodes['eval-save'].hidden, true);
  assert.equal(app.nodes['eval-state'].textContent, 'Confirmada');
  assert.match(app.nodes['eval-meta'].textContent, /Avaliação confirmada/);
  assert.equal(calcCalls(app).length, 0, 'avaliação confirmada não pede cálculo');
});

test('confirmar com alterações não salvas salva antes e mostra no diálogo o que o servidor guardou', async () => {
  const draft = base({ estado: 'rascunho', versao_controle: 2, nota_calculada: 6.2, notas: [{ ordem: 1, nota: 8, comentario: null }, { ordem: 2, nota: 5, comentario: null }] });
  const saved = { ...draft, versao_controle: 3, nota_calculada: 5.6, notas: [{ ordem: 1, nota: 7, comentario: null }, { ordem: 2, nota: 5, comentario: null }] };
  const app = setup({ initial: draft, responses: [saved], calc: [{ completa: true, faltam: 0, nota_calculada: 5.6, calculo_invalido: false }] }); await app.ready;
  type(app, 1, '7'); await settle();
  assert.equal(app.nodes['eval-saved'].textContent, 'Alterações não salvas.');
  await app.nodes['eval-confirm'].emit('click'); await settle();
  const put = app.calls.find(c => c.options.method === 'PUT');
  assert.equal(JSON.parse(put.options.body).versao_esperada, 2);
  assert.equal(app.nodes['eval-confirm-box'].hidden, false);
  assert.equal(text(app.nodes['eval-confirm-summary'].children.at(-1)), 'Sua nota5,6 de 10');
  assert.equal(app.calls.filter(c => c.path.endsWith('/evaluation/confirm')).length, 0, 'confirmar continua exigindo o segundo passo');
});

test('confirmar sem todas as notas avisa e não abre o diálogo', async () => {
  const draft = base({ estado: 'rascunho', versao_controle: 1, notas: [{ ordem: 1, nota: 8, comentario: null }] });
  const app = setup({ initial: draft }); await app.ready;
  await app.nodes['eval-confirm'].emit('click');
  assert.equal(app.nodes['eval-confirm-box'].hidden, true);
  assert.match(app.nodes['eval-error'].textContent, /todos os critérios/);
});

test('documento: acha a versão em Minhas bancas, pede o PDF pelo caminho da banca e abre no leitor', async () => {
  const app = setup(); await app.ready; await settle();
  const doc = app.calls.find(c => c.path.includes('/versions/'));
  assert.equal(doc.path, `/api/board/${boardId}/versions/${versionId}/preview`);
  assert.equal(doc.options.headers.Authorization, 'Bearer synthetic-token');
  assert.equal(doc.options.cache, 'no-store');
  assert.equal(app.opened.length, 1);
  assert.equal(app.nodes['document-viewer'].hidden, false);
  assert.equal(app.nodes['eval-heading'].textContent, 'Tema fictício da banca');
  assert.match(app.nodes['eval-meta'].textContent, /Você participa como especialista/);
  assert.equal(app.calls.some(c => /docx|original/i.test(c.path)), false);
});

test('documento: resposta que não é PDF não abre; sem versão liberada a avaliação segue utilizável', async () => {
  const docx = setup({ documentResponse: () => pdfResponse(new Uint8Array([80, 75]), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') });
  await docx.ready; await settle();
  assert.equal(docx.opened.length, 0);
  assert.match(docx.nodes['document-message'].textContent, /só está disponível em PDF/);
  assert.equal(docx.nodes['document-open'].hidden, false);
  assert.equal(docx.nodes['eval-panel'].hidden, false);
  const none = setup({ mine: [] }); await none.ready; await settle();
  assert.equal(none.calls.some(c => c.path.includes('/versions/')), false);
  assert.match(none.nodes['document-message'].textContent, /não está disponível/);
  assert.equal(none.nodes['eval-panel'].hidden, false);
});

test('403 e logout apagam os dados privados da tela', async () => {
  const denied = setup({ status: 403 }); await denied.ready;
  assert.equal(denied.nodes['eval-panel'].hidden, true);
  assert.equal(criteria(denied).length, 0);
  const app = setup({ initial: base({ estado: 'rascunho', versao_controle: 1, parecer: 'Segredo', notas: [{ ordem: 1, nota: 8, comentario: null }] }) });
  await app.ready; await settle(); app.logout();
  assert.equal(app.nodes['eval-panel'].hidden, true);
  assert.equal(app.nodes['eval-opinion'].value, '');
  assert.equal(criteria(app).length, 0);
  assert.equal(app.nodes['eval-heading'].textContent, 'Avaliação do trabalho');
  assert.equal(app.nodes['document-viewer'].hidden, true);
  assert.equal(app.nodes['eval-partial'].textContent, '—');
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
  assert.equal(app.calls.filter(c => c.options?.method === 'POST' || c.options?.method === 'PUT').length, 0);
});

test('abas do celular: Documento e Sua avaliação alternam o painel oculto', async () => {
  const app = setup(); await app.ready;
  app.nodes['aba-documento'].emit('click');
  assert.equal(app.nodes['aba-documento'].attributes['aria-selected'], 'true');
  assert.equal('data-aba-oculta' in app.nodes['painel-documento'].attributes, false);
  assert.equal('data-aba-oculta' in app.nodes['eval-form'].attributes, true);
  app.nodes['aba-documento'].emit('keydown', { key: 'ArrowRight', preventDefault() {} });
  assert.equal(app.nodes['aba-avaliacao'].attributes['aria-selected'], 'true');
  assert.equal('data-aba-oculta' in app.nodes['painel-documento'].attributes, true);
});

test('página: dentro da moldura, documento e rubrica lado a lado; sem script embutido; o envio continua por formulário', () => {
  const html = fs.readFileSync('avaliacao_banca.html', 'utf8');
  assert.match(html, /<metis-shell atual="minhas-bancas" trilha="Minhas bancas \/ Avaliação" largura="total">/);
  assert.doesNotMatch(html, /my-boards\.css|board-evaluation\.css|SGTCA|site-header|<main|<script(?![^>]*src=)|\son[a-z]+=|https?:\/\//);
  assert.match(html, /<form id="eval-form"/); assert.match(html, /id="eval-confirm-box" class="scrim"/);
  assert.match(html, /class="ws ws--banca"/); assert.match(html, /<canvas id="pdf-canvas"/);
  assert.match(html, /<script src="\/assets\/pdf-preview\.js"><\/script>\s*<script src="\/assets\/board-evaluation\.js">/);
  assert.match(html, /<output class="stat__value" id="eval-score" aria-live="polite">/);
});
