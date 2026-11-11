'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, open, readFile, rm, stat, unlink } = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { inspectPdfFile, MAX_FILE_BYTES } = require('./document-inspection');

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
// Monotonic budget for the whole DOCX execution, counted from just before the claim.
// The SQL lease (300s) leaves 60s of slack for the final database call only.
const DOCX_BUDGET_MS = 240000;
// The SQL lease of a DOCX task is claim+300s (escrever_ate == posse_ate). The final database
// call may use the slack beyond the 240s budget but never the lease itself.
const DOCX_LEASE_MS = 300000;
const STORAGE_PHASE_MS = 15000;
// Time reserved for the phases that FOLLOW the conversion, so a slow conversion can never starve them.
//  - independent inspection: qpdf + ClamAV, each container run <=30s plus removal/absence checks (<=10s)
//  - upload: write <=15s plus, when the answer is ambiguous, a read-back <=15s
//  - SQL: final call(s) plus scheduling margin
const INSPECTION_MAX_MS = 60000;
const UPLOAD_RESERVE_MS = 30000;
const SQL_RESERVE_MS = 20000;
const TAIL_RESERVE_MS = INSPECTION_MAX_MS + UPLOAD_RESERVE_MS + SQL_RESERVE_MS;
// Container removal + absence confirmation after an inspection command (two 5s commands).
const INSPECTION_CLEANUP_MS = 10000;
const MIN_INSPECTION_COMMAND_MS = 2000;
const MIN_INSPECTION_PHASE_MS = 12000;
// Below this remainder a phase is not started: it would be cut off before doing useful work.
const MIN_PHASE_MS = 1000;
const MIN_CONVERSION_MS = 11000;
const REJECTION_REASONS = Object.freeze(['estrutura_invalida', 'malware', 'conteudo_ativo', 'limite_documento']);
const TRANSIENT_REASONS = Object.freeze(['scanner_indisponivel', 'timeout', 'erro_leitura', 'conversor_indisponivel',
    'saida_invalida', 'erro_armazenamento', 'erro_interno']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/i;
const OBJECT_KEY = /^[a-f0-9-]{36}\/[a-f0-9-]{36}\/original\.(?:pdf|docx)$/i;

function validClaim(task) {
    return task && typeof task === 'object' && !Array.isArray(task)
        && typeof task.id_tarefa === 'string' && UUID.test(task.id_tarefa)
        && ((typeof task.id_versao === 'string' && UUID.test(task.id_versao) && task.id_tentativa == null)
            || (task.id_versao == null && typeof task.id_tentativa === 'string' && UUID.test(task.id_tentativa)))
        && typeof task.chave_original === 'string'
        && task.chave_original.split('/')[1] === (task.id_tentativa || task.id_versao)
        && (task.id_tentativa != null || task.tipo_original === 'application/pdf'
            || task.tipo_original === DOCX_TYPE)
        && UUID.test(task.chave_original.split('/')[0])
        && typeof task.posse === 'string' && UUID.test(task.posse) && typeof task.sha256_original === 'string' && HASH.test(task.sha256_original)
        && OBJECT_KEY.test(task.chave_original)
        && ['application/pdf', DOCX_TYPE].includes(task.tipo_original)
        && task.chave_original.toLowerCase().endsWith(task.tipo_original === 'application/pdf' ? '.pdf' : '.docx');
}

function inspectionResult(result) {
    const sha256 = HASH.test(result?.sha256 || '') ? result.sha256.toLowerCase() : null;
    if (result?.outcome === 'clean' && sha256) {
        return { resultado: 'limpo', sha256_observado: sha256,
            evidencia: { estrutura_pdf: true, antimalware: 'limpo' } };
    }
    if (result?.outcome === 'rejected') {
        const reason = result.reason === 'malware' ? 'malware'
            : result.reason === 'hash_mismatch' ? 'hash_divergente'
                : result.reason === 'invalid_input' ? 'tipo_invalido' : 'estrutura_invalida';
        return { resultado: 'rejeitado', sha256_observado: sha256, evidencia: { motivo: reason } };
    }
    return { resultado: 'falha_transitoria', sha256_observado: sha256,
        evidencia: { motivo: result?.reason === 'timeout' ? 'timeout' : 'scanner_indisponivel' } };
}

async function saveBounded(stream, filePath) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw new Error('storage_stream_unavailable');
    const file = await open(filePath, 'wx', 0o600);
    let count = 0;
    try {
        for await (const chunk of stream) {
            if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) throw new Error('storage_chunk_invalid');
            count += chunk.byteLength;
            if (count > MAX_FILE_BYTES) throw new Error('storage_oversize');
            await file.writeFile(chunk);
        }
        if (count === 0) throw new Error('storage_empty');
    } finally {
        await file.close();
    }
}

// Streams to a private file while hashing; the byte limit applies before anything is written.
async function saveBoundedHashed(stream, filePath) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw new Error('storage_stream_unavailable');
    const file = await open(filePath, 'wx', 0o600);
    const hash = createHash('sha256');
    let count = 0;
    try {
        for await (const chunk of stream) {
            if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) throw new Error('storage_chunk_invalid');
            count += chunk.byteLength;
            if (count > MAX_FILE_BYTES) throw new Error('storage_oversize');
            hash.update(chunk);
            await file.writeFile(chunk);
        }
        if (count === 0) throw new Error('storage_empty');
    } finally {
        await file.close();
    }
    return { sha256: hash.digest('hex'), size: count };
}

async function hashStream(stream) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw new Error('storage_stream_unavailable');
    const hash = createHash('sha256');
    let count = 0;
    for await (const chunk of stream) {
        if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) throw new Error('storage_chunk_invalid');
        count += chunk.byteLength;
        if (count > MAX_FILE_BYTES) throw new Error('storage_oversize');
        hash.update(chunk);
    }
    return { sha256: hash.digest('hex'), size: count };
}

const CONVERT_ERRORS = Object.freeze({
    conversion_timeout_or_cancelled: 'timeout', invalid_conversion_deadline: 'timeout',
    conversion_failed: 'saida_invalida', converter_blocked: 'conversor_indisponivel',
    converter_preflight_required: 'conversor_indisponivel', converter_block_store_failure: 'conversor_indisponivel',
    container_cleanup_failure: 'conversor_indisponivel', file_permissions_restore_failure: 'conversor_indisponivel',
    converter_unavailable: 'conversor_indisponivel', converter_image_unavailable: 'conversor_indisponivel'
});

const fatal = message => Object.assign(new Error(message), { fatal: true });
const rejected = (motivo, observed = null) => ({ resultado: 'rejeitado', sha256_original_observado: observed, motivo });
const transient = (motivo, observed = null) => ({ resultado: 'falha_transitoria', sha256_original_observado: observed, motivo });

function validReservation(reservation, task) {
    if (!reservation || typeof reservation !== 'object' || Array.isArray(reservation)) return false;
    const project = task.chave_original.split('/')[0].toLowerCase();
    const expires = new Date(reservation.escrever_ate).getTime();
    return UUID.test(reservation.id_execucao || '') && UUID.test(reservation.id_tentativa || '')
        && UUID.test(reservation.id_projeto || '')
        && reservation.id_tentativa.toLowerCase() === task.id_tentativa.toLowerCase()
        && reservation.id_projeto.toLowerCase() === project
        && reservation.chave_original === task.chave_original
        && String(reservation.sha256_original).toLowerCase() === task.sha256_original.toLowerCase()
        && Number(reservation.tamanho_original) === Number(task.tamanho_original)
        && reservation.chave_pdf === `${project}/${task.id_tentativa.toLowerCase()}/conversoes/${reservation.id_execucao.toLowerCase()}/documento.pdf`
        && Number.isFinite(expires);
}

// Coordinator for one DOCX task. All phases draw from the same monotonic budget.
async function runDocxPhases({ task, storage, tempRoot, inspectionTools, inspector, docx, clock, startedAt,
    reserve, state, confirmOwnership }) {
    const remaining = () => Math.max(0, DOCX_BUDGET_MS - (clock() - startedAt));
    const converter = docx?.converter;
    // The converter preflight ran in the runtime BEFORE the claim; its evidence arrives as docx.tools.
    if (!converter || typeof converter.convert !== 'function' || !docx.tools || docx.tools.error
        || !/^sha256:[a-f0-9]{64}$/.test(docx?.converterImageId || '')
        || docx.tools.imageId !== docx.converterImageId) return transient('conversor_indisponivel');
    if (remaining() < MIN_PHASE_MS) return transient('timeout');

    // 1. Bounded download + hash of the original.
    state.directory = await mkdtemp(path.join(tempRoot, 'sgtca-inspection-'));
    const inputPath = path.join(state.directory, `${randomUUID()}.docx`);
    let original;
    try {
        const stream = await storage.openReadStream(task.chave_original, { deadlineMs: Math.floor(Math.min(STORAGE_PHASE_MS, remaining())) });
        original = await saveBoundedHashed(stream, inputPath);
    } catch { return transient(remaining() < MIN_PHASE_MS ? 'timeout' : 'erro_leitura'); }
    if (original.sha256 !== task.sha256_original.toLowerCase()) {
        // The record's digest is authoritative; never convert or promote swapped bytes.
        return rejected('hash_divergente', original.sha256);
    }
    if (original.size !== Number(task.tamanho_original)) return transient('erro_leitura', original.sha256);

    // 2. SQL reservation before any derived object may exist.
    const reservation = await reserve();
    state.reservation = reservation;

    // 3. Conversion never receives the time reserved for inspection, upload and the SQL conclusion.
    const timeoutMs = Math.floor(Math.min(DOCX_BUDGET_MS, remaining() - TAIL_RESERVE_MS));
    if (timeoutMs < MIN_CONVERSION_MS) return transient('timeout', original.sha256);
    let converted;
    try { converted = await converter.convert({ inputPath, expectedHash: original.sha256, timeoutMs }); }
    catch { converted = { error: 'conversion_failed' }; }
    if (converted?.outputPath) state.outputPath = converted.outputPath;
    if (!converted || converted.error || !converted.header) {
        return transient(CONVERT_ERRORS[converted?.error] || 'erro_interno', original.sha256);
    }
    const header = converted.header;
    // Local allowlists: a container-reported hash mismatch has no differing digest to record
    // (transient); anything outside the allowlists is a malformed answer, never a verdict.
    if (header.outcome === 'rejected') {
        if (header.reason === 'hash_divergente') return transient('erro_leitura', original.sha256);
        return REJECTION_REASONS.includes(header.reason) ? rejected(header.reason, original.sha256)
            : transient('saida_invalida', original.sha256);
    }
    if (header.outcome === 'transient') {
        return TRANSIENT_REASONS.includes(header.reason) ? transient(header.reason, original.sha256)
            : transient('saida_invalida', original.sha256);
    }
    if (header.outcome !== 'clean' || converted.imageId !== docx.converterImageId || typeof converted.outputPath !== 'string') {
        return transient('saida_invalida', original.sha256);
    }

    // 4. Independent inspection with an explicit deadline, fully awaited (container removal included).
    if (!inspectionTools.pdfCheckerPath || !inspectionTools.clamavPath || typeof inspectionTools.runCommand !== 'function') {
        return transient('scanner_indisponivel', original.sha256);
    }
    const inspectionBudget = Math.min(INSPECTION_MAX_MS, remaining() - UPLOAD_RESERVE_MS - SQL_RESERVE_MS);
    if (inspectionBudget < MIN_INSPECTION_PHASE_MS) return transient('timeout', original.sha256);
    const inspectionDeadline = clock() + inspectionBudget;
    const boundedRun = async (tool, args, options = {}) => {
        // Each container command must fit, with its removal, before the phase deadline; otherwise it never starts.
        const room = inspectionDeadline - clock() - INSPECTION_CLEANUP_MS;
        if (room < MIN_INSPECTION_COMMAND_MS) return { error: 'inspection_deadline' };
        return inspectionTools.runCommand(tool, args, { ...options, timeoutMs: Math.floor(Math.min(options.timeoutMs || 30000, room)) });
    };
    let inspected;
    try {
        inspected = await inspector({ filePath: converted.outputPath, expectedSha256: header.outputSha256,
            pdfCheckerPath: inspectionTools.pdfCheckerPath, clamavPath: inspectionTools.clamavPath, runCommand: boundedRun });
    } catch { inspected = { outcome: 'transient', reason: 'inspector_failure' }; }
    if (remaining() <= 0) return transient('timeout', original.sha256);
    if (inspected?.outcome === 'rejected') {
        // A changed or unreadable output is a transport problem, not a verdict about the document.
        const motivo = inspected.reason === 'malware' ? 'malware' : inspected.reason === 'active_pdf' ? 'conteudo_ativo'
            : inspected.reason === 'invalid_pdf' ? 'estrutura_invalida'
                : inspected.reason === 'oversize' ? 'limite_documento' : null;
        return motivo ? rejected(motivo, original.sha256) : transient('saida_invalida', original.sha256);
    }
    if (inspected?.outcome !== 'clean' || inspected.sha256 !== header.outputSha256) {
        return transient(inspected?.outcome === 'transient' ? 'scanner_indisponivel' : 'saida_invalida', original.sha256);
    }

    // 5. Re-read the inspected file once; the exact bytes hashed here are the bytes uploaded.
    let bytes;
    try {
        const info = await stat(converted.outputPath);
        if (!info.isFile() || info.size !== header.outputSize) throw Error();
        bytes = await readFile(converted.outputPath);
    } catch { return transient('erro_leitura', original.sha256); }
    if (bytes.length !== header.outputSize || createHash('sha256').update(bytes).digest('hex') !== header.outputSha256) {
        return transient('saida_invalida', original.sha256);
    }

    // 6. Exact-key, create-only upload; ambiguous answers are resolved by read-back.
    // escrever_ate == posse_ate == claim+300s: the monotonic deadline derived from the claim replaces the
    // wall clock here (SQL still enforces escrever_ate). Writes stop SQL_RESERVE_MS before the 240s budget ends.
    const storageRoom = () => Math.floor(Math.min(STORAGE_PHASE_MS, remaining() - SQL_RESERVE_MS));
    if (storageRoom() < MIN_PHASE_MS) return transient('timeout', original.sha256);
    // Before any write: the current posse must still own a pending/reserved execution (SQL is the authority).
    // Anything else (concluded, invalidated, query unavailable) means no object may be created by this worker.
    let owned = false;
    try { owned = await confirmOwnership(Math.max(1, Math.min(10000, storageRoom()))) === true; } catch { owned = false; }
    if (!owned) return transient('erro_armazenamento', original.sha256);
    if (storageRoom() < MIN_PHASE_MS) return transient('timeout', original.sha256);
    let stored = false;
    try {
        stored = await storage.writeDerivedPdf({ key: reservation.chave_pdf, bytes, deadlineMs: storageRoom() }) === 'created';
    } catch { stored = false; }
    if (!stored) {
        if (storageRoom() < MIN_PHASE_MS) return transient('timeout', original.sha256);
        try {
            const stream = await storage.openDerivedReadStream(reservation.chave_pdf, { deadlineMs: storageRoom() });
            const observed = await hashStream(stream);
            stored = observed.sha256 === header.outputSha256 && observed.size === header.outputSize;
        } catch { stored = false; }
        if (!stored) return transient('erro_armazenamento', original.sha256);
    }

    return { resultado: 'limpo', sha256_original_observado: original.sha256, sha256_pdf: header.outputSha256,
        tamanho_pdf: header.outputSize, paginas_pdf: header.pages,
        evidencia: { original_antimalware: 'limpo', ooxml_valido: true, pdf_estrutura: true, pdf_antimalware: 'limpo',
            // The configured image ID is the authority; nothing here comes from the document.
            imagem_sha256: docx.converterImageId.slice(7), libreoffice: header.libreOfficeVersion,
            qpdf: header.qpdfVersion, clamav: header.clamavVersion, base_versao: header.databaseVersion,
            base_em: header.databaseTimestamp } };
}

// Database calls of the conclusion are bounded by what is left of the SQL lease (claim+300s, measured
// monotonically from before the claim) and never start once it is exhausted.
async function concludeConversion(queue, completion, leaseLeft) {
    const expected = completion.resultado;
    const call = async (method, argument) => {
        const left = Math.floor(leaseLeft());
        if (left < MIN_PHASE_MS) throw new Error('document_worker_lease_exhausted');
        let timer;
        try {
            return await Promise.race([queue[method](argument, { timeoutMs: Math.min(10000, left) }),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('document_worker_lease_exhausted')), left); })]);
        } finally { clearTimeout(timer); }
    };
    try {
        const confirmed = await call('finishConversion', completion);
        if (confirmed?.resultado === expected) return;
        throw new Error('document_worker_conversion_unconfirmed');
    } catch (error) {
        // Ambiguous commit: query the idempotent state; never start a new execution for this posse.
        const key = { id_tarefa: completion.id_tarefa, posse: completion.posse, id_execucao: completion.id_execucao };
        for (let attempt = 0; attempt < 2; attempt++) {
            let state;
            try { state = await call('queryConversion', key); } catch { throw error; }
            if (state.situacao === 'concluida') {
                if (state.resultado === expected) return;
                throw new Error('document_worker_conversion_result_conflict');
            }
            if (state.situacao === 'invalidada') throw new Error('document_worker_conversion_ownership_lost');
            // Still pending: the same payload is idempotent for this execution/posse.
            try { await call('finishConversion', completion); return; } catch { /* query again */ }
        }
        throw error;
    }
}

async function processDocxTask({ task, queue, storage, tempRoot, inspectionTools, inspector, docx, clock, startedAt }) {
    const state = {};
    let reservation;
    const reserve = async () => {
        if (!reservation) {
            // Without a reservation nothing can be concluded: the lease simply expires.
            try { reservation = await queue.reserveConversion({ id_tarefa: task.id_tarefa, posse: task.posse }); }
            catch { throw fatal('document_worker_reservation_unavailable'); }
            if (!validReservation(reservation, task)) throw fatal('invalid_conversion_reservation');
        }
        return reservation;
    };
    const confirmOwnership = async timeoutMs => {
        const execution = await reserve();
        const current = await queue.queryConversion({ id_tarefa: task.id_tarefa, posse: task.posse, id_execucao: execution.id_execucao }, { timeoutMs });
        return current?.situacao === 'pendente' && current.id_execucao === execution.id_execucao;
    };
    let outcome;
    try {
        try { outcome = await runDocxPhases({ task, storage, tempRoot, inspectionTools, inspector, docx, clock, startedAt, reserve, state, confirmOwnership }); }
        catch (error) {
            if (error?.fatal) throw error;
            outcome = transient('erro_interno');
        }
    } finally {
        // Temporary files go away before the (possibly slow) database conclusion.
        if (state.outputPath) await unlink(state.outputPath).catch(() => {});
        if (state.directory) await rm(state.directory, { recursive: true, force: true });
    }
    const execution = await reserve();
    const base = { id_tarefa: task.id_tarefa, posse: task.posse, id_execucao: execution.id_execucao,
        resultado: outcome.resultado, sha256_original_observado: outcome.sha256_original_observado,
        sha256_pdf: null, tamanho_pdf: null, paginas_pdf: null };
    const completion = outcome.resultado === 'limpo'
        ? { ...base, sha256_pdf: outcome.sha256_pdf, tamanho_pdf: outcome.tamanho_pdf, paginas_pdf: outcome.paginas_pdf,
            evidencia: outcome.evidencia }
        : { ...base, evidencia: { motivo: outcome.motivo } };
    await concludeConversion(queue, completion, () => DOCX_LEASE_MS - (clock() - startedAt));
    return { status: outcome.resultado, id_tarefa: task.id_tarefa };
}

// One claimed task only. queue and storage must be private, least-privilege adapters.
// `docx` ({ converter, converterImageId }) enables DOCX conversion; without it DOCX tasks fail transient.
async function processOneDocument({ queue, storage, tempRoot, inspectionTools = {},
    inspector = inspectPdfFile, docx = null, clock = () => performance.now() } = {}) {
    if (!queue || typeof queue.claim !== 'function' || typeof queue.finish !== 'function'
        || !storage || typeof storage.openReadStream !== 'function'
        || typeof tempRoot !== 'string' || !path.isAbsolute(tempRoot)
        || typeof inspector !== 'function' || typeof clock !== 'function') throw new TypeError('invalid_worker_dependencies');

    // The monotonic budget starts before the claim so queue latency is never free time.
    const startedAt = clock();
    // DOCX is only claimed when the runtime proved a usable converter (preflight before the claim).
    const aceitaDocx = !!(docx && docx.converter && typeof docx.converter.convert === 'function' && docx.tools && !docx.tools.error
        && /^sha256:[a-f0-9]{64}$/.test(docx.converterImageId || '') && docx.tools.imageId === docx.converterImageId);
    const task = await queue.claim({ aceitaDocx });
    if (task == null) return { status: 'idle' };
    if (!validClaim(task)) throw new Error('invalid_document_claim');

    if (task.tipo_original === DOCX_TYPE && task.id_tentativa != null) {
        if (typeof queue.reserveConversion !== 'function' || typeof queue.finishConversion !== 'function'
            || typeof queue.queryConversion !== 'function'
            || !Number.isSafeInteger(Number(task.tamanho_original)) || Number(task.tamanho_original) < 1
            || Number(task.tamanho_original) > MAX_FILE_BYTES) throw new Error('invalid_document_claim');
        return processDocxTask({ task, queue, storage, tempRoot, inspectionTools, inspector, docx, clock, startedAt });
    }

    let temporaryDirectory;
    let result = { resultado: 'falha_transitoria', sha256_observado: null,
        evidencia: { motivo: 'erro_interno' } };
    try {
        if (task.tipo_original !== 'application/pdf') {
            // Legacy (versioned) DOCX has no conversion path: never approved, never read.
            result = { resultado: 'falha_transitoria', sha256_observado: null,
                evidencia: { motivo: 'scanner_indisponivel' } };
        } else if (!inspectionTools.pdfCheckerPath || !inspectionTools.clamavPath
            || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/.test(inspectionTools.version || '')) {
            result.evidencia.motivo = 'scanner_indisponivel';
        } else {
            temporaryDirectory = await mkdtemp(path.join(tempRoot, 'sgtca-inspection-'));
            const filePath = path.join(temporaryDirectory, `${randomUUID()}.pdf`);
            const stream = await storage.openReadStream(task.chave_original);
            await saveBounded(stream, filePath);
            result = inspectionResult(await inspector({ filePath,
                expectedSha256: task.sha256_original.toLowerCase(),
                pdfCheckerPath: inspectionTools.pdfCheckerPath,
                clamavPath: inspectionTools.clamavPath,
                runCommand: inspectionTools.runCommand }));
            // A custom inspector cannot approve without an observed matching digest.
            if (result.resultado === 'limpo' && result.sha256_observado !== task.sha256_original.toLowerCase()) {
                result = { resultado: 'falha_transitoria', sha256_observado: result.sha256_observado,
                    evidencia: { motivo: 'erro_interno' } };
            }
        }
    } catch {
        result = { resultado: 'falha_transitoria', sha256_observado: null,
            evidencia: { motivo: 'erro_leitura' } };
    } finally {
        if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
    }
    const completion = { id_tarefa: task.id_tarefa, posse: task.posse, ...result,
        ferramenta: task.tipo_original === 'application/pdf' ? 'sgtca-pdf-inspection' : 'sgtca-docx-preflight',
        versao_ferramenta: task.tipo_original === 'application/pdf' ? inspectionTools.version || 'unavailable' : '1.0' };
    await queue.finish(completion);
    return { status: result.resultado, id_tarefa: task.id_tarefa };
}

module.exports = { processOneDocument, DOCX_BUDGET_MS, DOCX_LEASE_MS, TAIL_RESERVE_MS };
