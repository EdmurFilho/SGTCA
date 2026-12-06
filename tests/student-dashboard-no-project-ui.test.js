'use strict';
// Painel do aluno sem projeto: a inscrição legada foi encerrada (API responde 410), então o formulário fica oculto
// e o aluno é orientado a usar /campaigns. Executa public/student-dashboard.js num contexto vm, como os demais testes de UI.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const source = fs.readFileSync('public/student-dashboard.js', 'utf8');
const html = fs.readFileSync('dashboard_aluno.html', 'utf8');

class Element {
    constructor() { this.style = {}; this.listeners = {}; this.children = []; this.textContent = ''; this.value = ''; this.innerHTML = ''; this.className = ''; this.classList = { add() {}, remove() {} }; }
    addEventListener(key, listener) { this.listeners[key] = listener; }
    replaceChildren(...children) { this.children = children; }
    add(child) { this.children.push(child); }
    appendChild(child) { this.children.push(child); }
    setAttribute() {}
    get options() { return this.children; }
}

async function open({ project = null, orientadores = [] } = {}) {
    const nodes = new Map(), node = (id) => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
    const requests = [], state = { session: { access_token: 'token-A', user: { id: 'A' } } };
    const window = {
        location: { origin: 'http://local.test', protocol: 'http:', href: 'http://local.test/project', search: '', reload() {} },
        addEventListener() {}, SgtcaDocumentPreparations: () => ({ clear() {}, setProject() {} }),
        supabase: { createClient: () => ({ auth: { getSession: async () => ({ data: { session: state.session } }), onAuthStateChange() {} } }) },
    };
    const data = (url) => url.includes('/projetos?') ? { projetos: [] } : url.includes('/versoes') ? { versoes: [] }
        : { perfil: { funcao: 'aluno', nome: 'Conta A' }, projeto: project, orientadores };
    window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente: window.supabase.createClient() }; // moldura: o cliente é o da <metis-shell>
    vm.runInNewContext(source, {
        window, document: { getElementById: node, querySelectorAll: () => [], createElement: () => new Element() }, URL, URLSearchParams,
        Option: class extends Element { constructor(text, value) { super(); this.textContent = text; this.value = value; } },
        fetch: async (url, options) => {
            if (url.endsWith('/api/config')) return { ok: true, json: async () => ({ supabaseUrl: 'local', supabaseAnon: 'synthetic' }) };
            requests.push({ url, options });
            return { ok: true, json: async () => ({ data: data(url) }) };
        },
    });
    for (let i = 0; i < 12; i++) await new Promise(setImmediate);
    return { node, requests };
}

test('sem projeto: oculta o formulário legado, desabilita o envio e orienta para /campaigns', async () => {
    const page = await open({ project: null, orientadores: [] });
    assert.equal(page.node('form-inscricao').hidden, true);
    assert.equal(page.node('btn-inscrever').disabled, true);
    assert.equal(page.node('estado-sem-orientador').style.display, 'block', 'o cartão de orientação é exibido');
    const alert = page.node('inscricao-alert');
    assert.match(alert.className, /\bvisible\b/);
    assert.match(alert.className, /alert-inline--warn/);
    assert.match(page.node('inscricao-alert-msg').textContent, /Inscrições/);
    assert.match(page.node('inscricao-alert-msg').textContent, /\/campaigns/);
    assert.equal(page.node('select-orientador').children.length, 0);
    assert.match(page.node('select-orientador').innerHTML, /Nenhum orientador/);
    assert.ok(!page.requests.some((request) => /inscrever/.test(request.url)), 'nenhuma chamada à inscrição legada');
});

test('sem projeto e API devolvendo orientadores: o formulário legado continua oculto e nada é enviado', async () => {
    const page = await open({ project: null, orientadores: [{ id: 'o1', nome: 'Orientador sintético', vagas: 2 }] });
    assert.equal(page.node('form-inscricao').hidden, true);
    assert.equal(page.node('btn-inscrever').disabled, true);
    assert.match(page.node('inscricao-alert-msg').textContent, /Inscrições/);
    assert.doesNotMatch(page.node('select-orientador').innerHTML, /Orientador sintético/);
    assert.ok(!page.requests.some((request) => /inscrever/.test(request.url)), 'nenhuma chamada à inscrição legada');
});

test('com projeto: o formulário legado não é tocado e o estado de inscrito é exibido', async () => {
    const page = await open({ project: { id: 'p1', tema_proposto: 'Tema sintético', status: 'inscrito' } });
    assert.notEqual(page.node('form-inscricao').hidden, true);
    assert.equal(page.node('estado-sem-orientador').style.display === 'block', false);
    assert.equal(page.node('inscricao-alert-msg').textContent, '');
});

test('a página não força exibição do formulário por CSS que anularia o atributo hidden', () => {
    assert.doesNotMatch(html, /#form-inscricao\s*\{[^}]*display\s*:/);
    assert.match(html, /<form id="form-inscricao"/);
});

test('na moldura: o painel usa window.metis, sem /api/config nem menu de perfil próprio, e a página tem os ids dos estados', () => {
    assert.match(html, /<metis-shell atual="" trilha="Meu TCA">/);
    assert.doesNotMatch(html, /SGTCA|<header|<main|<script>|\son[a-z]+=|profile-menu|fonts\.googleapis/);
    assert.doesNotMatch(source, /createClient|\/api\/config|SgtcaProfileMenu/);
    for (const id of ['loading-state', 'estado-sem-orientador', 'estado-inscrito', 'estado-erro-sessao', 'select-projeto', 'projeto-tema', 'version-list', 'form-upload-documento', 'archive-consent']) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(!html.includes('id="document-preparations"'), 'UI-DOCS: a lista de envios saiu do Meu TCA');
});
