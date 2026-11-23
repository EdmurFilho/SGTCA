'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { isIP } = require('node:net');
const { validateWorkerTempAcl } = require('./infra/document-worker-temp-acl');

function localHost(host) {
    if (host === 'localhost' || host === '[::1]') return true;
    if (isIP(host) !== 4) return false;
    const [a, b] = host.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function literalDatabaseLoopback(value, parsed) {
    const host = /^postgres(?:ql)?:\/\/[^/?#@]+@(\[[^\]]+\]|[^:/?#]+)(?::[0-9]+)?\//i.exec(value)?.[1];
    if (!host || host.toLowerCase() !== parsed.hostname.toLowerCase()) return false;
    return host.toLowerCase() === 'localhost' || host === '[::1]'
        || (isIP(host) === 4 && host.split('.')[0] === '127');
}

async function validateWorkerTempRoot(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root) || /[\0\r\n,"']/.test(root)) throw Error();
    const resolved = path.resolve(root);
    let current = resolved;
    while (true) {
        const info = await fs.lstat(current);
        if (!info.isDirectory() || info.isSymbolicLink()) throw Error();
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    if (await fs.realpath(resolved) !== resolved) throw Error();
    const info = await fs.stat(resolved);
    if (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid())) throw Error();
    await validateWorkerTempAcl(resolved);
    await fs.access(resolved, constants.R_OK | constants.W_OK | constants.X_OK);
    return resolved;
}

// Modo container (implantação de teste, 11/11/2026): o worker roda DENTRO do contêiner do inspetor, sem acesso
// ao Docker, e fala com o banco por IP privado literal da rede própria (sgtca-net). DOCX fica desligado.
function literalDatabasePrivate(value, parsed) {
    const host = /^postgres(?:ql)?:\/\/[^/?#@]+@(\[[^\]]+\]|[^:/?#]+)(?::[0-9]+)?\//i.exec(value)?.[1];
    return !!host && host.toLowerCase() === parsed.hostname.toLowerCase() && isIP(host) === 4 && localHost(host);
}

// Inteiro opcional com padrão e faixa; fora da faixa (ou não numérico) invalida a configuração inteira.
function integerRange(raw, fallback, min, max) {
    if (raw === undefined || raw === '') return fallback;
    if (typeof raw !== 'string' || !/^\d{1,7}$/.test(raw)) throw Error();
    const value = Number(raw);
    if (value < min || value > max) throw Error();
    return value;
}

async function loadDocumentWorkerConfig(env = process.env) {
    try {
        const mode = env.DOCUMENT_WORKER_MODE ?? 'docker';
        if (!['docker', 'container'].includes(mode)) throw Error();
        const databaseUrl = env.DOCUMENT_WORKER_DATABASE_URL;
        const db = new URL(databaseUrl);
        if (!['postgres:', 'postgresql:'].includes(db.protocol) || !db.hostname || !db.username || !db.password
            || db.pathname.length < 2 || db.search || db.hash || /[\s\0]/.test(databaseUrl)
            || !(mode === 'container' ? literalDatabasePrivate(databaseUrl, db) : literalDatabaseLoopback(databaseUrl, db))
            || ['postgres', 'service_role', 'sgtca_owner', 'sgtca_api', 'sgtca_document_worker'].includes(decodeURIComponent(db.username))) throw Error();
        const storageUrl = env.DOCUMENT_WORKER_STORAGE_URL;
        const storage = new URL(storageUrl);
        const literalHttpHost = typeof storageUrl === 'string'
            ? /^http:\/\/(\[[^\]]+\]|[^:/?#]+)(?::[0-9]+)?\/?$/i.exec(storageUrl)?.[1] : null;
        if (/[\s\0]/.test(storageUrl) || storage.username || storage.password || storage.search || storage.hash
            || !['', '/'].includes(storage.pathname) || (storage.protocol !== 'https:'
                && !(storage.protocol === 'http:' && literalHttpHost?.toLowerCase() === storage.hostname
                    && localHost(storage.hostname)))) throw Error();
        const storageKey = env.DOCUMENT_WORKER_STORAGE_KEY;
        if (typeof storageKey !== 'string' || !storageKey.trim() || /[\s\0]/.test(storageKey)) throw Error();
        const tempRoot = await validateWorkerTempRoot(env.DOCUMENT_WORKER_TEMP_ROOT);
        const dockerPath = mode === 'container' ? null : env.DOCUMENT_WORKER_DOCKER_PATH;
        if (mode === 'container') {
            // No modo container o worker nunca recebe caminho do Docker (sem socket, sem docker run).
            if (env.DOCUMENT_WORKER_DOCKER_PATH !== undefined && env.DOCUMENT_WORKER_DOCKER_PATH !== '') throw Error();
        } else {
            if (typeof dockerPath !== 'string' || !path.isAbsolute(dockerPath)
                || !['docker', 'docker.exe'].includes(path.basename(dockerPath).toLowerCase())) throw Error();
            const executable = await fs.lstat(dockerPath);
            if (!executable.isFile() || executable.isSymbolicLink()) throw Error();
            await fs.access(dockerPath, constants.X_OK);
        }
        const imageId = env.DOCUMENT_WORKER_IMAGE_ID;
        if (!/^sha256:[a-f0-9]{64}$/.test(imageId || '')) throw Error();
        // Optional: without a converter image the worker never converts DOCX (those tasks fail transient).
        const rawConverter = env.DOCUMENT_WORKER_CONVERTER_IMAGE_ID;
        let converterImageId = null;
        if (rawConverter !== undefined && rawConverter !== '') {
            if (mode === 'container') throw Error();
            if (!/^sha256:[a-f0-9]{64}$/.test(rawConverter) || rawConverter === imageId) throw Error();
            converterImageId = rawConverter;
        }
        const rawAge = env.DOCUMENT_WORKER_DB_MAX_AGE_HOURS ?? '24';
        if (!/^(?:[1-9]|[1-3][0-9]|4[0-8])$/.test(rawAge)) throw Error();
        // J04/A2: bucket privado do acervo (fila própria); padrão acervo-tca.
        const archiveBucket = env.DOCUMENT_WORKER_ARCHIVE_BUCKET ?? 'acervo-tca';
        if (!/^[a-z0-9][a-z0-9.-]{2,62}$/.test(archiveBucket) || archiveBucket === 'documentos-tca') throw Error();
        // F1-B (074): fila das fotos de orientador, ligada só depois de aplicar a migração 074 (1 = ligada).
        const rawPhotos = env.DOCUMENT_WORKER_ADVISOR_PHOTOS ?? '0';
        if (!['0', '1'].includes(rawPhotos)) throw Error();
        const advisorPhotos = rawPhotos === '1';
        // F4-B (102): fila do texto das versões, ligada só depois de aplicar a migração 102 (1 = ligada) e só no modo
        // container (o extrator roda dentro do contêiner isolado do inspetor). Limites com padrão e faixa validados aqui.
        const rawText = env.DOCUMENT_WORKER_VERSION_TEXT ?? '0';
        if (!['0', '1'].includes(rawText) || (rawText === '1' && mode !== 'container')) throw Error();
        const versionText = rawText === '1';
        const textLimits = Object.freeze({
            maxChars: integerRange(env.DOCUMENT_WORKER_TEXT_MAX_CHARS, 300000, 10000, 400000),
            maxPages: integerRange(env.DOCUMENT_WORKER_TEXT_MAX_PAGES, 500, 1, 5000),
            timeoutMs: integerRange(env.DOCUMENT_WORKER_TEXT_TIMEOUT_SECONDS, 45, 5, 120) * 1000,
            // F4-R2 (B-1): teto da memória TOTAL do subprocesso extrator (RSS + swap, com os descendentes), não só do heap.
            // Padrão 768 MB: cabe com folga nos 2 GB do contêiner (o worker usa ~100 MB e a fila de texto nunca roda junto
            // com o ClamAV). O vigia corta em 80% e o heap do V8 fica em 50% (ver src/infra/version-text-extractor.js).
            maxMemoryMb: integerRange(env.DOCUMENT_WORKER_TEXT_MEMORY_MB, 768, 256, 1536),
        });
        return Object.freeze({ mode, databaseUrl, storageUrl, storageKey, tempRoot, dockerPath, imageId, converterImageId,
            maxDatabaseAgeHours: Number(rawAge), archiveBucket, advisorPhotos, versionText, textLimits });
    } catch { throw new Error('document_worker_configuration_invalid'); }
}

module.exports = { loadDocumentWorkerConfig, validateWorkerTempRoot, localHost, literalDatabaseLoopback, literalDatabasePrivate };
