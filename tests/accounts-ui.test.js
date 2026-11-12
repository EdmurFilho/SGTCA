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
    const window = { supabase: { createClient: () => client }, location: { href: '/accounts' }, confirm: () => true,
        addEventListener(name, cb) { listeners[name] = cb; }, dispatchEvent(event) { listeners[event.type]?.(event); }, ...extraWindow };
    const fetch = async (url, options = {}) => {
        calls.push({ url, ...options });
        if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'synthetic', supabaseAnon: 'public' }) };
        return handler(url, options, calls);
    };
    class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
    vm.runInNewContext(script, { window, document: { getElementById, createElement: tag => new Element(tag) }, fetch, setTimeout, URLSearchParams, CustomEvent, Blob: class { constructor(parts) { this.parts = parts; } }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, navigator: {} });
    return { node: getElementById, calls, window, listeners };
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
