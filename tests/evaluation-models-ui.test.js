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
    const nodes = new Map(), calls = [], timers = [];
    const getElementById = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'coord' } } } }), onAuthStateChange() {} } };
    const window = {
        metis: over.semMetis ? undefined : { pronto: Promise.resolve({ perfil: { nome: 'Coord' }, menu: [], itens: [], semAcesso: over.semAcesso === true }), cliente: over.semCliente ? null : client },
        addEventListener() {},
    };
    const fetch = async (url, options = {}) => {
        calls.push({ url, ...options });
        if (url === '/api/board/evaluation-models/test') { const body = JSON.parse(options.body); return { ok: true, status: 200, json: async () => ({ data: { valido: true, casos: body.casos.map(() => ({ avaliadores: { orientador: 10, especialista: 10, terceiro: 10 }, nota_final: 10 })) } }) }; }
        if (url === '/api/board/evaluation-models') return { ok: true, status: 200, json: async () => ({ data: [model] }) };
        throw new Error(`inesperado ${url}`);
    };
    vm.runInNewContext(script, { window, document: { getElementById, createElement: tag => new Element(tag) }, fetch, Number, String, Object, Promise, JSON, Math, setTimeout: (fn, ms) => { timers.push(fn); return timers.length; }, clearTimeout: () => {} }, { filename: 'evaluation-models.js' });
    return { node: getElementById, calls, timers, flush: async () => { while (timers.length) await timers.shift()(); }, ready: window.sgtcaEvaluationModelsReady };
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
test('modelos: documento na moldura, dentro de Bancas (aba Modelos marcada), sem tema antigo, topo próprio nem SGTCA', () => {
    assert.match(html, /<metis-shell atual="bancas" trilha="Coordenação \/ Bancas \/ Modelos de avaliação">/);
    assert.doesNotMatch(html, /my-boards\.css|board-evaluation\.css|evaluation-models\.css|Voltar ao início|SGTCA/);
    assert.doesNotMatch(html, /<script(?![^>]*src=)/);
    for (const id of ['mod-error', 'mod-status', 'mod-list', 'mod-new', 'mod-editor', 'mod-criteria', 'mod-save', 'mod-cancel', 'mod-test']) assert.match(html, new RegExp(`id="${id}"`));
});

test('modelos guiados: lista diz a fórmula pronta em palavras; fórmulas prontas preenchem a equação editável', async () => {
    const app = setup(); await app.ready;
    assert.match(text(app.node('mod-list')), /Soma das notas/, 'com um critério, c1 é a soma');
    assert.match(text(app.node('mod-list')), /Média dos membros/);
    const presets = app.node('mod-presets-eval').children; assert.equal(presets.length, 4);
    assert.match(text(presets[0]), /Média simples.*média das notas dos critérios/);
    await app.node('mod-new').listeners.click();
    const radio = app.node('mod-presets-final').children[2].children[0];
    radio.checked = true; radio.listeners.change();
    assert.equal(app.node('mod-eq-final').value, 'mediana(orientador;especialista;terceiro)');
});

test('modelos guiados: passos com Voltar/Continuar; salvar só no último; teste ao vivo usa o servidor, espera e não repete', async () => {
    const app = setup(); await app.ready;
    await app.node('mod-new').listeners.click();
    assert.equal(app.node('mod-step-1').hidden, false); assert.equal(app.node('mod-step-2').hidden, true); assert.equal(app.node('mod-save').hidden, true); assert.equal(app.node('mod-prev').hidden, true);
    app.node('mod-next').listeners.click();
    assert.equal(app.node('mod-step-2').hidden, false); assert.equal(app.node('mod-eq-eval').value, '(c1) / 1', 'passo 2 já começa com a média simples');
    app.node('mod-next').listeners.click(); app.node('mod-next').listeners.click();
    assert.equal(app.node('mod-step-4').hidden, false); assert.equal(app.node('mod-save').hidden, false); assert.equal(app.node('mod-next').hidden, true);
    await app.flush();
    const tests = app.calls.filter(c => c.url === '/api/board/evaluation-models/test');
    assert.equal(tests.length, 1, 'vários eventos seguidos viram um pedido só');
    const body = JSON.parse(tests[0].body);
    assert.equal(body.definicao.nome, 'Modelo em edição'); assert.equal(body.casos.length, 2);
    assert.deepEqual(body.casos[0].orientador, { c1: 10 }); assert.deepEqual(body.casos[1].terceiro, { c1: 5 });
    assert.match(text(app.node('mod-test-result')), /Tudo no máximo/);
    app.node('mod-editor').listeners.input({ target: {} }); await app.flush();
    assert.equal(app.calls.filter(c => c.url === '/api/board/evaluation-models/test').length, 1, 'sem mudança, sem novo pedido');
    assert.ok(!app.calls.some(c => c.method === 'POST' && c.url === '/api/board/evaluation-models'), 'testar nunca salva');
});

test('126: exemplos têm uma linha por critério e uma coluna por membro; o teste ao vivo separa cada exemplo em linha própria', async () => {
    const app = setup(); await app.ready;
    await app.node('mod-new').listeners.click();
    await app.node('mod-add').listeners.click();
    const table = app.node('mod-cases').children[0].children.at(-1), rows = table.children;
    assert.deepEqual(rows[0].children.map(c => c.textContent), ['Critério', 'Orient.', 'Espec.', 'Terceiro']);
    assert.equal(rows.length, 3, 'cabeçalho e dois critérios');
    assert.deepEqual(rows[2].children.slice(1).map(td => [td.children[0].dataset.pos, td.children[0].dataset.var]), [['orientador', 'c2'], ['especialista', 'c2'], ['terceiro', 'c2']]);
    for (let i = 0; i < 3; i++) app.node('mod-next').listeners.click();
    await app.flush();
    const result = app.node('mod-test-result').children.at(-1).children;
    assert.ok(result.every(row => row.children.reduce((n, c) => n + (c.colSpan || 1), 0) === 4), 'quatro colunas em todas as linhas');
});
