'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createBoardService } = require('../src/services/board-service');

const actorId = '123e4567-e89b-42d3-a456-426614174001';
const projectId = '123e4567-e89b-42d3-a456-426614174002';
const specialistId = '123e4567-e89b-42d3-a456-426614174003';
const thirdId = '123e4567-e89b-42d3-a456-426614174004';
const boardId = '123e4567-e89b-42d3-a456-426614174005';

function gateway({ error, rows = [{ id: boardId, id_projeto: projectId, estado: 'preparada', id_versao_congelada: null }] } = {}) {
    const calls = [];
    return { calls, async withActor(actor, operation) {
        calls.push(actor);
        return operation({ async query(sql, values) {
            calls.push({ sql, values });
            if (error) throw error;
            return { rows };
        } });
    } };
}

test('preparação usa apenas RPC transacional com ator e devolve dados mínimos', async () => {
    const pg = gateway();
    const result = await createBoardService({ gateway: pg }).prepare({
        userId: actorId, requestId: 'req-1', projectId, specialistId, thirdId,
    });
    assert.deepEqual(pg.calls, [
        { userId: actorId, requestId: 'req-1' },
        { sql: 'SELECT * FROM sgtca.preparar_banca_projeto($1::uuid,$2::uuid,$3::uuid)', values: [projectId, specialistId, thirdId] },
    ]);
    assert.deepEqual(result, { id: boardId, id_projeto: projectId, estado: 'preparada' });
});

test('preparação falha fechada sem gateway, com resultado divergente e em negativas SQL', async () => {
    const input = { userId: actorId, projectId, specialistId, thirdId };
    await assert.rejects(createBoardService({ gateway: null }).prepare(input),
        error => error.status === 503 && error.code === 'BOARD_UNAVAILABLE');
    for (const rows of [[], [{ id: boardId, id_projeto: thirdId, estado: 'preparada', id_versao_congelada: null }],
        [{ id: boardId, id_projeto: projectId, estado: 'enviada', id_versao_congelada: null }]]) {
        await assert.rejects(createBoardService({ gateway: gateway({ rows }) }).prepare(input),
            error => error.status === 503 && error.code === 'BOARD_UNAVAILABLE');
    }
    for (const [message, status, code] of [
        ['SGTCA_ACESSO_NEGADO', 403, 'BOARD_FORBIDDEN'],
        ['BANCA_MEMBROS_REPETIDOS', 409, 'BANCA_MEMBROS_REPETIDOS'],
        ['BANCA_MEMBRO_INATIVO', 409, 'BANCA_MEMBRO_INATIVO'],
        ['BANCA_MEMBRO_NAO_HABILITADO', 409, 'BANCA_MEMBRO_NAO_HABILITADO'],
        ['BANCA_ESTADO_INVALIDO', 409, 'BANCA_ESTADO_INVALIDO'],
    ]) {
        const error = Object.assign(new Error(message), { code: 'P0001' });
        await assert.rejects(createBoardService({ gateway: gateway({ error }) }).prepare(input),
            problem => problem.status === status && problem.code === code);
    }
});

async function withServer(boardService, callback) {
    const app = createApp({ boardService, service: { async authenticate() { return { userId: actorId }; } },
        logger: { log() {}, error() {} }, config: {
            nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
            supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640,
        } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); }
    finally { await new Promise(resolve => server.close(resolve)); }
}

test('rota autentica e rejeita campos ausentes ou inválidos antes da escrita', async () => {
    const calls = [];
    await withServer({ async prepare(input) { calls.push(input); return { id: boardId, id_projeto: projectId, estado: 'preparada' }; } }, async base => {
        const url = `${base}/api/board/projects/${projectId}/prepare`;
        const post = (body, auth = true) => fetch(url, { method: 'POST', headers: {
            'content-type': 'application/json', ...(auth ? { authorization: 'Bearer synthetic' } : {}),
        }, body: JSON.stringify(body) });
        assert.equal((await post({ id_especialista: specialistId, id_terceiro: thirdId }, false)).status, 401);
        for (const body of [{ id_especialista: specialistId }, { id_especialista: specialistId, id_terceiro: null },
            { id_especialista: 'invalid', id_terceiro: thirdId }]) {
            assert.equal((await post(body)).status, 400);
        }
        assert.equal(calls.length, 0);
        const response = await post({ id_especialista: specialistId, id_terceiro: thirdId });
        assert.equal(response.status, 201);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual((await response.json()).data, { id: boardId, id_projeto: projectId, estado: 'preparada' });
        assert.equal(calls.length, 1);
        assert.deepEqual({ userId: calls[0].userId, projectId: calls[0].projectId,
            specialistId: calls[0].specialistId, thirdId: calls[0].thirdId },
        { userId: actorId, projectId, specialistId, thirdId });
    });
});

test('liberação usa apenas RPC transacional e devolve decisão mínima', async () => {
    const pg = gateway({ rows: [{ id: boardId, id_projeto: projectId, estado: 'enviada',
        leitura_liberada: true, avaliacao_liberada: false }] });
    const result = await createBoardService({ gateway: pg }).configureRelease({
        userId: actorId, requestId: 'req-2', boardId, readingEnabled: true,
        evaluationEnabled: false, evaluationStartsAt: null, evaluationEndsAt: null,
        reason: 'Primeira liberação sintética',
    });
    assert.deepEqual(pg.calls, [
        { userId: actorId, requestId: 'req-2' },
        { sql: 'SELECT * FROM sgtca.configurar_liberacao_banca($1::uuid,$2::boolean,$3::boolean,$4::timestamptz,$5::timestamptz,$6::text)',
            values: [boardId, true, false, null, null, 'Primeira liberação sintética'] },
    ]);
    assert.deepEqual(result, { id: boardId, id_projeto: projectId,
        leitura_liberada: true, avaliacao_liberada: false });
    for (const message of ['SGTCA_ACESSO_NEGADO', 'BANCA_LEITURA_NAO_LIBERADA']) {
        const problem = Object.assign(new Error(message), { code: 'P0001' });
        await assert.rejects(createBoardService({ gateway: gateway({ error: problem }) }).configureRelease({
            userId: actorId, boardId, readingEnabled: true, evaluationEnabled: true,
            evaluationStartsAt: '2026-09-29T18:00:00.000Z', evaluationEndsAt: '2026-09-29T19:00:00.000Z',
            reason: 'Segunda liberação sintética',
        }), error => error.status === (message === 'SGTCA_ACESSO_NEGADO' ? 403 : 409));
    }
});

test('rota de liberação recusa janela e motivo inválidos antes do serviço', async () => {
    const calls = [];
    await withServer({ async configureRelease(input) { calls.push(input); return {
        id: boardId, id_projeto: projectId, leitura_liberada: true, avaliacao_liberada: false,
    }; } }, async base => {
        const post = body => fetch(`${base}/api/board/${boardId}/releases`, { method: 'POST', headers: {
            authorization: 'Bearer synthetic', 'content-type': 'application/json',
        }, body: JSON.stringify(body) });
        for (const body of [
            { leitura_liberada: true, avaliacao_liberada: false, avaliacao_inicio: null, avaliacao_fim: null },
            { leitura_liberada: true, avaliacao_liberada: true, avaliacao_inicio: null, avaliacao_fim: null,
                motivo: 'Motivo sintético suficiente' },
            { leitura_liberada: true, avaliacao_liberada: false, avaliacao_inicio: 'amanhã', avaliacao_fim: null,
                motivo: 'Motivo sintético suficiente' },
        ]) assert.equal((await post(body)).status, 400);
        assert.equal(calls.length, 0);
        const response = await post({ leitura_liberada: true, avaliacao_liberada: false,
            avaliacao_inicio: null, avaliacao_fim: null, motivo: 'Motivo sintético suficiente' });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].userId, actorId);
        assert.equal(calls[0].evaluationStartsAt, null);
    });
});

test('catálogo da banca consulta RPCs com ator e limita os campos retornados', async () => {
    const project = { id_projeto: projectId, tema: 'Tema sintético', estado_projeto: 'em_producao',
        aluno_nome: 'Aluno sintético', orientador_nome: 'Orientador sintético', id_banca: null,
        estado_banca: null, email_privado: 'nao-retornar@example.test' };
    const projectsPg = gateway({ rows: [project] });
    const projects = await createBoardService({ gateway: projectsPg }).listProjects({
        userId: actorId, requestId: 'req-projects', limit: 20, cursor: null,
    });
    assert.deepEqual(projectsPg.calls, [{ userId: actorId, requestId: 'req-projects' },
        { sql: 'SELECT * FROM sgtca.listar_projetos_gestao_banca($1::integer,$2::uuid)', values: [20, null] }]);
    assert.deepEqual(projects.projetos, [{ id_projeto: projectId, tema: project.tema,
        estado_projeto: project.estado_projeto, aluno_nome: project.aluno_nome,
        orientador_nome: project.orientador_nome, id_banca: null, estado_banca: null }]);
    assert.equal(projects.proximo_cursor, null);
    const candidatesPg = gateway({ rows: [{ id_usuario: specialistId, nome: 'Especialista', segredo: 'privado' }] });
    const candidates = await createBoardService({ gateway: candidatesPg }).listCandidates({
        userId: actorId, requestId: 'req-candidates', projectId, limit: 1, cursor: null,
    });
    assert.deepEqual(candidatesPg.calls, [{ userId: actorId, requestId: 'req-candidates' },
        { sql: 'SELECT * FROM sgtca.listar_candidatos_banca($1::uuid,$2::integer,$3::uuid)', values: [projectId, 1, null] }]);
    assert.deepEqual(candidates, { candidatos: [{ id_usuario: specialistId, nome: 'Especialista' }],
        proximo_cursor: specialistId });
});

test('catálogo falha fechado sem gateway, com retorno incoerente ou recusa SQL', async () => {
    const input = { userId: actorId, projectId, limit: 20, cursor: null };
    await assert.rejects(createBoardService({ gateway: null }).listProjects(input),
        error => error.status === 503);
    await assert.rejects(createBoardService({ gateway: gateway({ rows: [{ id_projeto: projectId }] }) }).listProjects(input),
        error => error.status === 503);
    await assert.rejects(createBoardService({ gateway: gateway({ rows: [{ id_usuario: 'invalid', nome: 'Teste' }] }) }).listCandidates(input),
        error => error.status === 503);
    const denied = Object.assign(new Error('SGTCA_ACESSO_NEGADO'), { code: 'P0001' });
    await assert.rejects(createBoardService({ gateway: gateway({ error: denied }) }).listCandidates(input),
        error => error.status === 403);
});

test('HTTP do catálogo exige token, UUID e paginação válida antes da consulta', async () => {
    const calls = [];
    const boardService = {
        async listProjects(input) { calls.push(input); return { projetos: [], proximo_cursor: null }; },
        async listCandidates(input) { calls.push(input); return { candidatos: [], proximo_cursor: null }; },
    };
    await withServer(boardService, async base => {
        const get = (path, authenticated = true) => fetch(base + path, {
            headers: authenticated ? { authorization: 'Bearer synthetic' } : {},
        });
        assert.equal((await get('/api/board/projects', false)).status, 401);
        for (const path of ['/api/board/projects?limit=51', '/api/board/projects?limit=1.5',
            '/api/board/projects?cursor=invalid', '/api/board/projects/not-uuid/candidates']) {
            assert.equal((await get(path)).status, 400, path);
        }
        assert.equal(calls.length, 0);
        const projectResponse = await get('/api/board/projects?limit=10');
        assert.equal(projectResponse.status, 200);
        assert.equal(projectResponse.headers.get('cache-control'), 'no-store');
        assert.deepEqual((await projectResponse.json()).data.projetos, []);
        const candidateResponse = await get(`/api/board/projects/${projectId}/candidates?limit=10`);
        assert.equal(candidateResponse.status, 200);
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[1], { userId: actorId, requestId: calls[1].requestId,
            projectId, limit: 10, cursor: null });
    });
});

test('catálogo de gestão preserva tema NULL junto com temas textuais e remove campos privados',async()=>{
    const base={id_projeto:projectId,tema:null,estado_projeto:'em_producao',aluno_nome:'Aluno',orientador_nome:'Docente',id_banca:null,estado_banca:null};
    const rows=[{...base,segredo:'não devolver'},{...base,id_projeto:thirdId,tema:'<img src=x onerror=alert(1)>'}];
    const pg=gateway({rows});const result=await createBoardService({gateway:pg}).listProjects({userId:actorId,requestId:'catalog-null',limit:2,cursor:null});
    assert.deepEqual(result,{projetos:[base,{...base,id_projeto:thirdId,tema:rows[1].tema}],proximo_cursor:thirdId});
    assert.deepEqual(pg.calls[0],{userId:actorId,requestId:'catalog-null'});
    assert.deepEqual(pg.calls[1].values,[2,null]);
    assert.equal(rows[0].tema,null,'placeholder não é persistido');
});

test('catálogo recusa tema não textual/ausente sem relaxar identidade, estados ou nomes',async()=>{
    const row={id_projeto:projectId,tema:null,estado_projeto:'em_producao',aluno_nome:'Aluno',orientador_nome:'Docente',id_banca:null,estado_banca:null};
    const input={userId:actorId,limit:20,cursor:null};
    for(const patch of [{tema:undefined},{tema:false},{tema:42},{tema:{}},{tema:[]},{id_projeto:'invalid'},{estado_projeto:null},{aluno_nome:null},{orientador_nome:false},{id_banca:'invalid'},{estado_banca:'desconhecido'}]) {
        await assert.rejects(createBoardService({gateway:gateway({rows:[{...row,...patch}]})}).listProjects(input),{status:503,code:'BOARD_UNAVAILABLE'});
    }
    await assert.rejects(createBoardService({gateway:gateway({error:Object.assign(new Error('SGTCA_ACESSO_NEGADO'),{code:'P0001'})})}).listProjects(input),{status:403,code:'BOARD_FORBIDDEN'});
});

test('cada exceção de banca vira código estável e frase segura, sem detalhes internos', async () => {
    const expected = {
        BANCA_ESTADO_INVALIDO: /ainda não está em produção/, BANCA_MEMBROS_INVALIDOS: /não formam uma banca válida/,
        BANCA_MEMBROS_REPETIDOS: /mais de uma vez/, BANCA_MEMBRO_INATIVO: /inativa/,
        BANCA_MEMBRO_NAO_HABILITADO: /não está habilitada/, BANCA_JA_PREPARADA: /já tem banca preparada/,
        BANCA_NAO_PREPARADA: /ainda não foi preparada/, BANCA_COMPOSICAO_INVALIDA: /composição da banca/,
        BANCA_VERSAO_INVALIDA: /versão final ainda não foi enviada/, BANCA_ESTADO_ALTERADO: /mudou enquanto/,
    };
    const input = { userId: actorId, requestId: 'req-map', projectId, specialistId, thirdId };
    for (const [code, pattern] of Object.entries(expected)) {
        const error = Object.assign(new Error(`${code} detalhe interno sgtca.tabela`), { code: 'P0001' });
        await assert.rejects(createBoardService({ gateway: gateway({ error }) }).prepare(input), problem => {
            assert.equal(problem.status, 409); assert.equal(problem.code, code);
            assert.match(problem.message, pattern); assert.doesNotMatch(problem.message, /sgtca|detalhe interno|P0001/);
            return true;
        });
    }
    const forbidden = Object.assign(new Error('BANCA_NAO_AUTORIZADA'), { code: 'P0001' });
    await assert.rejects(createBoardService({ gateway: gateway({ error: forbidden }) }).prepare(input),
        problem => problem.status === 403 && problem.code === 'BOARD_FORBIDDEN');
});

test('rota devolve o código estável no corpo do erro 409', async () => {
    const problem = Object.assign(new Error('BANCA_ESTADO_INVALIDO'), { code: 'P0001' });
    const service = createBoardService({ gateway: gateway({ error: problem }) });
    await withServer(service, async base => {
        const response = await fetch(`${base}/api/board/projects/${projectId}/prepare`, { method: 'POST',
            headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
            body: JSON.stringify({ id_especialista: specialistId, id_terceiro: thirdId }) });
        assert.equal(response.status, 409);
        const body = await response.json();
        assert.equal(body.code, 'BANCA_ESTADO_INVALIDO');
        assert.match(body.error, /ainda não está em produção/);
    });
});
