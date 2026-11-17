'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const script = fs.readFileSync('public/notifications-page.js', 'utf8');
const html = fs.readFileSync('notificacoes.html', 'utf8');

function run(metis, extraWindow = {}) {
    const nodes = {};
    const node = id => (nodes[id] ||= { textContent: '' });
    const started = [];
    let created = 0, fetched = 0;
    const window = { SgtcaNotifications: { start: async client => { started.push(client); } }, supabase: { createClient: () => { created++; return {}; } }, ...extraWindow };
    if (metis !== undefined) window.metis = metis;
    vm.runInNewContext(script, { window, document: { getElementById: node }, fetch: async () => { fetched++; return { ok: true, json: async () => ({}) }; } });
    return { node, started, created: () => created, fetched: () => fetched };
}
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

test('notificações na moldura: inicia os avisos com o cliente da moldura, sem /api/config nem outro cliente', async () => {
    const cliente = { auth: {} };
    const app = run({ pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente });
    await settle();
    assert.deepEqual(app.started, [cliente]);
    assert.equal(app.created(), 0);
    assert.equal(app.fetched(), 0);
    assert.equal(app.node('notification-error').textContent, '');
});

test('notificações na moldura: menu indisponível não impede a consulta; semAcesso e falta de cliente não chamam a API', async () => {
    const cliente = { auth: {} };
    const pronto = Promise.reject(new Error('menu')); pronto.catch(() => {});
    const falha = run({ pronto, cliente }); await settle();
    assert.deepEqual(falha.started, [cliente]);
    const semAcesso = run({ pronto: Promise.resolve({ semAcesso: true }), cliente }); await settle();
    assert.equal(semAcesso.started.length, 0);
    const semCliente = run({ pronto: Promise.resolve({}), cliente: null }); await settle();
    assert.equal(semCliente.started.length, 0);
    assert.match(semCliente.node('notification-error').textContent, /Atualize para tentar de novo/);
    const semMoldura = run(undefined); await settle();
    assert.match(semMoldura.node('notification-error').textContent, /Atualize para tentar de novo/);
});

test('notificações: página dentro da moldura, sem tema antigo, sem navegação própria e com os ids do painel', () => {
    assert.match(html, /<metis-shell atual="" trilha="Notificações">/);
    assert.match(html, /\/assets\/metis\.css/);
    assert.doesNotMatch(html, /notifications\.css|SGTCA|Voltar ao início|<header|<main|<script>|\son[a-z]+=/);
    for (const id of ['notifications-panel', 'notification-list', 'notification-count', 'notification-status', 'notification-error', 'notification-refresh', 'notification-more', 'notification-filter'])
        assert.ok(html.includes(`id="${id}"`), id);
});
