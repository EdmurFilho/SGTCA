'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const script = fs.readFileSync('public/panel.js', 'utf8');
const ids = ['pn-error', 'pn-status', 'pn-activate', 'pn-activate-form', 'pn-code', 'pn-main', 'pn-window', 'pn-server', 'pn-deploy', 'pn-deploy-note',
    'pn-requests', 'pn-acc-form', 'pn-acc-search', 'pn-acc-list', 'pn-close'];
class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; this.attrs = {}; this.dataset = {}; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
}
function text(node) { return [node.textContent, ...node.children.map(text)].join(' '); }
function find(node, predicate) { if (predicate(node)) return node; for (const child of node.children) { const hit = find(child, predicate); if (hit) return hit; } return null; }
function setup(handler, shell) {
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    nodes['pn-main'].hidden = true;
    const botoes = [Object.assign(new Element('button'), { dataset: { acao: 'backup_agora' } })];
    const calls = []; let created = 0;
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'adm' } } } }) } };
    const window = { supabase: { createClient: () => { created++; return client; } }, location: { href: '/painel' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, confirm: () => true,
        metis: { pronto: Promise.resolve({ perfil: { nome: 'Adm' }, menu: [], itens: [], semAcesso: false }), cliente: client } };
    if (shell) window.metis = shell(client);
    const fetch = async (url, options = {}) => { calls.push({ url, ...options }); return handler(url, options); };
    vm.runInNewContext(script, { window, document: { getElementById: id => nodes[id], createElement: tag => new Element(tag), querySelectorAll: () => botoes },
        fetch, Intl, Date, URLSearchParams, setInterval: () => 1, clearInterval() {}, crypto: { getRandomValues: bytes => bytes }, btoa, Uint8Array, encodeURIComponent });
    return { nodes, calls, window, botoes, created: () => created, ready: window.sgtcaPanelReady };
}
const estado = { expira_em: '2026-11-16T20:00:00Z', risco_ate: null, servidor: { dados: { api: 'ativo' }, atualizado_em: '2026-11-16T19:00:00Z' }, pedidos: [] };
const reply = (data, status = 200, extra = {}) => ({ ok: status < 400, status, json: async () => ({ data, ...extra }) });

test('painel na moldura: usa o cliente da moldura, não busca /api/config e leva a sessão do painel no cabeçalho', async () => {
    const app = setup(url => { if (url === '/api/panel/state') return reply(estado); throw new Error(`inesperado ${url}`); });
    await app.ready;
    assert.equal(app.created(), 0);
    assert.equal(app.calls.some(call => call.url === '/api/config'), false);
    assert.equal(app.calls[0].url, '/api/panel/state');
    assert.equal(app.calls[0].headers.Authorization, 'Bearer token');
    assert.ok(app.calls[0].headers['X-SGTCA-Painel']);
    assert.equal(app.nodes['pn-main'].hidden, false); assert.equal(app.nodes['pn-activate'].hidden, true);
    assert.match(text(app.nodes['pn-requests']), /Nenhum pedido ainda/);
    const tabela = app.nodes['pn-requests'].children[0];
    assert.equal(tabela.attrs.class, 'table table--stack table--flow');
});

test('painel: sem liberação pelo terminal mostra a ativação e não abre o painel', async () => {
    const app = setup(url => ({ ok: false, status: 403, json: async () => ({ code: 'PAINEL_SEM_LIBERACAO', error: 'x' }) }));
    await app.ready;
    assert.equal(app.nodes['pn-activate'].hidden, false); assert.equal(app.nodes['pn-main'].hidden, true);
    assert.match(app.nodes['pn-status'].textContent, /código de ativação/);
});

test('painel: pedidos e contas aparecem como texto, com rótulos para o celular; ação de risco sem ⚠ no texto', async () => {
    const app = setup((url, options) => {
        if (url === '/api/panel/state') return reply({ ...estado, pedidos: [{ criado_em: '2026-11-16T18:00:00Z', acao: 'backup_agora', autor: '<b>Adm</b>', estado: 'concluido', resultado: 'ok' }] });
        if (url.startsWith('/api/access-admin/people')) return { ok: true, status: 200, json: async () => ({ data: { pessoas: [{ id: 'x1', nome: '<i>Ana</i>', ativo: true }] } }) };
        throw new Error(`inesperado ${url}`);
    });
    await app.ready;
    assert.match(text(app.nodes['pn-requests']), /<b>Adm<\/b>/);
    assert.deepEqual(find(app.nodes['pn-requests'], n => n.tagName === 'tr' && n.children[0]?.tagName === 'td').children.map(td => td.attrs['data-label']), ['Quando', 'Ação', 'Quem', 'Situação', 'Resultado']);
    app.nodes['pn-acc-search'].value = 'Ana';
    await app.nodes['pn-acc-form'].emit('submit');
    const lista = text(app.nodes['pn-acc-list']);
    assert.match(lista, /<i>Ana<\/i>/); assert.match(lista, /Encerrar sessões/); assert.match(lista, /Excluir conta/); assert.doesNotMatch(lista, /⚠/);
    const apagar = find(app.nodes['pn-acc-list'], n => n.textContent === 'Excluir conta');
    assert.match(apagar.attrs.class, /btn--danger-soft/);
});

test('painel: ação comum pede confirmação e registra o pedido; cancelar não chama a API', async () => {
    let confirma = false; const pedidos = [];
    const app = setup((url, options) => {
        if (url === '/api/panel/state') return reply(estado);
        if (url === '/api/panel/requests') { pedidos.push(JSON.parse(options.body)); return reply({}); }
        throw new Error(`inesperado ${url}`);
    });
    app.window.confirm = () => confirma;
    await app.ready;
    await app.botoes[0].emit('click');
    assert.equal(pedidos.length, 0);
    confirma = true;
    await app.botoes[0].emit('click');
    assert.deepEqual(pedidos, [{ acao: 'backup_agora', parametro: null, confirmacao: 'backup_agora' }]);
});

test('painel na moldura: sem cliente explica; com "sem acesso" não chama a API; menu indisponível não impede', async () => {
    const semCliente = setup(() => { throw new Error('não deveria chamar'); }, () => ({ pronto: Promise.resolve({ perfil: null, menu: [], itens: [] }), cliente: null }));
    await semCliente.ready;
    assert.equal(semCliente.calls.length, 0); assert.match(semCliente.nodes['pn-error'].textContent, /Não foi possível iniciar a página/);
    const fora = setup(() => { throw new Error('não deveria chamar'); }, client => ({ pronto: Promise.resolve({ perfil: null, menu: [], itens: [], semAcesso: true }), cliente: client }));
    await fora.ready;
    assert.equal(fora.calls.length, 0); assert.equal(fora.nodes['pn-main'].hidden, true);
    const semMenu = setup(url => reply(estado), client => ({ pronto: Promise.reject(new Error('menu')), cliente: client }));
    await semMenu.ready;
    assert.equal(semMenu.calls[0].url, '/api/panel/state');
});

test('painel.html: dentro da moldura sem item marcado (servidor fora do menu), mesmos ids e ações', () => {
    const html = fs.readFileSync('painel.html', 'utf8');
    assert.match(html, /<metis-shell atual="" trilha="Administração \/ Servidor">/);
    assert.doesNotMatch(html, /atual="servidor"/);
    assert.match(html, /<title>Painel administrativo · METIS<\/title>/);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)|\son[a-z]+=|https?:\/\/|campaign-admin\.css|site-header|SGTCA|<main|⚠/);
    assert.ok(html.indexOf('/assets/metis-shell.js') < html.indexOf('/assets/panel.js'));
    for (const id of ids) assert.match(html, new RegExp(`id="${id}"`));
    for (const acao of ['backup_agora', 'verificar_backup', 'reiniciar_api', 'reiniciar_worker', 'aprovar_deploy']) assert.match(html, new RegExp(`data-acao="${acao}"`));
    assert.equal((html.match(/data-risco="1"/g) || []).length, 3);
});
