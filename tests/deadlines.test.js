'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createDeadlinesService } = require('../src/services/deadlines-service');
const { deadlinesRouter, csvCell } = require('../src/routes/deadlines');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const ID = '123e4567-e89b-42d3-a456-426614174001';
const ID2 = '123e4567-e89b-42d3-a456-426614174002';
const actor = { userId: ACTOR, requestId: 'req' };
const pgError = marker => Object.assign(new Error(marker), { code: 'P0001' });

function gatewayWith(result) {
    const calls = [];
    return { calls, gateway: { async withActor(who, fn) {
        calls.push(who);
        return fn({ async query(sql, values) { calls.push([sql, values]); if (result instanceof Error) throw result; return { rows: [{ r: result }] }; } });
    } } };
}

test('067 serviço: chama a RPC certa com parâmetros posicionais e traduz os erros do banco', async () => {
    const ok = gatewayWith({ id_lote: ID, concedidas: 1, alteradas: 0 });
    const service = createDeadlinesService({ gateway: ok.gateway });
    await service.extend(actor, ID, { projetos: [ID2], novaData: '2026-12-01T12:00:00.000Z', motivo: 'Atestado médico' });
    assert.match(ok.calls[1][0], /sgtca\.prorrogar_prazo\(\$1::uuid,\$2::uuid\[\],\$3::timestamptz,\$4::text\)/);
    assert.deepEqual(ok.calls[1][1], [ID, [ID2], '2026-12-01T12:00:00.000Z', 'Atestado médico']);
    for (const [marker, status] of [['SGTCA_ACESSO_NEGADO', 403], ['PRAZO_DATA_INVALIDA', 400], ['PRAZO_REVISAO_DESATUALIZADA', 409],
        ['PRAZO_PROPRIO_PROJETO', 403], ['PRAZO_NAO_ENCONTRADO', 404]]) {
        await assert.rejects(createDeadlinesService({ gateway: gatewayWith(pgError(marker)).gateway }).revoke(actor, ID, 'Motivo válido'),
            e => e.status === status && e.code === marker);
    }
    await assert.rejects(createDeadlinesService({ gateway: gatewayWith(new Error('boom')).gateway }).mine(actor), e => e.status === 503);
    await assert.rejects(createDeadlinesService({ gateway: gatewayWith({ nada: true }).gateway }).mine(actor), e => e.status === 503, 'formato inesperado');
    await assert.rejects(createDeadlinesService({}).campaigns(actor), e => e.status === 503);
});

async function server(deadlinesService) {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => { req.auth = { userId: ACTOR }; next(); };
    app.use('/api', deadlinesRouter({ deadlinesService, authenticate }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const srv = http.createServer(app);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, body) => {
        const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await response.text();
        let json = null; try { json = JSON.parse(text); } catch { /* csv */ }
        return { status: response.status, body: json, text, headers: response.headers };
    };
    return { call, close: () => new Promise(resolve => srv.close(resolve)) };
}

test('067 rotas: validação estrita antes do serviço (tipo, datas com fuso, revisão, projetos, campos extras)', async () => {
    const seen = [];
    const service = new Proxy({}, { get: (t, name) => async (...args) => { seen.push([name, ...args.slice(1)]); return name === 'extensionsReport' ? [] : { ok: true }; } });
    const { call, close } = await server(service);
    try {
        const base = { tipo: 'entrega_versao', titulo: 'Capítulo 1', venceEm: '2026-12-01T23:59:00-03:00' };
        assert.equal((await call('POST', `/deadlines/campaigns/${ID}`, { ...base, tipo: 'outro' })).status, 400);
        assert.equal((await call('POST', `/deadlines/campaigns/${ID}`, { ...base, venceEm: '2026-12-01' })).status, 400, 'sem hora/fuso');
        assert.equal((await call('POST', `/deadlines/campaigns/${ID}`, { ...base, extra: 1 })).status, 400);
        assert.equal((await call('POST', `/deadlines/campaigns/${ID}`, { ...base, venceEm: '2026-02-30T10:00:00Z' })).status, 400, '30/02 não vira 02/03');
        assert.equal((await call('POST', `/deadlines/campaigns/${ID}`, { ...base, venceEm: '2026-03-01T24:00:00Z' })).status, 400);
        assert.equal((await call('POST', '/deadlines/campaigns/x', base)).status, 400);
        const created = await call('POST', `/deadlines/campaigns/${ID}`, { ...base, abreEm: null });
        assert.equal(created.status, 201); assert.match(created.headers.get('cache-control'), /no-store/);
        assert.deepEqual(seen.at(-1), ['create', ID, { tipo: 'entrega_versao', titulo: 'Capítulo 1', abreEm: null, venceEm: '2026-12-02T02:59:00.000Z' }]);
        assert.equal((await call('PATCH', `/deadlines/${ID}`, { revisao: 0, titulo: 'Cap', venceEm: base.venceEm, motivo: 'Ajuste do calendário' })).status, 400);
        assert.equal((await call('PATCH', `/deadlines/${ID}`, { revisao: 1, titulo: 'Cap 1', venceEm: base.venceEm, motivo: 'curto' })).status, 400);
        assert.equal((await call('PATCH', `/deadlines/${ID}`, { revisao: 1, titulo: 'Cap 1', venceEm: base.venceEm, motivo: 'Ajuste do calendário' })).status, 200);
        assert.equal((await call('POST', `/deadlines/${ID}/extensions`, { projetos: [], novaData: base.venceEm, motivo: 'Atestado médico' })).status, 400);
        assert.equal((await call('POST', `/deadlines/${ID}/extensions`, { projetos: [ID2, ID2.toUpperCase()], novaData: base.venceEm, motivo: 'Atestado médico' })).status, 400);
        assert.equal((await call('POST', `/deadlines/${ID}/extensions`, { projetos: [ID2], novaData: '3000-01-01T00:00:00Z', motivo: 'Atestado médico' })).status, 400);
        assert.equal((await call('POST', `/deadlines/${ID}/extensions`, { projetos: [ID2], novaData: base.venceEm, motivo: 'Atestado médico' })).status, 201);
        assert.equal((await call('POST', `/deadlines/extensions/${ID}/revoke`, { motivo: 'Concedida por engano' })).status, 200);
        assert.deepEqual(seen.at(-1), ['revoke', ID, 'Concedida por engano']);
        assert.equal((await call('GET', '/deadlines/mine')).status, 200);
    } finally { await close(); }
});

test('067 CSV de prorrogações: anexo sem cache, BOM, separador ; e células neutralizadas contra fórmulas', async () => {
    const rows = [{ prazo: 'Capítulo 1', vence_geral: '2026-12-01T12:00:00Z', nova_data: '2026-12-10T12:00:00Z', aluno: '=HYPERLINK("x")',
        orientador: 'Prof; "B"', motivo: '+motivo', concedida_por: 'Coord', concedida_em: '2026-11-13T12:00:00Z' }];
    const { call, close } = await server({ extensionsReport: async () => rows });
    try {
        const res = await call('GET', `/deadlines/campaigns/${ID}/extensions.csv`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /text\/csv/); assert.match(res.headers.get('content-disposition'), /attachment/);
        assert.match(res.headers.get('cache-control'), /no-store/);
        const xl = await call('GET', `/deadlines/campaigns/${ID}/extensions.xlsx`);
        assert.equal(xl.status, 200); assert.match(xl.headers.get('content-type'), /spreadsheetml\.sheet/);
        assert.match(xl.headers.get('content-disposition'), /prorrogacoes\.xlsx/);
        assert.ok(res.text.startsWith('﻿#') || res.text.startsWith('#'));
        assert.match(res.text, /'=HYPERLINK\(""x""\)|"'=HYPERLINK\(""x""\)"/);
        assert.match(res.text, /"Prof; ""B"""/); assert.match(res.text, /'\+motivo/);
    } finally { await close(); }
    assert.equal(csvCell('-1'), "'-1"); assert.equal(csvCell(' =1'), "' =1"); assert.equal(csvCell('ok'), 'ok'); assert.equal(csvCell(null), '');
});
