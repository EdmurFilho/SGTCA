'use strict';
// F1-B (074): uma foto de orientador da fila de quarentena por execução do worker de documentos.
// Mesmo antivírus dos outros envios (inspectionTools.runCommand do inspetor local ou do contêiner, que exige a
// prévia com base do ClamAV de no máximo 24 h). Antes do antivírus, confere de novo hash, tipo e 512 × 512 com o
// mesmo código da API. Qualquer falha do antivírus = falha transitória: a foto continua em quarentena (fechado).
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, open, rm } = require('node:fs/promises');
const path = require('node:path');
const { inspectAdvisorPhoto, ADVISOR_PHOTO_MAX_BYTES, ADVISOR_PHOTO_TYPES } = require('./advisor-photo-validation');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/;

function validClaim(task) {
    return task && typeof task === 'object' && UUID.test(task.id_foto || '') && UUID.test(task.posse || '')
        && ADVISOR_PHOTO_TYPES.includes(task.tipo) && HASH.test(task.sha256_esperado || '')
        && Buffer.isBuffer(task.conteudo) && task.conteudo.length >= 1 && task.conteudo.length <= ADVISOR_PHOTO_MAX_BYTES
        && Number(task.tamanho) === task.conteudo.length;
}

async function scan(bytes, { tempRoot, inspectionTools }) {
    if (typeof inspectionTools?.runCommand !== 'function' || !inspectionTools.clamavPath) return { resultado: 'falha_transitoria', motivo: 'scanner_indisponivel' };
    let directory;
    try {
        directory = await mkdtemp(path.join(tempRoot, 'sgtca-foto-'));
        const file = path.join(directory, `${randomUUID()}.img`);
        const handle = await open(file, 'wx', 0o600);
        try { await handle.writeFile(bytes); } finally { await handle.close(); }
        let result;
        try { result = await inspectionTools.runCommand('clamscan', ['--no-summary', '--infected', file], { timeoutMs: 30000, maxOutputBytes: 64 * 1024 }); }
        catch { result = { error: 'inspector_failure' }; }
        if (!result || result.error || result.signal) return { resultado: 'falha_transitoria', motivo: result?.error === 'timeout' ? 'timeout' : 'scanner_indisponivel' };
        if (result.code === 1) return { resultado: 'rejeitado', motivo: 'malware' };
        if (result.code !== 0) return { resultado: 'falha_transitoria', motivo: 'scanner_indisponivel' };
        return { resultado: 'limpo', motivo: null };
    } catch {
        return { resultado: 'falha_transitoria', motivo: 'erro_leitura' };
    } finally {
        if (directory) await rm(directory, { recursive: true, force: true });
    }
}

async function processOneAdvisorPhoto({ queue, tempRoot, inspectionTools = {} } = {}) {
    if (!queue || typeof queue.claim !== 'function' || typeof queue.finish !== 'function'
        || typeof tempRoot !== 'string' || !path.isAbsolute(tempRoot)) throw new TypeError('invalid_advisor_photo_worker_dependencies');
    const task = await queue.claim();
    if (task == null) return { status: 'idle' };
    if (!validClaim(task)) throw new Error('invalid_advisor_photo_claim');
    const observed = createHash('sha256').update(task.conteudo).digest('hex');
    let outcome;
    if (observed !== task.sha256_esperado) outcome = { resultado: 'rejeitado', motivo: 'hash_divergente' };
    else {
        let checked = null;
        try { checked = inspectAdvisorPhoto(task.conteudo, { declaredType: task.tipo }); } catch { checked = null; }
        // A API já guarda sem metadados: se a conferência mudaria os bytes, o registro não é o que a API gravaria.
        if (!checked || checked.type !== task.tipo || !checked.bytes.equals(task.conteudo)) outcome = { resultado: 'rejeitado', motivo: 'tipo_invalido' };
        else outcome = await scan(task.conteudo, { tempRoot, inspectionTools });
    }
    const version = VERSION.test(inspectionTools.version || '') ? inspectionTools.version : 'indisponivel';
    await queue.finish({ id_foto: task.id_foto, posse: task.posse, resultado: outcome.resultado,
        sha256_observado: observed, ferramenta: 'sgtca-foto-orientador', versao_ferramenta: version, motivo: outcome.motivo });
    return { status: outcome.resultado, id_foto: task.id_foto };
}

module.exports = { processOneAdvisorPhoto };
