'use strict';
// F2-F (087): lista da área de Bancas (Agenda e Resultados) e busca de candidatos da composição — serviço e rotas.
// O que o banco decide (permissão por banca, recortes, paginação, nada de notas por critério) está no ensaio SQL
// database/tests/board-coordination-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createBoardService } = require('../src/services/board-service');
const { boardRouter } = require('../src/routes/board');
const { createPickerSearchService } = require('../src/services/picker-search-service');
const { pickerSearchRouter } = require('../src/routes/picker-search');
const { HttpError } = require('../src/errors');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000';
const id = n => `123e4567-e89b-42d3-a456-4266141742${String(n).padStart(2, '0')}`;
const pgError = marker => Object.assign(new Error(marker), { code: 'P0001' });

function item(n, extra = {}) {
    return { id_banca: id(n), id_projeto: id(n + 50), tema: 'Tema fictício', aluno: 'Aluna Fictícia', estado_projeto: 'enviado_banca', estado_banca: 'enviada',
        membros: [{ posicao: 'orientador', nome: 'Orientadora Fictícia', avaliacao: 'confirmada', ausencia: null, email: 'nao@sair.example' },
            { posicao: 'especialista', nome: 'Especialista Fictício', avaliacao: 'rascunho', ausencia: null },
            { posicao: 'terceiro', nome: 'Terceira Fictícia', avaliacao: 'impedido', ausencia: 'impedido' }],
        agenda: { versao: 1, inicio: '2026-12-07T13:00:00+00:00', fim: '2026-12-07T14:00:00+00:00', local: 'Sala 12', formato: 'presencial' },
        acesso: { leitura_liberada: true, avaliacao_liberada: true, avaliacao_inicio: null, avaliacao_fim: null, suspensa: false, encerrada_em: null },
        rubrica: { publicada: true, versao: 1 },
        resultado: { modelo_definido: true, completo: false, nota_final: null, nota_maxima: 10, casas_decimais: 1, erro_calculo: null, confirmadas: 1, ausencias: 1,
            liberado_aluno: false, situacao: null, notas: [{ ordem: 1, nota: 9 }], parecer: 'não pode sair' },
        conclusao: null, ...extra };
}
function gw(result) {
    const calls = [];
    return { calls, gateway: { async withActor(who, fn) { calls.push({ who }); return fn({ async query(sql, values) { calls.at(-1).sql = sql; calls.at(-1).values = values; if (result instanceof Error) throw result; return { rows: [{ resultado: result, r: result }] }; } }); } } };
}

test('serviço: chama a função da 087 com filtro, desde, limite e posição; só devolve os campos da tela', async () => {
    const g = gw({ itens: [item(1)], mais: true, proximo: { quando: 'infinity', id: id(1) } });
    const out = await createBoardService({ gateway: g.gateway }).listCoordination({ userId: ACTOR, requestId: 'r', filter: 'enviadas', since: null, limit: 1, after: { quando: '2026-12-01T00:00:00Z', id: id(9) } });
    assert.match(g.calls[0].sql, /listar_bancas_coordenacao\(\$1::text,\$2::timestamptz,\$3::integer,\$4::timestamptz,\$5::uuid\)/);
    assert.deepEqual(g.calls[0].values, ['enviadas', null, 1, '2026-12-01T00:00:00Z', id(9)]);
    assert.deepEqual(g.calls[0].who, { userId: ACTOR, requestId: 'r' });
    const text = JSON.stringify(out);
    assert.doesNotMatch(text, /nao@sair|não pode sair|"notas"|"parecer"/);
    assert.equal(out.itens[0].membros[2].ausencia, 'impedido'); assert.equal(out.itens[0].resultado.confirmadas, 1);
    assert.deepEqual(out.proximo, { quando: 'infinity', id: id(1) }); assert.equal(out.mais, true);
});

test('serviço: resposta incoerente vira 503 sem detalhes; erros do banco traduzidos', async () => {
    const svc = r => createBoardService({ gateway: gw(r).gateway });
    const input = { userId: ACTOR, filter: 'agendadas', since: null, limit: 1, after: null };
    for (const bad of [{ itens: [item(1), item(2)], mais: false, proximo: null }, { itens: [item(1, { id_banca: 'x' })], mais: false, proximo: null },
        { itens: [item(1, { estado_banca: 'outra' })], mais: false, proximo: null }, { itens: [], mais: true, proximo: null }, { itens: [], mais: 'nao', proximo: null }, null])
        await assert.rejects(svc(bad).listCoordination(input), e => e.status === 503 && e.code === 'BOARD_UNAVAILABLE');
    await assert.rejects(svc(pgError('SGTCA_ACESSO_NEGADO')).listCoordination(input), e => e.status === 403);
    await assert.rejects(svc(pgError('BANCA_LISTA_INVALIDA')).listCoordination(input), e => e.status === 400);
});

async function serveBoard(boardService) {
    const app = express();
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => (req.headers.authorization ? (req.auth = { userId: ACTOR }, next()) : next(new HttpError(401, 'AUTH_REQUIRED', 'Entre.')));
    app.use('/api/board', boardRouter({ boardService, authenticate }));
    app.use('/api/busca', pickerSearchRouter({ pickerSearchService: createPickerSearchService({ gateway: gw({ itens: [{ id: id(3), rotulo: 'Márcia', detalhe: 'ma***@x', email: 'sair' }], mais: false }).gateway }), authenticate }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (path, token = 'tok') => { const res = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} }); return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json().catch(() => null) }; };
    return { get, close: () => new Promise(r => server.close(r)) };
}

test('rota /api/board/coordination: filtro fechado, datas com fuso, posição completa e sem cache; inválido não chega ao serviço', async () => {
    const calls = [];
    const s = await serveBoard({ async listCoordination(input) { calls.push(input); return { itens: [], mais: false, proximo: null }; } });
    try {
        assert.equal((await s.get('/api/board/coordination?filtro=agendadas', null)).status, 401);
        const ok = await s.get('/api/board/coordination?filtro=agendadas&desde=2026-11-19T03:00:00.000Z&limit=20');
        assert.equal(ok.status, 200); assert.equal(ok.cache, 'no-store');
        assert.deepEqual(calls.at(-1), { userId: ACTOR, requestId: 'req', filter: 'agendadas', since: '2026-11-19T03:00:00.000Z', limit: 20, after: null });
        assert.equal((await s.get(`/api/board/coordination?filtro=enviadas&apos_quando=infinity&apos_id=${id(4).toUpperCase()}`)).status, 200);
        assert.deepEqual(calls.at(-1).after, { quando: 'infinity', id: id(4) }); assert.equal(calls.at(-1).limit, 50);
        assert.equal((await s.get(`/api/board/coordination?filtro=enviadas&apos_quando=2026-12-07T13:00:00.123456%2B00:00&apos_id=${id(4)}`)).status, 200);
        const before = calls.length;
        for (const q of ['', 'filtro=todas', 'filtro=agendadas&limit=0', 'filtro=agendadas&limit=101', 'filtro=agendadas&limit=x', 'filtro=enviadas&desde=2026-11-19T03:00:00Z',
            'filtro=agendadas&desde=2026-11-19', 'filtro=agendadas&desde=2026-02-30T10:00:00Z', `filtro=enviadas&apos_id=${id(4)}`, 'filtro=enviadas&apos_quando=infinity',
            `filtro=enviadas&apos_quando=ontem&apos_id=${id(4)}`, 'filtro=enviadas&apos_quando=infinity&apos_id=x', 'filtro=agendadas&papel=admin', 'filtro=agendadas&filtro=enviadas']) {
            const r = await s.get(`/api/board/coordination?${q}`); assert.equal(r.status, 400, q);
        }
        assert.equal(calls.length, before);
    } finally { await s.close(); }
    const off = await serveBoard({});
    try { assert.equal((await off.get('/api/board/coordination?filtro=agendadas')).status, 503); } finally { await off.close(); }
});

test('rota /api/busca/candidatos-banca: exige projeto e 2 letras; devolve só id, rótulo e detalhe', async () => {
    const s = await serveBoard({});
    try {
        const ok = await s.get(`/api/busca/candidatos-banca?projeto=${id(7)}&q=marc`);
        assert.equal(ok.status, 200); assert.deepEqual(ok.body.data, { itens: [{ id: id(3), rotulo: 'Márcia', detalhe: 'ma***@x' }], mais: false });
        for (const q of [`projeto=${id(7)}&q=m`, `projeto=x&q=marc`, 'q=marc', `projeto=${id(7)}&q=marc&papel=x`]) assert.equal((await s.get(`/api/busca/candidatos-banca?${q}`)).status, 400, q);
        assert.equal((await s.get(`/api/busca/candidatos-banca?projeto=${id(7)}&q=marc`, null)).status, 401);
    } finally { await s.close(); }
    const denied = createPickerSearchService({ gateway: gw(pgError('SGTCA_ACESSO_NEGADO')).gateway });
    await assert.rejects(denied.boardCandidates({ userId: ACTOR }, { projectId: id(7), q: 'marc' }), e => e.status === 403 && e.code === 'SEARCH_FORBIDDEN');
});
