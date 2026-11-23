'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { loadDocumentWorkerConfig, validateWorkerTempRoot } = require('./document-worker-config');
const { processOneDocument } = require('./document-worker');
const { createDocumentWorkerPostgresQueue, createArchiveWorkerPostgresQueue, createAdvisorPhotoWorkerPostgresQueue,
    createVersionTextWorkerPostgresQueue } = require('./infra/document-worker-postgres');
const { processOneAdvisorPhoto } = require('./advisor-photo-worker');
const { processOneVersionText } = require('./version-text-worker');
const { createLocalTextExtractor } = require('./infra/version-text-extractor');
const { createDocumentWorkerStorage } = require('./infra/document-worker-storage');
const { createDocumentInspectionContainer } = require('./infra/document-inspection-container');
const { createLocalDocumentInspection } = require('./infra/document-inspection-local');
const { createDocumentConversionContainer } = require('./infra/document-conversion-container');
const { createProcessingBlockStore } = require('./infra/document-processing-block');
const { createStorageUploadFetch } = require('./infra/storage-upload-fetch');

function validPreflight(info, maxAge) {
    const time = Date.parse(info?.databaseTimestamp);
    return info?.schemaVersion === 1 && !info.error && Number.isSafeInteger(info.databaseVersion)
        && info.databaseVersion > 0 && typeof info.qpdfVersion === 'string' && !!info.qpdfVersion.trim()
        && typeof info.clamavVersion === 'string' && !!info.clamavVersion.trim()
        && Number.isFinite(time) && time <= Date.now() && Date.now() - time <= maxAge * 3600000;
}

function createRuntime({ Pool, createClient, loadConfig = loadDocumentWorkerConfig,
    createContainer = createDocumentInspectionContainer, createQueue = createDocumentWorkerPostgresQueue,
    createArchiveQueue = createArchiveWorkerPostgresQueue,
    createPhotoQueue = createAdvisorPhotoWorkerPostgresQueue, processPhoto = processOneAdvisorPhoto,
    createTextQueue = createVersionTextWorkerPostgresQueue, processText = processOneVersionText,
    createTextExtractor = createLocalTextExtractor,
    createStorage = createDocumentWorkerStorage, processDocument = processOneDocument,
    createBlockStore = createProcessingBlockStore,
    createConverter = createDocumentConversionContainer, createLocal = createLocalDocumentInspection } = {}) {
    return {
        async run(env = process.env) {
            let lock, lockPath, pool, blocked = false;
            let result = { status: 'indisponivel' };
            try {
                const config = await loadConfig(env);
                await validateWorkerTempRoot(config.tempRoot);
                lockPath = path.join(config.tempRoot, '.sgtca-document-worker.lock');
                lock = await fs.open(lockPath, 'wx', 0o600);
                // Bloqueio durável de limpeza de contêiner: nada é criado antes desta verificação.
                try { await createBlockStore({ tempRoot: config.tempRoot }).assertClear(); }
                catch { blocked = true; throw Error(); }
                // Modo container (opção B): inspeção local dentro do próprio contêiner, sem Docker e sem DOCX.
                const container = config.mode === 'container'
                    ? createLocal({ imageId: config.imageId, tempRoot: config.tempRoot, maxDatabaseAgeHours: config.maxDatabaseAgeHours })
                    : createContainer({ dockerPath: config.dockerPath, imageId: config.imageId,
                        tempRoot: config.tempRoot, maxDatabaseAgeHours: config.maxDatabaseAgeHours });
                if (!container || typeof container.runCommand !== 'function'
                    || container.version !== config.imageId.slice(7)
                    || !validPreflight(await container.preflight(), config.maxDatabaseAgeHours)) throw Error();
                pool = new Pool({ connectionString: config.databaseUrl, max: 2,
                    connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000 });
                // Never log raw dependency errors, including asynchronous pool errors.
                pool.on('error', () => {});
                const client = createClient(config.storageUrl, config.storageKey,
                    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
                        global: { fetch: createStorageUploadFetch({ supabaseInternalUrl: config.storageUrl }) } });
                // DOCX conversion runs only with a separately configured converter image. The adapter
                // is built here without touching Docker; its preflight happens inside the DOCX execution.
                // Preflight BEFORE the claim: only a proven converter lets the queue hand out DOCX tasks.
                // Missing image, failed preflight or a durable block all mean PDF-only (the DOCX task stays pending).
                let docx = null;
                if (config.converterImageId && config.mode !== 'container') {
                    try {
                        const converter = createConverter({ dockerPath: config.dockerPath, imageId: config.converterImageId,
                            tempRoot: config.tempRoot, maxDatabaseAgeHours: config.maxDatabaseAgeHours });
                        const tools = await converter.preflight();
                        if (tools && !tools.error && tools.imageId === config.converterImageId) {
                            docx = { converter, converterImageId: config.converterImageId, tools };
                        }
                    } catch { docx = null; }
                    // A converter preflight that left an uncertain container must stop everything, PDF included.
                    try { await createBlockStore({ tempRoot: config.tempRoot }).assertClear(); }
                    catch { blocked = true; throw Error(); }
                }
                const outcome = await processDocument({ queue: createQueue({ pool }), storage: createStorage(client),
                    tempRoot: config.tempRoot,
                    docx,
                    inspectionTools: { pdfCheckerPath: 'qpdf', clamavPath: 'clamscan',
                        runCommand: container.runCommand, version: container.version } });
                if (!['idle', 'limpo', 'rejeitado', 'falha_transitoria'].includes(outcome?.status)) throw Error();
                result = { status: outcome.status };
                // J04/A2: fila do acervo só quando a fila dos projetos está vazia e o contêiner segue limpo.
                // Mesmo inspetor PDF, bucket privado próprio, sem DOCX. Uma tarefa por execução no total.
                if (outcome.status === 'idle' && config.archiveBucket) {
                    try { await createBlockStore({ tempRoot: config.tempRoot }).assertClear(); }
                    catch { blocked = true; throw Error(); }
                    const archive = await processDocument({ queue: createArchiveQueue({ pool }),
                        storage: createStorage(client, { bucket: config.archiveBucket }), tempRoot: config.tempRoot, docx: null,
                        inspectionTools: { pdfCheckerPath: 'qpdf', clamavPath: 'clamscan',
                            runCommand: container.runCommand, version: container.version } });
                    if (!['idle', 'limpo', 'rejeitado', 'falha_transitoria'].includes(archive?.status)) throw Error();
                    result = { status: archive.status, ...(archive.status === 'idle' ? {} : { fila: 'acervo' }) };
                }
                // F1-B (074): fotos de orientador por último, só com as outras filas vazias, a fila ligada na configuração
                // e o contêiner limpo. Só o ClamAV (o mesmo inspetor e a mesma prévia de 24 h); uma tarefa por execução.
                if (result.status === 'idle' && config.advisorPhotos === true) {
                    try { await createBlockStore({ tempRoot: config.tempRoot }).assertClear(); }
                    catch { blocked = true; throw Error(); }
                    const photo = await processPhoto({ queue: createPhotoQueue({ pool }), tempRoot: config.tempRoot,
                        inspectionTools: { clamavPath: 'clamscan', runCommand: container.runCommand, version: container.version } });
                    if (!['idle', 'limpo', 'rejeitado', 'falha_transitoria'].includes(photo?.status)) throw Error();
                    result = { status: photo.status, ...(photo.status === 'idle' ? {} : { fila: 'fotos_orientadores' }) };
                }
                // F4-B (102): texto das versões por último, só com TODAS as filas de inspeção vazias, a fila ligada na
                // configuração (só no modo container) e o contêiner limpo. A prévia do ClamAV (24 h) já passou acima:
                // sem ela nada roda. A fila só entrega PDF já aprovado; o worker confere o hash antes de extrair.
                if (result.status === 'idle' && config.versionText === true && config.mode === 'container') {
                    try { await createBlockStore({ tempRoot: config.tempRoot }).assertClear(); }
                    catch { blocked = true; throw Error(); }
                    const text = await processText({ queue: createTextQueue({ pool }), storage: createStorage(client), tempRoot: config.tempRoot,
                        extractor: createTextExtractor({ tempRoot: config.tempRoot, ...config.textLimits }) });
                    if (!['idle', 'limpo', 'falha_transitoria'].includes(text?.status)) throw Error();
                    result = { status: text.status, ...(text.status === 'idle' ? {} : { fila: 'textos_versao' }) };
                }
                // A container left in an uncertain state during this run must surface as 'bloqueado'.
                try { await createBlockStore({ tempRoot: config.tempRoot }).assertClear(); }
                catch { result = { status: 'bloqueado' }; }
            } catch { result = { status: blocked ? 'bloqueado' : 'indisponivel' }; }
            finally {
                try { if (pool) await pool.end(); } catch { result = { status: 'indisponivel' }; }
                if (lock) {
                    try { await lock.close(); } catch { result = { status: 'indisponivel' }; }
                    try { await fs.unlink(lockPath); } catch { result = { status: 'indisponivel' }; }
                }
            }
            return result;
        }
    };
}

module.exports = { createRuntime };
