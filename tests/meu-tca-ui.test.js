'use strict';
// Meu TCA (F1-F): versões, Trilha em miniatura, área de arrastar e estados do envio de PDF.
// Executa public/student-dashboard.js e public/document-preparations.js num DOM falso, como os demais testes de interface.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const dashboard = fs.readFileSync('public/student-dashboard.js', 'utf8');
const preparationsSource = fs.readFileSync('public/document-preparations.js', 'utf8');
const html = fs.readFileSync('dashboard_aluno.html', 'utf8');
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };

class Element {
    constructor(tag = 'div') {
        this.tag = tag; this.style = {}; this.listeners = {}; this.children = []; this.attrs = {};
        this.textContent = ''; this.value = ''; this.className = ''; this.hidden = false; this.files = []; this.disabled = false;
        const classes = new Set();
        this.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) };
        this.classes = classes;
    }
    addEventListener(key, listener) { this.listeners[key] = listener; }
    replaceChildren(...children) { this.children = children; }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.children.push(child); }
    add(child) { this.children.push(child); }
    setAttribute(key, value) { this.attrs[key] = value; }
    contains() { return false; }
    get options() { return this.children; }
}
const walk = (node) => [node, ...node.children.flatMap(walk)];
const texts = (node) => walk(node).map((n) => n.textContent).filter(Boolean);

async function open({ project = { id: 'p1', tema_proposto: 'Tema de teste do trabalho', status: 'em_producao' }, versions = [], myResult = { liberado: false } } = {}) {
    const nodes = new Map(), node = (id) => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
    const state = { session: { access_token: 'token-A', user: { id: 'A' } } };
    let preparationOptions = null, consentOptions = null;
    const window = {
        location: { origin: 'http://local.test', protocol: 'http:', href: 'http://local.test/project', search: '', reload() {} },
        addEventListener() {},
        SgtcaDocumentPreparations: (options) => { preparationOptions = options; return { clear() {}, setProject() {} }; },
        SgtcaArchiveConsent: (options) => { consentOptions = options; return { clear() {}, async setProject() {} }; },
        supabase: { createClient: () => ({ auth: { getSession: async () => ({ data: { session: state.session } }), onAuthStateChange() {} } }) },
    };
    window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente: window.supabase.createClient() };
    vm.runInNewContext(dashboard, {
        window, document: { getElementById: node, querySelectorAll: () => [], createElement: (tag) => new Element(tag) }, URL, URLSearchParams, Date,
        Option: class extends Element { constructor(text, value) { super(); this.textContent = text; this.value = value; } }, console,
        fetch: async (url) => ({ ok: true, json: async () => ({ data: url.includes('/my-result/') ? myResult : url.includes('/projetos?') ? { projetos: [] }
            : url.includes('/versoes') ? { versoes: versions } : { perfil: { funcao: 'aluno', nome: 'Conta A' }, projeto: project, orientadores: [] } }) }),
    });
    await settle();
    return { node, preparationOptions, consentOptions };
}
const version = (n, changes = {}) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, numero_versao: n, nome_original: `trabalho-v${n}.pdf`, tamanho_original: 2048 * n,
    criado_em: `2026-10-0${n}T15:00:00Z`, inspecao_estado: 'aprovado', estado: 'pronto', tipo_original: 'application/pdf', revisao: null, ...changes });

test('versões: da mais recente para a mais antiga, com situação do parecer em palavra, link Abrir e Baixar', async () => {
    const page = await open({ versions: [version(1, { revisao: { concluida: true } }), version(3), version(2, { inspecao_estado: 'pendente', estado: 'quarentena' }), version(4, { inspecao_estado: 'rejeitado' })] });
    const items = page.node('version-list').children;
    assert.deepEqual(items.map((item) => item.children[0].children[0].textContent), ['Versão 4', 'Versão 3', 'Versão 2', 'Versão 1']);
    const chips = items.map((item) => item.children[0].children[2]);
    assert.deepEqual(chips.map((chip) => chip.textContent), ['Arquivo recusado', 'Aguardando parecer', 'Em inspeção', 'Parecer publicado']);
    assert.deepEqual(chips.map((chip) => chip.className), ['chip chip--danger', 'chip chip--action', 'chip chip--warn', 'chip chip--ok']);
    assert.match(items[3].className, /version-item--corrected/);
    assert.doesNotMatch(items[0].className + items[1].className + items[2].className, /version-item--corrected/);
    const [abrir, baixar] = items[1].children[1].children;
    assert.equal(abrir.textContent, 'Abrir');
    assert.match(abrir.href, /^http:\/\/local\.test\/review\?version=00000000-0000-4000-8000-000000000003$/);
    assert.equal(baixar.textContent, 'Baixar');
    assert.equal(baixar.disabled, false);
    assert.equal(items[2].children[1].children[1].disabled, true, 'sem inspeção aprovada não baixa');
    assert.equal(items[0].children[1].children[1].disabled, true, 'arquivo recusado não baixa');
});

test('sem versões: estado vazio que explica o porquê', async () => {
    const page = await open({ versions: [] });
    const [empty] = page.node('version-list').children;
    assert.match(empty.className, /\bempty\b/);
    assert.ok(texts(empty).some((t) => /Nenhuma versão enviada ainda/.test(t)));
    assert.ok(texts(empty).some((t) => /aparece aqui/.test(t)));
});

const trilha = (page) => {
    const [etapa] = page.node('projeto-trilha').children;
    const [mini, nome] = etapa.children;
    return { barras: mini.children.map((b) => b.className), nome: nome.textContent };
};
test('Trilha em miniatura: etapa vem do status do projeto, como no Início', async () => {
    assert.deepEqual(trilha(await open({ project: { id: 'p', tema_proposto: 'Tema longo o bastante', status: 'inscrito' } })), { barras: ['d', 'c', '', '', '', ''], nome: 'Tema' });
    assert.deepEqual(trilha(await open()), { barras: ['d', 'd', 'c', '', '', ''], nome: 'Produção' });
    assert.deepEqual(trilha(await open({ project: { id: 'p', tema_proposto: '', status: 'em_producao' } })).nome, 'Tema', 'sem tema não há produção');
    assert.deepEqual(trilha(await open({ project: { id: 'p', tema_proposto: 'Tema', status: 'enviado_banca' } })), { barras: ['d', 'd', 'd', 'c', '', ''], nome: 'Banca' });
    assert.equal(trilha(await open({ project: { id: 'p', tema_proposto: 'Tema', status: 'enviado_banca' }, myResult: { liberado: true } })).nome, 'Resultado');
    assert.equal(trilha(await open({ project: { id: 'p', tema_proposto: 'Tema', status: 'ajustes_requeridos' } })).nome, 'Resultado');
    assert.deepEqual(trilha(await open({ project: { id: 'p', tema_proposto: 'Tema', status: 'aprovado' } })), { barras: ['d', 'd', 'd', 'd', 'd', 'c'], nome: 'Acervo' });
});

test('Trilha em miniatura: aprovado e publicado no acervo conclui todas as etapas', async () => {
    const page = await open({ project: { id: 'p', tema_proposto: 'Tema', status: 'aprovado' } });
    page.consentOptions.onChange({ decisao: 'autorizada', publicado_no_acervo: true });
    assert.deepEqual(trilha(page), { barras: ['d', 'd', 'd', 'd', 'd', 'd'], nome: 'Concluído, no acervo' });
    page.consentOptions.onChange({ decisao: 'revogada', publicado_no_acervo: false });
    assert.equal(trilha(page).nome, 'Acervo');
});

test('arrastar: o arquivo solto vira a seleção, mostra nome e tamanho e destaca a área enquanto está por cima', async () => {
    const page = await open();
    const zona = page.node('envio-zona'), input = page.node('input-documento');
    let prevented = 0; const event = (extra = {}) => ({ preventDefault() { prevented++; }, ...extra });
    zona.listeners.dragover(event({ dataTransfer: {} }));
    assert.ok(zona.classes.has('is-sobre'));
    zona.listeners.dragleave(event({ relatedTarget: null }));
    assert.ok(!zona.classes.has('is-sobre'));
    const arquivo = { name: 'Meu trabalho.pdf', size: 3 * 1048576, type: 'application/pdf' };
    zona.listeners.dragover(event({ dataTransfer: {} }));
    zona.listeners.drop(event({ dataTransfer: { files: [arquivo] } }));
    assert.deepEqual(input.files, [arquivo]);
    assert.ok(!zona.classes.has('is-sobre'));
    assert.ok(zona.classes.has('tem-arquivo'));
    assert.equal(page.node('envio-arquivo').textContent, 'Meu trabalho.pdf · 3.0 MB');
    assert.ok(prevented >= 3, 'o navegador não abre o arquivo por conta própria');
});

test('arrastar: mais de um arquivo é recusado em frase; campo bloqueado ignora o que for solto', async () => {
    const page = await open();
    const zona = page.node('envio-zona'), input = page.node('input-documento'), feedback = page.node('repository-feedback');
    const a = { name: 'a.pdf', size: 10 }, b = { name: 'b.pdf', size: 10 };
    zona.listeners.drop({ preventDefault() {}, dataTransfer: { files: [a, b] } });
    assert.deepEqual(input.files, []);
    assert.equal(feedback.textContent, 'Envie um arquivo por vez.');
    assert.match(feedback.className, /\berror\b/);
    input.disabled = true;
    feedback.textContent = '';
    zona.listeners.drop({ preventDefault() {}, dataTransfer: { files: [a] } });
    assert.deepEqual(input.files, []);
    assert.equal(feedback.textContent, '');
});

test('enviar sem escolher arquivo diz o que fazer; com arquivo escolhido não acrescenta aviso', async () => {
    const page = await open();
    const form = page.node('form-upload-documento'), feedback = page.node('repository-feedback');
    form.listeners.submit({ preventDefault() {} });
    assert.equal(feedback.textContent, 'Escolha ou arraste um PDF antes de continuar.');
    feedback.textContent = '';
    page.node('input-documento').files = [{ name: 'a.pdf', size: 10 }];
    form.listeners.submit({ preventDefault() {} });
    assert.equal(feedback.textContent, '');
});

test('estados do envio: progresso enquanto envia, mensagem verde no sucesso e vermelha no erro; trocar o arquivo limpa a mensagem', async () => {
    const page = await open();
    const { onState } = page.preparationOptions;
    const progresso = page.node('envio-progresso'), feedback = page.node('repository-feedback');
    page.node('input-documento').files = [{ name: 'versao-2.pdf', size: 1000 }];
    onState({ busy: true, uploading: true, retry: true, tone: '', message: '' });
    assert.equal(progresso.hidden, false);
    assert.equal(page.node('envio-progresso-texto').textContent, 'Enviando versao-2.pdf…');
    onState({ busy: false, uploading: false, retry: false, tone: 'ok', message: 'Arquivo recebido. Aguarde a inspeção.' });
    assert.equal(progresso.hidden, true);
    assert.equal(feedback.className, 'repository-feedback ok');
    onState({ busy: false, uploading: false, retry: false, tone: 'error', message: 'O arquivo excede 15 MB.' });
    assert.equal(feedback.className, 'repository-feedback error');
    feedback.textContent = 'O arquivo excede 15 MB.';
    page.node('input-documento').listeners.change();
    assert.equal(feedback.textContent, '');
    assert.equal(feedback.className, 'repository-feedback');
});

test('módulo de preparações avisa a página: envio em andamento, sucesso e erro com o tom certo', async () => {
    class El { constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.value = ''; this.files = []; this.textContent = ''; }
        append(...n) { this.children.push(...n); } prepend(...n) { this.children.unshift(...n); } replaceChildren(...n) { this.children = n; } setAttribute() {}
        addEventListener(k, f) { this.listeners[k] = f; } focus() {} }
    const events = [];
    let release; const gate = new Promise((r) => { release = r; });
    let id = 0;
    const respond = (data, status = 200) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => ({ data }) });
    const window = { addEventListener() {}, SgtcaPdfPreview: () => ({ clear() {}, async open() {} }) };
    const document = { hidden: false, createElement: (t) => new El(t), addEventListener() {} };
    let post = 0;
    vm.runInNewContext(preparationsSource, { window, document, Uint8Array, AbortController, Date, crypto: { randomUUID: () => `r-${++id}` },
        setTimeout: () => 1, clearTimeout() {}, fetch: async (url, o) => {
            if (o?.method === 'POST') { post++; if (post === 1) return gate; return respond(null, 413); }
            return respond({ projeto: { id: 'project' }, itens: [], proxima_pagina: null });
        } });
    const form = new El('form'), input = new El('input'), submit = new El('button'), feedback = new El('p');
    const app = window.SgtcaDocumentPreparations({ root: new El('root'), form, input, submit, feedback, getSession: async () => ({ access_token: 't', user: { id: 'A' } }),
        getOwner: () => 'A', onConfirmed: async () => {}, onState: (e) => events.push({ ...e }) });
    app.setProject('project'); await settle();
    input.files = [{ name: 'a.pdf', type: 'application/pdf', size: 30 }];
    form.listeners.submit({ preventDefault() {} }); await settle();
    assert.ok(events.some((e) => e.uploading === true), 'avisou que está enviando');
    release(respond({ id: 'a1', id_projeto: 'project', versao_controle: 1, estado: 'quarentena', nome_original: 'a.pdf', tipo_original: 'application/pdf', expira_em: new Date(Date.now() + 60000).toISOString(),
        acoes: { visualizar_previa: false, confirmar: false, descartar: true } })); await settle();
    const ultimo = events.at(-1);
    assert.equal(ultimo.uploading, false);
    assert.equal(ultimo.tone, 'ok');
    assert.equal(ultimo.message, 'Arquivo recebido. Aguarde a inspeção.');
    input.files = [{ name: 'b.pdf', type: 'application/pdf', size: 30 }];
    form.listeners.submit({ preventDefault() {} }); await settle();
    const erro = events.at(-1);
    assert.equal(erro.tone, 'error');
    assert.equal(erro.message, 'O arquivo excede 15 MB.');
});

test('página: um único botão primário visível, tema sem botão primário e ids preservados', () => {
    const dentroDoEstadoInscrito = html.slice(html.indexOf('id="estado-inscrito"'), html.indexOf('id="estado-erro-sessao"'));
    assert.equal((dentroDoEstadoInscrito.match(/class="btn btn--primary"/g) || []).length, 1, 'só o envio do PDF');
    assert.match(dentroDoEstadoInscrito, /id="btn-upload-documento"[^>]*>/);
    assert.match(dentroDoEstadoInscrito, /class="btn btn--primary" id="btn-upload-documento"/);
    for (const id of ['projeto-tema', 'projeto-orientador', 'projeto-status-pill', 'projeto-trilha', 'projeto-banca', 'projeto-banca-texto', 'form-editar-tema', 'btn-salvar-tema',
        'form-upload-documento', 'input-documento', 'btn-upload-documento', 'preparation-help', 'repository-feedback', 'document-preparations', 'archive-consent', 'version-list', 'envio-zona', 'envio-progresso']) {
        assert.ok(html.includes(`id="${id}"`), id);
    }
    assert.doesNotMatch(html, /\son[a-z]+\s*=|<script>/);
});
