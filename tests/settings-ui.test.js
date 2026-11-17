'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const script = readFileSync(path.join(__dirname, '../public/settings.js'), 'utf8');
const html = readFileSync(path.join(__dirname, '../configuracoes.html'), 'utf8');
const movedHtml = readFileSync(path.join(__dirname, '../meus_dados.html'), 'utf8');

class Element {
    constructor() { this.children = []; this.listeners = {}; this.attributes = {}; this.textContent = ''; this.hidden = false; this.focused = 0; }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k]; }
    removeAttribute(k) { delete this.attributes[k]; }
    addEventListener(k, fn) { this.listeners[k] = fn; }
    focus() { this.focused++; this.onfocus?.(); }
}
async function settle() { for (let i = 0; i < 8; i++) await new Promise(setImmediate); }
const IDS = [...html.matchAll(/id="((?:st|md|rt)-[^"]+)"/g)].map(m => m[1]);

async function setup({ storage = {}, storageThrows = false, dark = false, hash = '', pathname = '/settings', metis = 'ok', me } = {}) {
    const nodes = Object.fromEntries(IDS.map(id => [id, new Element()]));
    const root = new Element();
    const document = { documentElement: root, getElementById: id => nodes[id] };
    const data = { ...storage };
    const localStorage = storageThrows
        ? { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); }, removeItem() { throw new Error('bloqueado'); } }
        : { getItem: k => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: k => { delete data[k]; } };
    const state = { replaced: [], hrefs: [], requests: [], hashes: [] };
    const location = { pathname, hash, replace: url => state.replaced.push(url) };
    Object.defineProperty(location, 'href', { set: v => state.hrefs.push(v), get: () => 'http://local.test' + pathname });
    const cliente = { auth: { async getSession() { return { data: { session: { access_token: 'tk' } } }; }, onAuthStateChange() {} } };
    const window = { location, localStorage, history: { replaceState: (a, b, h) => state.hashes.push(h) }, addEventListener() {},
        matchMedia: () => ({ matches: dark }) };
    if (metis === 'ok') window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente };
    if (metis === 'sem-acesso') window.metis = { pronto: Promise.resolve({ semAcesso: true }), cliente };
    if (metis === 'sem-cliente') { const p = Promise.reject(new Error('x')); p.catch(() => {}); window.metis = { pronto: p, cliente: null }; }
    const context = vm.createContext({ window, document, fetch: async url => {
        state.requests.push(url);
        const body = me || { data: { perfil: { nome: 'Ana Souza', email: 'ana@example.test', funcao: 'professor' } } };
        return { ok: true, status: 200, json: async () => body };
    } });
    vm.runInContext(script, context);
    await settle();
    return { nodes, root, data, state, window };
}
const key = (k) => ({ key: k, preventDefault() { this.prevented = true; } });
const selected = nodes => ['conta', 'seguranca', 'aparencia', 'meus-dados'].filter(k => nodes['st-tab-' + k].attributes['aria-selected'] === 'true');

test('a página tem as quatro seções, os atalhos e os ids que os scripts usam', () => {
    for (const id of ['st-who', 'st-error', 'md-export', 'md-error', 'md-status', 'rt-panel', 'rt-rows', 'rt-form', 'rt-category', 'rt-days', 'rt-reason']) assert.match(html, new RegExp(`id="${id}"`), id);
    for (const href of ['/password', '/mfa']) assert.match(html, new RegExp(`href="${href}"`));
    assert.doesNotMatch(html, /<script>|\son[a-z]+=|SGTCA|https?:\/\//);
    assert.match(html, /<metis-shell atual="" trilha="Conta \/ Configurações">/);
});

test('conta mostra nome, e-mail e papel por textContent', async () => {
    const { nodes } = await setup();
    assert.equal(nodes['st-name'].textContent, 'Ana Souza');
    assert.equal(nodes['st-email'].textContent, 'ana@example.test');
    assert.equal(nodes['st-role'].textContent, 'Professor');
    assert.equal(nodes['st-account'].hidden, false);
    assert.equal(nodes['st-error'].textContent, '');
});

test('troca de senha ou verificação pendentes levam à página certa; sem acesso não chama a API', async () => {
    let r = await setup({ me: { data: { perfil: { nome: 'A' }, trocaSenhaPendente: true } } });
    assert.deepEqual(r.state.hrefs, ['/password']);
    r = await setup({ me: { data: { perfil: { nome: 'A' }, mfaPendente: true } } });
    assert.deepEqual(r.state.hrefs, ['/mfa']);
    r = await setup({ metis: 'sem-acesso' });
    assert.deepEqual(r.state.requests, []);
    r = await setup({ metis: 'sem-cliente' });
    assert.match(r.nodes['st-error'].textContent, /Atualize/);
});

test('abas: clique, setas, Home e End mudam aria-selected, tabindex e painel', async () => {
    const { nodes, state } = await setup();
    assert.deepEqual(selected(nodes), ['conta']);
    assert.equal(nodes['st-painel-conta'].hidden, false);
    assert.equal(nodes['st-painel-seguranca'].hidden, true);
    const press = (id, k) => { const e = key(k); nodes[id].listeners.keydown(e); return e; };
    let e = press('st-tab-conta', 'ArrowRight');
    assert.equal(e.prevented, true);
    assert.deepEqual(selected(nodes), ['seguranca']);
    assert.equal(nodes['st-tab-seguranca'].attributes.tabindex, '0');
    assert.equal(nodes['st-tab-conta'].attributes.tabindex, '-1');
    assert.equal(nodes['st-tab-seguranca'].focused, 1);
    assert.equal(nodes['st-painel-seguranca'].hidden, false);
    assert.equal(nodes['st-painel-conta'].hidden, true);
    press('st-tab-seguranca', 'End');
    assert.deepEqual(selected(nodes), ['meus-dados']);
    press('st-tab-meus-dados', 'ArrowRight');
    assert.deepEqual(selected(nodes), ['conta'], 'dá a volta no fim');
    press('st-tab-conta', 'ArrowLeft');
    assert.deepEqual(selected(nodes), ['meus-dados'], 'dá a volta no começo');
    press('st-tab-meus-dados', 'Home');
    assert.deepEqual(selected(nodes), ['conta']);
    e = press('st-tab-conta', 'a');
    assert.equal(e.prevented, undefined, 'outras teclas passam');
    nodes['st-tab-aparencia'].listeners.click();
    assert.deepEqual(selected(nodes), ['aparencia']);
    assert.equal(state.hashes.at(-1), '#aparencia');
});

test('o endereço com #meus-dados abre a seção Meus dados', async () => {
    const { nodes } = await setup({ hash: '#meus-dados' });
    assert.deepEqual(selected(nodes), ['meus-dados']);
    assert.equal(nodes['st-painel-meus-dados'].hidden, false);
    const outro = await setup({ hash: '#qualquer-coisa' });
    assert.deepEqual(selected(outro.nodes), ['conta'], 'hash desconhecido cai em Conta');
});

test('tema: claro, escuro e seguir o sistema (apaga a chave)', async () => {
    const { nodes, root, data } = await setup({ dark: true });
    assert.equal(nodes['st-theme-system'].attributes['aria-pressed'], 'true');
    nodes['st-theme-light'].listeners.click();
    assert.equal(data['metis.tema'], 'light');
    assert.equal(root.getAttribute('data-theme'), 'light');
    assert.equal(nodes['st-theme-light'].attributes['aria-pressed'], 'true');
    assert.equal(nodes['st-theme-system'].attributes['aria-pressed'], 'false');
    nodes['st-theme-dark'].listeners.click();
    assert.equal(data['metis.tema'], 'dark');
    assert.equal(root.getAttribute('data-theme'), 'dark');
    nodes['st-theme-system'].listeners.click();
    assert.equal('metis.tema' in data, false);
    assert.equal(root.getAttribute('data-theme'), 'dark', 'sistema escuro');
    assert.equal(nodes['st-theme-system'].attributes['aria-pressed'], 'true');
});

test('tema gravado começa marcado; sem valor válido, segue o sistema', async () => {
    let r = await setup({ storage: { 'metis.tema': 'dark' } });
    assert.equal(r.nodes['st-theme-dark'].attributes['aria-pressed'], 'true');
    r = await setup({ storage: { 'metis.tema': 'lixo' } });
    assert.equal(r.nodes['st-theme-system'].attributes['aria-pressed'], 'true');
});

test('tema com localStorage quebrado: aplica na página e avisa em frase', async () => {
    const { nodes, root } = await setup({ storageThrows: true });
    assert.equal(nodes['st-theme-system'].attributes['aria-pressed'], 'true');
    nodes['st-theme-dark'].listeners.click();
    assert.equal(root.getAttribute('data-theme'), 'dark');
    assert.equal(nodes['st-theme-dark'].attributes['aria-pressed'], 'true');
    assert.match(nodes['st-theme-note'].textContent, /Não foi possível guardar/);
    nodes['st-density-compact'].listeners.click();
    assert.equal(root.getAttribute('data-density'), 'compact');
    assert.match(nodes['st-theme-note'].textContent, /Não foi possível guardar/);
});

test('densidade: compacta põe data-density, confortável tira; valor gravado vale ao abrir', async () => {
    const { nodes, root, data } = await setup();
    assert.equal(root.getAttribute('data-density'), undefined);
    assert.equal(nodes['st-density-comfortable'].attributes['aria-pressed'], 'true');
    nodes['st-density-compact'].listeners.click();
    assert.equal(data['metis.densidade'], 'compact');
    assert.equal(root.getAttribute('data-density'), 'compact');
    assert.equal(nodes['st-density-compact'].attributes['aria-pressed'], 'true');
    nodes['st-density-comfortable'].listeners.click();
    assert.equal(data['metis.densidade'], 'comfortable');
    assert.equal(root.getAttribute('data-density'), undefined);
    const r = await setup({ storage: { 'metis.densidade': 'compact' } });
    assert.equal(r.root.getAttribute('data-density'), 'compact');
    assert.equal(r.nodes['st-density-compact'].attributes['aria-pressed'], 'true');
});

test('/my-data leva a Configurações, Meus dados, com link visível e sem script embutido', async () => {
    assert.match(movedHtml, /<a [^>]*href="\/settings#meus-dados"[^>]*>Meus dados agora ficam em Configurações<\/a>/);
    assert.match(movedHtml, /<metis-shell atual=""/);
    assert.doesNotMatch(movedHtml, /<script>|\son[a-z]+=|http-equiv|SGTCA/i);
    assert.match(movedHtml, /<script src="\/assets\/settings\.js"><\/script>/);
    const { state } = await setup({ pathname: '/my-data' });
    assert.deepEqual(state.replaced, ['/settings#meus-dados']);
    assert.deepEqual(state.requests, [], 'não chama a API ao redirecionar');
});
