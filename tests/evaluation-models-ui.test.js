'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const script = fs.readFileSync('public/evaluation-models.js', 'utf8');
const html = fs.readFileSync('modelos_avaliacao.html', 'utf8');

class Element {
    constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.hidden = false; this.disabled = false; this.dataset = {}; this.className = ''; }
    append(...items) { this.children.push(...items.map(item => typeof item === 'string' ? Object.assign(new Element('#text'), { textContent: item }) : item)); }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    setAttribute() {}
    addEventListener(name, callback) { this.listeners[name] = callback; }
    querySelectorAll() { return []; }
    remove() {}
    focus() {}
}
const model = { id_familia: 'f1', versao: 2, nome: '<b>Modelo A</b>', criterios: [{ nome: 'Texto', nota_maxima: 10, peso: 1 }], nota_maxima: 10, casas_decimais: 1, arredondamento: 'baixo', equacao_avaliador: 'c1', equacao_final: 'media(orientador;especialista;terceiro)' };

function setup(over = {}) {
    const nodes = new Map(), calls = [];
    const getElementById = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'coord' } } } }), onAuthStateChange() {} } };
    const window = {
        metis: over.semMetis ? undefined : { pronto: Promise.resolve({ perfil: { nome: 'Coord' }, menu: [], itens: [], semAcesso: over.semAcesso === true }), cliente: over.semCliente ? null : client },
        addEventListener() {},
    };
    const fetch = async (url, options = {}) => {
        calls.push({ url, ...options });
        if (url === '/api/board/evaluation-models') return { ok: true, status: 200, json: async () => ({ data: [model] }) };
        throw new Error(`inesperado ${url}`);
    };
    vm.runInNewContext(script, { window, document: { getElementById, createElement: tag => new Element(tag) }, fetch, Number, String, Object, Promise }, { filename: 'evaluation-models.js' });
    return { node: getElementById, calls, ready: window.sgtcaEvaluationModelsReady };
}
const text = node => [node.textContent, ...node.children.map(text)].join(' ');

test('modelos: na moldura usa o cliente da moldura, sem /api/config nem createClient, e lista o modelo como texto', async () => {
    const app = setup(); await app.ready;
    assert.ok(!app.calls.some(call => call.url === '/api/config'));
    assert.match(text(app.node('mod-list')), /<b>Modelo A<\/b> · v2/);
    assert.equal(app.node('mod-error').textContent, '');
});
test('modelos: sem a moldura ou sem cliente mostra erro em frase e não chama a API', async () => {
    for (const over of [{ semMetis: true }, { semCliente: true }]) {
        const app = setup(over); await app.ready;
        assert.match(app.node('mod-error').textContent, /Não foi possível iniciar a página/);
        assert.equal(app.calls.length, 0);
    }
});
test('modelos: com semAcesso a página não chama a API', async () => {
    const app = setup({ semAcesso: true }); await app.ready;
    assert.equal(app.calls.length, 0);
    assert.equal(app.node('mod-error').textContent, '');
});
test('modelos: documento na moldura, sem tema antigo, topo próprio nem SGTCA, e sem item de menu marcado', () => {
    assert.match(html, /<metis-shell atual="" trilha="Coordenação \/ Bancas \/ Modelos de avaliação">/);
    assert.doesNotMatch(html, /my-boards\.css|board-evaluation\.css|evaluation-models\.css|Voltar|SGTCA/);
    assert.doesNotMatch(html, /<script(?![^>]*src=)/);
    for (const id of ['mod-error', 'mod-status', 'mod-list', 'mod-new', 'mod-editor', 'mod-criteria', 'mod-save', 'mod-cancel', 'mod-test']) assert.match(html, new RegExp(`id="${id}"`));
});
