'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const versionId = '11111111-1111-4111-8111-111111111111';
const previewPath = `/api/aluno/projeto/versoes/${versionId}/previa`;
const source = readFileSync(join(__dirname, '..', 'public', 'review-version.js'), 'utf8');

function element() {
    return {
        hidden: false, textContent: '', src: '', className: '', disabled: false,
        children: [], classList: { toggle() {} },
        appendChild(child) { this.children.push(child); },
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; this.textContent = ''; },
        addEventListener(event, callback) { this[`on${event}`] = callback; },
        removeAttribute(name) { delete this[name]; }, setAttribute(name, value) { this[name] = String(value); },
        remove() {}, click() {},
    };
}

function binaryResponse(status, type = 'application/pdf', bytes = new Uint8Array([37, 80, 68, 70])) {
    let read = false;
    return {
        ok: status === 200, status,
        headers: { get(name) { return name === 'content-type' ? type : name === 'content-length' ? String(bytes.length) : null; } },
        body: { getReader() { return {
            async read() { if (read) return { done: true }; read = true; return { done: false, value: bytes }; },
            async cancel() {}, releaseLock() {},
        }; } },
    };
}

async function runReview({ previewStatus = 200, switchSession = false, project = null, inspected = true, switchDuringJson = false, switchDuringBytes = false, openPreview = true, commentSessionRace = false, versionExtra = {}, caminho = previewPath, metis = 'ok' } = {}) {
    const nodes = new Map();
    const requests = [];
    const urls = []; const previewed = []; let cleared = 0; const lifecycle = {};
    let session = { access_token: 'secret-token', user: { id: 'student-one' } };
    let authCallback, switchOnNextSession = false;
    const backLink = {href:'http://localhost:4317/project'};
    let created = 0;
    const cliente = { auth: {
        getSession: async () => { if (switchOnNextSession) { switchOnNextSession = false; session = { access_token: 'token-account-B', user: { id: 'student-two' } }; } return ({ data: { session } }); }, onAuthStateChange(callback) { authCallback=callback; },
    } };
    const document = {
        getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
        createElement() { return element(); }, body: { appendChild() {} },
        querySelectorAll() { return [backLink]; },
    };
    const fetch = async (url, options = {}) => {
        requests.push({ url, options });
        if (url.endsWith('/api/config')) return { json: async () => ({ supabaseUrl: 'https://auth.test', supabaseAnon: 'anon' }) };
        if (new URL(url).pathname.endsWith('/revisao')) return { ok: true, json: async () => { if(switchDuringJson)session={access_token:'new-token',user:{id:'student-two'}}; return ({ data: {
            versao: { id: versionId, numero_versao: 1, nome_original: 'teste.pdf', tipo_original: 'application/pdf',
                inspecao_estado: inspected ? 'aprovado' : 'pendente', estado: 'pronto', criado_em: '2026-09-28T00:00:00Z', revisoes: [{numero_revisao:1,parecer:'Parecer privado',concluida:true}], ...versionExtra },
            visualizacao: { caminho },
        } }); } };
        if (new URL(url).pathname.endsWith('/previa') || new URL(url).pathname.endsWith('/arquivo')) {
            if (switchSession) session = { access_token: 'another-token', user: { id: 'student-two' } };
            return binaryResponse(previewStatus);
        }
        throw new Error(`unexpected ${url}`);
    };
    const context = {
        document, fetch, Blob: class extends Blob { async arrayBuffer() { const bytes = await super.arrayBuffer(); if (switchDuringBytes) session = { access_token: 'changed', user: { id: 'student-two' } }; return bytes; } }, Uint8Array, URL: class extends URL {
            static createObjectURL(blob) { urls.push(blob); return `blob:local-${urls.length}`; }
            static revokeObjectURL() {}
        },
        URLSearchParams, setTimeout: () => 1, console,
        window: {
            location: { origin: 'http://localhost:4317', search: `?version=${versionId}${project?'&project='+project:''}`, href: '' },
            SgtcaStudentCorrections: commentSessionRace ? ({ isSessionValid, request }) => ({ clear() {}, async load() { assert.equal(await isSessionValid(), true); switchOnNextSession = true; try { await request('/api/review-comments/projects/project/versions/version', { method: 'POST', body: 'private account A comment' }); } catch {} } }) : undefined,
            SgtcaPdfPreview: ({ root }) => ({ clear() { cleared++; root.hidden = true; }, async open(bytes) { previewed.push(bytes); root.hidden = false; } }), addEventListener(name, callback) { lifecycle[name] = callback; },
            supabase: { createClient() { created++; return cliente; } },
        },
    };
    // Dentro da moldura: window.metis traz o cliente e a promessa `pronto`; a página não cria cliente nem busca /api/config.
    if (metis === 'ok') context.window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente };
    if (metis === 'falha') { const pronto = Promise.reject(new Error('menu')); pronto.catch(() => {}); context.window.metis = { pronto, cliente }; }
    if (metis === 'sem-cliente') context.window.metis = { pronto: Promise.resolve({}), cliente: null };
    if (metis === 'sem-acesso') context.window.metis = { pronto: Promise.resolve({ semAcesso: true }), cliente };
    vm.runInNewContext(source, context);
    await new Promise((resolve) => setImmediate(resolve));
    if (openPreview) await nodes.get('viewer-message')?.children.find(n => n.textContent === 'Visualizar PDF')?.onclick();
    return { nodes, requests, urls, previewed, lifecycle, created: () => created, get cleared() { return cleared; }, backLink, auth(event,next) {session=next;authCallback(event,next);} };
}

test('prévia do aluno é buscada com Bearer e entregue como bytes ao PDF.js local', async () => {
    const { nodes, requests, urls, previewed } = await runReview();
    const request = requests.find(({ url }) => url.endsWith('/previa'));
    assert.equal(request.options.headers.Authorization, 'Bearer secret-token');
    assert.equal(request.options.cache, 'no-store');
    assert.equal(nodes.get('pdf-viewer').hidden, false); assert.equal(previewed.length, 1); assert.ok(previewed[0] instanceof Uint8Array); assert.equal(previewed[0].byteLength, 4);
    assert.equal(urls.length, 0);
    assert.ok(requests.every(({ url }) => !url.includes('secret-token')));
});

test('prévia negada ou mudança de sessão não cria URL local', async () => {
    for (const options of [{ previewStatus: 409 }, { switchSession: true }]) {
        const { nodes, urls } = await runReview(options);
        assert.equal(urls.length, 0);
        assert.equal(nodes.get('pdf-viewer').hidden, true);
        assert.match(nodes.get('viewer-message').textContent, /indisponível|sessão mudou/i);
    }
});

test('revisão, prévia, original e retorno conservam projeto explícito', async () => {
    const project='123e4567-e89b-42d3-a456-426614174002';
    const app=await runReview({project});
    app.nodes.get('download-button').onclick(); await new Promise(setImmediate);
    const calls=app.requests.filter(({url})=>new URL(url).pathname.startsWith('/api/aluno/'));
    assert.equal(calls.length,3);
    assert.ok(calls.every(({url})=>new URL(url).searchParams.get('project')===project));
    assert.equal(new URL(app.backLink.href).searchParams.get('project'),project);
});
test('logout ou troca de identidade apaga parecer com e sem prévia; renovação preserva', async () => {
    for (const inspected of [true,false]) {
        const app=await runReview({inspected});
        assert.ok(app.nodes.get('feedback-content').children.length);
        app.auth('TOKEN_REFRESHED',{access_token:'renewed',user:{id:'student-one'}});
        assert.ok(app.nodes.get('feedback-content').children.length);
        app.auth(inspected?'SIGNED_OUT':'SIGNED_IN',inspected?null:{access_token:'other',user:{id:'student-two'}});
        assert.equal(app.nodes.get('feedback-content').children.length,0);
        assert.equal(app.nodes.get('version-title').textContent,'');
        assert.equal(app.nodes.get('download-button').disabled,true);
        assert.equal(app.nodes.get('pdf-viewer').hidden,true);
    }
});
test('resposta tardia de parecer após troca de sessão não renderiza conteúdo', async () => {
    const app=await runReview({switchDuringJson:true});
    assert.equal(app.urls.length,0);
    assert.equal(app.nodes.get('version-title').textContent,'');
    assert.equal(app.nodes.get('feedback-content').children.length,0);
});

test('troca de identidade durante conversão Blob para bytes não abre PDF', async () => {
    const app = await runReview({ switchDuringBytes: true });
    assert.equal(app.previewed.length, 0);
    assert.equal(app.nodes.get('pdf-viewer').hidden, true);
    assert.match(app.nodes.get('viewer-message').textContent, /sessão mudou/i);
});

test('pagehide limpa visualizador e conteúdo privado da página do aluno', async () => {
    const app = await runReview();
    const before = app.cleared;
    assert.equal(app.previewed.length, 1);
    app.lifecycle.pagehide();
    assert.ok(app.cleared > before);
    assert.equal(app.nodes.get('pdf-viewer').hidden, true);
    assert.equal(app.nodes.get('feedback-content').children.length, 0);
    assert.equal(app.nodes.get('version-title').textContent, '');
    assert.equal(app.nodes.get('download-button').disabled, true);
});


test('comentários podem carregar sem baixar PDF: prévia exige ação explícita do aluno', async () => {
 const app = await runReview({ openPreview: false });
 assert.equal(app.requests.some(n => n.url.includes('/previa')), false);
 assert.equal(app.previewed.length, 0);
 const button = app.nodes.get('viewer-message').children.find(n => n.textContent === 'Visualizar PDF');
 assert.ok(button); await button.onclick(); assert.equal(app.previewed.length, 1);
});

test('troca A para B entre validação e obtenção de token impede POST de conteúdo privado', async () => {
 const app = await runReview({ project: '22222222-2222-4222-8222-222222222222', commentSessionRace: true, openPreview: false });
 assert.equal(app.requests.filter(n => n.options.method === 'POST').length, 0);
 assert.equal(app.requests.some(n => n.options.headers?.Authorization === 'Bearer token-account-B'), false);
 assert.equal(app.nodes.get('feedback-content').textContent, '');
});

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const docsOf = (original, previa) => ({ documentos: { original: { disponivel: original, tipo: DOCX, nome: 'a.docx', tamanho: 10 }, previa } });
test('DOCX com derivado: documentos.previa libera o botão e a prévia é o PDF (nunca o DOCX)', async () => {
    const { nodes, requests, previewed } = await runReview({ versionExtra: { tipo_original: DOCX, nome_original: 'a.docx', ...docsOf(true, { tipo: 'application/pdf', paginas: 4 }) } });
    assert.equal(requests.filter(({ url }) => url.endsWith('/previa')).length, 1);
    assert.equal(previewed.length, 1); assert.equal(nodes.get('pdf-viewer').hidden, false);
    assert.equal(nodes.get('download-button').disabled, false);
});
test('DOCX sem derivado: sem botão de prévia, sem requisição de prévia e download desabilitado pelo servidor', async () => {
    const { nodes, requests, previewed } = await runReview({ caminho: null, versionExtra: { tipo_original: DOCX, nome_original: 'a.docx', ...docsOf(false, null) } });
    assert.equal(requests.some(({ url }) => url.endsWith('/previa')), false); assert.equal(previewed.length, 0);
    assert.equal(nodes.get('viewer-message').children.length, 0);
    assert.match(nodes.get('viewer-message').textContent, /prévia em PDF/i);
    assert.equal(nodes.get('download-button').disabled, true);
});
test('documentos.previa nulo prevalece mesmo se o caminho vier preenchido (sem lógica de autorização no navegador)', async () => {
    const { requests } = await runReview({ versionExtra: { tipo_original: DOCX, ...docsOf(true, null) } });
    assert.equal(requests.some(({ url }) => url.endsWith('/previa')), false);
});

test('na moldura: revisão do aluno usa o cliente de window.metis, sem /api/config nem outro cliente', async () => {
    const app = await runReview();
    assert.equal(app.created(), 0);
    assert.ok(app.requests.every(({ url }) => !url.endsWith('/api/config')));
    assert.equal(app.previewed.length, 1);
    const falha = await runReview({ metis: 'falha' });
    assert.equal(falha.previewed.length, 1, 'menu indisponível: a página segue e o servidor responde');
});

test('na moldura: sem cliente ou sem moldura mostra erro em frase; semAcesso não chama a API', async () => {
    for (const metis of ['sem-cliente', 'nenhuma']) {
        const app = await runReview({ metis });
        assert.equal(app.requests.length, 0);
        assert.match(app.nodes.get('page-error').textContent, /Atualize para tentar de novo/);
    }
    const semAcesso = await runReview({ metis: 'sem-acesso' });
    assert.equal(semAcesso.requests.length, 0);
});

test('revisão do aluno: página na moldura, em largura total, com leitor de PDF e sem navegação própria', () => {
    const html = readFileSync(join(__dirname, '..', 'revisao_versao.html'), 'utf8');
    assert.match(html, /<metis-shell atual="" trilha="Meu TCA \/ Revisão da versão" largura="total">/);
    assert.doesNotMatch(html, /SGTCA|<header|<main|<script>|\son[a-z]+=|Voltar ao projeto/);
    for (const id of ['version-title', 'version-meta', 'review-status', 'download-button', 'viewer-message', 'pdf-viewer', 'student-pdf-canvas', 'student-pdf-query', 'feedback-content', 'page-error', 'review-comments',
        'aba-documento', 'aba-correcoes', 'painel-documento', 'painel-correcoes', 'corr-filtro', 'seen-notice', 'parecer-data'])
        assert.ok(html.includes(`id="${id}"`), id);
});

