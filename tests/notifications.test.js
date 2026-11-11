'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');
const { createMemoryAdmin, ids } = require('./helpers/active-accounts-admin.cjs');
const { createApp } = require('../src/app');

function fixture() {
    const db = createMemoryAdmin();
    db.tables.notificacoes = Array.from({ length: 57 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        id_usuario: ids.student, titulo: `Aviso ${i + 1}`, corpo: 'Texto sintético', tipo: 'mensagem',
        criado_em: '2026-09-11T12:00:00.123456+00:00', lida_em: i < 5 ? '2026-09-11T13:00:00Z' : null,
        link: '/messages', chave_dedup: 'metadado privado',
    }));
    db.tables.notificacoes.push({ ...db.tables.notificacoes[0], id: ids.notification, id_usuario: ids.otherStudent, lida_em: null });
    return { db, service: createSgtcaService({ supabaseAdmin: db.client }) };
}

test('notificações: total global privado, projeção mínima e desempate estável entre páginas', async () => {
    const { db, service } = fixture();
    const input = { userId: ids.student, limit: '20' };
    const first = await service.listNotifications(input);
    assert.equal(first.itens.length, 20); assert.equal(first.naoLidas, 52);
    assert.equal(first.itens[0].id, db.tables.notificacoes[56].id);
    assert.deepEqual(Object.keys(first.itens[0]).sort(), ['id','titulo','corpo','tipo','criado_em','lida_em','link'].sort());
    // Arrival of a new event between pages must not repeat or skip older events.
    db.tables.notificacoes.push({ ...db.tables.notificacoes[0], id: ids.version, criado_em: '2026-09-11T12:00:00.123457+00:00', lida_em: null });
    const second = await service.listNotifications({ ...input, cursor: first.proximoCursor });
    const third = await service.listNotifications({ ...input, cursor: second.proximoCursor });
    const all = [...first.itens, ...second.itens, ...third.itens];
    assert.equal(all.length, 57); assert.equal(new Set(all.map(row => row.id)).size, 57);
    assert.equal(third.proximoCursor, null); assert.equal(third.naoLidas, 53);
    assert.ok(!all.some(row => row.id === ids.notification || row.id === ids.version));
    const latest = await service.listNotifications(input);
    assert.equal(latest.itens[0].id, ids.version);
});

test('notificações: filtro não lidas continua sem pular avisos quando uma linha já carregada é lida', async () => {
    const { service } = fixture();
    const input = { userId: ids.student, limit: 50, unread: 'true' };
    const first = await service.listNotifications(input);
    const read = await service.markNotificationRead({ userId: ids.student, notificationId: first.itens[0].id });
    const replay = await service.markNotificationRead({ userId: ids.student, notificationId: first.itens[0].id });
    assert.equal(read.lida_em, replay.lida_em);
    assert.deepEqual(Object.keys(read).sort(), ['id', 'lida_em']);
    const last = await service.listNotifications({ ...input, cursor: first.proximoCursor });
    assert.equal(last.itens.length, 2); assert.equal(last.naoLidas, 51); assert.equal(last.proximoCursor, null);
    assert.ok(last.itens.every(row => row.lida_em === null));
});

test('notificações: falha na contagem não é apresentada como caixa vazia', async () => {
    const { db, service } = fixture(); db.state.countError = new Error('Contagem indisponível');
    await assert.rejects(service.listNotifications({ userId: ids.student }), /Contagem indisponível/);
});

test('notificações: entradas malformadas e expressões injetadas são recusadas antes da consulta de domínio', async () => {
    const { db, service } = fixture();
    const forged = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    for (const input of [
        { limit: '1e1' }, { limit: '10x' }, { limit: 51 }, { limit: 0 }, { limit: ['10'] }, { limit: '1.5' },
        { unread: ['true'] }, { unread: 'yes' }, { cursor: '' }, { cursor: ['bad'] }, { cursor: 'a'.repeat(257) },
        { cursor: forged({ id: ids.version, time: '2026-02-30T12:00:00Z' }) },
        { cursor: forged({ id: `${ids.version}),id_usuario.neq.0`, time: '2026-09-11T12:00:00Z' }) },
        { cursor: forged({ id: ids.version, time: '2026-09-11T12:00:00Z),id_usuario.neq.0' }) },
    ]) {
        db.trace.length = 0;
        await assert.rejects(service.listNotifications({ userId: ids.student, ...input }), error => error.status === 400);
        assert.ok(db.trace.every(entry => entry.table === 'usuarios'));
    }
});

test('HTTP notificações: autenticação, isolamento, paginação, campos extras e assets públicos restritos', async t => {
    const { db, service } = fixture();
    const app = createApp({ config: { nodeEnv:'test', serveStatic:true, trustProxy:false, corsOrigins:[], supabaseUrl:'https://example.test', supabaseAnonKey:'synthetic' }, service, logger: { log() {}, error() {} } });
    const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}`;
    const headers = { Authorization:'Bearer synthetic-student' };
    assert.equal((await fetch(`${url}/api/notifications`)).status, 401);
    const response = await fetch(`${url}/api/notifications?limit=10&id_usuario=${ids.otherStudent}`, { headers });
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = (await response.json()).data;
    assert.equal(data.naoLidas, 52); assert.equal(data.notificacoes.length, 10); assert.ok(data.proximoCursor);
    const next = await fetch(`${url}/api/notifications?limit=10&cursor=${data.proximoCursor}`, { headers });
    assert.equal((await next.json()).data.notificacoes.length, 10);
    assert.equal((await fetch(`${url}/api/notifications?limit=10&limit=20`, { headers })).status, 400);
    assert.equal((await fetch(`${url}/api/notifications/${ids.notification}/read`, { headers, method:'PATCH' })).status, 404);
    assert.equal(db.tables.notificacoes.at(-1).lida_em, null);
    db.profile(ids.student).ativo = false;
    assert.equal((await fetch(`${url}/api/notifications`, { headers })).status, 403);
    for (const path of ['/notifications', '/assets/notifications.js', '/assets/notifications.css']) assert.equal((await fetch(url + path)).status, 200);
    for (const path of ['/public/notifications.js', '/assets/../src/services/sgtca-service.js', '/assets/unknown.js']) assert.equal((await fetch(url + path)).status, 404);
});
