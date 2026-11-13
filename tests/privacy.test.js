'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createPrivacyService } = require('../src/services/privacy-service');
const { privacyRouter } = require('../src/routes/privacy');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const pgError = marker => Object.assign(new Error(marker), { code: 'P0001' });
const gw = result => ({ async withActor(who, fn) { return fn({ async query() { if (result instanceof Error) throw result; return { rows: [{ r: result }] }; } }); } });

test('069 serviço: formatos conferidos e erros traduzidos', async () => {
    assert.ok((await createPrivacyService({ gateway: gw({ conta: {}, projetos: [] }) }).exportMine({ userId: ACTOR })).conta);
    await assert.rejects(createPrivacyService({ gateway: gw({}) }).exportMine({ userId: ACTOR }), e => e.status === 503);
    await assert.rejects(createPrivacyService({ gateway: gw(pgError('SGTCA_ACESSO_NEGADO')) }).retention({ userId: ACTOR }), e => e.status === 403);
    await assert.rejects(createPrivacyService({ gateway: gw(pgError('RETENCAO_VERSAO_DESATUALIZADA')) }).setRetention({ userId: ACTOR }, 'avisos_lidos', {}), e => e.status === 409);
});

test('069 rotas: exportação como anexo JSON sem cache, limite por conta; retenção validada antes do serviço', async () => {
    const seen = [];
    const app = express(); app.use(express.json());
    app.use((req, res, next) => { req.requestId = 'r'; next(); });
    app.use('/api', privacyRouter({ authenticate: (req, res, next) => { req.auth = { userId: ACTOR }; next(); }, privacyService: {
        exportMine: async () => ({ conta: { nome: 'Ana' }, projetos: [] }),
        retention: async () => [],
        setRetention: async (who, cat, body) => { seen.push([cat, body]); return { versao: 2 }; },
    } }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code }));
    const srv = http.createServer(app); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const put = (cat, body) => fetch(`${base}/retention/${cat}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
        const res = await fetch(`${base}/my-data/export`);
        assert.equal(res.status, 200); assert.match(res.headers.get('content-disposition'), /attachment; filename="meus-dados-sgtca-/);
        assert.match(res.headers.get('cache-control'), /no-store/); assert.equal(JSON.parse(await res.text()).conta.nome, 'Ana');
        for (let i = 0; i < 4; i++) await fetch(`${base}/my-data/export`);
        assert.equal((await fetch(`${base}/my-data/export`)).status, 429, 'no máximo 5 por hora');
        assert.equal((await put('outra', { dias: 365, versao: 1, motivo: 'Aprovado em ata' })).status, 400);
        assert.equal((await put('avisos_lidos', { dias: 10, versao: 1, motivo: 'Aprovado em ata' })).status, 400);
        assert.equal((await put('avisos_lidos', { dias: 365, versao: 1, motivo: 'curto' })).status, 400);
        assert.equal((await put('avisos_lidos', { dias: 365, versao: 1, motivo: 'Aprovado em ata', extra: 1 })).status, 400);
        assert.equal((await put('avisos_lidos', { dias: null, versao: 1, motivo: 'Volta a indefinido' })).status, 200);
        assert.deepEqual(seen.at(-1), ['avisos_lidos', { dias: null, versao: 1, motivo: 'Volta a indefinido' }]);
    } finally { await new Promise(r => srv.close(r)); }
});
