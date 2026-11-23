'use strict';
// Opção B (implantação de teste, 11/11/2026): worker dentro do contêiner do inspetor, sem Docker.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { loadDocumentWorkerConfig } = require('../src/document-worker-config');
const { createLocalDocumentInspection, LIMITS } = require('../src/infra/document-inspection-local');
const { loop, intervalSeconds } = require('../scripts/document-worker-loop.cjs');
const { main: reconcile } = require('../scripts/reconcile-document-blocks.cjs');
const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');

const IMAGE = `sha256:${'b'.repeat(64)}`;
async function tempRoot(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-local-'));
    await fs.chmod(root, 0o700); await secureTestTempRoot(root);
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    return root;
}
const baseEnv = root => ({ DOCUMENT_WORKER_MODE: 'container', DOCUMENT_WORKER_DATABASE_URL: 'postgresql://document_login:synthetic@172.29.0.11:5432/postgres',
    DOCUMENT_WORKER_STORAGE_URL: 'http://172.29.0.10:8000', DOCUMENT_WORKER_STORAGE_KEY: 'synthetic', DOCUMENT_WORKER_TEMP_ROOT: root, DOCUMENT_WORKER_IMAGE_ID: IMAGE });

test('config modo container: IP privado literal, sem Docker e sem conversor DOCX', { skip: process.platform === 'win32' }, async t => {
    const root = await tempRoot(t);
    const c = await loadDocumentWorkerConfig(baseEnv(root));
    assert.equal(c.mode, 'container'); assert.equal(c.dockerPath, null); assert.equal(c.converterImageId, null);
    const bad = async (extra, label) => assert.rejects(loadDocumentWorkerConfig({ ...baseEnv(root), ...extra }), { message: 'document_worker_configuration_invalid' }, label);
    await bad({ DOCUMENT_WORKER_DOCKER_PATH: '/usr/bin/docker' }, 'caminho do Docker proibido');
    await bad({ DOCUMENT_WORKER_CONVERTER_IMAGE_ID: `sha256:${'c'.repeat(64)}` }, 'DOCX desligado');
    await bad({ DOCUMENT_WORKER_DATABASE_URL: 'postgresql://document_login:synthetic@sgtca-db:5432/postgres' }, 'nome DNS não, só IP literal');
    await bad({ DOCUMENT_WORKER_DATABASE_URL: 'postgresql://document_login:synthetic@8.8.8.8:5432/postgres' }, 'IP público não');
    await bad({ DOCUMENT_WORKER_DATABASE_URL: 'postgresql://sgtca_owner:synthetic@172.29.0.11:5432/postgres' }, 'papel proibido');
    await bad({ DOCUMENT_WORKER_MODE: 'outro' }, 'modo inválido');
    // modo docker continua exigindo loopback
    await assert.rejects(loadDocumentWorkerConfig({ ...baseEnv(root), DOCUMENT_WORKER_MODE: 'docker', DOCUMENT_WORKER_DOCKER_PATH: '/nao/existe/docker' }));
});

test('inspetor local: preflight valida evidência e prazo; varredura só qpdf/clamscan com argumentos fixos e prlimit', { skip: process.platform !== 'linux' }, async t => {
    const root = await tempRoot(t);
    const calls = [];
    let info = { schemaVersion: 1, qpdfVersion: '12.2.0', clamavVersion: '1.4.6', databaseVersion: 28170, databaseTimestamp: new Date(Date.now() - 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z') };
    let scan = { code: 0, stdout: '' };
    const execute = async (exe, args, opts) => { calls.push({ exe, args, opts }); return args.includes('/usr/local/bin/sgtca-inspector-info') ? { code: 0, stdout: JSON.stringify(info) } : scan; };
    const insp = createLocalDocumentInspection({ imageId: IMAGE, tempRoot: root, execute });
    assert.equal(insp.version, 'b'.repeat(64));
    const dir = path.join(root, 'job'); await fs.mkdir(dir, { mode: 0o700 });
    const file = path.join(dir, 'doc.pdf'); await fs.writeFile(file, '%PDF-1.7', { mode: 0o600 });
    assert.deepEqual(await insp.runCommand('clamscan', ['--no-summary', '--infected', file]), { error: 'preflight_required' }, 'sem preflight não varre');
    assert.equal((await insp.preflight()).databaseVersion, 28170);
    assert.deepEqual(calls[0].args, [...LIMITS, '--', '/usr/local/bin/sgtca-inspector-info']); assert.equal(calls[0].exe, '/usr/bin/prlimit');
    assert.equal(calls[0].opts.shell, false); assert.deepEqual(Object.keys(calls[0].opts.env).sort(), ['LANG', 'LC_ALL', 'PATH', 'TZ']);
    const r = await insp.runCommand('clamscan', ['--no-summary', '--infected', file]);
    assert.equal(r.code, 0);
    const last = calls.at(-1).args;
    assert.equal(last[last.indexOf('--') + 1], '/usr/bin/clamscan'); assert.ok(last.includes('--fail-if-cvd-older-than=1')); assert.equal(last.at(-1), await fs.realpath(file));
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600, 'permissão restaurada');
    scan = { code: 1, stdout: 'doc.pdf: Eicar FOUND' }; assert.equal((await insp.runCommand('clamscan', ['--no-summary', '--infected', file])).code, 1, 'infectado chega ao classificador');
    scan = { code: 2 }; assert.ok((await insp.runCommand('clamscan', ['--no-summary', '--infected', file])).error, 'erro do clamscan não vira "limpo"');
    scan = { error: 'process_signal' }; assert.ok((await insp.runCommand('qpdf', ['--json=2', '--json-stream-data=none', '--json-key=qpdf', file])).error);
    for (const [tool, args] of [['sh', ['-c', 'x']], ['clamscan', ['--infected', file]], ['qpdf', ['--json=2', '--json-stream-data=none', '--json-key=qpdf', '/etc/passwd']],
        ['clamscan', ['--no-summary', '--infected', path.join(root, '..', 'fora.pdf')]]]) {
        assert.ok((await insp.runCommand(tool, args)).error, `${tool} ${args.join(' ')}`);
    }
    const link = path.join(dir, 'link.pdf'); await fs.symlink(file, link);
    assert.deepEqual(await insp.runCommand('clamscan', ['--no-summary', '--infected', link]), { error: 'invalid_inspector_file' });
    // assinaturas velhas: preflight falha e nada é varrido
    info = { ...info, databaseTimestamp: new Date(Date.now() - 25 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z') };
    assert.deepEqual(await insp.preflight(), { error: 'invalid_inspector_evidence' });
    assert.deepEqual(await insp.runCommand('clamscan', ['--no-summary', '--infected', file]), { error: 'preflight_required' });
    info = { ...info, databaseTimestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), clamavVersion: '1.4.5' };
    assert.deepEqual(await insp.preflight(), { error: 'invalid_inspector_evidence' }, 'ClamAV sem a correção não serve');
    assert.throws(() => createLocalDocumentInspection({ imageId: 'x', tempRoot: root, execute }));
});

test('laço do worker: intervalo, aceleração após processar, espera longa após falha, para no sinal', async () => {
    const statuses = ['limpo', 'idle', 'indisponivel', 'bloqueado'];
    const waits = []; const out = [];
    const runtime = { async run() { return { status: statuses.shift() || 'idle' }; } };
    let acc = 0; const sleep = async ms => { acc += ms; };
    const env = { DOCUMENT_WORKER_INTERVAL_SECONDS: '10', DOCUMENT_WORKER_BACKOFF_SECONDS: '60' };
    const n = await loop({ env, runtime, stdout: { write: l => out.push(JSON.parse(l)) }, sleep: async ms => { waits.push(ms); await sleep(ms); }, maxCycles: 4 });
    assert.equal(n, 4);
    assert.deepEqual(out.map(o => o.status), ['limpo', 'idle', 'indisponivel', 'bloqueado']);
    assert.ok(out.every(o => Object.keys(o).sort().join() === 'at,status'));
    assert.equal(acc, (1 + 10 + 60) * 1000, 'limpo=1s, idle=10s, falha=60s; último ciclo não espera');
    const signal = { stopped: false };
    const n2 = await loop({ env, runtime: { async run() { signal.stopped = true; return { status: 'idle' }; } }, stdout: { write() {} }, sleep: async () => {}, signal });
    assert.equal(n2, 1);
    const weird = []; await loop({ env, runtime: { async run() { throw new Error('postgres://segredo'); } }, stdout: { write: l => weird.push(l) }, sleep: async () => {}, maxCycles: 1 });
    assert.doesNotMatch(weird[0], /segredo/); assert.equal(JSON.parse(weird[0]).status, 'indisponivel');
    assert.throws(() => intervalSeconds({ X: '1' }, 'X', 30, 5, 3600)); assert.equal(intervalSeconds({}, 'X', 30, 5, 3600), 30);
});

test('F4-R2 (M-1) laço do worker: ritmo configurável depois de cada extração de texto; inspeção segue acelerada', async () => {
    const results = [{ status: 'limpo', fila: 'textos_versao' }, { status: 'limpo', fila: 'projetos' }, { status: 'limpo', fila: 'textos_versao' }, { status: 'idle' }];
    const run = async env => {
        const queue = results.map(r => ({ ...r }));
        let acc = 0;
        const out = [];
        await loop({ env, runtime: { async run() { return queue.shift(); } }, stdout: { write: l => out.push(JSON.parse(l)) },
            sleep: async ms => { acc += ms; }, maxCycles: 4 });
        assert.ok(out.every(o => Object.keys(o).sort().join() === 'at,status'), 'a saída não ganha campos');
        return acc;
    };
    assert.equal(await run({}), (10 + 1 + 10) * 1000, 'padrão: 10 s depois de cada extração, 1 s depois de uma inspeção');
    assert.equal(await run({ DOCUMENT_WORKER_TEXT_PAUSE_SECONDS: '120' }), (120 + 1 + 120) * 1000);
    for (const bad of ['0', '3601', 'dez', '-1'])
        await assert.rejects(loop({ env: { DOCUMENT_WORKER_TEXT_PAUSE_SECONDS: bad }, runtime: { async run() { return { status: 'idle' }; } },
            stdout: { write() {} }, sleep: async () => {}, maxCycles: 1 }), /intervalo_invalido/, bad);
});

test('reconciliação: não se aplica no modo container (não há contêiner por arquivo)', async () => {
    const lines = [];
    const code = await reconcile({ argv: [], stdout: { write: l => lines.push(JSON.parse(l)) }, loadConfig: async () => ({ mode: 'container', tempRoot: '/tmp/x' }),
        createStore: () => { throw new Error('não deveria tocar no armazenamento de bloqueios'); } });
    assert.equal(code, 0); assert.deepEqual(lines, [{ status: 'nao_aplicavel', mode: 'container' }]);
});

test('runtime: no modo container usa o inspetor local, nunca o adaptador Docker nem o conversor', { skip: process.platform === 'win32' }, async t => {
    const { createRuntime } = require('../src/document-worker-runtime');
    const root = await tempRoot(t);
    const used = [];
    const ts = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const local = { version: 'b'.repeat(64), runCommand: async () => ({ code: 0 }),
        preflight: async () => ({ schemaVersion: 1, qpdfVersion: '12.2.0', clamavVersion: '1.4.6', databaseVersion: 1, databaseTimestamp: ts }) };
    const runtime = createRuntime({
        Pool: class { on() {} async end() {} }, createClient: () => ({}),
        loadConfig: async () => ({ mode: 'container', tempRoot: root, imageId: IMAGE, maxDatabaseAgeHours: 24, converterImageId: null, archiveBucket: null,
            databaseUrl: 'postgresql://x:y@172.29.0.11/postgres', storageUrl: 'http://172.29.0.10:8000', storageKey: 'k' }),
        createLocal: opts => { used.push(['local', opts.imageId]); return local; },
        createContainer: () => { used.push(['docker']); throw new Error('Docker não pode ser usado'); },
        createConverter: () => { used.push(['converter']); throw new Error('DOCX desligado'); },
        createQueue: () => ({}), createStorage: () => ({}),
        processDocument: async ({ inspectionTools, docx }) => { used.push(['process', inspectionTools.version, docx]); return { status: 'idle' }; },
    });
    assert.deepEqual(await runtime.run({}), { status: 'idle' });
    assert.deepEqual(used, [['local', IMAGE], ['process', 'b'.repeat(64), null]]);
});
