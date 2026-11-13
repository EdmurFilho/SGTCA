'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createAuditService } = require('../src/services/audit-service');
const { auditRouter } = require('../src/routes/audit');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const ID = '123e4567-e89b-42d3-a456-426614174001';
const pgError = marker => Object.assign(new Error(marker), { code: 'P0001' });
const DE = '2026-11-01T03:00:00.000Z', ATE = '2026-11-13T03:00:00.000Z';

function gw(result) {
    const calls = [];
    return { calls, gateway: { async withActor(who, fn) { return fn({ async query(sql, values) { calls.push([sql, values]); if (result instanceof Error) throw result; return { rows: [{ r: result }] }; } }); } } };
}

test('068 serviço: parâmetros posicionais, exportação força 1000 linhas sem cursor; erros traduzidos', async () => {
    const g = gw({ eventos: [], proximo_cursor: null });
    const service = createAuditService({ gateway: g.gateway });
    await service.exportRows({ userId: ACTOR }, { de: DE, ate: ATE, acao: 'prazo.', recurso: null, idRecurso: null, email: null, requestId: null, limite: 5, cursorEm: 'x', cursorId: 'y' });
    assert.match(g.calls[0][0], /consultar_auditoria\(\$1::timestamptz.*\$11::boolean\)/);
    assert.deepEqual(g.calls[0][1], [DE, ATE, 'prazo.', null, null, null, null, 1000, null, null, true]);
    await assert.rejects(createAuditService({ gateway: gw(pgError('SGTCA_ACESSO_NEGADO')).gateway }).query({ userId: ACTOR }, {}), e => e.status === 403);
    await assert.rejects(createAuditService({ gateway: gw(pgError('AUDITORIA_FILTRO_INVALIDO')).gateway }).query({ userId: ACTOR }, {}), e => e.status === 400);
    await assert.rejects(createAuditService({ gateway: gw({ outro: 1 }).gateway }).query({ userId: ACTOR }, {}), e => e.status === 503);
    assert.equal(await createAuditService({ gateway: gw(true).gateway }).canQuery({ userId: ACTOR }), true);
});

test('068 rotas: filtros estritos antes do serviço; CSV como anexo sem cache e neutralizado', async () => {
    const seen = [];
    const app = express();
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => { req.auth = { userId: ACTOR }; next(); };
    app.use('/api', auditRouter({ authenticate, auditService: {
        query: async (who, f) => { seen.push(f); return { eventos: [], proximo_cursor: null }; },
        exportRows: async (who, f) => { seen.push(f); return [{ ocorrido_em: DE, acao: 'conta.criada', recurso: 'usuario', id_recurso: ID, ator: '=cmd', ator_email: 'a@example.test', request_id: 'r', metadados: { tipo: 'aluno' } }]; },
    } }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code }));
    const srv = http.createServer(app); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}/api/audit`;
    const get = async q => { const res = await fetch(`${base}${q}`); return { status: res.status, text: await res.text(), headers: res.headers }; };
    const period = `de=${encodeURIComponent(DE)}&ate=${encodeURIComponent(ATE)}`;
    try {
        assert.equal((await get('/events')).status, 400, 'período obrigatório');
        assert.equal((await get(`/events?${period}&acao=prazo%25`)).status, 400);
        assert.equal((await get(`/events?${period}&recurso=Usuario`)).status, 400);
        assert.equal((await get(`/events?${period}&idRecurso=x`)).status, 400);
        assert.equal((await get(`/events?${period}&limit=101`)).status, 400);
        assert.equal((await get(`/events?${period}&cursorEm=${encodeURIComponent(DE)}`)).status, 400, 'cursor incompleto');
        assert.equal((await get(`/events?${period}&outro=1`)).status, 400);
        assert.equal((await get(`/events?${period}&acao=prazo.&idRecurso=${ID.toUpperCase()}&limit=10`)).status, 200);
        assert.deepEqual(seen.at(-1), { de: DE, ate: ATE, acao: 'prazo.', recurso: null, idRecurso: ID, email: null, requestId: null, limite: 10, cursorEm: null, cursorId: null });
        assert.equal((await get(`/events.csv?${period}&limit=5`)).status, 400, 'exportação não pagina');
        const micro = '2026-11-10T10:00:00.123456+00:00';
        assert.equal((await get(`/events?${period}&cursorEm=${encodeURIComponent(micro)}&cursorId=${ID}`)).status, 200);
        assert.equal(seen.at(-1).cursorEm, micro, 'cursor com microssegundos passa intacto');
        assert.equal((await get(`/events?${period}&cursorEm=amanha&cursorId=${ID}`)).status, 400);
        const csv = await get(`/events.csv?${period}`);
        const xl = await get(`/events.xlsx?${period}`);
        assert.equal(xl.status, 200); assert.match(xl.headers.get('content-type'), /spreadsheetml\.sheet/);
        assert.equal((await get(`/events.xlsx?${period}&limit=5`)).status, 400);
        assert.equal(csv.status, 200); assert.match(csv.headers.get('content-disposition'), /attachment/); assert.match(csv.headers.get('cache-control'), /no-store/);
        assert.match(csv.text, /;'=cmd;/); assert.match(csv.text, /"\{""tipo"":""aluno""\}"/);
    } finally { await new Promise(r => srv.close(r)); }
});
