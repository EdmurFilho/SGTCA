'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const script = fs.readFileSync('public/password-change.js', 'utf8');
const ids = ['pw-error', 'pw-status', 'pw-intro', 'pw-form', 'pw-current', 'pw-new', 'pw-confirm', 'pw-submit'];
class Element {
    constructor() { this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
    focus() { this.focused = true; }
}
async function settle() { for (let i = 0; i < 8; i++) await new Promise(setImmediate); }
function setup(handler, { shell, relogin } = {}) {
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    nodes['pw-submit'].disabled = true;
    const calls = [], signIns = []; let created = 0, signedOut = 0;
    const client = { auth: {
        getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'u1', email: 'ana@example.test' } } } }),
        signInWithPassword: async arg => { signIns.push(arg); return relogin ? relogin() : { data: { session: { user: { id: 'u1' } } } }; },
        signOut: async () => { signedOut++; } } };
    const window = { supabase: { createClient: () => { created++; return client; } }, location: { href: '/password' },
        metis: { pronto: Promise.resolve({ perfil: { nome: 'Ana' }, menu: [], itens: [], semAcesso: false }), cliente: client } };
    if (shell) window.metis = shell(client);
    const fetch = async (url, options = {}) => { calls.push({ url, ...options }); return handler(url, options); };
    vm.runInNewContext(script, { window, document: { getElementById: id => nodes[id] }, fetch });
    return { nodes, calls, window, signIns, created: () => created, signedOut: () => signedOut, ready: window.sgtcaPasswordReady };
}
const estado = pendente => url => ({ ok: true, status: 200, json: async () => ({ data: { trocaSenhaPendente: pendente } }) });
const preencher = (app, atual = 'Temporaria-123', nova = 'Nova-senha-2026', repetida = nova) => { app.nodes['pw-current'].value = atual; app.nodes['pw-new'].value = nova; app.nodes['pw-confirm'].value = repetida; };

test('troca de senha na moldura: usa o cliente da moldura, não busca /api/config e libera o envio', async () => {
    const app = setup(estado(false));
    await app.ready;
    assert.equal(app.created(), 0);
    assert.deepEqual(app.calls.map(call => call.url), ['/api/account/state']);
    assert.equal(app.calls[0].headers.Authorization, 'Bearer token');
    assert.equal(app.nodes['pw-submit'].disabled, false);
    assert.equal(app.nodes['pw-intro'].textContent, '');
});

test('troca obrigatória: a introdução explica a senha temporária e diz METIS, não SGTCA', async () => {
    const app = setup(estado(true));
    await app.ready;
    assert.match(app.nodes['pw-intro'].textContent, /senha temporária/);
    assert.match(app.nodes['pw-intro'].textContent, /METIS/);
    assert.doesNotMatch(app.nodes['pw-intro'].textContent, /SGTCA/);
});

test('troca de senha: mesmas validações e mesmas mensagens, sem chamar a API quando faltam dados ou a confirmação não confere', async () => {
    const app = setup(estado(true));
    await app.ready;
    const antes = app.calls.length;
    app.nodes['pw-current'].value = ''; app.nodes['pw-new'].value = '';
    await app.nodes['pw-form'].emit('submit');
    assert.equal(app.nodes['pw-error'].textContent, 'Preencha a senha atual e a nova senha.');
    preencher(app, 'Temporaria-123', 'Nova-senha-2026', 'outra-coisa');
    await app.nodes['pw-form'].emit('submit');
    assert.equal(app.nodes['pw-error'].textContent, 'A confirmação não confere com a nova senha.');
    assert.equal(app.calls.length, antes);
});

test('troca de senha: envia a senha atual e a nova para a mesma rota, limpa os campos e entra de novo com a senha nova', async () => {
    const app = setup(url => url === '/api/account/state' ? estado(true)(url) : { ok: true, status: 200, json: async () => ({ data: {} }) });
    await app.ready;
    preencher(app);
    await app.nodes['pw-form'].emit('submit');
    const post = app.calls.find(call => call.method === 'POST');
    assert.equal(post.url, '/api/account/password');
    assert.deepEqual(JSON.parse(post.body), { senhaAtual: 'Temporaria-123', novaSenha: 'Nova-senha-2026' });
    assert.equal(post.headers.Authorization, 'Bearer token');
    assert.deepEqual(['pw-current', 'pw-new', 'pw-confirm'].map(id => app.nodes[id].value), ['', '', '']);
    assert.deepEqual(JSON.parse(JSON.stringify(app.signIns)), [{ email: 'ana@example.test', password: 'Nova-senha-2026' }]);
    assert.equal(app.window.location.href, '/home');
});

test('troca de senha: falha do servidor mostra a mensagem e libera de novo; falha do novo login volta para a entrada', async () => {
    const recusada = setup(url => url === '/api/account/state' ? estado(false)(url) : { ok: false, status: 400, json: async () => ({ error: 'A senha atual não confere.' }) });
    await recusada.ready; preencher(recusada);
    await recusada.nodes['pw-form'].emit('submit');
    assert.equal(recusada.nodes['pw-error'].textContent, 'A senha atual não confere.');
    assert.equal(recusada.nodes['pw-submit'].disabled, false); assert.equal(recusada.window.location.href, '/password');
    const indisponivel = setup(url => url === '/api/account/state' ? estado(false)(url) : { ok: false, status: 503, json: async () => ({ error: 'detalhe interno' }) });
    await indisponivel.ready; preencher(indisponivel);
    await indisponivel.nodes['pw-form'].emit('submit');
    assert.equal(indisponivel.nodes['pw-error'].textContent, 'Não foi possível trocar a senha. Tente novamente.');
    const semLogin = setup(url => url === '/api/account/state' ? estado(true)(url) : { ok: true, status: 200, json: async () => ({ data: {} }) }, { relogin: () => ({ error: new Error('x') }) });
    await semLogin.ready; preencher(semLogin);
    await semLogin.nodes['pw-form'].emit('submit');
    assert.equal(semLogin.window.location.href, '/'); assert.equal(semLogin.signedOut(), 1);
});

test('troca de senha na moldura: sem cliente explica; menu indisponível não impede a troca', async () => {
    const semCliente = setup(() => { throw new Error('não deveria chamar'); }, { shell: () => ({ pronto: Promise.resolve({ perfil: null, menu: [], itens: [] }), cliente: null }) });
    await semCliente.ready;
    assert.equal(semCliente.calls.length, 0); assert.match(semCliente.nodes['pw-error'].textContent, /Não foi possível iniciar a página/);
    assert.equal(semCliente.nodes['pw-submit'].disabled, true);
    const semMenu = setup(estado(true), { shell: client => ({ pronto: Promise.reject(new Error('menu')), cliente: client }) });
    await semMenu.ready;
    assert.equal(semMenu.nodes['pw-submit'].disabled, false);
});

test('trocar_senha.html: dentro da moldura sem item marcado, mesmos ids, sem botão Sair próprio nem tema antigo', () => {
    const html = fs.readFileSync('trocar_senha.html', 'utf8');
    assert.match(html, /<metis-shell atual="" trilha="Conta \/ Trocar senha">/);
    assert.match(html, /<title>Trocar senha · METIS<\/title>/);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)|\son[a-z]+=|https?:\/\/|campaign-admin\.css|site-header|SGTCA|<main|pw-logout/);
    assert.ok(html.indexOf('/assets/metis-shell.js') < html.indexOf('/assets/password-change.js'));
    for (const id of ids) assert.match(html, new RegExp(`id="${id}"`));
    assert.match(html, /id="pw-rules"/); assert.match(html, /minlength="12"/); assert.match(html, /maxlength="72"/);
    assert.match(html, /autocomplete="current-password"/); assert.equal((html.match(/autocomplete="new-password"/g) || []).length, 2);
});
