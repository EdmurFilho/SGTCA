'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const script = readFileSync(path.join(__dirname, '../public/my-data.js'), 'utf8');

class Element {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.textContent = ''; this.hidden = false; this.disabled = true; this.value = ''; }
    append(...c) { this.children.push(...c); }
    replaceChildren(...c) { this.children = c; }
    setAttribute(k, v) { this.attributes[k] = v; }
    addEventListener(k, fn) { this.listeners[k] = fn; }
    focus() {} click() {} remove() {}
}
async function settle() { for (let i = 0; i < 8; i++) await new Promise(setImmediate); }
async function setup({ metis = 'ok', retention = 200 } = {}) {
    const nodes = Object.fromEntries(['md-error', 'md-status', 'md-export', 'rt-panel', 'rt-rows', 'rt-form', 'rt-category', 'rt-days', 'rt-reason'].map(id => [id, new Element()]));
    nodes['rt-panel'].hidden = true;
    const state = { requests: [], clientsCreated: 0, hrefs: [] };
    const cliente = { auth: { async getSession() { return { data: { session: { access_token: 'tk', user: { id: 'u1' } } } }; } } };
    const document = { getElementById: id => nodes[id], createElement: t => new Element(t), body: new Element() };
    const window = { location: { set href(v) { state.hrefs.push(v); } }, supabase: { createClient: () => { state.clientsCreated++; return cliente; } } };
    if (metis === 'ok') window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente };
    if (metis === 'sem-acesso') window.metis = { pronto: Promise.resolve({ semAcesso: true }), cliente };
    if (metis === 'sem-cliente') { const p = Promise.reject(new Error('x')); p.catch(() => {}); window.metis = { pronto: p, cliente: null }; }
    const context = vm.createContext({ window, document, Intl, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, setTimeout() {},
        fetch: async url => {
            state.requests.push(url);
            if (url === '/api/retention') return { ok: retention === 200, status: retention, json: async () => ({ data: [{ categoria: 'avisos_lidos', dias: null, versao: 1 }], error: 'sem permissão' }) };
            return { ok: true, status: 200, blob: async () => ({}), json: async () => ({}) };
        } });
    vm.runInContext(script, context);
    await context.window.sgtcaMyDataReady;
    await settle();
    return { nodes, state };
}
test('usa o cliente da moldura, sem /api/config nem createClient', async () => {
    const { nodes, state } = await setup();
    assert.equal(state.clientsCreated, 0);
    assert.equal(state.requests.includes('/api/config'), false);
    assert.equal(nodes['md-export'].disabled, false);
    assert.equal(nodes['rt-panel'].hidden, false, 'coordenação vê a política de retenção');
});
test('quem não é da coordenação não vê a política (403) e o download segue', async () => {
    const { nodes } = await setup({ retention: 403 });
    assert.equal(nodes['rt-panel'].hidden, true);
    assert.equal(nodes['md-export'].disabled, false);
    assert.equal(nodes['md-error'].textContent, '');
});
test('baixar os dados pede o arquivo e confirma em frase', async () => {
    const { nodes, state } = await setup();
    await nodes['md-export'].listeners.click();
    assert.ok(state.requests.includes('/api/my-data/export'));
    assert.match(nodes['md-status'].textContent, /Arquivo baixado/);
});
test('sem cliente da moldura mostra erro em frase; sem acesso não chama a API', async () => {
    let r = await setup({ metis: 'sem-cliente' });
    assert.match(r.nodes['md-error'].textContent, /Atualize/);
    assert.equal(r.nodes['md-export'].disabled, true);
    r = await setup({ metis: 'sem-acesso' });
    assert.deepEqual(r.state.requests, []);
});
