'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { processOneDocument, DOCX_BUDGET_MS, DOCX_LEASE_MS, TAIL_RESERVE_MS } = require('../src/document-worker');

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const project = '44444444-4444-4444-8444-444444444444';
const attempt = '22222222-2222-4222-8222-222222222222';
const execution = '55555555-5555-4555-8555-555555555555';
const original = Buffer.from('PK synthetic docx bytes');
const originalHash = createHash('sha256').update(original).digest('hex');
const pdf = Buffer.from('%PDF-1.7\nsynthetic derived pdf\n%%EOF\n');
const pdfHash = createHash('sha256').update(pdf).digest('hex');
const imageId = `sha256:${'c'.repeat(64)}`;
const task = { id_tarefa: '11111111-1111-4111-8111-111111111111', id_versao: null, id_tentativa: attempt,
    chave_original: `${project}/${attempt}/original.docx`, tipo_original: DOCX, tamanho_original: String(original.length),
    sha256_original: originalHash, tentativa: 1, posse: '33333333-3333-4333-8333-333333333333' };
const reservation = { id_execucao: execution, id_tentativa: attempt, id_projeto: project,
    chave_original: task.chave_original, sha256_original: originalHash, tamanho_original: String(original.length),
    chave_pdf: `${project}/${attempt}/conversoes/${execution}/documento.pdf`, escrever_ate: new Date(Date.now() + 3600000) };
const toolInfo = { libreOfficeVersion: 'LibreOffice 24.2.7.2', qpdfVersion: 'qpdf 11.9.0', clamavVersion: '1.5.4',
    databaseVersion: 27000, databaseTimestamp: '2026-11-02T10:00:00Z', imageId };
const cleanHeader = { schema: 1, outcome: 'clean', inputSha256: originalHash, outputSha256: pdfHash, outputSize: pdf.length,
    pages: 3, libreOfficeVersion: toolInfo.libreOfficeVersion, qpdfVersion: toolInfo.qpdfVersion,
    clamavVersion: toolInfo.clamavVersion, databaseVersion: 27000, databaseTimestamp: toolInfo.databaseTimestamp };
const tools = { pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', version: 'inspector-1', runCommand: async () => ({}) };

async function* bytesOf(buffer) { yield buffer; }

async function fixture(t, overrides = {}) {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-docx-worker-'));
    t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
    const log = [];
    let now = 1000;
    const state = { clock: overrides.clock || (() => now), advance: ms => { now += ms; } };
    const queue = {
        claim: async options => { log.push('claim'); state.claimOptions = options; return overrides.claim === undefined ? { ...task } : overrides.claim; },
        finish: async () => { log.push('finish-pdf'); },
        reserveConversion: async args => { log.push('reserve'); assert.deepEqual(args, { id_tarefa: task.id_tarefa, posse: task.posse });
            return overrides.reservation || { ...reservation }; },
        finishConversion: async completion => { log.push('finish-docx'); state.completion = completion;
            if (overrides.finishConversion) return overrides.finishConversion(completion);
            return { id_execucao: completion.id_execucao, id_tentativa: attempt, resultado: completion.resultado, replay: false, estado_tentativa: 'pronta_previa' }; },
        queryConversion: async (key, options) => {
            // Before finishConversion the query is the ownership check made right before the upload.
            const preWrite = !log.includes('finish-docx');
            log.push(preWrite ? 'query-ownership' : 'query'); assert.equal(key.id_execucao, execution);
            if (preWrite) { state.ownershipOptions = options;
                if (overrides.ownership) return overrides.ownership(key);
                return { id_execucao: execution, situacao: 'pendente' }; }
            return overrides.queryConversion(key); }
    };
    const storage = {
        openReadStream: async (key, options) => { log.push('read-original'); state.readOptions = options; assert.equal(key, task.chave_original);
            return bytesOf(overrides.originalBytes || original); },
        writeDerivedPdf: async args => { log.push('write-derived'); state.write = args;
            return overrides.write ? overrides.write(args) : 'created'; },
        openDerivedReadStream: async (key, options) => { log.push('read-derived'); state.verifyOptions = options;
            assert.equal(key, reservation.chave_pdf);
            if (overrides.derivedRead) return overrides.derivedRead(); throw Error('absent'); }
    };
    const converter = {
        convert: async args => {
            log.push('convert'); state.convertArgs = args;
            if (overrides.convert) return overrides.convert(args, state);
            const outputPath = path.join(tempRoot, 'derived-output.pdf');
            await fs.writeFile(outputPath, pdf, { mode: 0o600, flag: 'wx' });
            return { header: { ...cleanHeader }, outputPath, imageId };
        }
    };
    const inspector = async args => { log.push('inspect-pdf'); state.inspectArgs = args;
        if (overrides.inspector) return overrides.inspector(args, state);
        return { outcome: 'clean', reason: 'inspected', sha256: args.expectedSha256 }; };
    const run = () => processOneDocument({ queue, storage, tempRoot, inspectionTools: tools, inspector, clock: state.clock,
        docx: overrides.docx === undefined ? { converter, converterImageId: imageId, tools: overrides.tools || { ...toolInfo } } : overrides.docx });
    return { tempRoot, log, state, queue, run };
}

test('clean DOCX: ordered phases, exact evidence from configured image, derived upload, temporaries removed', async t => {
    const f = await fixture(t);
    const result = await f.run();
    assert.deepEqual(result, { status: 'limpo', id_tarefa: task.id_tarefa });
    assert.deepEqual(f.log, ['claim', 'read-original', 'reserve', 'convert', 'inspect-pdf', 'query-ownership', 'write-derived', 'finish-docx']);
    assert.deepEqual(f.state.completion, { id_tarefa: task.id_tarefa, posse: task.posse, id_execucao: execution, resultado: 'limpo',
        sha256_original_observado: originalHash, sha256_pdf: pdfHash, tamanho_pdf: pdf.length, paginas_pdf: 3,
        evidencia: { original_antimalware: 'limpo', ooxml_valido: true, pdf_estrutura: true, pdf_antimalware: 'limpo',
            imagem_sha256: 'c'.repeat(64), libreoffice: 'LibreOffice 24.2.7.2', qpdf: 'qpdf 11.9.0', clamav: '1.5.4',
            base_versao: 27000, base_em: '2026-11-02T10:00:00Z' } });
    assert.equal(f.state.write.key, reservation.chave_pdf);
    assert.deepEqual(Buffer.from(f.state.write.bytes), pdf);
    assert.equal(f.state.inspectArgs.expectedSha256, pdfHash);
    assert.equal(f.state.convertArgs.expectedHash, originalHash);
    assert.deepEqual(f.state.claimOptions, { aceitaDocx: true });
    assert.ok(f.state.convertArgs.timeoutMs <= DOCX_BUDGET_MS - TAIL_RESERVE_MS);
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('documentary rejection from the converter becomes rejeitado with its reason; no inspection or upload', async t => {
    for (const reason of ['estrutura_invalida', 'malware', 'conteudo_ativo', 'limite_documento']) {
        const f = await fixture(t, { convert: async () => ({ header: { schema: 1, outcome: 'rejected', reason }, imageId }) });
        assert.equal((await f.run()).status, 'rejeitado');
        assert.equal(f.state.completion.resultado, 'rejeitado');
        assert.deepEqual(f.state.completion.evidencia, { motivo: reason });
        assert.equal(f.state.completion.sha256_pdf, null);
        assert.ok(!f.log.includes('inspect-pdf') && !f.log.includes('write-derived'));
        assert.deepEqual(await fs.readdir(f.tempRoot), []);
    }
});

test('operational failure and converter timeout become transient with allowlisted reasons', async t => {
    const cases = [
        [{ error: 'conversion_timeout_or_cancelled' }, 'timeout'],
        [{ error: 'conversion_failed' }, 'saida_invalida'],
        [{ error: 'converter_blocked' }, 'conversor_indisponivel'],
        [{ error: 'container_cleanup_failure' }, 'conversor_indisponivel'],
        [{ header: { schema: 1, outcome: 'transient', reason: 'scanner_indisponivel' }, imageId }, 'scanner_indisponivel'],
        [{ header: { schema: 1, outcome: 'rejected', reason: 'hash_divergente' }, imageId }, 'erro_leitura'],
        [{ error: 'surprise' }, 'erro_interno']
    ];
    for (const [response, motivo] of cases) {
        const f = await fixture(t, { convert: async () => response });
        assert.equal((await f.run()).status, 'falha_transitoria');
        assert.deepEqual(f.state.completion.evidencia, { motivo });
        assert.ok(!f.log.includes('write-derived'));
    }
    const thrown = await fixture(t, { convert: async () => { throw Error('boom'); } });
    assert.equal((await thrown.run()).status, 'falha_transitoria');
    assert.deepEqual(thrown.state.completion.evidencia, { motivo: 'saida_invalida' });
});

test('each phase receives only the remaining monotonic budget; exhausted budget stops before upload', async t => {
    // Time spent in the conversion and inspection shrinks what the following phases may use.
    const f = await fixture(t, { convert: async (args, state) => {
        state.advance(100000);
        const outputPath = path.join(state.root, 'out.pdf');
        await fs.writeFile(outputPath, pdf, { mode: 0o600, flag: 'wx' });
        return { header: { ...cleanHeader }, outputPath, imageId };
    }, inspector: async (args, state) => { state.advance(139500); return { outcome: 'clean', sha256: args.expectedSha256 }; } });
    f.state.root = f.tempRoot;
    const result = await f.run();
    assert.equal(result.status, 'falha_transitoria');
    assert.deepEqual(f.state.completion.evidencia, { motivo: 'timeout' });
    assert.ok(f.state.readOptions.deadlineMs <= 15000);
    assert.ok(f.state.convertArgs.timeoutMs <= DOCX_BUDGET_MS - TAIL_RESERVE_MS && f.state.convertArgs.timeoutMs > 100000);
    assert.ok(!f.log.includes('write-derived'), 'no upload once the 240s budget is exhausted');
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('upload and read-back deadlines are the remainder of the budget minus the SQL reserve, capped at 15s', async t => {
    const f = await fixture(t, { write: () => 'uncertain', derivedRead: () => bytesOf(pdf),
        inspector: async (args, state) => { state.advance(215000); return { outcome: 'clean', sha256: args.expectedSha256 }; } });
    assert.equal((await f.run()).status, 'limpo');
    assert.equal(f.state.write.deadlineMs, 5000);
    assert.equal(f.state.verifyOptions.deadlineMs, 5000);
    // not enough room after the SQL reserve: no upload at all
    const tight = await fixture(t, { inspector: async (args, state) => { state.advance(225000); return { outcome: 'clean', sha256: args.expectedSha256 }; } });
    assert.equal((await tight.run()).status, 'falha_transitoria');
    assert.deepEqual(tight.state.completion.evidencia, { motivo: 'timeout' });
    assert.ok(!tight.log.includes('write-derived'));
});

test('conversion that would eat the reserve for inspection, upload and SQL is not started', async t => {
    // After the download only 120s are left: 120s - 110s reserve < 11s minimum conversion.
    let reads = 0;
    const f = await fixture(t, { clock: () => (reads++ === 0 ? 0 : 120000), convert: async () => { throw Error('must not convert'); } });
    assert.equal((await f.run()).status, 'falha_transitoria');
    assert.deepEqual(f.state.completion.evidencia, { motivo: 'timeout' });
    assert.ok(!f.log.includes('convert') && !f.log.includes('inspect-pdf'));
    // a conversion that uses all it was given still leaves the inspection its full phase
    const g = await fixture(t, { convert: async (args, state) => {
        state.advance(args.timeoutMs);
        const outputPath = path.join(state.root, 'late.pdf');
        await fs.writeFile(outputPath, pdf, { mode: 0o600, flag: 'wx' });
        return { header: { ...cleanHeader }, outputPath, imageId };
    }, inspector: async (args, state) => { state.inspectBudget = []; await args.runCommand('qpdf', ['--check'], {}); return { outcome: 'clean', sha256: args.expectedSha256 }; } });
    g.state.root = g.tempRoot;
    const seen = [];
    g.state.runCommand = (tool, args, options) => { seen.push(options.timeoutMs); return { code: 0 }; };
    tools.runCommand = (...a) => g.state.runCommand(...a);
    assert.equal((await g.run()).status, 'limpo');
    tools.runCommand = async () => ({});
    assert.equal(seen.length, 1);
    assert.ok(seen[0] <= 30000 && seen[0] >= 2000, 'command timeout bounded by the inspection phase: ' + seen[0]);
});

test('inspection commands never start without room for their own container removal', async t => {
    const calls = [];
    const f = await fixture(t, { inspector: async args => {
        const first = await args.runCommand('qpdf', ['a'], {});
        const late = await args.runCommand('clamscan', ['b'], {});
        return { outcome: 'transient', reason: 'tool', first, late };
    } });
    tools.runCommand = async (tool, args, options) => { calls.push([tool, options.timeoutMs]); f.state.advance(55000); return { code: 0 }; };
    assert.equal((await f.run()).status, 'falha_transitoria');
    tools.runCommand = async () => ({});
    assert.deepEqual(calls.map(c => c[0]), ['qpdf'], 'second command is refused: 60s phase minus 55s minus 10s cleanup');
    assert.deepEqual(f.state.completion.evidencia, { motivo: 'scanner_indisponivel' });
});

test('SQL conclusion is bounded by the remaining lease and never starts after it', async t => {
    const limits = [];
    const f = await fixture(t, { finishConversion: async completion => ({ id_execucao: completion.id_execucao, resultado: completion.resultado }) });
    const original = f.queue.finishConversion;
    f.queue.finishConversion = async (completion, options) => { limits.push(options.timeoutMs); return original(completion, options); };
    assert.equal((await f.run()).status, 'limpo');
    assert.ok(limits[0] >= 1000 && limits[0] <= 10000);
    // lease already spent when the conclusion starts: no database call, the lease just expires
    const spent = await fixture(t, { inspector: async (args, state) => { state.advance(DOCX_LEASE_MS); return { outcome: 'transient', reason: 'x' }; } });
    await assert.rejects(spent.run(), /document_worker_lease_exhausted/);
    assert.ok(!spent.log.includes('finish-docx'));
    assert.deepEqual(await fs.readdir(spent.tempRoot), []);
});

test('budget below the conversion minimum never starts the container', async t => {
    let reads = 0;
    const f = await fixture(t, { clock: () => (reads++ === 0 ? 0 : 235000),
        convert: async () => { throw Error('must not convert'); } });
    assert.equal((await f.run()).status, 'falha_transitoria');
    assert.deepEqual(f.state.completion.evidencia, { motivo: 'timeout' });
    assert.ok(!f.log.includes('convert') && !f.log.includes('write-derived'));
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('swapped original bytes: rejeitado/hash_divergente with the observed digest, never converted', async t => {
    const swapped = Buffer.from('PK a different object with another digest');
    const f = await fixture(t, { originalBytes: swapped });
    assert.equal((await f.run()).status, 'rejeitado');
    assert.equal(f.state.completion.resultado, 'rejeitado');
    assert.deepEqual(f.state.completion.evidencia, { motivo: 'hash_divergente' });
    assert.equal(f.state.completion.sha256_original_observado, createHash('sha256').update(swapped).digest('hex'));
    assert.notEqual(f.state.completion.sha256_original_observado, originalHash);
    assert.deepEqual(f.log, ['claim', 'read-original', 'reserve', 'finish-docx']);
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('independent inspection rejection of the derived PDF is never uploaded; transport anomalies stay transient', async t => {
    for (const [reason, motivo] of [['active_pdf', 'conteudo_ativo'], ['malware', 'malware'], ['invalid_pdf', 'estrutura_invalida']]) {
        const f = await fixture(t, { inspector: async args => ({ outcome: 'rejected', reason, sha256: args.expectedSha256 }) });
        assert.equal((await f.run()).status, 'rejeitado');
        assert.deepEqual(f.state.completion.evidencia, { motivo });
        assert.ok(!f.log.includes('write-derived'));
        assert.deepEqual(await fs.readdir(f.tempRoot), []);
    }
    const mismatch = await fixture(t, { inspector: async () => ({ outcome: 'rejected', reason: 'hash_mismatch' }) });
    assert.equal((await mismatch.run()).status, 'falha_transitoria');
    assert.deepEqual(mismatch.state.completion.evidencia, { motivo: 'saida_invalida' });
    const wrongDigest = await fixture(t, { inspector: async () => ({ outcome: 'clean', sha256: 'f'.repeat(64) }) });
    assert.equal((await wrongDigest.run()).status, 'falha_transitoria');
    assert.ok(!wrongDigest.log.includes('write-derived'));
    const scanner = await fixture(t, { inspector: async () => ({ outcome: 'transient', reason: 'antivirus_failure' }) });
    await scanner.run();
    assert.deepEqual(scanner.state.completion.evidencia, { motivo: 'scanner_indisponivel' });
    const throwing = await fixture(t, { inspector: async () => { throw Error('boom'); } });
    await throwing.run();
    assert.equal(throwing.state.completion.resultado, 'falha_transitoria');
});

test('ambiguous upload is resolved by read-back: matching bytes proceed, mismatch or absence never overwrite', async t => {
    const ok = await fixture(t, { write: () => 'uncertain', derivedRead: () => bytesOf(pdf) });
    assert.equal((await ok.run()).status, 'limpo');
    assert.deepEqual(ok.log.slice(-3), ['write-derived', 'read-derived', 'finish-docx']);
    const different = await fixture(t, { write: () => 'uncertain', derivedRead: () => bytesOf(Buffer.from('%PDF-1.7 other')) });
    assert.equal((await different.run()).status, 'falha_transitoria');
    assert.deepEqual(different.state.completion.evidencia, { motivo: 'erro_armazenamento' });
    assert.equal(different.log.filter(item => item === 'write-derived').length, 1);
    const absent = await fixture(t, { write: () => { throw Error('network'); } });
    assert.equal((await absent.run()).status, 'falha_transitoria');
    assert.deepEqual(absent.state.completion.evidencia, { motivo: 'erro_armazenamento' });
    assert.equal(absent.log.filter(item => item === 'write-derived').length, 1);
    assert.deepEqual(await fs.readdir(absent.tempRoot), []);
});

test('ambiguous conclusion: committed result is confirmed by query; no second reservation or conversion', async t => {
    const f = await fixture(t, { finishConversion: async () => { throw Error('connection reset after COMMIT'); },
        queryConversion: async () => ({ id_execucao: execution, id_tentativa: attempt, situacao: 'concluida', resultado: 'limpo', estado_tentativa: 'pronta_previa' }) });
    assert.equal((await f.run()).status, 'limpo');
    assert.equal(f.log.filter(item => item === 'reserve').length, 1);
    assert.equal(f.log.filter(item => item === 'convert').length, 1);
    assert.equal(f.log.filter(item => item === 'query').length, 1);
    // a recorded result that differs from the intended one is a conflict, never success
    const conflict = await fixture(t, { finishConversion: async () => { throw Error('reset'); },
        queryConversion: async () => ({ id_execucao: execution, situacao: 'concluida', resultado: 'rejeitado' }) });
    await assert.rejects(conflict.run(), /document_worker_conversion_result_conflict/);
});

test('ambiguous conclusion still pending retries the identical idempotent payload once per query', async t => {
    let attempts = 0;
    const f = await fixture(t, { finishConversion: async completion => {
        attempts++;
        if (attempts === 1) throw Error('timeout');
        return { id_execucao: completion.id_execucao, resultado: completion.resultado, replay: false };
    }, queryConversion: async () => ({ id_execucao: execution, situacao: 'pendente', resultado: null }) });
    const seen = [];
    const original = f.queue.finishConversion;
    f.queue.finishConversion = async completion => { seen.push(JSON.stringify(completion)); return original(completion); };
    assert.equal((await f.run()).status, 'limpo');
    assert.equal(seen.length, 2);
    assert.equal(seen[0], seen[1]);
    assert.equal(f.log.filter(item => item === 'reserve').length, 1);
});

test('lost possession is reported without another execution; unresolved query propagates', async t => {
    const lost = await fixture(t, { finishConversion: async () => { throw Error('POSSE_CONVERSAO_INVALIDA'); },
        queryConversion: async () => ({ id_execucao: execution, situacao: 'invalidada', resultado: null }) });
    await assert.rejects(lost.run(), /document_worker_conversion_ownership_lost/);
    assert.equal(lost.log.filter(item => item === 'reserve').length, 1);
    assert.deepEqual(await fs.readdir(lost.tempRoot), []);
    const down = await fixture(t, { finishConversion: async () => { throw Error('db down'); },
        queryConversion: async () => { throw Error('db down'); } });
    await assert.rejects(down.run(), /db down/);
    const stuck = await fixture(t, { finishConversion: async () => { throw Error('still failing'); },
        queryConversion: async () => ({ id_execucao: execution, situacao: 'pendente', resultado: null }) });
    await assert.rejects(stuck.run(), /still failing/);
    assert.equal(stuck.log.filter(item => item === 'reserve').length, 1);
});

test('without a proven converter the queue is asked for PDF only; a stray DOCX is concluded transient and never read', async t => {
    for (const docx of [null, { converter: null, converterImageId: imageId }, { converterImageId: imageId },
        { converter: { convert: async () => {} }, converterImageId: imageId, tools: { error: 'converter_blocked' } },
        { converter: { convert: async () => {} }, converterImageId: imageId, tools: { ...toolInfo, imageId: `sha256:${'d'.repeat(64)}` } }]) {
        const f = await fixture(t, { docx });
        assert.equal((await f.run()).status, 'falha_transitoria');
        assert.deepEqual(f.state.claimOptions, { aceitaDocx: false });
        assert.deepEqual(f.state.completion.evidencia, { motivo: 'conversor_indisponivel' });
        assert.deepEqual(f.log, ['claim', 'reserve', 'finish-docx']);
    }
});

test('malformed or off-list converter reasons never become a verdict', async t => {
    for (const header of [{ schema: 1, outcome: 'rejected', reason: 'tipo_invalido' }, { schema: 1, outcome: 'rejected', reason: 'timeout' },
        { schema: 1, outcome: 'transient', reason: 'malware' }, { schema: 1, outcome: 'transient', reason: 'hash_divergente' }]) {
        const f = await fixture(t, { convert: async () => ({ header, imageId }) });
        assert.equal((await f.run()).status, 'falha_transitoria');
        assert.deepEqual(f.state.completion.evidencia, { motivo: 'saida_invalida' });
    }
});

test('storage read failure is transient erro_leitura after a reservation', async t => {
    const f = await fixture(t);
    f.queue.claim = async () => ({ ...task });
    const outcome = await processOneDocument({ queue: f.queue, tempRoot: f.tempRoot, inspectionTools: tools, clock: f.state.clock,
        storage: { openReadStream: async () => { throw Error('storage'); } },
        docx: { converter: { convert: async () => { throw Error('no'); } }, converterImageId: imageId, tools: { ...toolInfo } } });
    assert.equal(outcome.status, 'falha_transitoria');
    assert.deepEqual(f.state.completion.evidencia, { motivo: 'erro_leitura' });
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('reservation that does not match the claim is refused before conversion', async t => {
    for (const patch of [{ id_tentativa: '66666666-6666-4666-8666-666666666666' }, { sha256_original: 'e'.repeat(64) },
        { chave_pdf: `${project}/${attempt}/conversoes/${execution}/outro.pdf` }, { id_projeto: '77777777-7777-4777-8777-777777777777' },
        { chave_original: `${project}/${attempt}/original.pdf` }, { tamanho_original: '1' }]) {
        const f = await fixture(t, { reservation: { ...reservation, ...patch } });
        await assert.rejects(f.run(), /invalid_conversion_reservation/);
        assert.ok(!f.log.includes('convert') && !f.log.includes('finish-docx'));
        assert.deepEqual(await fs.readdir(f.tempRoot), []);
    }
});

test('reservation failure leaves the lease to expire without any conclusion', async t => {
    const f = await fixture(t);
    f.queue.reserveConversion = async () => { throw Error('db'); };
    await assert.rejects(f.run(), /document_worker_reservation_unavailable/);
    assert.ok(!f.log.includes('finish-docx'));
});

test('direct PDF keeps the existing protocol even when a converter is configured', async t => {
    const f = await fixture(t, { claim: { ...task, id_tentativa: attempt, tipo_original: 'application/pdf',
        chave_original: `${project}/${attempt}/original.pdf` } });
    const finishes = [];
    f.queue.finish = async value => finishes.push(value);
    const outcome = await processOneDocument({ queue: f.queue, tempRoot: f.tempRoot, inspectionTools: tools, clock: f.state.clock,
        storage: { openReadStream: async () => bytesOf(Buffer.from('%PDF-1.7\n')) },
        inspector: async ({ expectedSha256 }) => ({ outcome: 'clean', sha256: expectedSha256 }),
        docx: { converter: { convert: async () => { throw Error('untouched'); } }, converterImageId: imageId, tools: { ...toolInfo } } });
    assert.equal(outcome.status, 'limpo');
    assert.equal(finishes.length, 1);
    assert.equal(finishes[0].ferramenta, 'sgtca-pdf-inspection');
    assert.ok(!f.log.includes('reserve') && !f.log.includes('finish-docx'));
});

test('DOCX claim without a valid size or conversion queue methods is refused', async t => {
    const f = await fixture(t, { claim: { ...task, tamanho_original: '0' } });
    await assert.rejects(f.run(), /invalid_document_claim/);
    const g = await fixture(t);
    delete g.queue.reserveConversion;
    await assert.rejects(g.run(), /invalid_document_claim/);
});

test('the derived PDF is written only while the current posse still owns a pending execution', async t => {
    const ok = await fixture(t);
    assert.equal((await ok.run()).status, 'limpo');
    assert.ok(ok.log.indexOf('query-ownership') < ok.log.indexOf('write-derived'));
    assert.ok(ok.state.ownershipOptions.timeoutMs >= 1 && ok.state.ownershipOptions.timeoutMs <= 10000);
    for (const ownership of [async () => ({ id_execucao: execution, situacao: 'concluida', resultado: 'limpo' }),
        async () => ({ id_execucao: execution, situacao: 'invalidada', resultado: null }),
        async () => ({ id_execucao: '66666666-6666-4666-8666-666666666666', situacao: 'pendente' }),
        async () => null, async () => { throw Error('db down'); }]) {
        const f = await fixture(t, { ownership, queryConversion: async () => ({ id_execucao: execution, situacao: 'invalidada', resultado: null }),
            finishConversion: async () => { throw Error('POSSE_CONVERSAO_INVALIDA'); } });
        await assert.rejects(f.run());
        assert.ok(!f.log.includes('write-derived'), 'no object is created without a confirmed pending ownership');
        assert.ok(!f.log.includes('read-derived'));
        assert.deepEqual(await fs.readdir(f.tempRoot), []);
    }
});
