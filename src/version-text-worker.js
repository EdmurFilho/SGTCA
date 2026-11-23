'use strict';
// F4-B (102): uma versão por execução na fila de texto. Só anda com as filas de inspeção vazias (ver o runtime).
// O banco só entrega versões PDF já aprovadas pela quarentena. Aqui: baixa o original com teto de bytes, confere o
// sha256 contra o hash inspecionado (bytes diferentes nunca são lidos pelo extrator), confere a assinatura %PDF- e
// chama o extrator limitado. O texto nunca vai para log; a conclusão leva só o resultado.
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, open, rm } = require('node:fs/promises');
const path = require('node:path');
const { MAX_FILE_BYTES } = require('./document-inspection');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const STORAGE_DEADLINE_MS = 15000;

function validClaim(task) {
    return !!task && typeof task === 'object' && !Array.isArray(task)
        && UUID.test(task.id_versao || '') && UUID.test(task.id_projeto || '') && UUID.test(task.posse || '')
        && typeof task.sha256_original === 'string' && HASH.test(task.sha256_original)
        && task.chave_original === `${task.id_projeto}/${task.id_versao}/original.pdf`
        && Number.isSafeInteger(Number(task.tamanho_original)) && Number(task.tamanho_original) >= 1
        && Number(task.tamanho_original) <= MAX_FILE_BYTES;
}

async function saveHashed(stream, filePath) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw new Error('storage_stream_unavailable');
    const file = await open(filePath, 'wx', 0o600);
    const hash = createHash('sha256');
    let size = 0;
    let head = Buffer.alloc(0);
    try {
        for await (const chunk of stream) {
            if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) throw new Error('storage_chunk_invalid');
            size += chunk.byteLength;
            if (size > MAX_FILE_BYTES) throw new Error('storage_oversize');
            if (head.length < 5) head = Buffer.concat([head, Buffer.from(chunk.subarray(0, 5 - head.length))]);
            hash.update(chunk);
            await file.writeFile(chunk);
        }
    } finally { await file.close(); }
    return { sha256: hash.digest('hex'), size, head: head.toString('latin1') };
}

const finalOutcome = (resultado, extra = {}) => ({ resultado, paginas: null, texto: null, motivo: null, ...extra });

async function processOneVersionText({ queue, storage, tempRoot, extractor } = {}) {
    if (!queue || typeof queue.claim !== 'function' || typeof queue.finish !== 'function'
        || !storage || typeof storage.openReadStream !== 'function' || typeof tempRoot !== 'string' || !path.isAbsolute(tempRoot)
        || !extractor || typeof extractor.extract !== 'function' || !Number.isSafeInteger(extractor.maxChars)
        || !Number.isSafeInteger(extractor.maxPages)) throw new TypeError('invalid_version_text_worker_dependencies');
    const task = await queue.claim();
    if (task == null) return { status: 'idle' };
    if (!validClaim(task)) throw new Error('invalid_version_text_claim');

    let outcome = finalOutcome('falha_transitoria', { motivo: 'erro_interno' });
    let observed = null;
    let directory;
    try {
        directory = await mkdtemp(path.join(tempRoot, 'sgtca-texto-'));
        const file = path.join(directory, `${randomUUID()}.pdf`);
        let saved;
        try { saved = await saveHashed(await storage.openReadStream(task.chave_original, { deadlineMs: STORAGE_DEADLINE_MS }), file); }
        catch { saved = null; }
        if (!saved) outcome = finalOutcome('falha_transitoria', { motivo: 'erro_leitura' });
        else {
            observed = saved.sha256;
            if (saved.sha256 !== task.sha256_original.toLowerCase()) outcome = finalOutcome('falhou', { motivo: 'hash_divergente' });
            else if (saved.size !== Number(task.tamanho_original)) outcome = finalOutcome('falha_transitoria', { motivo: 'erro_leitura' });
            else if (saved.head !== '%PDF-') outcome = finalOutcome('falhou', { motivo: 'estrutura_invalida' });
            else {
                let result;
                try { result = await extractor.extract(file); } catch { result = { error: 'extractor_failure' }; }
                if (result?.situacao === 'extraido' && typeof result.texto === 'string' && result.texto.length >= 1
                    && result.texto.length <= extractor.maxChars && Number.isSafeInteger(result.paginas)
                    && result.paginas >= 1 && result.paginas <= extractor.maxPages) {
                    outcome = finalOutcome('extraido', { paginas: result.paginas, texto: result.texto });
                } else if (result?.situacao === 'sem_texto' && Number.isSafeInteger(result.paginas) && result.paginas >= 1) {
                    outcome = finalOutcome('sem_texto', { paginas: result.paginas });
                } else if (result?.situacao === 'grande_demais') outcome = finalOutcome('grande_demais');
                else if (result?.situacao === 'falhou') outcome = finalOutcome('falhou', { motivo: 'estrutura_invalida' });
                else outcome = finalOutcome('falha_transitoria', { motivo: result?.error === 'timeout' ? 'timeout' : 'erro_interno' });
            }
        }
    } catch {
        outcome = finalOutcome('falha_transitoria', { motivo: 'erro_interno' });
    } finally {
        if (directory) await rm(directory, { recursive: true, force: true });
    }
    // Resultado definitivo exige o hash observado igual ao inspecionado (o banco confere de novo).
    const definitive = ['extraido', 'sem_texto', 'grande_demais'].includes(outcome.resultado);
    await queue.finish({ id_versao: task.id_versao, posse: task.posse, resultado: outcome.resultado,
        sha256_observado: definitive || outcome.motivo === 'hash_divergente' ? observed : null,
        paginas: outcome.paginas, texto: outcome.texto, motivo: outcome.motivo });
    return { status: outcome.resultado === 'falha_transitoria' ? 'falha_transitoria' : 'limpo', resultado: outcome.resultado, id_versao: task.id_versao };
}

module.exports = { processOneVersionText };
