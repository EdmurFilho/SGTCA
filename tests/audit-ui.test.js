'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const script = fs.readFileSync('public/audit.js', 'utf8');
const ids = ['au-error', 'au-status', 'au-form', 'au-de', 'au-ate', 'au-acao', 'au-email', 'au-id', 'au-req', 'au-submit', 'au-export', 'au-export-xlsx', 'au-rows', 'au-more'];
class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; this.attrs = {}; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
}
function text(node) { return [node.textContent, ...node.children.map(text)].join(' '); }
async function settle() { for (let i = 0; i < 6; i++) await new Promise(setImmediate); }
function setup(handler, shell, extra = {}) {
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    const calls = []; let created = 0;
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'gestor' } } } }) } };
    const window = { supabase: { createClient: () => { created++; return client; } }, location: { href: '/audit' },
        metis: { pronto: Promise.resolve({ perfil: { nome: 'Gestora' }, menu: [], itens: [], semAcesso: false }), cliente: client } };
    if (shell) window.metis = shell(client);
    Object.assign(window, extra.window || {});
    for (const [id, node] of Object.entries(extra.nodes || {})) nodes[id] = node;
    const fetch = async (url, options = {}) => { calls.push({ url, ...options }); return handler(url, options); };
    vm.runInNewContext(script, { window, document: { getElementById: id => nodes[id], createElement: tag => new Element(tag), body: new Element('body') },
        fetch, Intl, Date, URLSearchParams, URL, setTimeout, Blob: class {} });
    return { nodes, calls, window, created: () => created, ready: window.sgtcaAuditReady };
}
const evento = { ocorrido_em: '2026-11-10T12:00:00Z', acao: 'conta.criada', ator_tipo: 'usuario', ator: 'Gestora', ator_email: 'g@example.test', recurso: 'conta', id_recurso: null, request_id: 'req-1', metadados: { a: 1 } };
const reply = data => ({ ok: true, status: 200, json: async () => ({ data }) });

test('auditoria na moldura: usa o cliente da moldura, não busca /api/config e não consulta ao abrir', async () => {
    const app = setup(() => { throw new Error('inesperado'); });
    await app.ready;
    assert.equal(app.created(), 0);
    assert.equal(app.calls.length, 0, 'abrir a página não registra consulta');
    assert.equal(app.nodes['au-submit'].disabled, false);
    assert.match(app.nodes['au-status'].textContent, /Escolha os filtros/);
    assert.match(app.nodes['au-de'].value, /^\d{4}-\d{2}-\d{2}$/);
});

test('auditoria: consulta com os mesmos parâmetros, mostra eventos como texto e rótulos para o celular', async () => {
    const app = setup(url => reply({ eventos: [{ ...evento, ator: '<b>Gestora</b>' }], proximo_cursor: null }));
    await app.ready;
    app.nodes['au-email'].value = ' g@example.test '; app.nodes['au-id'].value = '';
    await app.nodes['au-form'].emit('submit');
    assert.equal(app.calls.length, 1);
    assert.match(app.calls[0].url, /^\/api\/audit\/events\?/);
    assert.match(app.calls[0].url, /email=g%40example.test/); assert.match(app.calls[0].url, /limit=50/);
    assert.equal(app.calls[0].headers.Authorization, 'Bearer token');
    const [linha] = app.nodes['au-rows'].children;
    assert.equal(linha.tagName, 'tr');
    assert.deepEqual(linha.children.map(td => td.attrs['data-label']), ['Quando', 'Ação', 'Quem', 'Registro', 'Detalhes']);
    assert.match(text(linha), /<b>Gestora<\/b>/); // texto literal, nunca HTML
    assert.match(text(linha), /requisição req-1/);
    assert.equal(app.nodes['au-more'].hidden, true);
});

test('auditoria: sem eventos mostra a frase; identificador inválido explica o erro; 403 de verificação leva a /mfa', async () => {
    const vazio = setup(() => reply({ eventos: [], proximo_cursor: null }));
    await vazio.ready; await vazio.nodes['au-form'].emit('submit');
    assert.match(text(vazio.nodes['au-rows']), /Nenhum evento com esses filtros/);
    const invalido = setup(() => { throw new Error('não deveria chamar'); });
    await invalido.ready; invalido.nodes['au-id'].value = 'x';
    await invalido.nodes['au-form'].emit('submit');
    assert.equal(invalido.nodes['au-error'].textContent, 'Identificador do registro inválido.');
    const mfa = setup(() => ({ ok: false, status: 403, json: async () => ({ code: 'MFA_REQUIRED', error: 'x' }) }));
    await mfa.ready; await mfa.nodes['au-form'].emit('submit');
    assert.equal(mfa.window.location.href, '/mfa');
});

test('auditoria na moldura: sem cliente explica; com "sem acesso" não chama a API; menu indisponível não impede', async () => {
    const semCliente = setup(() => { throw new Error('não deveria chamar'); }, () => ({ pronto: Promise.resolve({ perfil: null, menu: [], itens: [] }), cliente: null }));
    await semCliente.ready;
    assert.equal(semCliente.calls.length, 0); assert.match(semCliente.nodes['au-error'].textContent, /Não foi possível iniciar a página/);
    const fora = setup(() => { throw new Error('não deveria chamar'); }, client => ({ pronto: Promise.resolve({ perfil: null, menu: [], itens: [], semAcesso: true }), cliente: client }));
    await fora.ready;
    assert.equal(fora.calls.length, 0); assert.equal(fora.nodes['au-submit'].disabled, false);
    const semMenu = setup(() => reply({ eventos: [], proximo_cursor: null }), client => ({ pronto: Promise.reject(new Error('menu')), cliente: client }));
    await semMenu.ready; await semMenu.nodes['au-form'].emit('submit');
    assert.equal(semMenu.calls.length, 1);
});

test('auditoria.html: dentro da moldura, mesmos ids, sem tema antigo nem topo próprio', () => {
    const html = fs.readFileSync('auditoria.html', 'utf8');
    assert.match(html, /<metis-shell atual="auditoria" trilha="Administração \/ Auditoria">/);
    assert.match(html, /<title>Auditoria · METIS<\/title>/);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)|\son[a-z]+=|https?:\/\/|campaign-admin\.css|site-header|SGTCA|<main/);
    assert.ok(html.indexOf('/assets/metis-shell.js') < html.indexOf('/assets/audit.js'));
    for (const id of ids) assert.match(html, new RegExp(`id="${id}"`));
    assert.match(html, /<input type="hidden" id="au-id">/); // F2-A: o id escolhido no seletor fica no mesmo au-id
    assert.match(html, /<label class="label" for="au-id-busca">Registro<\/label><div class="picker" id="au-id-picker"><div class="input-group">.*?<input class="input" id="au-id-busca" type="text" role="combobox" aria-expanded="false" aria-controls="au-id-lista"[^>]*><\/div><div class="picker__list" hidden><\/div><input type="hidden" id="au-id"><\/div>/);
    assert.doesNotMatch(html, /placeholder="UUID"|Identificador do registro/);
    assert.ok(html.indexOf('/assets/metis-picker.js') > 0 && html.indexOf('/assets/metis-picker.js') < html.indexOf('/assets/audit.js'));
    assert.equal((html.match(/btn--primary/g) || []).length, 1);
});

// F2-A: o filtro "Registro" virou seletor. Um substituto do componente registra como a página o liga.
function withPicker(handler) {
    const root = new Element(); root.querySelector = () => null;
    const busca = new Element();
    const holder = {};
    const MetisPicker = { attach(node, options) { const api = { node, options, _v: '', value() { return this._v; } }; holder.api = api; return api; } };
    const app = setup(handler, null, { window: { MetisPicker }, nodes: { 'au-id-picker': root, 'au-id-busca': busca } });
    return { app, holder, busca };
}
test('auditoria: o seletor Registro busca no servidor; código copiado vale sem ir ao servidor; erro vira frase', async () => {
    const id = '123e4567-e89b-42d3-a456-426614174077';
    const { app, holder } = withPicker(url => url.startsWith('/api/busca/')
        ? reply({ itens: [{ id, rotulo: 'Helena Brandão', detalhe: 'Conta · he***@example.test', tipo: 'conta' }], mais: false })
        : reply({ eventos: [], proximo_cursor: null }));
    await app.ready;
    assert.equal(holder.api.node, app.nodes['au-id-picker']);
    const out = await holder.api.options.search('Hel', { signal: undefined });
    assert.equal(out.itens[0].rotulo, 'Helena Brandão');
    assert.equal(app.calls.at(-1).url, '/api/busca/registros-auditoria?q=Hel');
    assert.equal(app.calls.at(-1).headers.Authorization, 'Bearer token'); assert.equal(app.calls.at(-1).cache, 'no-store');
    const before = app.calls.length;
    const pasted = await holder.api.options.search(` ${id.toUpperCase()} `, {});
    assert.equal(app.calls.length, before, 'código colado não consulta o servidor');
    assert.deepEqual(JSON.parse(JSON.stringify(pasted.itens)), [{ id, rotulo: 'Código copiado', detalhe: id }]);
    const negado = withPicker(() => ({ ok: false, status: 403, json: async () => ({ error: 'Sua conta não pode fazer esta busca.' }) }));
    await negado.app.ready;
    await assert.rejects(negado.holder.api.options.search('Hel', {}), /não pode fazer esta busca/);
    const muitas = withPicker(() => ({ ok: false, status: 429, json: async () => ({}) }));
    await muitas.app.ready;
    await assert.rejects(muitas.holder.api.options.search('Hel', {}), /Muitas buscas/);
});
test('auditoria: consulta leva o id escolhido em idRecurso; texto digitado sem escolha avisa e não consulta', async () => {
    const id = '123e4567-e89b-42d3-a456-426614174077';
    const { app, holder, busca } = withPicker(() => reply({ eventos: [], proximo_cursor: null }));
    await app.ready;
    busca.value = 'Helena';
    await app.nodes['au-form'].emit('submit');
    assert.equal(app.calls.length, 0);
    assert.equal(app.nodes['au-error'].textContent, 'Escolha o registro na lista ou apague o texto do campo Registro.');
    busca.value = ''; holder.api._v = id; app.nodes['au-id'].value = id; // o componente grava o id no campo oculto au-id
    await app.nodes['au-form'].emit('submit');
    assert.equal(app.calls.length, 1);
    assert.match(app.calls[0].url, new RegExp(`idRecurso=${id}`));
});
