'use strict';

const test = require('node:test');
const {createHash}=require('node:crypto');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');

const memberId = '123e4567-e89b-42d3-a456-426614174001';
const boardId = '123e4567-e89b-42d3-a456-426614174002';
const projectId = '123e4567-e89b-42d3-a456-426614174003';
const versionId = '123e4567-e89b-42d3-a456-426614174004';
const key = `${projectId}/${versionId}/original.pdf`;
const bytes = Buffer.from('%PDF-test');

function fixture({ rows, error } = {}) {
    const calls = [];
    const admin = { storage: { from(bucket) {
        calls.push(['bucket', bucket]);
        return { async download(path) { calls.push(['download', path]); return { data: new Blob([bytes], {type:'application/pdf'}), error: null }; } };
    } } };
    const gateway = { async withActor(actor, operation) {
        calls.push(['actor', actor]);
        return operation({ async query(sql, values) {
            calls.push(['query', sql, values]);
            if (error) throw error;
            return { rows: rows === undefined ? [{ schema:2,id_tentativa:null,id_execucao:null,artefato:'original',paginas:null,sha256_entrega:createHash('sha256').update(bytes).digest('hex'),id_versao: versionId, id_projeto: projectId,
                nome_entrega: 'TCA.pdf', tipo_entrega: 'application/pdf',
                tamanho_entrega: String(bytes.length), chave_entrega: key }] : rows };
        } });
    } };
    return { calls, service: createSgtcaService({ supabaseAdmin: admin, postgresGateway: gateway }) };
}

test('membro recebe somente versão congelada autorizada pela RPC, com bytes privados', async () => {
    const { calls, service } = fixture();
    const document = await service.createBoardVersionDownload({ memberId, boardId, versionId });
    assert.equal(document.mimeType, 'application/pdf');
    assert.equal(document.preview, false);
    assert.equal(document.fileName, 'TCA.pdf');
    assert.deepEqual(Buffer.from(await document.blob.arrayBuffer()), bytes);
    assert.deepEqual(calls, [
        ['actor', { userId: memberId }],
        ['query', 'SELECT * FROM sgtca.autorizar_entrega_banca_v2($1,$2,$3)', [boardId, versionId, 'download']],
        ['bucket', 'documentos-tca'], ['download', key],
        ['actor', { userId: memberId }],
        ['query', 'SELECT * FROM sgtca.autorizar_entrega_banca_v2($1,$2,$3)', [boardId, versionId, 'download']],
    ]);
});

test('recusa SQL, resposta incoerente e gateway ausente nunca leem Storage', async () => {
    for (const [error, rows, status] of [
        [Object.assign(new Error('BANCA_LEITURA_NAO_LIBERADA'), { code: 'P0001' }), undefined, 409],
        [Object.assign(new Error('BANCA_NAO_AUTORIZADA'), { code: 'P0001' }), undefined, 403],
        [undefined, [{ id_versao: versionId, id_projeto: projectId,
            nome_original: 'TCA.pdf', tipo_original: 'application/pdf', tamanho_original: '9',
            chave_original: `${projectId}/${boardId}/original.pdf` }], 503],
    ]) {
        const { calls, service } = fixture({ error, rows });
        await assert.rejects(service.createBoardVersionDownload({ memberId, boardId, versionId }),
            problem => problem.status === status);
        assert.equal(calls.some(call => call[0] === 'download'), false);
    }
    const noGateway = createSgtcaService({ supabaseAdmin: { storage: {
        from() { throw new Error('Storage não deve ser consultado'); },
    } } });
    await assert.rejects(noGateway.createBoardVersionDownload({ memberId, boardId, versionId }),
        problem => problem.status === 503);
});

test('HTTP entrega PDF da banca com Bearer, sem cache nem caminho interno', async () => {
    const service = {
        async authenticate() { return { userId: memberId }; },
        async createBoardVersionPreview({ memberId: actor, boardId: board, versionId: version, requestId }) {
            assert.deepEqual([actor, board, version], [memberId, boardId, versionId]);
            assert.equal(requestId, 'official-board-context');
            return { blob: new Blob([bytes]), mimeType: 'application/pdf', fileName: 'TCA.pdf',
                size: bytes.length, preview: true };
        },
    };
    const app = createApp({ service, logger: { log() {}, error() {} }, config: {
        nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
        supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640,
    } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try {
        const url = `http://127.0.0.1:${server.address().port}/api/board/${boardId.toUpperCase()}/versions/${versionId.toUpperCase()}/preview`;
        assert.equal((await fetch(url)).status, 401);
        const response = await fetch(url, { headers: { authorization: 'Bearer synthetic', 'x-request-id': 'official-board-context' } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'application/pdf');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('content-disposition').startsWith('inline;'), true);
        assert.equal(response.headers.get('content-disposition').includes(key), false);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
