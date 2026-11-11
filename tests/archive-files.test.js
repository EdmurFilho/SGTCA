'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { createApp } = require('../src/app');
const { createArchiveFileService } = require('../src/services/archive-file-service');
const { createArchiveWorkerPostgresQueue } = require('../src/infra/document-worker-postgres');
const { createDocumentWorkerStorage } = require('../src/infra/document-worker-storage');
const { createRuntime } = require('../src/document-worker-runtime');
const { loadDocumentWorkerConfig } = require('../src/document-worker-config');
const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');

const actor = '123e4567-e89b-42d3-a456-426614174001';
const item = '123e4567-e89b-42d3-a456-426614174002';
const fileId = '123e4567-e89b-42d3-a456-426614174003';
const key = '123e4567-e89b-42d3-a456-426614174004';
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const sha = createHash('sha256').update(pdf).digest('hex');
const row = (extra = {}) => ({ id: fileId, id_item: item, nome: 'tca.pdf', tamanho: pdf.length, sha256: sha, estado: 'recebendo',
    motivo: null, criado_em: 't', inspecionado_em: null, atual: false, ...extra });

function gateway(results) {
    const calls = [];
    return { calls, async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) {
        calls.push({ sql, values }); const next = results.shift(); return { rows: next === undefined ? [] : [{ resultado: next }] }; } }); } };
}
function storage({ upload = { data: { path: 'x' } }, download } = {}) {
    const calls = [];
    return { calls, from(bucket) { calls.push(['from', bucket]); return {
        async upload(k, bytes, options) { calls.push(['upload', k, bytes.length, options]); return upload; },
        async download(k) { calls.push(['download', k]); return download; } }; } };
}
const file = (extra = {}) => ({ buffer: pdf, mimeType: 'application/pdf', encodedFileName: 'tca.pdf', ...extra });

test('envio: valida PDF, reserva com hash, grava sem upsert no bucket do acervo e conclui', async () => {
    const pg = gateway([row({ chave: `${item}/${fileId}/original.pdf` }), row({ estado: 'quarentena' })]);
    const st = storage();
    const service = createArchiveFileService({ gateway: pg, storage: st });
    const result = await service.upload({ userId: actor, requestId: 'r', itemId: item, idempotencyKey: key, file: file() });
    assert.equal(result.estado, 'quarentena');
    assert.deepEqual(pg.calls[1].values, [item, key, 'tca.pdf', pdf.length, sha]);
    assert.deepEqual(st.calls[0], ['from', 'acervo-tca']);
    assert.equal(st.calls[1][1], `${item}/${fileId}/original.pdf`);
    assert.equal(st.calls[1][3].upsert, false); assert.equal(st.calls[1][3].contentType, 'application/pdf');
    assert.ok(!('chave' in result));
});

test('envio: recusa não PDF, assinatura inválida e chave divergente antes de gravar; repetição confere o objeto', async () => {
    const st = storage();
    const service = createArchiveFileService({ gateway: gateway([]), storage: st });
    await assert.rejects(service.upload({ userId: actor, itemId: item, idempotencyKey: key, file: file({ mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', encodedFileName: 'a.docx' }) }), e => e.status === 415 || e.status === 400);
    await assert.rejects(service.upload({ userId: actor, itemId: item, idempotencyKey: key, file: file({ buffer: Buffer.from('nao e pdf') }) }), e => e.status === 415);
    await assert.rejects(service.upload({ userId: actor, itemId: 'x', idempotencyKey: key, file: file() }), e => e.status === 400);
    const wrong = createArchiveFileService({ gateway: gateway([row({ chave: `${item}/${key}/original.pdf` })]), storage: st });
    await assert.rejects(wrong.upload({ userId: actor, itemId: item, idempotencyKey: key, file: file() }), e => e.status === 503);
    assert.equal(st.calls.length, 0);
    const blob = new Blob([pdf]);
    const replay = storage({ upload: { error: { message: 'exists' } }, download: { data: blob } });
    const ok = createArchiveFileService({ gateway: gateway([row({ chave: `${item}/${fileId}/original.pdf` }), row({ estado: 'quarentena' })]), storage: replay });
    assert.equal((await ok.upload({ userId: actor, itemId: item, idempotencyKey: key, file: file() })).estado, 'quarentena');
    const other = storage({ upload: { error: {} }, download: { data: new Blob([Buffer.concat([pdf.subarray(0, pdf.length - 1), Buffer.from('x')])]) } });
    const conflict = createArchiveFileService({ gateway: gateway([row({ chave: `${item}/${fileId}/original.pdf` })]), storage: other });
    await assert.rejects(conflict.upload({ userId: actor, itemId: item, idempotencyKey: key, file: file() }), e => e.status === 409);
});

test('erros do banco viram mensagens claras; lista nunca expõe chave do objeto', async () => {
    const failing = marker => ({ async withActor() { const e = new Error(marker); e.code = 'P0001'; throw e; } });
    for (const [marker, status] of [['ARQUIVO_ACERVO_GRANDE', 413], ['ARQUIVO_ACERVO_EM_ANDAMENTO', 409], ['ACERVO_ITEM_NAO_EDITAVEL', 409], ['SGTCA_ACESSO_NEGADO', 403]]) {
        await assert.rejects(createArchiveFileService({ gateway: failing(marker), storage: storage() }).list({ userId: actor, itemId: item }), e => e.status === status);
    }
    const list = await createArchiveFileService({ gateway: gateway([{ id_item: item, estado_item: 'rascunho', limite_bytes: 15728640,
        arquivo_inspecionado_em: null, arquivos: [row({ estado: 'aprovado', atual: true, chave: 'segredo' })] }]), storage: storage() }).list({ userId: actor, itemId: item });
    assert.equal(list.limite_bytes, 15728640); assert.equal(list.arquivos[0].atual, true);
    assert.ok(!JSON.stringify(list).includes('segredo'));
    await assert.rejects(createArchiveFileService({ gateway: gateway([]), storage: storage() }).discard({ userId: actor, itemId: item, fileId, reason: 'curto' }), e => e.status === 400);
});

test('HTTP: autenticação antes do corpo, cabeçalhos obrigatórios e limite de 15 MB', async () => {
    const calls = [];
    const app = createApp({ archiveFileService: { async upload(i) { calls.push(['upload', i]); return { ok: true }; },
        async list(i) { calls.push(['list', i]); return { ok: true }; }, async discard(i) { calls.push(['discard', i]); return { ok: true }; } },
    service: { async authenticate(token) { if (token !== 'synthetic') throw Object.assign(new Error('x'), { status: 401 }); return { userId: actor }; } },
    logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
        supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/archive/administration/${item}/files`;
    try {
        assert.equal((await fetch(base, { method: 'POST', body: pdf, headers: { 'Content-Type': 'application/pdf' } })).status, 401);
        assert.equal(calls.length, 0);
        const ok = await fetch(base, { method: 'POST', body: pdf, headers: { Authorization: 'Bearer synthetic', 'Content-Type': 'application/pdf',
            'X-File-Name': 'tca.pdf', 'Idempotency-Key': key } });
        assert.equal(ok.status, 201);
        assert.equal(calls[0][1].itemId, item); assert.equal(calls[0][1].idempotencyKey, key); assert.equal(calls[0][1].file.buffer.length, pdf.length);
        const big = await fetch(base, { method: 'POST', body: Buffer.alloc(15 * 1024 * 1024 + 1), headers: { Authorization: 'Bearer synthetic', 'Content-Type': 'application/pdf' } });
        assert.equal(big.status, 413);
        assert.equal((await fetch(base, { headers: { Authorization: 'Bearer synthetic' } })).status, 200);
        const discard = await fetch(`${base}/${fileId}/discard`, { method: 'POST', headers: { Authorization: 'Bearer synthetic', 'Content-Type': 'application/json' }, body: JSON.stringify({ motivo: 'Motivo suficiente', extra: 1 }) });
        assert.equal(discard.status, 400);
        assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/archive/administration/nao-uuid/files`, { headers: { Authorization: 'Bearer synthetic' } })).status, 400);
    } finally { await new Promise(resolve => server.close(resolve)); }
});

test('fila do worker do acervo: só PDF sem id_versao e conclusão confirmada', async () => {
    const queries = [];
    const principal = { rolcanlogin: true, original_role: true, distinct_login: true, worker_member: true, rolsuper: false, rolcreatedb: false,
        rolcreaterole: false, rolreplication: false, rolbypassrls: false, api_member: false, owner_member: false, service_member: false,
        unexpected_role_member: false, public_create: false, database_create: false };
    let claimRow = { id_tarefa: fileId, id_versao: null, id_tentativa: fileId, tipo_original: 'application/pdf' };
    let finishValue = 'limpo';
    const pool = { async connect() { return { release() {}, async query(sql) { queries.push(sql);
        if (sql.includes('rolcanlogin')) return { rows: [principal] };
        if (sql.includes('current_user =')) return { rows: [{ active: true, separate: true }] };
        if (sql.includes('reivindicar_inspecao_acervo')) return { rows: claimRow ? [claimRow] : [] };
        if (sql.includes('concluir_inspecao_acervo')) return { rows: [{ resultado: finishValue }] };
        return { rows: [] }; } }; } };
    const queue = createArchiveWorkerPostgresQueue({ pool });
    assert.equal((await queue.claim()).id_tentativa, fileId);
    assert.ok(queries.some(q => q.includes('SET LOCAL ROLE sgtca_document_worker')));
    claimRow = { ...claimRow, id_versao: fileId };
    await assert.rejects(queue.claim(), /claim_invalid/);
    const completion = { id_tarefa: fileId, posse: key, resultado: 'limpo', sha256_observado: sha, ferramenta: 'sgtca-pdf-inspection',
        versao_ferramenta: '1.0', evidencia: { estrutura_pdf: true, antimalware: 'limpo' } };
    assert.equal(await queue.finish(completion), 'limpo');
    finishValue = 'descartado'; assert.equal(await queue.finish(completion), 'descartado');
    finishValue = 'rejeitado'; await assert.rejects(queue.finish(completion), /unconfirmed/);
    await assert.rejects(queue.finish({ ...completion, evidencia: { estrutura_pdf: true } }), /completion_invalid/);
});

test('Storage do worker aceita bucket próprio do acervo e recusa nome inválido', () => {
    const used = [];
    const client = { storage: { from(b) { used.push(b); return { download: async () => ({}) }; } } };
    assert.throws(() => createDocumentWorkerStorage(client, { bucket: 'A B' }), /bucket/);
    assert.ok(createDocumentWorkerStorage(client, { bucket: 'acervo-tca' }));
});

test('runtime: fila do acervo só roda quando a fila de projetos está vazia, com bucket próprio', async t => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-runtime-acervo-'));
    await fs.chmod(tempRoot, 0o700); await secureTestTempRoot(tempRoot);
    t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
    const imageId = `sha256:${'a'.repeat(64)}`;
    const info = { schemaVersion: 1, qpdfVersion: 'q', clamavVersion: 'c', databaseVersion: 1, databaseTimestamp: new Date().toISOString() };
    const make = (statuses) => {
        const calls = [];
        class Pool { on() {} async end() {} }
        const deps = { Pool, loadConfig: async () => ({ tempRoot, imageId, maxDatabaseAgeHours: 24, databaseUrl: 'd', storageUrl: 'http://127.0.0.1:1',
            storageKey: 'k', dockerPath: 'docker', archiveBucket: 'acervo-tca' }),
        createClient: () => ({}), createContainer: () => ({ version: imageId.slice(7), preflight: async () => info, runCommand: async () => {} }),
        createQueue: () => ({ kind: 'projetos' }), createArchiveQueue: () => ({ kind: 'acervo' }),
        createStorage: (_c, options) => ({ bucket: options?.bucket || 'documentos-tca' }),
        processDocument: async ({ queue, storage }) => { calls.push([queue.kind, storage.bucket]); return { status: statuses.shift() }; } };
        return { calls, runtime: createRuntime(deps) };
    };
    const busy = make(['limpo']);
    assert.deepEqual(await busy.runtime.run(), { status: 'limpo' });
    assert.deepEqual(busy.calls, [['projetos', 'documentos-tca']]);
    const idle = make(['idle', 'rejeitado']);
    assert.deepEqual(await idle.runtime.run(), { status: 'rejeitado', fila: 'acervo' });
    assert.deepEqual(idle.calls, [['projetos', 'documentos-tca'], ['acervo', 'acervo-tca']]);
    const bad = make(['idle', 'qualquer']);
    assert.deepEqual(await bad.runtime.run(), { status: 'indisponivel' });
});

function readerGateway(rows) {
    const calls = [];
    return { calls, async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) { calls.push({ sql, values }); return { rows: rows.shift() || [] }; } }); } };
}
const okRow = (extra = {}) => [{ chave: `${item}/${fileId}/original.pdf`, sha256: sha, tamanho: pdf.length, tipo: 'application/pdf', nome: 'Trabalho (2015).pdf', ...extra }];

test('leitura: autoriza, confere hash/tamanho/assinatura e reconfirma antes de devolver', async () => {
    const pg = readerGateway([okRow(), okRow()]);
    const st = storage({ download: { data: new Blob([pdf]) } });
    const out = await createArchiveFileService({ gateway: pg, storage: st }).openForReader({ userId: actor, itemId: item, use: 'previa' });
    assert.equal(out.preview, true); assert.equal(out.size, pdf.length); assert.equal(out.fileName, 'Trabalho (2015).pdf');
    assert.match(pg.calls[1].sql, /autorizar_arquivo_acervo/); assert.match(pg.calls[3].sql, /reconfirmar_arquivo_acervo/);
    assert.deepEqual(st.calls[0], ['from', 'acervo-tca']);
    const corrupt = createArchiveFileService({ gateway: readerGateway([okRow(), okRow()]), storage: storage({ download: { data: new Blob([Buffer.from(pdf).fill(65, 10, 11)]) } }) });
    await assert.rejects(corrupt.openForReader({ userId: actor, itemId: item, use: 'previa' }), e => e.status === 503);
    const changed = createArchiveFileService({ gateway: readerGateway([okRow(), okRow({ sha256: 'b'.repeat(64) })]), storage: storage({ download: { data: new Blob([pdf]) } }) });
    await assert.rejects(changed.openForReader({ userId: actor, itemId: item, use: 'download' }), e => e.status === 503);
    const otherKey = createArchiveFileService({ gateway: readerGateway([okRow({ chave: `${fileId}/${fileId}/original.pdf` })]), storage: storage() });
    await assert.rejects(otherKey.openForReader({ userId: actor, itemId: item, use: 'previa' }), e => e.status === 503);
    await assert.rejects(createArchiveFileService({ gateway: readerGateway([]), storage: storage() }).openForReader({ userId: actor, itemId: item, use: 'imprimir' }), e => e.status === 400);
    const denied = { async withActor() { const e = new Error('SGTCA_ACESSO_NEGADO'); e.code = 'P0001'; throw e; } };
    await assert.rejects(createArchiveFileService({ gateway: denied, storage: storage() }).openForReader({ userId: actor, itemId: item, use: 'download' }), e => e.status === 403);
    const gone = { async withActor() { const e = new Error('ARQUIVO_ACERVO_INDISPONIVEL'); e.code = 'P0001'; throw e; } };
    await assert.rejects(createArchiveFileService({ gateway: gone, storage: storage() }).openForReader({ userId: actor, itemId: item, use: 'previa' }), e => e.status === 404);
});

test('HTTP leitura: inline para prévia, attachment para download, no-store e nosniff; uso inválido recusado', async () => {
    const app = createApp({ archiveFileService: {
        async readerAccess() { return { disponivel: true, pode_baixar: false, tamanho: pdf.length }; },
        async openForReader(i) { return { blob: new Blob([pdf]), size: pdf.length, mimeType: 'application/pdf', fileName: 'Trabalho (2015).pdf', preview: i.use === 'previa' }; } },
    service: { async authenticate() { return { userId: actor }; } },
    logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
        supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/archive/${item}`;
    const auth = { headers: { Authorization: 'Bearer synthetic' } };
    try {
        assert.equal((await fetch(`${base}/file?uso=previa`)).status, 401);
        const prev = await fetch(`${base}/file?uso=previa`, auth);
        assert.equal(prev.status, 200); assert.match(prev.headers.get('content-disposition'), /^inline/);
        assert.equal(prev.headers.get('cache-control'), 'no-store'); assert.equal(prev.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(Buffer.from(await prev.arrayBuffer()).equals(pdf), true);
        const down = await fetch(`${base}/file?uso=download`, auth);
        assert.match(down.headers.get('content-disposition'), /^attachment/);
        for (const q of ['', '?uso=x', '?uso=previa&extra=1']) assert.equal((await fetch(`${base}/file${q}`, auth)).status, 400);
        assert.deepEqual((await (await fetch(`${base}/file-access`, auth)).json()).data, { disponivel: true, pode_baixar: false, tamanho: pdf.length });
    } finally { await new Promise(resolve => server.close(resolve)); }
});

test('cópia da versão final (062): autoriza no banco, lê só do bucket documental, confere e grava pelo fluxo normal', async () => {
    const project = '123e4567-e89b-42d3-a456-426614174010', version = '123e4567-e89b-42d3-a456-426614174011';
    const source = { chave: `${project}/${version}/original.pdf`, sha256: sha, tamanho: pdf.length, nome: 'final.pdf' };
    const results = [row({ chave: `${item}/${fileId}/original.pdf`, nome: 'final.pdf' }), row({ estado: 'quarentena', nome: 'final.pdf' })];
    const calls = [];
    const pg = { calls, async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) {
        calls.push({ sql, values });
        if (sql.includes('autorizar_copia_versao_final_acervo')) return { rows: [source] };
        return { rows: [{ resultado: results.shift() }] }; } }); } };
    const blob = new Blob([pdf]);
    const src = storage({ download: { data: blob } }); const dst = storage();
    const service = createArchiveFileService({ gateway: pg, storage: dst, sourceStorage: src, sourceBucket: 'documentos-tca' });
    const result = await service.copyFinalVersion({ userId: actor, requestId: 'r', itemId: item, idempotencyKey: key });
    assert.equal(result.estado, 'quarentena');
    assert.equal(calls[1].sql, 'SELECT chave, sha256, tamanho, nome FROM sgtca.autorizar_copia_versao_final_acervo($1::uuid)');
    assert.deepEqual(src.calls, [['from', 'documentos-tca'], ['download', source.chave]]);
    assert.deepEqual(calls.find(c => c.sql?.includes('reservar_arquivo_acervo')).values, [item, key, 'final.pdf', pdf.length, sha]);
    assert.equal(dst.calls[1][0], 'upload'); assert.equal(dst.calls[1][3].upsert, false);
    // divergências falham fechado antes de gravar
    for (const [label, s, d] of [
        ['hash', source, { data: new Blob([Buffer.concat([pdf.subarray(0, pdf.length - 1), Buffer.from('X')])]) }],
        ['tamanho', source, { data: new Blob([pdf, pdf]) }],
        ['erro', source, { error: { message: 'x' } }],
        ['chave', { ...source, chave: '../x.pdf' }, { data: blob }],
    ]) {
        const out = storage();
        const g = { async withActor(_w, fn) { return fn({ async query(sql) { return sql.includes('autorizar_copia') ? { rows: [s] } : { rows: [] }; } }); } };
        await assert.rejects(createArchiveFileService({ gateway: g, storage: out, sourceStorage: storage({ download: d }) })
            .copyFinalVersion({ userId: actor, itemId: item, idempotencyKey: key }), e => e.status >= 400, label);
        assert.ok(!out.calls.some(c => c[0] === 'upload'), label);
    }
    const big = { async withActor(_w, fn) { return fn({ async query() { return { rows: [{ ...source, tamanho: 16 * 1024 * 1024 }] }; } }); } };
    await assert.rejects(createArchiveFileService({ gateway: big, storage: storage(), sourceStorage: storage() })
        .copyFinalVersion({ userId: actor, itemId: item, idempotencyKey: key }), e => e.status === 413);
    const denied = { async withActor() { const e = new Error('SGTCA_ACERVO_PROJETO_NAO_PRONTO'); e.code = 'P0001'; throw e; } };
    await assert.rejects(createArchiveFileService({ gateway: denied, storage: storage(), sourceStorage: storage() })
        .copyFinalVersion({ userId: actor, itemId: item, idempotencyKey: key }), e => e.status === 409 && e.code === 'SGTCA_ACERVO_PROJETO_NAO_PRONTO');
    await assert.rejects(createArchiveFileService({ gateway: pg, storage: storage() })
        .copyFinalVersion({ userId: actor, itemId: item, idempotencyKey: 'x' }), e => e.status === 400);
});
