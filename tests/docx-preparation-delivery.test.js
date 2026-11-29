'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { createDocumentPreparationService } = require('../src/services/document-preparation-service');
const { createOfficialDocumentDelivery } = require('../src/services/official-document-delivery');
const { documentosDto, normalizeDelivery } = require('../src/services/document-delivery-contract');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { syntheticDocx, zip } = require('./helpers/docx-fixture');

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF = 'application/pdf';
const student = randomUUID(), project = randomUUID(), attempt = randomUUID(), request = randomUUID(), execution = randomUUID(), board = randomUUID();
const docx = syntheticDocx();
const pdfBytes = Buffer.from('%PDF-1.7\n%%EOF');
const sha = b => createHash('sha256').update(b).digest('hex');
const iso = ms => new Date(Date.now() + ms).toISOString();

function attemptRow(state = 'quarentena', o = {}) {
    return { id: attempt, id_projeto: project, nome_original: 'tca.docx', tipo_original: DOCX, tamanho_original: docx.length, estado: state, criada_em: iso(0), expira_em: iso(86400000), versao_controle: 2, versao_confirmada: null,
        previa: state === 'pronta_previa' ? { tipo: PDF, paginas: 3 } : null,
        acoes: { visualizar_previa: state === 'pronta_previa', confirmar: state === 'pronta_previa', descartar: true }, ...o };
}
function prepFixture(options = {}) {
    const calls = []; let auth = 0;
    const reservation = { ...attemptRow('recebendo'), id_aluno: student, requisicao_upload: request, chave_original: `${project}/${attempt}/original.docx`, sha256_original: sha(docx), ...options.reservation };
    const derived = { schema: 2, id_projeto: project, id_versao: null, id_tentativa: attempt, id_execucao: execution, artefato: 'pdf_derivado', nome_entrega: 'tca.pdf', tipo_entrega: PDF, tamanho_entrega: String(pdfBytes.length),
        chave_entrega: `${project}/${attempt}/conversoes/${execution}/documento.pdf`, sha256_entrega: sha(pdfBytes), paginas: 3 };
    const gateway = { async withActor(actor, op) {
        assert.equal(actor.userId, student);
        return op({ async query(sql, args) {
            calls.push({ sql, args });
            if (sql.includes('reservar_tentativa')) { if (options.reserveError) throw options.reserveError; return { rows: [reservation] }; }
            if (sql.includes('concluir_recebimento')) return { rows: [{ resultado: attemptRow('quarentena') }] };
            if (sql.includes('autorizar_previa_tentativa_v2')) { auth++; if (options.revoke && auth === 2) throw Object.assign(new Error('TENTATIVA_ACESSO_NEGADO'), { code: 'P0001' }); return { rows: [{ ...derived, ...options.preview, ...(auth === 2 ? options.second : {}) }] }; }
            if (sql.includes('modelo_tentativas')) return { rows: [{ resultado: { projeto: { id: project }, itens: [attemptRow('pronta_previa', options.dto)], proxima_pagina: null } }] };
            throw new Error('unexpected ' + sql);
        } });
    } };
    const storage = { from(bucket) { assert.equal(bucket, 'documentos-tca'); return {
        async upload(key, body, opts) { calls.push({ upload: key, opts }); return { data: { path: key }, error: null }; },
        async download(key) { calls.push({ download: key }); return { data: new Blob([options.bytes || pdfBytes], { type: options.mime || PDF }), error: null }; },
    }; } };
    return { calls, service: createDocumentPreparationService({ gateway, storage, docxEnabled: options.enabled !== false }) };
}
const input = (extra = {}) => ({ studentId: student, projectId: project, attemptId: attempt, idempotencyKey: request, file: { buffer: docx, fileName: 'tca.docx', mimeType: DOCX, size: docx.length }, ...extra });

test('configuração: DOCX_PREPARATION_ENABLED é false por padrão, aceita só true/false', () => {
    const env = { SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 'b', NODE_ENV: 'test', SGTCA_DB_HOST: '127.0.0.1', SGTCA_DB_PORT: '1', SGTCA_DB_NAME: 'x', SGTCA_DB_USER: 'u', SGTCA_DB_PASSWORD: 'p', SGTCA_DB_SSL_MODE: 'disable' };
    const read = e => loadConfig({ ...env, ...e }).docxPreparationEnabled;
    assert.equal(read({}), false);
    assert.equal(read({ DOCX_PREPARATION_ENABLED: 'true' }), true);
    assert.equal(read({ DOCX_PREPARATION_ENABLED: 'false' }), false);
    assert.throws(() => read({ DOCX_PREPARATION_ENABLED: 'sim' }), /DOCX_PREPARATION_ENABLED/);
});

test('flag desligada: DOCX é recusado em português sem consultar banco nem Storage', async () => {
    const f = prepFixture({ enabled: false });
    await assert.rejects(f.service.prepareStudentDocument(input({ docxEnabled: true })), e => e.status === 415 && e.code === 'DOCX_PREPARATION_DISABLED' && /PDF/.test(e.message));
    assert.equal(f.calls.length, 0);
});

test('flag ligada: reserva DOCX com tipo/chave .docx, envia ao Storage com o MIME correto e devolve previa:null', async () => {
    const f = prepFixture();
    const dto = await f.service.prepareStudentDocument(input());
    assert.equal(dto.tipo_original, DOCX); assert.equal(dto.previa, null); assert.equal(dto.estado, 'quarentena');
    assert.deepEqual(f.calls[0].args, [project, request, 'tca.docx', DOCX, docx.length, sha(docx)]);
    assert.equal(f.calls[1].upload, `${project}/${attempt}/original.docx`); assert.equal(f.calls[1].opts.contentType, DOCX); assert.equal(f.calls[1].opts.upsert, false);
    for (const k of ['chave_original', 'sha256_original', 'id_aluno']) assert.equal(k in dto, false);
});

test('flag da aplicação ligada, mas banco desligado: 409 claro e Storage intacto', async () => {
    const f = prepFixture({ reserveError: Object.assign(new Error('TENTATIVA_DOCX_DESABILITADO'), { code: 'P0001' }) });
    await assert.rejects(f.service.prepareStudentDocument(input()), e => e.status === 409 && e.code === 'DOCX_PREPARATION_DISABLED' && /DOCX/.test(e.message));
    assert.equal(f.calls.filter(c => c.upload || c.download).length, 0);
});

test('a API confere só tamanho, extensão e assinatura ZIP; a inspeção profunda fica no worker isolado', async () => {
    // extensão, assinatura e tamanho continuam sendo validados
    await assert.rejects(prepFixture().service.prepareStudentDocument(input({ file: { buffer: docx, fileName: 'x.pdf', mimeType: DOCX, size: docx.length } })), e => e.status === 415);
    await assert.rejects(prepFixture().service.prepareStudentDocument(input({ file: { buffer: Buffer.alloc(15 * 1024 * 1024 + 1), fileName: 'x.docx', mimeType: DOCX } })), e => e.status === 413);
});

test('substituições na reserva DOCX (chave .pdf, tipo PDF, hash) são recusadas antes do Storage', async () => {
    for (const reservation of [{ chave_original: `${project}/${attempt}/original.pdf` }, { tipo_original: PDF }, { sha256_original: 'b'.repeat(64) }]) {
        const f = prepFixture({ reservation });
        await assert.rejects(f.service.prepareStudentDocument(input()));
        assert.equal(f.calls.filter(c => c.upload || c.download).length, 0);
    }
});

test('lista: previa só em pronta_previa, sem campos internos; DOCX pronto sem páginas ou previa inconsistente falha fechado', async () => {
    const ok = await prepFixture().service.listStudentDocumentPreparations(input());
    assert.deepEqual(ok.itens[0].previa, { tipo: PDF, paginas: 3 }); assert.equal(ok.itens[0].tipo_original, DOCX);
    for (const dto of [{ previa: { tipo: PDF, paginas: 0 } }, { previa: { tipo: PDF, paginas: 301 } }, { previa: { tipo: PDF, paginas: null } }, { previa: { tipo: DOCX, paginas: 1 } }, { previa: { tipo: PDF, paginas: 2, sha256: 'x' } }, { previa: null }, { previa: undefined }, { estado: 'quarentena', acoes: { visualizar_previa: false, confirmar: false, descartar: true } }]) {
        await assert.rejects(prepFixture({ dto }).service.listStudentDocumentPreparations(input()), `deveria recusar ${JSON.stringify(dto)}`);
    }
});

test('prévia DOCX: autoriza (v2) antes e depois, serve o PDF derivado com o MIME PDF e nome .pdf', async () => {
    const f = prepFixture();
    const preview = await f.service.createStudentPreparationPreview(input());
    assert.equal(preview.mimeType, PDF); assert.equal(preview.fileName, 'tca.pdf'); assert.equal(preview.preview, true);
    assert.deepEqual(Buffer.from(await preview.blob.arrayBuffer()), pdfBytes);
    assert.match(f.calls[0].sql, /autorizar_previa_tentativa_v2/); assert.equal(f.calls[1].download, `${project}/${attempt}/conversoes/${execution}/documento.pdf`); assert.match(f.calls[2].sql, /autorizar_previa_tentativa_v2/);
    assert.equal(JSON.stringify(preview).includes(execution), false);
});

test('prévia: falhas — hash trocado, chave divergente, id_execucao ausente, MIME errado, páginas fora da faixa, revogação entre as duas autorizações', async () => {
    const flipped = Buffer.from(pdfBytes); flipped[flipped.length - 1] ^= 1;
    const cases = [
        ['hash trocado no Storage', { bytes: flipped }],
        ['hash divergente na autorização', { preview: { sha256_entrega: 'c'.repeat(64) } }],
        ['chave de outra execução', { preview: { chave_entrega: `${project}/${attempt}/conversoes/${randomUUID()}/documento.pdf` } }],
        ['chave do original DOCX', { preview: { chave_entrega: `${project}/${attempt}/original.docx` } }],
        ['id_execucao ausente', { preview: { id_execucao: null } }],
        ['MIME do Storage errado', { mime: 'text/html' }],
        ['MIME DOCX no derivado', { preview: { tipo_entrega: DOCX } }],
        ['páginas 0', { preview: { paginas: 0 } }], ['páginas 301', { preview: { paginas: 301 } }], ['páginas nulas', { preview: { paginas: null } }],
        ['artefato original DOCX na prévia', { preview: { artefato: 'original', tipo_entrega: DOCX, id_execucao: execution, paginas: null, nome_entrega: 'tca.docx', chave_entrega: `${project}/${attempt}/original.docx` } }],
        ['id_versao preenchido', { preview: { id_versao: attempt } }],
        ['outra tentativa', { preview: { id_tentativa: randomUUID() } }],
        ['campo extra', { preview: { extra: 'segredo' } }],
        ['nome sem .pdf', { preview: { nome_entrega: 'tca.docx' } }],
        ['revogação entre as autorizações', { revoke: true }],
        ['mudança de execução na segunda autorização', { second: { id_execucao: randomUUID(), chave_entrega: undefined } }],
        ['mudança de páginas na segunda autorização', { second: { paginas: 4 } }],
    ];
    for (const [name, options] of cases) {
        if (options.second?.chave_entrega === undefined && options.second) delete options.second.chave_entrega;
        await assert.rejects(prepFixture(options).service.createStudentPreparationPreview(input()), `deveria falhar: ${name}`);
    }
    const revoked = prepFixture({ revoke: true });
    await assert.rejects(revoked.service.createStudentPreparationPreview(input()), e => e.status === 403);
});

// ---- entrega oficial ----
const version = randomUUID(), actor = randomUUID();
const docxName = 'trabalho.docx';
function officialRows(kind) {
    const base = { schema: 2, id_projeto: project, id_versao: version, id_tentativa: version, id_execucao: execution };
    if (kind === 'docx-original') return { ...base, artefato: 'original', nome_entrega: docxName, tipo_entrega: DOCX, tamanho_entrega: String(docx.length), chave_entrega: `${project}/${version}/original.docx`, sha256_entrega: sha(docx), paginas: null };
    if (kind === 'derived') return { ...base, artefato: 'pdf_derivado', nome_entrega: 'trabalho.pdf', tipo_entrega: PDF, tamanho_entrega: String(pdfBytes.length), chave_entrega: `${project}/${version}/conversoes/${execution}/documento.pdf`, sha256_entrega: sha(pdfBytes), paginas: 3 };
    return { schema: 2, id_projeto: project, id_versao: version, id_tentativa: null, id_execucao: null, artefato: 'original', nome_entrega: 'legado.pdf', tipo_entrega: PDF, tamanho_entrega: String(pdfBytes.length), chave_entrega: `${project}/${version}/original.pdf`, sha256_entrega: sha(pdfBytes), paginas: null };
}
function deliveryFixture({ first, second = first, errorAfter, objects, mime }) {
    const calls = []; let n = 0, inTx = false;
    const gateway = { async withActor(ctx, fn) { assert.equal(inTx, false); inTx = true; try { return await fn({ async query(sql, args) { calls.push({ sql, args }); n++; if (n === 2 && errorAfter) throw errorAfter; return { rows: [n === 1 ? first : second] }; } }); } finally { inTx = false; } } };
    const storage = { from() { return { async download(key) { assert.equal(inTx, false); calls.push({ key }); const bytes = objects[key]; if (!bytes) return { error: { message: 'x' } }; return { data: new Blob([bytes], { type: mime ?? (key.endsWith('.docx') ? DOCX : PDF) }) }; } }; } };
    return { calls, open: createOfficialDocumentDelivery({ gateway, storage, documentBucket: 'documentos-tca' }) };
}
const objects = () => ({ [`${project}/${version}/original.docx`]: docx, [`${project}/${version}/conversoes/${execution}/documento.pdf`]: pdfBytes, [`${project}/${version}/original.pdf`]: pdfBytes });

test('entrega oficial: aluno baixa o DOCX original e pre-visualiza o pdf_derivado; orientador e banca recebem sempre o PDF derivado', async () => {
    const download = await deliveryFixture({ first: officialRows('docx-original'), objects: objects() }).open(actor, version, project);
    assert.equal(download.mimeType, DOCX); assert.equal(download.preview, false); assert.equal(download.fileName, docxName); assert.deepEqual(Buffer.from(await download.blob.arrayBuffer()), docx); assert.equal(download.blob.type, DOCX);
    const f = deliveryFixture({ first: officialRows('derived'), objects: objects() });
    const preview = await f.open(actor, version, project, { preview: true });
    assert.equal(preview.mimeType, PDF); assert.equal(preview.preview, true); assert.equal(preview.fileName, 'trabalho.pdf'); assert.deepEqual(Buffer.from(await preview.blob.arrayBuffer()), pdfBytes);
    assert.deepEqual(f.calls.filter(c => c.args).map(c => c.args.at(-1)), ['previa', 'previa']);
    assert.equal(JSON.stringify(preview).includes(execution), false);
    // Orientador (restrictOriginal) e banca: previa E download entregam o PDF derivado; o DOCX bruto nunca sai.
    for (const [boardId, projectId, extra] of [[null, project, { restrictOriginal: true }], [board, null, {}]]) {
        for (const isPreview of [true, false]) {
            const g = deliveryFixture({ first: officialRows('derived'), objects: objects() });
            const got = await g.open(actor, version, projectId, { boardId, preview: isPreview, ...extra });
            assert.equal(got.mimeType, PDF); assert.equal(got.preview, isPreview); assert.equal(got.fileName, 'trabalho.pdf');
            assert.deepEqual(Buffer.from(await got.blob.arrayBuffer()), pdfBytes);
            assert.deepEqual(g.calls.filter(c => c.args).map(c => c.args.at(-1)), isPreview ? ['previa', 'previa'] : ['download', 'download']);
        }
        const raw = deliveryFixture({ first: officialRows('docx-original'), objects: objects() });
        await assert.rejects(raw.open(actor, version, projectId, { boardId, ...extra }), e => e.code === 'DOCUMENT_AUTHORIZATION_UNAVAILABLE');
        assert.equal(raw.calls.some(c => c.key), false, 'nenhum byte do DOCX bruto e lido do Storage');
    }
    const legacy = await deliveryFixture({ first: officialRows('legacy'), objects: objects() }).open(actor, version, project, { preview: true });
    assert.equal(legacy.mimeType, PDF);
    const legacyBoard = await deliveryFixture({ first: officialRows('legacy'), objects: objects() }).open(actor, version, null, { boardId: board });
    assert.equal(legacyBoard.mimeType, PDF);
});

test('entrega oficial: contrato rejeitado antes do Storage (artefato/uso, execução, MIME, chave, páginas, tamanho, extensão)', async () => {
    const d = officialRows('docx-original'), p = officialRows('derived'), l = officialRows('legacy');
    const cases = [
        [d, { id_execucao: null }, false], [d, { id_tentativa: null }, false], [d, { chave_entrega: `${project}/${version}/original.pdf` }, false], [d, { tipo_entrega: PDF }, false],
        [d, { paginas: 3 }, false], [d, { nome_entrega: 'trabalho.pdf' }, false], [d, { extra: 1 }, false], [d, { sha256_entrega: 'A'.repeat(64) }, false],
        [d, {}, true], // original DOCX na prévia
        [p, {}, false], // derivado no download
        [p, { id_execucao: null }, true], [p, { paginas: 0 }, true], [p, { paginas: 301 }, true], [p, { paginas: null }, true], [p, { paginas: 1.5 }, true], [p, { tipo_entrega: DOCX }, true],
        [p, { chave_entrega: `${project}/${version}/conversoes/${randomUUID()}/documento.pdf` }, true], [p, { id_tentativa: null }, true], [p, { id_tentativa: randomUUID() }, true], [p, { nome_entrega: 'x.docx' }, true],
        [l, { id_execucao: execution }, false], [l, { artefato: 'pdf_derivado' }, true], [l, { id_tentativa: randomUUID() }, false], [l, { tamanho_entrega: '15728641' }, false],
    ];
    for (const [row, change, preview] of cases) {
        const f = deliveryFixture({ first: { ...row, ...change }, objects: objects() });
        await assert.rejects(f.open(actor, version, project, { preview }), e => e.code === 'DOCUMENT_AUTHORIZATION_UNAVAILABLE', JSON.stringify(change));
        assert.equal(f.calls.some(c => c.key), false);
    }
});

test('entrega oficial: hash trocado, MIME errado, assinatura e tamanho divergentes falham no Storage; nada vaza', async () => {
    const swapped = Buffer.from(docx); swapped[swapped.length - 1] ^= 1;
    for (const [kind, options, preview] of [
        ['docx-original', { objects: { ...objects(), [`${project}/${version}/original.docx`]: swapped } }, false],
        ['docx-original', { objects: objects(), mime: PDF }, false],
        ['docx-original', { objects: { ...objects(), [`${project}/${version}/original.docx`]: Buffer.concat([Buffer.from('XX'), docx.subarray(2)]) } }, false],
        ['derived', { objects: objects(), mime: DOCX }, true],
        ['derived', { objects: { ...objects(), [`${project}/${version}/conversoes/${execution}/documento.pdf`]: Buffer.from('%PDF-1.7\n%%EOX') } }, true],
        ['derived', { objects: {} }, true],
    ]) {
        const f = deliveryFixture({ first: officialRows(kind), ...options });
        await assert.rejects(f.open(actor, version, project, { preview }), e => e.code === 'DOCUMENT_STORAGE_UNAVAILABLE' && !JSON.stringify(e.message).includes(project));
        assert.equal(f.calls.filter(c => c.args).length, 1);
    }
});

test('entrega oficial: qualquer campo alterado ou revogação entre as duas autorizações bloqueia depois da leitura', async () => {
    for (const [kind, change, preview] of [['docx-original', { nome_entrega: 'outro.docx' }, false], ['docx-original', { id_execucao: randomUUID() }, false], ['derived', { paginas: 4 }, true], ['derived', { nome_entrega: 'b.pdf' }, true], ['derived', { sha256_entrega: 'd'.repeat(64) }, true]]) {
        const first = officialRows(kind);
        const f = deliveryFixture({ first, second: { ...first, ...change }, objects: objects() });
        await assert.rejects(f.open(actor, version, project, { preview }), e => e.code === 'DOCUMENT_AUTHORIZATION_UNAVAILABLE');
        assert.equal(f.calls.filter(c => c.args).length, 2);
    }
    for (const [message, status] of [['ENTREGA_NAO_AUTORIZADA', 403], ['BANCA_LEITURA_NAO_LIBERADA', 409]]) {
        const f = deliveryFixture({ first: officialRows('derived'), errorAfter: Object.assign(new Error(message), { code: 'P0001' }), objects: objects() });
        await assert.rejects(f.open(actor, version, message.startsWith('BANCA') ? null : project, { preview: true, boardId: message.startsWith('BANCA') ? board : null }), e => e.status === status);
        assert.equal(f.calls.filter(c => c.key).length, 1);
    }
});

test('contrato compartilhado: normalização e DTO público de disponibilidade sem identificadores internos', () => {
    assert.equal(normalizeDelivery(officialRows('derived'), { projectId: project, ownerId: version, use: 'previa' }).tamanho_entrega, pdfBytes.length);
    const dto = documentosDto({ tipo: DOCX, nome: docxName, tamanho: docx.length, originalDisponivel: true, previa: { tipo: PDF, paginas: 3 } });
    assert.deepEqual(dto, { original: { disponivel: true, tipo: DOCX, nome: docxName, tamanho: docx.length }, previa: { tipo: PDF, paginas: 3 } });
    assert.deepEqual(documentosDto({ tipo: PDF, nome: 'a.pdf', tamanho: 5, originalDisponivel: false, previa: null }).previa, null);
    assert.throws(() => documentosDto({ tipo: DOCX, nome: 'a.docx', tamanho: 5, originalDisponivel: true, previa: { tipo: PDF, paginas: 301 } }));
    const text = JSON.stringify(dto);
    for (const secret of [execution, 'sha256', 'chave', 'conversoes']) assert.equal(text.includes(secret), false);
});

// ---- HTTP ----
async function server(service, options, run) {
    const app = createApp({ config: { corsOrigins: [], supabaseUrl: 'http://localhost', supabaseAnonKey: 'synthetic', maxUploadBytes: 1024 * 1024, serveStatic: false, ...options }, service: { authenticate: async () => ({ userId: student }), ...service }, logger: { log() {}, info() {}, error() {} } });
    const s = app.listen(0, '127.0.0.1'); await new Promise(resolve => s.once('listening', resolve));
    try { await run('http://127.0.0.1:' + s.address().port); } finally { await new Promise(resolve => s.close(resolve)); }
}
const uploadHeaders = (type, name) => ({ authorization: 'Bearer synthetic', 'content-type': type, 'x-file-name': encodeURIComponent(name), 'idempotency-key': request });

test('HTTP: flag desligada responde 415 DOCX_PREPARATION_DISABLED sem chamar o serviço; PDF segue normal', async () => {
    let calls = 0;
    await server({ prepareStudentDocument: async () => { calls++; return attemptRow(); } }, { docxPreparationEnabled: false }, async url => {
        const r = await fetch(`${url}/api/aluno/projetos/${project}/preparacoes`, { method: 'POST', headers: uploadHeaders(DOCX, 'ação.docx'), body: docx });
        assert.equal(r.status, 415); const body = await r.json(); assert.equal(body.code, 'DOCX_PREPARATION_DISABLED'); assert.match(body.error, /PDF/); assert.equal(calls, 0);
        const other = await fetch(`${url}/api/aluno/projetos/${project}/preparacoes`, { method: 'POST', headers: uploadHeaders('text/plain', 'a.txt'), body: 'x' });
        assert.equal(other.status, 415); assert.equal((await other.json()).code, 'PDF_PREPARATION_REQUIRED'); assert.equal(calls, 0);
    });
});

test('HTTP: flag ligada entrega ao serviço o DOCX com nome decodificado e docxEnabled; listagem informa a flag', async () => {
    let received;
    await server({ prepareStudentDocument: async i => { received = i; return attemptRow(); }, listStudentDocumentPreparations: async () => ({ projeto: { id: project }, itens: [], proxima_pagina: null }) }, { docxPreparationEnabled: true }, async url => {
        const r = await fetch(`${url}/api/aluno/projetos/${project}/preparacoes`, { method: 'POST', headers: uploadHeaders(DOCX, 'Relatório ação.docx'), body: docx });
        assert.equal(r.status, 201); assert.equal(received.file.mimeType, DOCX); assert.equal(received.file.fileName, 'Relatório ação.docx'); assert.equal(received.docxEnabled, undefined); assert.equal(received.studentId, student);
        const list = await fetch(`${url}/api/aluno/projetos/${project}/preparacoes`, { headers: { authorization: 'Bearer synthetic' } });
        assert.deepEqual((await list.json()).data.configuracao, { docx_habilitado: true });
    });
    await server({ listStudentDocumentPreparations: async () => ({ projeto: { id: project }, itens: [], proxima_pagina: null }) }, {}, async url => {
        const list = await fetch(`${url}/api/aluno/projetos/${project}/preparacoes`, { headers: { authorization: 'Bearer synthetic' } });
        assert.deepEqual((await list.json()).data.configuracao, { docx_habilitado: false });
    });
});

test('HTTP: Content-Type efetivo e Content-Disposition (attachment no download DOCX, inline na prévia PDF) sem vazar chave/hash/execução', async () => {
    const download = async () => ({ blob: new Blob([docx], { type: DOCX }), mimeType: DOCX, fileName: 'Relatório final.docx', size: docx.length, preview: false });
    const previa = async () => ({ blob: new Blob([pdfBytes], { type: PDF }), mimeType: PDF, fileName: 'Relatório final.pdf', size: pdfBytes.length, preview: true });
    await server({ createProfessorVersionDownload: download, createProfessorVersionPreview: previa, createStudentPreparationPreview: previa }, { docxPreparationEnabled: true }, async url => {
        const h = { authorization: 'Bearer synthetic' };
        const d = await fetch(`${url}/api/professor/projetos/${project}/versoes/${version}/arquivo`, { headers: h });
        assert.equal(d.headers.get('content-type'), DOCX); assert.match(d.headers.get('content-disposition'), /^attachment;/); assert.match(d.headers.get('content-disposition'), /Relat%C3%B3rio%20final\.docx/); assert.equal(d.headers.get('x-content-type-options'), 'nosniff'); assert.equal(d.headers.get('cache-control'), 'no-store');
        assert.deepEqual(Buffer.from(await d.arrayBuffer()), docx);
        for (const path of [`/api/professor/projetos/${project}/versoes/${version}/previa`, `/api/aluno/projetos/${project}/preparacoes/${attempt}/previa`]) {
            const p = await fetch(url + path, { headers: h });
            assert.equal(p.headers.get('content-type'), PDF); assert.match(p.headers.get('content-disposition'), /^inline;/); assert.equal(p.headers.get('cache-control'), 'no-store');
            const all = [...p.headers.entries()].join(' ') ; for (const secret of [execution, 'conversoes', sha(pdfBytes)]) assert.equal(all.includes(secret), false);
            assert.deepEqual(Buffer.from(await p.arrayBuffer()), pdfBytes);
        }
    });
});

test('123: confirmação de DOCX sem a prévia do PDF convertido volta 409 TENTATIVA_PREVIA_NAO_VISTA com frase que leva à prévia', async () => {
    const calls = [];
    const gateway = { async withActor(actor, op) { return op({ async query(sql, args) {
        calls.push(sql);
        if (sql.includes('confirmar_tentativa_')) throw Object.assign(new Error('TENTATIVA_PREVIA_NAO_VISTA'), { code: 'P0001' });
        throw new Error('unexpected ' + sql);
    } }); } };
    const service = createDocumentPreparationService({ gateway, storage: { from() { throw new Error('sem Storage'); } }, docxEnabled: true });
    const base = { studentId: student, projectId: project, attemptId: attempt, idempotencyKey: randomUUID(), expectedVersion: 2 };
    for (const extra of [{}, { checkedItems: [] }]) {
        await assert.rejects(service.confirmStudentDocumentPreparation({ ...base, ...extra }),
            e => e.status === 409 && e.code === 'TENTATIVA_PREVIA_NAO_VISTA' && /PDF convertido/.test(e.message) && /Conferir PDF convertido/.test(e.message));
    }
    assert.equal(calls.length, 2);
});
