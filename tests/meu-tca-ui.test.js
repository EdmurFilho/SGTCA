'use strict';
// Meu TCA (F1-F): PDF oficial, parecer, histórico, trilha e envio.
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

async function open({ project = { id: 'p1', tema_proposto: 'Tema de teste do trabalho', status: 'em_producao' },
    versions = [], myResult = { liberado: false }, versionsStatus = 200, previewResponse = pdfResponse } = {}) {
    const nodes = new Map(), node = (id) => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
    const state = { session: { access_token: 'token-A', user: { id: 'A' } } };
    const requests = [], preview = { visible: false, opened: [] }, listeners = {};
    let preparationOptions = null, consentOptions = null;
    const preparationsApi = { clear() {}, setProject() {} };
    const window = {
        location: { origin: 'http://local.test', protocol: 'http:', href: 'http://local.test/project?project=p1', search: '?project=p1', reload() {} },
        addEventListener(key, listener) { listeners[key] = listener; },
        SgtcaPdfPreview: () => ({
            clear() { preview.visible = false; },
            async open(bytes) { preview.opened.push([...bytes]); preview.visible = true; },
        }),
        SgtcaDocumentPreparations: (options) => { preparationOptions = options; return preparationsApi; },
        SgtcaArchiveConsent: (options) => { consentOptions = options; return { clear() {}, async setProject() {} }; },
        supabase: { createClient: () => ({ auth: {
            getSession: async () => ({ data: { session: state.session } }),
            onAuthStateChange(listener) { state.authChanged = listener; },
        } }) },
    };
    window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente: window.supabase.createClient() };
    vm.runInNewContext(dashboard, {
        window, document: { getElementById: node, querySelectorAll: () => [], createElement: (tag) => new Element(tag) },
        URL, URLSearchParams, Date, Blob, Uint8Array, AbortController,
        Option: class extends Element { constructor(text, value) { super(); this.textContent = text; this.value = value; } }, console,
        fetch: async (url, options) => {
            requests.push({ url, options });
            const path = new URL(url).pathname;
            if (path.endsWith('/previa')) return previewResponse(path);
            const status = path.endsWith('/versoes')
                ? (typeof versionsStatus === 'function' ? versionsStatus() : versionsStatus) : 200;
            return { ok: status === 200, status, json: async () => ({
                data: path.includes('/my-result/') ? myResult : path.endsWith('/projetos') ? { projetos: [] }
                    : path.endsWith('/versoes') ? { versoes: versions } : { perfil: { funcao: 'aluno', nome: 'Conta A' }, projeto: project, orientadores: [] },
            }) };
        },
    });
    await settle();
    return { node, preparationOptions, consentOptions, state, requests, preview, listeners, setSelect: (fn) => { preparationsApi.selectFile = fn; } };
}

function pdfResponse() {
    const bytes = Uint8Array.of(37, 80, 68, 70);
    return {
        ok: true, status: 200, json: async () => ({}),
        headers: { get: (key) => ({ 'content-type': 'application/pdf', 'content-length': String(bytes.length) })[key] ?? null },
        body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
    };
}

const version = (n, changes = {}) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, numero_versao: n, nome_original: `trabalho-v${n}.pdf`, tamanho_original: 2048 * n,
    criado_em: `2026-10-0${n}T15:00:00Z`, inspecao_estado: 'aprovado', estado: 'pronto', tipo_original: 'application/pdf', revisao: null,
    documentos: { original: { disponivel: true }, previa: { tipo: 'application/pdf', paginas: 1 } }, ...changes });

test('versões: da mais recente para a mais antiga, com situação do parecer em palavra, link Abrir e Baixar', async () => {
    const page = await open({ versions: [version(1, { revisao: { concluida: true } }), version(3), version(2, { inspecao_estado: 'pendente', estado: 'quarentena' }), version(4, { inspecao_estado: 'rejeitado' })] });
    const items = page.node('version-list').children;
    assert.deepEqual(items.map((item) => item.children[0].children[0].textContent), ['Versão 4', 'Versão 3', 'Versão 2', 'Versão 1']);
    const chips = items.map((item) => item.children[0].children[1]);
    assert.deepEqual(chips.map((chip) => chip.textContent), ['Arquivo recusado', 'Aguardando parecer', 'Em inspeção', 'Parecer publicado']);
    assert.deepEqual(chips.map((chip) => chip.className), ['chip chip--danger', 'chip chip--action', 'chip chip--warn', 'chip chip--ok']);
    assert.deepEqual(items.map(texts), [
        ['Versão 4', 'Arquivo recusado', 'Abrir', 'Baixar'],
        ['Versão 3', 'Aguardando parecer', 'Abrir', 'Baixar'],
        ['Versão 2', 'Em inspeção', 'Abrir', 'Baixar'],
        ['Versão 1', 'Parecer publicado', 'Abrir', 'Baixar'],
    ]);
    assert.match(items[3].className, /version-item--corrected/);
    assert.doesNotMatch(items[0].className + items[1].className + items[2].className, /version-item--corrected/);
    const [abrir, baixar] = items[1].children[1].children;
    assert.equal(abrir.textContent, 'Abrir');
    assert.equal(new URL(abrir.href).pathname, '/review');
    assert.equal(new URL(abrir.href).searchParams.get('version'), version(3).id);
    assert.equal(new URL(abrir.href).searchParams.get('project'), 'p1');
    assert.equal(baixar.textContent, 'Baixar');
    assert.equal(baixar.disabled, false);
    assert.equal(items[2].children[1].children[1].disabled, true, 'sem inspeção aprovada não baixa');
    assert.equal(items[0].children[1].children[1].disabled, true, 'arquivo recusado não baixa');
});

test('PDF oficial: carrega somente a versão mais recente com autenticação e contexto do projeto', async () => {
    const page = await open({ versions: [version(2), version(1)] });
    const requests = page.requests.filter(({ url }) => new URL(url).pathname.endsWith('/previa'));
    assert.equal(requests.length, 1);
    const url = new URL(requests[0].url);
    assert.equal(url.pathname, `/api/aluno/projeto/versoes/${version(2).id}/previa`);
    assert.equal(url.searchParams.get('project'), 'p1');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer token-A');
    assert.equal(requests[0].options.cache, 'no-store');
    assert.deepEqual(page.preview.opened, [[37, 80, 68, 70]]);
    assert.equal(page.preview.visible, true);
    assert.match(page.node('current-version-label').textContent, /Versão 2.*trabalho-v2\.pdf/);
});

test('PDF oficial: versão em inspeção ou sem prévia permanece atual sem exibir PDF anterior', async () => {
    const blocked = [
        { inspecao_estado: 'pendente', estado: 'quarentena' },
        { documentos: { original: { disponivel: true }, previa: null } },
    ];
    for (const changes of blocked) {
        const page = await open({ versions: [version(1), version(2, changes)] });
        assert.match(page.node('current-version-label').textContent, /Versão 2/);
        assert.match(page.node('current-version-status').textContent, /inspeção|indisponível|disponível/i);
        assert.equal(page.preview.visible, false);
        assert.ok(!page.requests.some(({ url }) => new URL(url).pathname.endsWith('/previa')));
    }
});

test('PDF oficial: uma resposta de prévia atrasada não repõe dados após sair', async () => {
    const { promise, resolve } = Promise.withResolvers();
    const page = await open({ versions: [version(1)], previewResponse: () => promise });
    const request = page.requests.find(({ url }) => new URL(url).pathname.endsWith('/previa'));
    assert.ok(request);
    page.state.session = null;
    page.state.authChanged('SIGNED_OUT', null);
    assert.equal(request.options.signal.aborted, true);
    resolve(pdfResponse());
    await settle();
    assert.equal(page.preview.visible, false);
    assert.deepEqual(page.preview.opened, []);
    assert.equal(page.node('current-version-label').textContent, '');
    assert.equal(page.node('current-review-action').children.length, 0);
    assert.equal(page.node('version-list').children.length, 0);
});

test('PDF oficial: confirmar nova versão substitui a anterior e pagehide descarrega o visualizador', async () => {
    const versions = [version(1, { revisao: { concluida: true } })];
    const page = await open({ versions });
    assert.equal(page.preview.visible, true);
    versions.push(version(2));
    await page.preparationOptions.onConfirmed();
    await settle();
    assert.match(page.node('current-version-label').textContent, /Versão 2/);
    assert.equal(page.node('current-review-action').children[0].tag, 'button');
    assert.equal(page.preview.opened.length, 2);
    assert.equal(page.preview.visible, true);
    page.listeners.pagehide();
    assert.equal(page.preview.visible, false);
    assert.equal(page.node('current-version-preview').children.length, 0);
    assert.equal(page.node('current-review').textContent, '');
});

test('PDF oficial: resposta atrasada da versão anterior não substitui a prévia mais recente', async () => {
    const { promise, resolve } = Promise.withResolvers();
    const versions = [version(1)];
    const page = await open({ versions, previewResponse: (path) => path.includes(version(1).id) ? promise : pdfResponse() });
    assert.match(page.node('current-version-status').textContent, /carregando/i);
    const oldRequest = page.requests.find(({ url }) => new URL(url).pathname.endsWith('/previa'));
    versions.push(version(2));
    await page.preparationOptions.onConfirmed();
    assert.equal(oldRequest.options.signal.aborted, true);
    resolve(pdfResponse());
    await settle();
    assert.match(page.node('current-version-label').textContent, /Versão 2/);
    assert.equal(page.node('current-version-status').textContent, '');
    assert.equal(page.preview.opened.length, 1);
    assert.equal(page.preview.visible, true);
});

test('PDF oficial: falha ao atualizar após confirmação retira a versão anterior do cartão atual', async () => {
    let status = 200;
    const page = await open({
        versions: [version(1, { revisao: { concluida: true } })],
        versionsStatus: () => status,
    });
    assert.equal(page.preview.visible, true);
    status = 503;
    await page.preparationOptions.onConfirmed().catch(() => {});
    assert.equal(page.preview.visible, false);
    assert.equal(page.node('current-version-label').textContent, '');
    assert.equal(page.node('current-review-action').children.length, 0);
    assert.match(page.node('current-version-status').textContent, /indisponível|não foi possível/i);
});

test('parecer da versão atual: publicado abre revisão vinculada, pendente mostra aviso no painel', async () => {
    const published = await open({ versions: [version(2, { revisao: { concluida: true } })] });
    const [link] = published.node('current-review-action').children;
    assert.equal(link.tag, 'a');
    assert.match(link.textContent, /Abrir parecer/);
    const href = new URL(link.href);
    assert.equal(href.pathname, '/review');
    assert.equal(href.searchParams.get('version'), version(2).id);
    assert.equal(href.searchParams.get('project'), 'p1');

    const pending = await open({ versions: [version(1, { revisao: { concluida: true } }), version(2)] });
    const [button] = pending.node('current-review-action').children;
    assert.equal(button.tag, 'button');
    assert.equal(button.href, undefined);
    assert.match(button.textContent, /Abrir parecer/);
    button.listeners.click();
    assert.match(pending.node('current-review').textContent, /ainda não publicou o parecer desta versão/i);
});

test('sem versões: estado vazio que explica o porquê', async () => {
    const page = await open({ versions: [] });
    const [empty] = page.node('version-list').children;
    assert.match(empty.className, /\bempty\b/);
    assert.ok(texts(empty).some((t) => /Nenhuma versão enviada ainda/.test(t)));
    assert.ok(texts(empty).some((t) => /aparece aqui/.test(t)));
    assert.match(page.node('current-version-status').textContent, /nenhum|envie|enviad/i);
    assert.equal(page.preview.visible, false);
    assert.equal(page.node('current-review-action').children.length, 0);
});

test('falha ao carregar versões e recusa da prévia exibem indisponibilidade sem abrir o PDF', async () => {
    const failedList = await open({ versionsStatus: 503 });
    assert.match(failedList.node('current-version-status').textContent, /indisponível|não foi possível/i);
    assert.equal(failedList.preview.visible, false);
    assert.equal(failedList.node('current-review-action').children.length, 0);

    const failedPdf = await open({ versions: [version(1)], previewResponse: () => ({ ok: false, status: 403, json: async () => ({}) }) });
    assert.match(failedPdf.node('current-version-status').textContent, /indisponível|não.*acesso|não foi possível/i);
    assert.equal(failedPdf.preview.visible, false);
    assert.deepEqual(failedPdf.preview.opened, []);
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

test('estados do envio: arquivo escolhido com nome e tamanho, mensagem verde no sucesso e vermelha no erro; trocar o arquivo limpa a mensagem', async () => {
    const page = await open();
    const { onState } = page.preparationOptions;
    const feedback = page.node('repository-feedback'), arquivo = page.node('envio-arquivo');
    onState({ busy: false, fileName: 'versao-2.pdf', fileSize: 3 * 1048576, tone: '', message: '' });
    assert.equal(arquivo.textContent, 'versao-2.pdf · 3.0 MB');
    assert.ok(page.node('envio-zona').classes.has('tem-arquivo'));
    onState({ busy: false, fileName: '', tone: 'ok', message: 'Arquivo recebido. Aguarde a inspeção.' });
    assert.equal(feedback.className, 'repository-feedback ok');
    assert.equal(arquivo.textContent, 'Nenhum arquivo escolhido.');
    onState({ busy: false, tone: 'error', message: 'O arquivo excede 15 MB.' });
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

test('página: "Enviar nova versão" é um botão que abre a janela; o passo 1 fica fora da moldura e "Envios em preparação" saiu (UI-DOCS)', () => {
    const dentroDoEstadoInscrito = html.slice(html.indexOf('id="estado-inscrito"'), html.indexOf('id="estado-erro-sessao"'));
    assert.equal((dentroDoEstadoInscrito.match(/class="btn btn--primary"/g) || []).length, 1, 'só o envio de nova versão');
    assert.match(dentroDoEstadoInscrito, /<button\b[^>]*class="btn btn--primary"[^>]*type="button"[^>]*id="btn-enviar-versao"[^>]*aria-haspopup="dialog"[^>]*>.*Enviar nova versão<\/button>/);
    assert.doesNotMatch(html, /<details\b/, 'o painel que abria embaixo saiu');
    assert.doesNotMatch(html, /id="envio-progresso"/, 'o progresso agora é o passo 2 da janela');
    assert.doesNotMatch(html, /Envios em preparação|id="envios-preparacao"|id="document-preparations"/, 'a seção saiu; a retomada é pelo botão');
    // A conversa vem logo abaixo do botão de envio, antes das versões, e com mais altura.
    assert.ok(dentroDoEstadoInscrito.indexOf('id="btn-enviar-versao"') < dentroDoEstadoInscrito.indexOf('id="conversa-titulo"'));
    assert.ok(dentroDoEstadoInscrito.indexOf('id="conversa-titulo"') < dentroDoEstadoInscrito.indexOf('id="repositorio-versoes"'));
    assert.match(html, /<textarea class="textarea" id="advisor-chat-input" rows="3"/);
    assert.match(html, /\.advisor-chat__log \{[^}]*min-height: 240px; max-height: min\(460px, 60vh\)/);
    assert.match(dentroDoEstadoInscrito, /<aside\b[^>]*aria-label="Versões do projeto"[^>]*>[\s\S]*id="version-list"[\s\S]*<\/aside>/);
    // O passo 1 (autorização do acervo e zona de envio) fica depois da moldura, que fica inerte com a janela aberta.
    const depoisDaMoldura = html.slice(html.indexOf('</metis-shell>'));
    assert.match(depoisDaMoldura, /<div id="envio-passo-1" hidden>[\s\S]*id="archive-consent"[\s\S]*id="form-upload-documento"[\s\S]*id="envio-zona"[\s\S]*<button\b[^>]*id="btn-upload-documento"[^>]*type="button"[^>]*>Escolher arquivo<\/button>[\s\S]*id="input-documento"[\s\S]*id="repository-feedback"/);
    for (const id of ['projeto-tema', 'projeto-orientador', 'projeto-status-pill', 'projeto-trilha', 'projeto-banca', 'projeto-banca-texto', 'form-editar-tema', 'btn-salvar-tema',
        'form-upload-documento', 'input-documento', 'btn-upload-documento', 'preparation-help', 'repository-feedback', 'archive-consent', 'version-list', 'envio-zona', 'envio-arquivo',
        'btn-enviar-versao', 'envio-retomar', 'envio-passo-1',
        'current-version-label', 'current-version-status', 'current-version-preview', 'current-review', 'current-review-action']) {
        assert.equal(html.split(`id="${id}"`).length, 2, id);
    }
    assert.doesNotMatch(html, /\son[a-z]+\s*=|<script>|\sstyle="/);
});

test('UI-ENVIO/UI-DOCS: a página liga a janela ao botão e à moldura; com a janela fechada a dica avisa que há envio para retomar, quantos e o último aviso', async () => {
    const page = await open();
    const options = page.preparationOptions;
    assert.equal(options.singleConfirmation, true);
    assert.equal(options.checklist, true);
    assert.equal(options.dialog.opener, page.node('btn-enviar-versao'));
    assert.equal(options.dialog.step1, page.node('envio-passo-1'));
    assert.equal(typeof options.dialog.inertRoot, 'function');
    assert.equal(options.root.parentNode ?? null, null, 'a lista do módulo não vai para a página');
    const estado = (mudancas) => options.onState({ busy: false, fileName: '', tone: '', message: '', dialogOpen: false, resumable: false, count: 0, active: 0, ...mudancas });
    const dica = page.node('envio-retomar');
    estado({});
    assert.equal(dica.hidden, true);
    estado({ resumable: true, count: 1, active: 1 });
    assert.equal(dica.hidden, false);
    assert.match(dica.textContent, /um envio em andamento.*de onde parou/);
    estado({ resumable: true, count: 3, active: 2 });
    assert.match(dica.textContent, /2 envios em andamento.*mais recente.*descartar os outros/);
    estado({ resumable: true, count: 1, active: 1, dialogOpen: true });
    assert.equal(dica.hidden, true, 'com a janela aberta a dica some');
    estado({ count: 0, message: 'Preparação descartada.', tone: 'ok' });
    assert.equal(dica.hidden, false, 'o último aviso do envio continua à vista sob o botão');
    assert.equal(dica.textContent, 'Preparação descartada.');
});

test('arrastar com o módulo de janela: o arquivo solto vai para a escolha do passo 1', async () => {
    const page = await open();
    const chosen = [];
    const zona = page.node('envio-zona');
    const arquivo = { name: 'Meu trabalho.docx', size: 10, type: '' };
    // O módulo real expõe selectFile; o painel usa-o no lugar de mexer no campo de arquivo.
    page.setSelect((file) => chosen.push(file));
    zona.listeners.drop({ preventDefault() {}, dataTransfer: { files: [arquivo] } });
    assert.deepEqual(chosen, [arquivo]);
    assert.deepEqual(page.node('input-documento').files, []);
});
