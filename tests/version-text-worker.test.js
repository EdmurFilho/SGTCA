'use strict';
// F4-B (102): extração do texto das versões no worker de documentos. O banco é simulado aqui; a prova SQL (fila só com
// versões já aprovadas, posse, hash, grants e comparação) está em database/tests/version-text-compare-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { processOneVersionText } = require('../src/version-text-worker');
const { createLocalTextExtractor, parseExtraction, executeWithMemoryLimit, processTreeMemoryKb } = require('../src/infra/version-text-extractor');
const { createVersionTextWorkerPostgresQueue } = require('../src/infra/document-worker-postgres');
const { loadDocumentWorkerConfig } = require('../src/document-worker-config');
const { syntheticPdf, inflatedBombPdf } = require('./helpers/synthetic-pdf.cjs');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const PDF_A = syntheticPdf([['Introducao ao trabalho.', 'Segunda linha do texto.'], ['Pagina dois: conclusao.']]);
const PDF_SCAN = syntheticPdf([[], []]);

function privateRoot(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sgtca-texto-teste-'));
    fs.chmodSync(root, 0o700);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}
function task(bytes, extra = {}) {
    const id_projeto = randomUUID(), id_versao = randomUUID();
    return { id_versao, id_projeto, chave_original: `${id_projeto}/${id_versao}/original.pdf`, sha256_original: sha(bytes),
        tamanho_original: String(bytes.length), posse: randomUUID(), tentativa: 1, ...extra };
}
async function run({ claim, bytes, extractor, root }) {
    const finished = [];
    const opened = [];
    const out = await processOneVersionText({ tempRoot: root,
        queue: { claim: async () => claim, finish: async c => { finished.push(c); return c.resultado; } },
        storage: { openReadStream: async (key, options) => { opened.push([key, options.deadlineMs]); return Readable.from([bytes]); } },
        extractor: { maxChars: 300000, maxPages: 500, ...extractor } });
    return { out, finished, opened };
}

test('F4-B worker: fila vazia = ocioso, sem baixar nada', async t => {
    const root = privateRoot(t);
    const { out, finished, opened } = await run({ claim: null, bytes: PDF_A, root, extractor: { extract: async () => assert.fail() } });
    assert.deepEqual(out, { status: 'idle' }); assert.deepEqual(finished, []); assert.deepEqual(opened, []);
});

test('F4-B worker: bytes diferentes do hash inspecionado nunca chegam ao extrator (falhou/hash_divergente)', async t => {
    const root = privateRoot(t);
    const claim = task(PDF_A);
    const outro = Buffer.concat([PDF_A, Buffer.from('\n% mudou\n')]);
    let called = 0;
    const { out, finished } = await run({ claim, bytes: outro, root, extractor: { extract: async () => { called++; return {}; } } });
    assert.equal(called, 0);
    assert.equal(out.status, 'limpo'); assert.equal(out.resultado, 'falhou');
    assert.deepEqual(finished[0], { id_versao: claim.id_versao, posse: claim.posse, resultado: 'falhou', sha256_observado: sha(outro),
        paginas: null, texto: null, motivo: 'hash_divergente' });
    assert.equal(fs.readdirSync(root).length, 0, 'arquivo temporário apagado');
});

test('F4-B worker: tamanho divergente, cabeçalho que não é PDF, erro de leitura e tempo esgotado', async t => {
    const root = privateRoot(t);
    const notPdf = Buffer.from('<html>não é pdf</html>');
    let r = await run({ claim: task(notPdf), bytes: notPdf, root, extractor: { extract: async () => assert.fail() } });
    assert.equal(r.finished[0].resultado, 'falhou'); assert.equal(r.finished[0].motivo, 'estrutura_invalida'); assert.equal(r.finished[0].sha256_observado, null);
    r = await run({ claim: task(PDF_A, { tamanho_original: String(PDF_A.length + 1) }), bytes: PDF_A, root, extractor: { extract: async () => assert.fail() } });
    assert.deepEqual([r.out.status, r.finished[0].resultado, r.finished[0].motivo], ['falha_transitoria', 'falha_transitoria', 'erro_leitura']);
    r = await run({ claim: task(PDF_A), bytes: PDF_A, root, extractor: { extract: async () => ({ error: 'timeout' }) } });
    assert.deepEqual([r.finished[0].resultado, r.finished[0].motivo, r.finished[0].sha256_observado], ['falha_transitoria', 'timeout', null]);
    r = await run({ claim: task(PDF_A), bytes: PDF_A, root, extractor: { extract: async () => { throw new Error('x'); } } });
    assert.equal(r.finished[0].motivo, 'erro_interno');
    // Resposta do extrator fora do contrato (texto acima do limite) não é aceita.
    r = await run({ claim: task(PDF_A), bytes: PDF_A, root, extractor: { maxChars: 10, extract: async () => ({ situacao: 'extraido', paginas: 1, texto: 'x'.repeat(11) }) } });
    assert.equal(r.finished[0].resultado, 'falha_transitoria');
    const failing = { openReadStream: async () => { throw new Error('storage'); } };
    const finished = [];
    await processOneVersionText({ tempRoot: root, storage: failing, extractor: { maxChars: 300000, maxPages: 500, extract: async () => assert.fail() },
        queue: { claim: async () => task(PDF_A), finish: async c => { finished.push(c); return c.resultado; } } });
    assert.equal(finished[0].motivo, 'erro_leitura');
    assert.equal(fs.readdirSync(root).length, 0);
    await assert.rejects(run({ claim: { ...task(PDF_A), chave_original: 'outro/caminho.pdf' }, bytes: PDF_A, root, extractor: { extract: async () => ({}) } }), /invalid_version_text_claim/);
});

test('F4-B extrator real (pdfjs-dist em subprocesso limitado): texto, PDF escaneado sem texto, limites e arquivo inválido', { skip: process.platform !== 'linux' || !fs.existsSync('/usr/bin/prlimit') }, async t => {
    const root = privateRoot(t);
    const make = (extra = {}) => createLocalTextExtractor({ tempRoot: root, maxChars: 300000, maxPages: 500, timeoutMs: 30000, maxMemoryMb: 256,
        nodePath: process.execPath, ...extra });
    const claim = task(PDF_A);
    let r = await run({ claim, bytes: PDF_A, root, extractor: make() });
    assert.equal(r.out.resultado, 'extraido');
    assert.equal(r.finished[0].paginas, 2);
    assert.equal(r.finished[0].texto, 'Introducao ao trabalho.\nSegunda linha do texto.\n\nPagina dois: conclusao.');
    assert.equal(r.finished[0].sha256_observado, claim.sha256_original);
    assert.deepEqual(r.opened, [[claim.chave_original, 15000]]);
    // Escaneado (só imagem): resultado próprio, sem erro.
    r = await run({ claim: task(PDF_SCAN), bytes: PDF_SCAN, root, extractor: make() });
    assert.deepEqual([r.out.status, r.finished[0].resultado, r.finished[0].paginas, r.finished[0].texto], ['limpo', 'sem_texto', 2, null]);
    // Limite de páginas e de caracteres.
    r = await run({ claim: task(PDF_A), bytes: PDF_A, root, extractor: make({ maxPages: 1 }) });
    assert.equal(r.finished[0].resultado, 'grande_demais');
    const longo = syntheticPdf([Array.from({ length: 40 }, (_, i) => `Linha ${i} ${'palavra '.repeat(40)}`)].concat(Array.from({ length: 10 }, () => Array.from({ length: 40 }, () => 'texto '.repeat(50)))));
    r = await run({ claim: task(longo), bytes: longo, root, extractor: make({ maxChars: 10000 }) });
    assert.equal(r.finished[0].resultado, 'grande_demais');
    // Cabeçalho de PDF com corpo inválido: o leitor recusa, sem quebrar o worker.
    const quebrado = Buffer.from('%PDF-1.7\nisto não é um pdf de verdade\n%%EOF\n', 'latin1');
    r = await run({ claim: task(quebrado), bytes: quebrado, root, extractor: make() });
    assert.ok(['falhou', 'sem_texto'].includes(r.finished[0].resultado), r.finished[0].resultado);
    // Tempo esgotado vira falha transitória.
    r = await run({ claim: task(PDF_A), bytes: PDF_A, root, extractor: make({ execute: async () => ({ error: 'timeout' }) }) });
    assert.deepEqual([r.finished[0].resultado, r.finished[0].motivo], ['falha_transitoria', 'timeout']);
    assert.equal(fs.readdirSync(root).length, 0, 'nenhum arquivo temporário sobra');
});

test('F4-B extrator: argumentos fixos (prlimit, heap, sem eval nem addons), arquivo fora da raiz recusado, saída estrita', { skip: process.platform !== 'linux' }, async t => {
    const root = privateRoot(t);
    const calls = [];
    const extractor = createLocalTextExtractor({ tempRoot: root, maxChars: 20000, maxPages: 7, timeoutMs: 9000, maxMemoryMb: 256, platform: 'linux',
        execute: async (exe, args, options) => { calls.push({ exe, args, options }); return { code: 0, stdout: '{"situacao":"sem_texto","paginas":3}\n' }; } });
    const dir = fs.mkdtempSync(path.join(root, 'x-'));
    const file = path.join(dir, 'a.pdf'); fs.writeFileSync(file, PDF_A, { mode: 0o600 });
    assert.deepEqual(await extractor.extract(file), { situacao: 'sem_texto', paginas: 3 });
    assert.equal(calls[0].exe, '/usr/bin/prlimit');
    assert.deepEqual(calls[0].args.slice(0, 4), ['--cpu=9', '--nproc=64', '--core=0', '--']);
    assert.deepEqual(calls[0].args.slice(5, 8), ['--max-old-space-size=128', '--disallow-code-generation-from-strings', '--no-addons']);
    assert.deepEqual(calls[0].args.slice(-3), [fs.realpathSync(file), '20000', '7']);
    assert.equal(calls[0].options.shell, false); assert.equal(calls[0].options.timeoutMs, 9000);
    // F4-R2 (B-1): heap em 50% do teto e corte da memória total em 80%.
    assert.equal(calls[0].options.memoryLimitKb, 204 * 1024);
    assert.deepEqual(Object.keys(calls[0].options.env).sort(), ['LANG', 'LC_ALL', 'PATH', 'TZ']);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'permissão restaurada');
    const fora = path.join(os.tmpdir(), `fora-${randomUUID()}.pdf`); fs.writeFileSync(fora, PDF_A); t.after(() => fs.rmSync(fora, { force: true }));
    assert.deepEqual(await extractor.extract(fora), { error: 'invalid_extractor_file' });
    assert.equal(calls.length, 1);
    for (const stdout of ['{"situacao":"extraido","paginas":1,"texto":"a","extra":1}\n', '{"situacao":"extraido","paginas":9,"texto":"a"}\n',
        '{"situacao":"falhou","motivo":"outro"}\n', '{"situacao":"sem_texto","paginas":1}\n{"situacao":"sem_texto","paginas":1}\n',
        '{"situacao":"extraido","paginas":1,"texto":"a\\u0000b"}\n', 'nada'])
        assert.throws(() => parseExtraction(stdout, { maxChars: 20000, maxPages: 7 }), stdout);
    assert.throws(() => createLocalTextExtractor({ tempRoot: root, maxChars: 500000, maxPages: 7, timeoutMs: 9000, maxMemoryMb: 256, platform: 'linux' }));
    assert.throws(() => createLocalTextExtractor({ tempRoot: root, maxChars: 20000, maxPages: 7, timeoutMs: 9000, maxMemoryMb: 256, platform: 'win32' }));
    assert.throws(() => createLocalTextExtractor({ tempRoot: root, maxChars: 20000, maxPages: 7, timeoutMs: 9000, maxMemoryMb: 255, platform: 'linux' }));
});

test('F4-R2 (B-1) vigia de memória: corta acima do limite, recusa sem /proc e reconhece falta de memória do V8', { skip: process.platform !== 'linux' }, async t => {
    // Corte pelo vigia: a medida falsa passa do limite e o processo (um sleep) é morto com SIGKILL.
    const started = Date.now();
    let run = await executeWithMemoryLimit('/bin/sleep', ['30'], { timeoutMs: 20000, maxOutputBytes: 100, memoryLimitKb: 1000, pollMs: 10, env: {} },
        { measure: () => 5000, procAvailable: () => true });
    assert.equal(run.error, 'memory_limit'); assert.equal(run.peakKb, 5000); assert.ok(Date.now() - started < 5000);
    // Sem /proc não há vigia: recusa sem rodar.
    run = await executeWithMemoryLimit('/bin/sleep', ['30'], { timeoutMs: 20000, maxOutputBytes: 100, memoryLimitKb: 1000, env: {} },
        { procAvailable: () => false });
    assert.deepEqual(run, { error: 'memory_watch_unavailable' });
    if (process.platform === 'linux' && fs.existsSync('/proc/self/status')) {
        assert.ok(processTreeMemoryKb(process.pid) > 1000, 'lê a memória do próprio processo');
        assert.equal(processTreeMemoryKb(2 ** 22 + 12345), null, 'processo inexistente');
    }
    // Falta de heap/ArrayBuffer do V8 também é definitiva (grande_demais), nunca falha transitória.
    const root = privateRoot(t);
    const dir = fs.mkdtempSync(path.join(root, 'x-'));
    const file = path.join(dir, 'a.pdf'); fs.writeFileSync(file, PDF_A, { mode: 0o600 });
    const oom = 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n';
    for (const answer of [{ error: 'memory_limit' }, { error: 'process_signal', signal: 'SIGABRT', stderrTail: oom }, { code: 134, stdout: '', stderrTail: oom }]) {
        const extractor = createLocalTextExtractor({ tempRoot: root, maxChars: 20000, maxPages: 7, timeoutMs: 9000, maxMemoryMb: 256, platform: 'linux',
            execute: async () => answer });
        assert.deepEqual(await extractor.extract(file), { situacao: 'grande_demais' }, JSON.stringify(answer));
    }
    const other = createLocalTextExtractor({ tempRoot: root, maxChars: 20000, maxPages: 7, timeoutMs: 9000, maxMemoryMb: 256, platform: 'linux',
        execute: async () => ({ error: 'process_signal', signal: 'SIGSEGV', stderrTail: 'outra coisa' }) });
    assert.deepEqual(await other.extract(file), { error: 'extractor_failure' });
});

test('F4-R2 (B-1) PDFs hostis da revisão (bombas de descompressão de 600 MB e 1,4 GB): grande_demais definitivo, pico abaixo do limite', { skip: process.platform !== 'linux' || !fs.existsSync('/usr/bin/prlimit') || !fs.existsSync('/proc/self/status') }, async t => {
    const root = privateRoot(t);
    const LIMIT_MB = 512;
    const make = () => createLocalTextExtractor({ tempRoot: root, maxChars: 300000, maxPages: 500, timeoutMs: 45000, maxMemoryMb: LIMIT_MB,
        nodePath: process.execPath });
    // Amostrador independente do vigia: o pico de RSS (VmHWM) de cada filho deste processo, a cada 5 ms.
    const sampleChildren = () => {
        let peak = 0;
        const timer = setInterval(() => {
            let tasks = [];
            try { tasks = fs.readdirSync('/proc/self/task'); } catch { return; }
            for (const tid of tasks) {
                let children = '';
                try { children = fs.readFileSync(`/proc/self/task/${tid}/children`, 'latin1'); } catch { continue; }
                for (const pid of children.split(/\s+/).filter(Boolean)) {
                    try { peak = Math.max(peak, Number(/VmHWM:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${pid}/status`, 'latin1'))?.[1] ?? 0)); } catch { /* saiu */ }
                }
            }
        }, 5);
        return () => { clearInterval(timer); return peak; };
    };
    for (const bytes of [600e6, 1.4e9]) {
        const bomb = inflatedBombPdf({ bytes });
        assert.ok(bomb.length < (bytes === 600e6 ? 700e3 : 1.5e6), `arquivo pequeno (${bomb.length} bytes)`);
        const stop = sampleChildren();
        const started = Date.now();
        const claim = task(bomb);
        const r = await run({ claim, bytes: bomb, root, extractor: make() });
        const peakKb = stop();
        const elapsed = Date.now() - started;
        assert.deepEqual([r.out.status, r.finished[0].resultado, r.finished[0].motivo], ['limpo', 'grande_demais', null], `bomba de ${bytes} bytes`);
        // Definitivo: leva o hash observado (o banco grava e a versão não volta à fila).
        assert.equal(r.finished[0].sha256_observado, claim.sha256_original);
        assert.ok(peakKb > 0 && peakKb < LIMIT_MB * 1024, `pico ${Math.round(peakKb / 1024)} MB abaixo do limite de ${LIMIT_MB} MB`);
        assert.ok(elapsed < 30000, `terminou em ${elapsed} ms`);
    }
    assert.equal(fs.readdirSync(root).length, 0, 'nenhum arquivo temporário sobra');
});

test('F4-B fila SQL do worker: conclusão validada antes do banco; o texto só vai na conclusão', async () => {
    const queries = [];
    const pool = { connect: async () => ({
        query: async (sql, params) => {
            queries.push([sql, params]);
            if (/FROM pg_catalog.pg_roles r/.test(sql)) return { rows: [{ rolcanlogin: true, original_role: true, distinct_login: true, worker_member: true,
                rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, api_member: false, owner_member: false,
                service_member: false, unexpected_role_member: false, public_create: false, database_create: false }] };
            if (/current_user = 'sgtca_document_worker'/.test(sql)) return { rows: [{ active: true, separate: true }] };
            if (/concluir_extracao_texto_versao/.test(sql)) return { rows: [{ resultado: params[2] }] };
            if (/reivindicar_extracao_texto_versao/.test(sql)) return { rows: [] };
            return { rows: [] };
        }, release() {} }) };
    const queue = createVersionTextWorkerPostgresQueue({ pool });
    assert.equal(await queue.claim(), null);
    const base = { id_versao: randomUUID(), posse: randomUUID(), sha256_observado: 'a'.repeat(64), paginas: 2, texto: 'Texto', motivo: null };
    assert.equal(await queue.finish({ ...base, resultado: 'extraido' }), 'extraido');
    const call = queries.find(([sql]) => /concluir_extracao_texto_versao/.test(sql));
    assert.deepEqual(call[1].slice(2), ['extraido', 'a'.repeat(64), 2, 'Texto', null]);
    for (const bad of [{ ...base, resultado: 'extraido', texto: '' }, { ...base, resultado: 'extraido', sha256_observado: null },
        { ...base, resultado: 'sem_texto' }, { ...base, resultado: 'falhou', texto: null, motivo: 'malware' },
        { ...base, resultado: 'falha_transitoria', texto: null, motivo: null }, { ...base, resultado: 'aprovado' }])
        await assert.rejects(queue.finish(bad), /version_text_completion_invalid/);
});

test('F4-B configuração do worker: desligada por padrão, só no modo container, limites com padrão e faixa', async t => {
    const root = privateRoot(t);
    const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');
    await secureTestTempRoot(root);
    const env = { DOCUMENT_WORKER_MODE: 'container', DOCUMENT_WORKER_DATABASE_URL: 'postgres://worker_login:x@172.29.0.10:5432/sgtca',
        DOCUMENT_WORKER_STORAGE_URL: 'http://172.29.0.11:8000', DOCUMENT_WORKER_STORAGE_KEY: 'k', DOCUMENT_WORKER_TEMP_ROOT: root,
        DOCUMENT_WORKER_IMAGE_ID: `sha256:${'a'.repeat(64)}` };
    let config;
    try { config = await loadDocumentWorkerConfig(env); } catch { t.skip('raiz temporária privada indisponível neste ambiente'); return; }
    assert.equal(config.versionText, false);
    assert.deepEqual(config.textLimits, { maxChars: 300000, maxPages: 500, timeoutMs: 45000, maxMemoryMb: 768 });
    const on = await loadDocumentWorkerConfig({ ...env, DOCUMENT_WORKER_VERSION_TEXT: '1', DOCUMENT_WORKER_TEXT_MAX_CHARS: '50000',
        DOCUMENT_WORKER_TEXT_TIMEOUT_SECONDS: '20' });
    assert.equal(on.versionText, true); assert.equal(on.textLimits.maxChars, 50000); assert.equal(on.textLimits.timeoutMs, 20000);
    for (const bad of [{ DOCUMENT_WORKER_VERSION_TEXT: 'sim' }, { DOCUMENT_WORKER_TEXT_MAX_CHARS: '400001' }, { DOCUMENT_WORKER_TEXT_MAX_CHARS: '9999' },
        { DOCUMENT_WORKER_TEXT_MAX_PAGES: '0' }, { DOCUMENT_WORKER_TEXT_TIMEOUT_SECONDS: '121' }, { DOCUMENT_WORKER_TEXT_MEMORY_MB: 'muito' },
        { DOCUMENT_WORKER_TEXT_MEMORY_MB: '255' }, { DOCUMENT_WORKER_TEXT_MEMORY_MB: '1537' }])
        await assert.rejects(loadDocumentWorkerConfig({ ...env, ...bad }), JSON.stringify(bad));
});

test('F4-B runtime: fila de texto por último, só com as outras vazias, ligada e no modo container', async t => {
    const { createRuntime } = require('../src/document-worker-runtime');
    const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');
    const tempRoot = privateRoot(t); await secureTestTempRoot(tempRoot);
    const imageId = `sha256:${'a'.repeat(64)}`;
    const info = { schemaVersion: 1, qpdfVersion: 'q', clamavVersion: 'c', databaseVersion: 1, databaseTimestamp: new Date().toISOString() };
    const make = ({ versionText, mode = 'container', statuses = ['idle', 'idle'], textStatus = 'limpo', preflight = info }) => {
        const calls = [];
        class Pool { on() {} async end() {} }
        return { calls, runtime: createRuntime({ Pool, createClient: () => ({}),
            loadConfig: async () => ({ mode, tempRoot, imageId, maxDatabaseAgeHours: 24, databaseUrl: 'd', storageUrl: 'http://127.0.0.1:1', storageKey: 'k',
                dockerPath: 'docker', archiveBucket: 'acervo-tca', advisorPhotos: true, versionText,
                textLimits: { maxChars: 300000, maxPages: 500, timeoutMs: 45000, maxMemoryMb: 384 } }),
            createLocal: () => ({ version: imageId.slice(7), preflight: async () => preflight, runCommand: async () => ({ code: 0 }) }),
            createContainer: () => ({ version: imageId.slice(7), preflight: async () => preflight, runCommand: async () => ({ code: 0 }) }),
            createQueue: () => ({ kind: 'projetos' }), createArchiveQueue: () => ({ kind: 'acervo' }), createStorage: () => ({}),
            processDocument: async ({ queue }) => { calls.push(queue.kind); return { status: statuses.shift() }; },
            createPhotoQueue: () => ({ kind: 'fotos' }), processPhoto: async () => { calls.push('fotos'); return { status: 'idle' }; },
            createTextQueue: () => ({ kind: 'textos' }), createTextExtractor: options => ({ options }),
            processText: async ({ queue, extractor }) => { calls.push([queue.kind, extractor.options.maxChars, extractor.options.tempRoot === tempRoot]); return { status: textStatus }; } }) };
    };
    const on = make({ versionText: true });
    assert.deepEqual(await on.runtime.run(), { status: 'limpo', fila: 'textos_versao' });
    assert.deepEqual(on.calls, ['projetos', 'acervo', 'fotos', ['textos', 300000, true]]);
    const off = make({ versionText: false });
    assert.deepEqual(await off.runtime.run(), { status: 'idle' }); assert.deepEqual(off.calls, ['projetos', 'acervo', 'fotos']);
    const busy = make({ versionText: true, statuses: ['limpo'] });
    assert.deepEqual(await busy.runtime.run(), { status: 'limpo' }); assert.deepEqual(busy.calls, ['projetos']);
    const docker = make({ versionText: true, mode: 'docker' });
    assert.deepEqual(await docker.runtime.run(), { status: 'idle' }); assert.ok(!docker.calls.some(Array.isArray));
    // Sem a prévia do ClamAV dentro das 24 h, nada roda (nem a fila de texto).
    const stale = make({ versionText: true, preflight: { ...info, databaseTimestamp: new Date(Date.now() - 25 * 3600000).toISOString() } });
    assert.deepEqual(await stale.runtime.run(), { status: 'indisponivel' }); assert.deepEqual(stale.calls, []);
    assert.deepEqual(await make({ versionText: true, textStatus: 'rejeitado' }).runtime.run(), { status: 'indisponivel' });
});

test('F4-B imagem do worker: o extrator entra pela lista explícita e nenhum pacote de sistema novo é instalado', () => {
    const dir = path.join(__dirname, '..', 'infrastructure', 'document-worker');
    const docker = fs.readFileSync(path.join(dir, 'Dockerfile'), 'utf8');
    const ignore = fs.readFileSync(path.join(dir, 'Dockerfile.dockerignore'), 'utf8').split(/\r?\n/);
    assert.ok(ignore.includes('!scripts/extract-pdf-text.mjs'));
    assert.match(docker, /COPY scripts\/process-document\.cjs scripts\/document-worker-loop\.cjs scripts\/extract-pdf-text\.mjs \.\/scripts\//);
    assert.match(docker, /install --no-install-recommends -y ca-certificates qpdf python3-minimal libstdc\+\+6 util-linux \\\n/);
    assert.doesNotMatch(docker, /poppler|pdftotext|tesseract/);
    assert.ok(require('../package.json').dependencies['pdfjs-dist'], 'pdfjs-dist já é dependência de produção');
});
