'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createBoardService } = require('../src/services/board-service');

const actorId = '123e4567-e89b-42d3-a456-426614174001';
const boardId = '123e4567-e89b-42d3-a456-426614174005';
const requestKey = '123e4567-e89b-42d3-a456-426614174009';
const dto = (extra = {}) => ({ estado: 'rascunho', versao_controle: 1, parecer: 'Parecer', nota_maxima: '10.00', casas_decimais: 1, nota_calculada: '8.5', equacao_avaliador: 'c1',
    avaliacao_fim: '2026-11-10T12:00:00Z', criterios: [{ ordem: 1, nome: 'Clareza', descricao: null, peso: '2.5', nota_maxima: '10.00' }],
    notas: [{ ordem: 1, nota: '8.00', comentario: null, interno: 'não expor' }], id_membro: 'não expor', ...extra });

function gateway(rows) {
    const calls = [];
    return { calls, async withActor(actor, action) {
        calls.push(actor);
        return action({ async query(sql, values) { calls.push({ sql, values }); return { rows }; } });
    } };
}

test('serviço de avaliação usa o ator transacional e devolve só campos conhecidos', async () => {
    const pg = gateway([{ resultado: dto() }]);
    const service = createBoardService({ gateway: pg });
    const result = await service.saveEvaluation({ userId: actorId, requestId: 'req-eval', boardId, idempotencyKey: requestKey,
        expectedVersion: 0, opinion: 'Parecer', grades: [{ ordem: 1, nota: 8 }] });
    assert.deepEqual(pg.calls[0], { userId: actorId, requestId: 'req-eval' });
    assert.equal(pg.calls[1].sql, 'SELECT sgtca.salvar_avaliacao_banca($1::uuid,$2::uuid,$3::integer,$4::text,$5::jsonb) AS resultado');
    assert.deepEqual(pg.calls[1].values, [boardId, requestKey, 0, 'Parecer', JSON.stringify([{ ordem: 1, nota: 8 }])]);
    assert.equal(result.nota_maxima, 10); assert.equal(result.nota_calculada, 8.5); assert.equal(result.criterios[0].nota_maxima, 10);
    assert.deepEqual(result.notas, [{ ordem: 1, nota: 8, comentario: null }]);
    assert.ok(!JSON.stringify(result).includes('não expor'));
});

test('serviço de avaliação falha fechado com retorno incoerente e mapeia erros do banco', async () => {
    const input = { userId: actorId, boardId, idempotencyKey: requestKey, expectedVersion: 1 };
    await assert.rejects(createBoardService({ gateway: null }).confirmEvaluation(input), e => e.status === 503);
    for (const rows of [[], [{ resultado: dto() }], [{ resultado: dto({ estado: 'confirmada', confirmada_em: null }) }],
        [{ resultado: dto({ estado: 'qualquer', confirmada_em: 'x' }) }]]) {
        await assert.rejects(createBoardService({ gateway: gateway(rows) }).confirmEvaluation(input), e => e.status === 503);
    }
    const failing = marker => ({ async withActor() { const e = new Error(marker); e.code = 'P0001'; throw e; } });
    for (const [marker, status] of [['BANCA_AVALIACAO_NAO_LIBERADA', 409], ['AVALIACAO_VERSAO_DIVERGENTE', 409],
        ['AVALIACAO_NOTA_INVALIDA', 400], ['BANCA_NAO_AUTORIZADA', 403]]) {
        await assert.rejects(createBoardService({ gateway: failing(marker) }).getMyEvaluation(input),
            e => e.status === status && (status === 403 || e.code === marker));
    }
});

test('andamento da coordenação não aceita nada além de posição e estado', async () => {
    const row = { resultado: { modelo_definido: true, rubrica_publicada: true,
        janela: { liberada: true, inicio: 'a', fim: 'b', suspensa: false, encerrada_em: null, aberta_agora: true },
        membros: [{ posicao: 'especialista', estado: 'rascunho', atualizada_em: 't', confirmada_em: null, nota: 9, id_usuario: 'x' }] } };
    const result = await createBoardService({ gateway: gateway([row]) }).getEvaluationProgress({ userId: actorId, boardId });
    assert.deepEqual(result.membros, [{ posicao: 'especialista', estado: 'rascunho', atualizada_em: 't', confirmada_em: null }]);
    const bad = { resultado: { ...row.resultado, membros: [{ posicao: 'aluno', estado: 'rascunho' }] } };
    await assert.rejects(createBoardService({ gateway: gateway([bad]) }).getEvaluationProgress({ userId: actorId, boardId }),
        e => e.status === 503);
});

test('HTTP da avaliação autentica e recusa entradas inválidas antes do serviço', async () => {
    const calls = [];
    const record = name => async input => { calls.push([name, input]); return { ok: name }; };
    const app = createApp({ boardService: { getMyEvaluation: record('get'), saveEvaluation: record('save'),
        confirmEvaluation: record('confirm'), controlEvaluationWindow: record('window'),
        getEvaluationProgress: record('progress'), testModel: record('test'), saveModel: record('model'), listModels: record('models'),
        listBoardModels: async input => { calls.push(['boardModels', input]); return []; }, applyModel: record('apply') },
    service: { async authenticate() { return { userId: actorId }; } },
    logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
        supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    const base = `http://127.0.0.1:${server.address().port}/api/board/${boardId}`;
    const call = (method, path, body, auth = true) => fetch(base + path, { method,
        headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer synthetic' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body) });
    try {
        assert.equal((await call('GET', '/evaluation', undefined, false)).status, 401);
        assert.equal((await call('PUT', '/evaluation', {}, false)).status, 401);
        const read = await call('GET', '/evaluation');
        assert.equal(read.status, 200); assert.equal(read.headers.get('cache-control'), 'no-store');
        assert.equal((await call('GET', '/evaluation-progress')).status, 200);
        calls.length = 0;
        const good = { id_requisicao: requestKey, versao_esperada: 0, parecer: ' ok ', notas: [{ ordem: 1, nota: 8, comentario: ' bom ', extra: 1 }] };
        for (const bad of [
            { ...good, id_requisicao: 'x' }, { ...good, versao_esperada: -1 }, { ...good, versao_esperada: 1.5 },
            { ...good, parecer: 5 }, { ...good, parecer: 'x'.repeat(5001) }, { ...good, notas: 'x' },
            { ...good, notas: Array.from({ length: 21 }, (_, i) => ({ ordem: 1, nota: i })) },
            { ...good, notas: [{ ordem: 0, nota: 1 }] }, { ...good, notas: [{ ordem: 1, nota: '8' }] },
            { ...good, notas: [{ ordem: 1, nota: -1 }] }, { ...good, notas: [{ ordem: 1, nota: 1, comentario: 7 }] },
        ]) assert.equal((await call('PUT', '/evaluation', bad)).status, 400);
        assert.equal((await call('POST', '/evaluation/confirm', { versao_esperada: 1 })).status, 400);
        assert.equal((await call('POST', '/evaluation-model', { id_modelo: 'x', versao_rubrica_esperada: 0, motivo: 'Motivo suficiente' })).status, 400);
        assert.equal((await call('POST', '/evaluation-model', { id_modelo: requestKey, versao_rubrica_esperada: -1, motivo: 'Motivo suficiente' })).status, 400);
        assert.equal((await call('POST', '/evaluation-model', { id_modelo: requestKey, versao_rubrica_esperada: 0, motivo: 'curto' })).status, 400);
        assert.equal((await call('POST', '/evaluation-window', { acao: 'apagar', motivo: 'Motivo suficiente' })).status, 400);
        assert.equal((await call('POST', '/evaluation-window', { acao: 'suspender', motivo: 'curto' })).status, 400);
        assert.equal(calls.length, 0);
        assert.equal((await call('PUT', '/evaluation', good)).status, 200);
        assert.deepEqual(calls[0][1].grades, [{ ordem: 1, nota: 8, comentario: 'bom' }]);
        assert.equal(calls[0][1].opinion, 'ok'); assert.equal(calls[0][1].userId, actorId);
        assert.equal((await call('POST', '/evaluation/confirm', { id_requisicao: requestKey, versao_esperada: 2 })).status, 200);
        assert.equal((await call('POST', '/evaluation-model', { id_modelo: requestKey, versao_rubrica_esperada: 0, motivo: 'Motivo suficiente' })).status, 200);
        // F3-R2 (I-2): modelos aplicáveis a esta banca, conferidos no escopo da banca pelo banco.
        calls.length = 0;
        const boardModels = await call('GET', '/evaluation-models');
        assert.equal(boardModels.status, 200); assert.equal(boardModels.headers.get('cache-control'), 'no-store');
        assert.deepEqual(calls.map(c => [c[0], c[1].boardId, c[1].userId]), [['boardModels', boardId, actorId]]);
        assert.equal((await call('GET', '/evaluation-models?historico=1')).status, 400);
        assert.equal((await call('GET', '/evaluation-models', undefined, false)).status, 401);
        assert.equal((await fetch(base.replace(boardId, 'nao-e-uuid') + '/evaluation-models', { headers: { Authorization: 'Bearer synthetic' } })).status, 400);
        const root = base.replace(`/${boardId}`, '');
        const raw = (method, path, body) => fetch(root + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic' },
            body: body === undefined ? undefined : JSON.stringify(body) });
        assert.equal((await raw('GET', '/evaluation-models')).status, 200);
        assert.equal((await raw('POST', '/evaluation-models/test', { definicao: { nome: 'x' }, casos: [] })).status, 200);
        assert.equal((await raw('POST', '/evaluation-models/test', { definicao: [], casos: [] })).status, 400);
        assert.equal((await raw('POST', '/evaluation-models/test', { definicao: {}, casos: Array(11).fill({}) })).status, 400);
        assert.equal((await raw('POST', '/evaluation-models', { definicao: {}, motivo: 'Motivo suficiente' })).status, 201);
        assert.equal((await raw('POST', '/evaluation-models', { definicao: {}, id_familia: requestKey, motivo: 'Motivo suficiente' })).status, 400);
        assert.equal((await raw('POST', '/evaluation-models', { definicao: {}, id_familia: requestKey, versao_esperada: 1, motivo: 'Motivo suficiente' })).status, 201);
        assert.equal((await call('POST', '/evaluation-window', { acao: 'encerrar', motivo: 'Motivo suficiente' })).status, 200);
        const bad = await fetch(`http://${new URL(base).host}/api/board/nao-e-uuid/evaluation`, { headers: { Authorization: 'Bearer synthetic' } });
        assert.equal(bad.status, 400);
    } finally { await new Promise(resolve => server.close(resolve)); }
});

test('nota ao vivo (093): serviço chama a RPC de cálculo com as notas, devolve só os campos conhecidos e falha fechado', async () => {
    const ok = { completa: true, faltam: 0, nota_calculada: '7.7', calculo_invalido: false, casas_decimais: 1, nota_maxima: '10', parecer: 'não expor' };
    const pg = gateway([{ resultado: ok }]);
    const result = await createBoardService({ gateway: pg }).calculateMyGrade({ userId: actorId, requestId: 'req-calc', boardId, grades: [{ ordem: 1, nota: 8 }] });
    assert.deepEqual(pg.calls[0], { userId: actorId, requestId: 'req-calc' });
    assert.equal(pg.calls[1].sql, 'SELECT sgtca.calcular_minha_nota_banca($1::uuid,$2::jsonb) AS resultado');
    assert.deepEqual(pg.calls[1].values, [boardId, JSON.stringify([{ ordem: 1, nota: 8 }])]);
    assert.deepEqual(result, { completa: true, faltam: 0, nota_calculada: 7.7, calculo_invalido: false });
    const partial = await createBoardService({ gateway: gateway([{ resultado: { completa: false, faltam: 2, nota_calculada: null, calculo_invalido: false } }]) })
        .calculateMyGrade({ userId: actorId, boardId, grades: [] });
    assert.deepEqual(partial, { completa: false, faltam: 2, nota_calculada: null, calculo_invalido: false });
    for (const rows of [[], [{ resultado: null }], [{ resultado: { ...ok, completa: 'sim' } }], [{ resultado: { ...ok, faltam: 1 } }],
        [{ resultado: { ...ok, completa: false, faltam: 1 } }], [{ resultado: { ...ok, calculo_invalido: true } }], [{ resultado: { ...ok, nota_calculada: 'x' } }]]) {
        await assert.rejects(createBoardService({ gateway: gateway(rows) }).calculateMyGrade({ userId: actorId, boardId, grades: [] }), e => e.status === 503);
    }
    const failing = marker => ({ async withActor() { const e = new Error(marker); e.code = 'P0001'; throw e; } });
    for (const [marker, status] of [['BANCA_AVALIACAO_NAO_LIBERADA', 409], ['AVALIACAO_CONFIRMADA_IMUTAVEL', 409], ['BANCA_MEMBRO_AUSENTE', 409],
        ['AVALIACAO_NOTA_INVALIDA', 400], ['BANCA_NAO_AUTORIZADA', 403]]) {
        await assert.rejects(createBoardService({ gateway: failing(marker) }).calculateMyGrade({ userId: actorId, boardId, grades: [] }),
            e => e.status === status && (status === 403 || e.code === marker));
    }
    const dtoInvalid = await createBoardService({ gateway: gateway([{ resultado: dto({ nota_calculada: null, calculo_invalido: true }) }]) }).getMyEvaluation({ userId: actorId, boardId });
    assert.equal(dtoInvalid.calculo_invalido, true, 'o aviso de cálculo inválido de 053 chega à tela');
});

test('HTTP da nota ao vivo: autentica, aceita só ordem e nota e repassa as notas limpas', async () => {
    const calls = [];
    const app = createApp({ boardService: { async calculateMyGrade(input) { calls.push(input); return { completa: false, faltam: 1, nota_calculada: null, calculo_invalido: false }; } },
        service: { async authenticate() { return { userId: actorId }; } },
        logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
            supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    const url = `http://127.0.0.1:${server.address().port}/api/board/${boardId}/evaluation/calculation`;
    const post = (body, auth = true) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer synthetic' } : {}) },
        body: JSON.stringify(body) });
    try {
        assert.equal((await post({ notas: [] }, false)).status, 401);
        for (const bad of [{}, { notas: 'x' }, { notas: [{ ordem: 1, nota: 1 }], parecer: 'x' }, { notas: Array.from({ length: 21 }, (_, i) => ({ ordem: i + 1, nota: 1 })) },
            { notas: [{ ordem: 0, nota: 1 }] }, { notas: [{ ordem: 1, nota: '8' }] }, { notas: [{ ordem: 1, nota: -1 }] },
            { notas: [{ ordem: 1, nota: 1, comentario: 'x' }] }, { notas: [null] }]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
        assert.equal(calls.length, 0);
        const ok = await post({ notas: [{ ordem: 2, nota: 7.5 }] });
        assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store');
        assert.deepEqual(calls[0], { userId: actorId, requestId: calls[0].requestId, boardId, grades: [{ ordem: 2, nota: 7.5 }] });
        const badBoard = await fetch(url.replace(boardId, 'nao-e-uuid'), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic' }, body: '{"notas":[]}' });
        assert.equal(badBoard.status, 400);
    } finally { await new Promise(resolve => server.close(resolve)); }
});

test('pós-banca (061): serviço chama as RPCs certas, filtra o retorno e falha fechado', async () => {
    const projectId = '123e4567-e89b-42d3-a456-426614174006', versionId = '123e4567-e89b-42d3-a456-426614174007';
    const pg = gateway([{ resultado: { disponivel: false, data_banca: null, pode_gerenciar: false, membros: 'x' } }]);
    assert.deepEqual(await createBoardService({ gateway: pg }).getBoardResult({ userId: actorId, boardId }),
        { disponivel: false, data_banca: null, pode_gerenciar: false }, 'orientador antes do dia não vira 503');
    const final = { estado_projeto: 'aprovado', aprovacao_registrada_em: 'a', id_versao_final: versionId, versao_final_numero: 2, versao_final_confirmada_em: 'b', extra: 'x' };
    const c = createBoardService({ gateway: gateway([{ resultado: final }]) });
    assert.deepEqual(await c.confirmFinalVersion({ userId: actorId, projectId, versionId }),
        { estado_projeto: 'aprovado', aprovacao_registrada_em: 'a', id_versao_final: versionId, versao_final_numero: 2, versao_final_confirmada_em: 'b' });
    await assert.rejects(createBoardService({ gateway: gateway([{ resultado: { ...final, id_versao_final: projectId } }]) })
        .confirmFinalVersion({ userId: actorId, projectId, versionId }), e => e.status === 503);
    const lpg = gateway([{ resultado: { aprovacao_registrada_em: 'a', versoes: [{ id: versionId, numero_versao: 1, nome_original: 'a.pdf', chave_original: 'segredo', pos_banca: true }] } }]);
    const list = await createBoardService({ gateway: lpg }).listFinalCandidates({ userId: actorId, projectId });
    assert.equal(lpg.calls[1].sql, 'SELECT sgtca.listar_candidatas_versao_final($1::uuid) AS resultado');
    assert.ok(!JSON.stringify(list).includes('segredo'));
    await assert.rejects(createBoardService({ gateway: gateway([{ resultado: { estado_projeto: 'enviado_banca' } }]) })
        .registerApproval({ userId: actorId, boardId, reason: 'Motivo suficiente' }), e => e.status === 503);
    const failing = marker => ({ async withActor() { const e = new Error(marker); e.code = 'P0001'; throw e; } });
    for (const [marker, status] of [['CONCLUSAO_RESULTADO_NAO_LIBERADO', 409], ['CONCLUSAO_SITUACAO_REGISTRADA', 409], ['CONCLUSAO_NAO_AUTORIZADA', 403],
        ['CONCLUSAO_VERSAO_INVALIDA', 409], ['CONCLUSAO_ENVIO_EM_ANDAMENTO', 409], ['CONCLUSAO_ESTADO_INVALIDO', 409]]) {
        await assert.rejects(createBoardService({ gateway: failing(marker) }).confirmFinalVersion({ userId: actorId, projectId, versionId }),
            e => e.status === status && e.code === marker);
    }
});

test('HTTP pós-banca: valida banca, projeto, versão e motivo antes do serviço', async () => {
    const projectId = '123e4567-e89b-42d3-a456-426614174006', versionId = '123e4567-e89b-42d3-a456-426614174007';
    const calls = [];
    const record = name => async input => { calls.push([name, input]); return { ok: name }; };
    const app = createApp({ boardService: { registerApproval: record('approve'), listFinalCandidates: record('list'), confirmFinalVersion: record('final') },
        service: { async authenticate() { return { userId: actorId }; } },
        logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
            supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    const root = `http://127.0.0.1:${server.address().port}/api/board`;
    const call = (method, path, body, auth = true) => fetch(root + path, { method,
        headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer synthetic' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body) });
    try {
        assert.equal((await call('POST', `/${boardId}/approval`, { motivo: 'Motivo suficiente' }, false)).status, 401);
        assert.equal((await call('POST', `/${boardId}/approval`, { motivo: 'curto' })).status, 400);
        assert.equal((await call('POST', '/x/approval', { motivo: 'Motivo suficiente' })).status, 400);
        assert.equal((await call('GET', '/projects/x/final-version')).status, 400);
        assert.equal((await call('POST', `/projects/${projectId}/final-version`, { id_versao: 'x' })).status, 400);
        assert.equal((await call('POST', `/projects/${projectId}/final-version`, {})).status, 400);
        assert.equal(calls.length, 0);
        const ok = await call('POST', `/${boardId}/approval`, { motivo: '  Motivo suficiente  ' });
        assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store');
        assert.equal(calls[0][1].reason, 'Motivo suficiente'); assert.equal(calls[0][1].boardId, boardId);
        assert.equal((await call('GET', `/projects/${projectId.toUpperCase()}/final-version`)).status, 200);
        assert.equal(calls[1][1].projectId, projectId);
        assert.equal((await call('POST', `/projects/${projectId}/final-version`, { id_versao: versionId })).status, 200);
        assert.deepEqual([calls[2][1].projectId, calls[2][1].versionId], [projectId, versionId]);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
