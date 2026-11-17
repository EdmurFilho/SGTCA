'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const accountsScript = fs.readFileSync('public/accounts.js', 'utf8');
const grantsScript = fs.readFileSync('public/access-grants.js', 'utf8');
const id = '123e4567-e89b-42d3-a456-426614174000';
const grantId = '123e4567-e89b-42d3-a456-426614174001';

class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; this.attrs = {}; }
    append(...items) { this.children.push(...items.map(item => typeof item === 'string' ? Object.assign(new Element('#text'), { textContent: item }) : item)); }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    setAttribute(key, value) { this.attrs[key] = value; if (key === 'value') this.value = value; }
    querySelector() { return null; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
}
function text(node) { return [node.textContent, ...node.children.map(text)].join(' '); }
function find(node, predicate) { if (predicate(node)) return node; for (const child of node.children) { const hit = find(child, predicate); if (hit) return hit; } return null; }
function reply(data, status = 200, extra = {}) { return { ok: status < 400, status, json: async () => ({ data, ...extra }) }; }

function setup(script, handler, extraWindow = {}) {
    const nodes = new Map(), calls = [], listeners = {};
    const getElementById = key => { if (!nodes.has(key)) nodes.set(key, new Element()); return nodes.get(key); };
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'staff' } } } }), onAuthStateChange() {} } };
    // contas.html está dentro da moldura: o cliente vem de window.metis (a moldura já buscou /api/config).
    let created = 0;
    const window = { supabase: { createClient: () => { created++; return client; } }, location: { href: '/accounts' }, confirm: () => true,
        metis: { pronto: Promise.resolve({ perfil: { nome: 'Secretaria' }, menu: [], itens: [] }), cliente: client },
        addEventListener(name, cb) { listeners[name] = cb; }, dispatchEvent(event) { listeners[event.type]?.(event); }, ...extraWindow };
    const fetch = async (url, options = {}) => {
        calls.push({ url, ...options });
        if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'synthetic', supabaseAnon: 'public' }) };
        return handler(url, options, calls);
    };
    class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
    vm.runInNewContext(script, { window, document: { getElementById, createElement: tag => new Element(tag) }, fetch, setTimeout, URLSearchParams, CustomEvent, Blob: class { constructor(parts) { this.parts = parts; } }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, navigator: {} });
    return { node: getElementById, calls, window, listeners, created: () => created };
}

const conta = { id, nome: '<b>Ana</b>', email: 'ana@example.test', tipo: 'aluno', ativo: true, trocaSenhaPendente: true, privilegiada: false, gerenciavel: true };

test('066 UI contas: lista como texto, cria conta e mostra a senha temporária só na tela', async () => {
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts?')) return reply({ contas: [conta], proximoCursor: null, podeCriarEquipe: false });
        if (url === '/api/accounts' && options.method === 'POST') return reply({ conta, senhaTemporaria: 'Abcd-Efgh-2345-Jkmn' }, 201);
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    assert.match(text(app.node('acc-list')), /<b>Ana<\/b>/); // texto literal, nunca HTML
    assert.equal(app.node('acc-new-submit').disabled, false);
    app.node('acc-new-name').value = 'Ana Teste'; app.node('acc-new-email').value = 'ana@example.test'; app.node('acc-new-type').value = 'aluno';
    await app.node('acc-new').emit('submit');
    const post = app.calls.find(call => call.method === 'POST');
    assert.deepEqual(JSON.parse(post.body), { nome: 'Ana Teste', email: 'ana@example.test', tipo: 'aluno' });
    assert.equal(app.node('acc-secret').hidden, false);
    assert.equal(app.node('acc-secret-value').textContent, 'Abcd-Efgh-2345-Jkmn');
    await app.node('acc-secret-hide').emit('click');
    assert.equal(app.node('acc-secret-value').textContent, '');
    assert.equal(app.node('acc-secret').hidden, true);
});

test('066 UI contas: troca de senha pendente redireciona e 403 explica falta de acesso', async () => {
    const pending = setup(accountsScript, () => reply(null, 403, { code: 'PASSWORD_CHANGE_REQUIRED', error: 'x' }));
    await pending.window.sgtcaAccountsReady;
    assert.equal(pending.window.location.href, '/password');
    const denied = setup(accountsScript, () => ({ ok: false, status: 403, json: async () => ({ error: 'Sua conta não pode realizar esta operação.', code: 'ACCOUNTS_FORBIDDEN' }) }));
    await denied.window.sgtcaAccountsReady;
    assert.match(denied.node('acc-error').textContent, /não tem acesso/);
});

test('066 UI contas: conta não gerenciável não oferece ações; desativação exige justificativa', async () => {
    const locked = { ...conta, id: grantId, nome: 'Gestora', privilegiada: true, gerenciavel: false };
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts?')) return reply({ contas: [conta, locked], proximoCursor: null, podeCriarEquipe: false });
        if (url.endsWith('/deactivate')) return reply({ conta: { ...conta, ativo: false }, loginAtualizado: true });
        throw new Error(`inesperado ${url} ${options.method}`);
    });
    await app.window.sgtcaAccountsReady;
    const cards = app.node('acc-list').children;
    assert.equal(find(cards[1], n => n.tagName === 'button'), null);
    assert.match(text(cards[1]), /Somente o gestor/);
    const deactivate = find(cards[0], n => n.tagName === 'button' && n.textContent === 'Desativar');
    await deactivate.emit('click');
    app.node('acc-reason-text').value = 'curto';
    await app.node('acc-reason-form').emit('submit');
    assert.equal(app.calls.some(call => call.url.endsWith('/deactivate')), false);
    app.node('acc-reason-text').value = 'Aluno transferido de escola';
    await app.node('acc-reason-form').emit('submit');
    const call = app.calls.find(item => item.url.endsWith('/deactivate'));
    assert.equal(call.url, `/api/accounts/${id}/deactivate`);
    assert.deepEqual(JSON.parse(call.body), { motivo: 'Aluno transferido de escola' });
});

test('066 UI concessões: painel some sem permissão e concede/revoga com justificativa', async () => {
    const hidden = setup(grantsScript, () => ({ ok: false, status: 403, json: async () => ({ error: 'x' }) }));
    await hidden.window.sgtcaAccessGrantsReady;
    assert.equal(hidden.node('grant-function').children.length, 0); assert.equal(hidden.node('grant-error').textContent, '');

    const model = { funcoes: [{ codigo: 'orientacao', nome: 'Orientação' }], escopos: { global: [], ciclo: [], turma: [{ id: grantId, rotulo: 'Turma A' }], campanha: [] } };
    const app = setup(grantsScript, url => {
        if (url === '/api/access-admin/grant-model') return reply(model);
        if (url.endsWith('/grants')) return reply({ id: grantId }, 201);
        if (url.endsWith('/revoke')) return reply({ id: grantId });
        throw new Error(`inesperado ${url}`);
    }, { prompt: () => 'Encerrou a orientação' });
    await app.window.sgtcaAccessGrantsReady;
    assert.equal(app.node('grant-panel').hidden, false);
    let refreshed = 0; app.listeners['sgtca:access-refresh'] = () => { refreshed++; };
    app.window.dispatchEvent({ type: 'sgtca:access-person', detail: { pessoa: { id, nome: 'Prof', ativo: true },
        atribuicoes: [{ id: grantId, funcao: 'orientacao', escopo_rotulo: 'Turma A', situacao: 'vigente' }, { id, funcao: 'orientacao', escopo_rotulo: 'Antiga', situacao: 'revogada' }] } });
    assert.equal(app.node('grant-form').hidden, false);
    assert.equal(app.node('grant-revocable').children.length, 1);
    app.node('grant-function').value = 'orientacao'; app.node('grant-scope-type').value = 'turma'; app.node('grant-scope-item').value = grantId;
    app.node('grant-reason').value = 'Orientador do TCC da turma';
    await app.node('grant-form').emit('submit');
    const grant = app.calls.find(call => call.url.endsWith('/grants'));
    assert.equal(grant.url, `/api/access-admin/people/${id}/grants`);
    assert.deepEqual(JSON.parse(grant.body), { funcao: 'orientacao', escopoTipo: 'turma', escopoId: grantId, terminaEm: null, motivo: 'Orientador do TCC da turma' });
    await find(app.node('grant-revocable'), n => n.tagName === 'button').emit('click');
    const revoke = app.calls.find(call => call.url.endsWith('/revoke'));
    assert.equal(revoke.url, `/api/access-admin/grants/${grantId}/revoke`);
    assert.equal(refreshed, 2);
});

test('066 UI contas na moldura: usa o cliente da moldura, lista em linhas de tabela com estado em .chip', async () => {
    const app = setup(accountsScript, url => {
        if (url.startsWith('/api/accounts?')) return reply({ contas: [conta, { ...conta, id: grantId, ativo: false, trocaSenhaPendente: false }], proximoCursor: null, podeCriarEquipe: false });
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    assert.equal(app.created(), 0, 'não cria um segundo cliente Supabase');
    assert.equal(app.calls.some(call => call.url === '/api/config'), false);
    const [ativa, desativada] = app.node('acc-list').children;
    assert.equal(ativa.tagName, 'tr');
    assert.deepEqual(ativa.children.map(td => td.attrs['data-label']), ['Pessoa', 'Situação', 'Ações'], 'rótulos para a tabela empilhada no celular');
    assert.ok(find(ativa, n => n.className === 'chip chip--ok' && n.textContent === 'Ativa'));
    assert.ok(find(ativa, n => n.className === 'chip chip--warn' && n.textContent === 'Senha temporária'));
    assert.ok(find(desativada, n => n.className === 'chip chip--danger' && n.textContent === 'Desativada'));
    assert.ok(find(desativada, n => n.tagName === 'button' && n.textContent === 'Reativar'));
    assert.equal(find(ativa, n => n.textContent === 'Desativar').className, 'btn btn--sm btn--danger-soft');
});

test('066 UI contas: sem cliente da moldura, a página explica e não chama a API', async () => {
    const app = setup(accountsScript, url => { throw new Error(`inesperado ${url}`); }, { metis: { pronto: Promise.reject(new Error('x')), cliente: null } });
    await app.window.sgtcaAccountsReady;
    assert.match(app.node('acc-error').textContent, /Não foi possível iniciar a página/);
    assert.equal(app.calls.length, 0);
});

test('066 UI contas: redefinir acesso e verificação pedem confirmação em diálogo; cancelar não chama a API', async () => {
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts?')) return reply({ contas: [conta], proximoCursor: null, podeCriarEquipe: false });
        if (url.endsWith('/reset-access')) return reply({ senhaTemporaria: 'Nova-Senha-2345-Abcd' });
        if (url.endsWith('/reset-mfa')) return reply({});
        throw new Error(`inesperado ${url} ${options.method}`);
    }, { confirm: () => { throw new Error('window.confirm não é mais usado'); } });
    await app.window.sgtcaAccountsReady;
    const botao = rotulo => find(app.node('acc-list'), n => n.tagName === 'button' && n.textContent === rotulo);
    // Cancelar (botão) e Esc fecham sem chamar a API.
    let pedido = botao('Redefinir acesso').emit('click');
    await new Promise(setImmediate);
    assert.equal(app.node('acc-confirm').hidden, false);
    assert.equal(app.node('acc-confirm-ok').textContent, 'Gerar nova senha');
    assert.match(app.node('acc-confirm-text').textContent, /<b>Ana<\/b>/);
    await app.node('acc-confirm-cancel').emit('click'); await pedido;
    assert.equal(app.node('acc-confirm').hidden, true);
    pedido = botao('Redefinir verificação em duas etapas').emit('click');
    await new Promise(setImmediate);
    app.node('acc-confirm').listeners.keydown({ key: 'Escape', preventDefault() {} }); await pedido;
    assert.equal(app.node('acc-confirm').hidden, true);
    assert.equal(app.calls.some(call => call.method === 'POST'), false);
    // Confirmar redefine e mostra a senha nova uma vez.
    pedido = botao('Redefinir acesso').emit('click');
    await new Promise(setImmediate);
    await app.node('acc-confirm-ok').emit('click'); await pedido;
    assert.equal(app.calls.find(call => call.method === 'POST').url, `/api/accounts/${id}/reset-access`);
    assert.equal(app.node('acc-secret-value').textContent, 'Nova-Senha-2345-Abcd');
    pedido = botao('Redefinir verificação em duas etapas').emit('click');
    await new Promise(setImmediate);
    await app.node('acc-confirm-ok').emit('click'); await pedido;
    assert.ok(app.calls.some(call => call.url === `/api/accounts/${id}/reset-mfa`));
    assert.match(app.node('acc-status').textContent, /Verificação redefinida/);
});

test('066 UI contas: diálogos de alterar e desativar abrem e fecham; erro aparece dentro do diálogo', async () => {
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts?')) return reply({ contas: [conta], proximoCursor: null, podeCriarEquipe: false });
        if (options.method === 'PATCH') return { ok: false, status: 409, json: async () => ({ error: 'Já existe uma conta com este e-mail.' }) };
        throw new Error(`inesperado ${url} ${options.method}`);
    });
    await app.window.sgtcaAccountsReady;
    await find(app.node('acc-list'), n => n.textContent === 'Alterar nome/e-mail').emit('click');
    assert.equal(app.node('acc-edit').hidden, false);
    assert.equal(app.node('acc-edit-name').value, '<b>Ana</b>');
    await app.node('acc-edit-form').emit('submit');
    assert.equal(app.node('acc-edit-error').textContent, 'Já existe uma conta com este e-mail.');
    assert.equal(app.node('acc-error').textContent, '', 'o aviso da página (atrás do fundo) fica vazio');
    app.node('acc-edit').listeners.click({ target: app.node('acc-edit') });
    assert.equal(app.node('acc-edit').hidden, true, 'clique no fundo cancela');
    await find(app.node('acc-list'), n => n.textContent === 'Desativar').emit('click');
    assert.equal(app.node('acc-reason').hidden, false);
    assert.equal(app.node('acc-reason-submit').textContent, 'Desativar conta');
    app.node('acc-reason-text').value = 'curto';
    await app.node('acc-reason-form').emit('submit');
    assert.match(app.node('acc-reason-error').textContent, /pelo menos 8 caracteres/);
    await app.node('acc-reason-cancel').emit('click');
    assert.equal(app.node('acc-reason').hidden, true);
});

test('066 UI contas: com "sem acesso" da moldura, a página não chama /api/accounts', async () => {
    const app = setup(accountsScript, url => { throw new Error(`inesperado ${url}`); },
        { metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [], semAcesso: true }), cliente: {} } });
    await app.window.sgtcaAccountsReady;
    assert.equal(app.calls.length, 0);
    assert.equal(app.node('acc-error').textContent, '');
});
