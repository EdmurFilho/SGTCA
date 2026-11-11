'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');
const { createProcessingBlockStore } = require('../src/infra/document-processing-block');
const R1 = 'sgtca-conversion-11111111-1111-4111-8111-111111111111';
const R2 = 'sgtca-conversion-22222222-2222-4222-8222-222222222222';

async function scope(fn) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-blocks-'));
    await fs.chmod(root, 0o700); await secureTestTempRoot(root);
    try { await fn(root, createProcessingBlockStore({ tempRoot: root }), path.join(root, '.sgtca-blocks')); }
    finally { await fs.rm(root, { recursive: true, force: true }); }
}
const denied = store => assert.rejects(store.assertClear(), { message: 'processing_blocked' });

test('missing directory is clear; begin creates 0700 dir and 0600 pending with minimal JSON', () => scope(async (root, store, dir) => {
    await store.assertClear();
    await store.begin(R1, 'conversao_docx');
    if (process.platform !== 'win32') {
        assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
        assert.equal((await fs.stat(path.join(dir, `${R1}.pending`))).mode & 0o777, 0o600);
    }
    const data = JSON.parse(await fs.readFile(path.join(dir, `${R1}.pending`), 'utf8'));
    assert.deepEqual(Object.keys(data).sort(), ['component', 'createdAt', 'resource', 'schema', 'state']);
    assert.deepEqual(await store.list(), [{ resource: R1, state: 'pending' }]);
    await denied(store);
    await store.confirmClean(R1);
    await store.assertClear();
    assert.deepEqual(await fs.readdir(root), []);
}));

test('begin rejects bad resource/component and duplicate', () => scope(async (_r, store) => {
    await assert.rejects(store.begin('../x', 'conversao_docx'));
    await assert.rejects(store.begin(R1, 'inspecao_pdf'));
    await assert.rejects(store.begin(R1, 'x'));
    await store.begin(R1, 'conversao_docx');
    await assert.rejects(store.begin(R1, 'conversao_docx'));
}));

test('markUncertain keeps pending, adds blocked; failure returns false and keeps pending', () => scope(async (_r, store, dir) => {
    await store.begin(R1, 'conversao_docx');
    assert.equal(await store.markUncertain(R1, 'limpeza_conteiner_incerta'), true);
    assert.deepEqual((await fs.readdir(dir)).sort(), [`${R1}.blocked`, `${R1}.pending`]);
    assert.equal(await store.markUncertain(R1, 'motivo_invalido'), false);
    await fs.rm(path.join(dir, `${R1}.blocked`));
    assert.equal(await store.markUncertain(R1, 'limpeza_conteiner_incerta'), true);
    assert.equal(await store.markUncertain(R1, 'limpeza_conteiner_incerta'), false); // wx: já existe
    assert.equal((await fs.readdir(dir)).includes(`${R1}.pending`), true);
}));

test('invalid names, contents, size, extra keys, symlink and unreadable directory all deny', async t => {
    const good = { schema: 1, resource: R1, component: 'conversao_docx', state: 'pending', createdAt: new Date().toISOString() };
    const cases = {
        'nome inválido': [ 'lixo.txt', JSON.stringify(good) ],
        'JSON inválido': [ `${R1}.pending`, '{nao json' ],
        'maior que 1KiB': [ `${R1}.pending`, JSON.stringify({ ...good, extra: 'x'.repeat(2000) }) ],
        'chave extra': [ `${R1}.pending`, JSON.stringify({ ...good, documento: 'a' }) ],
        'recurso divergente': [ `${R1}.pending`, JSON.stringify({ ...good, resource: R2 }) ],
        'estado divergente': [ `${R1}.pending`, JSON.stringify({ ...good, state: 'blocked' }) ],
        'componente divergente': [ `${R1}.pending`, JSON.stringify({ ...good, component: 'inspecao_pdf' }) ]
    };
    for (const [label, [name, content]] of Object.entries(cases)) await t.test(label, () => scope(async (_r, store, dir) => {
        await fs.mkdir(dir, { mode: 0o700 });
        await fs.writeFile(path.join(dir, name), content);
        await denied(store);
        await assert.rejects(store.list(), { message: 'processing_block_invalid' });
        await assert.rejects(store.reconcile({ isAbsent: async () => true, remove: async () => {} }), { message: 'processing_block_invalid' });
        assert.deepEqual(await fs.readdir(dir), [name]);
    }));
    await t.test('symlink como marcador', { skip: process.platform === 'win32' }, () => scope(async (root, store, dir) => {
        await fs.mkdir(dir, { mode: 0o700 });
        await fs.writeFile(path.join(root, 'alvo'), JSON.stringify(good));
        await fs.symlink(path.join(root, 'alvo'), path.join(dir, `${R1}.pending`));
        await denied(store);
        await assert.rejects(store.list(), { message: 'processing_block_invalid' });
    }));
    await t.test('diretório é symlink', { skip: process.platform === 'win32' }, () => scope(async (root, store, dir) => {
        await fs.mkdir(path.join(root, 'real'), { mode: 0o700 });
        await fs.symlink(path.join(root, 'real'), dir);
        await denied(store);
        await assert.rejects(store.begin(R1, 'conversao_docx'));
    }));
    await t.test('diretório substituído por arquivo', () => scope(async (_r, store, dir) => {
        await fs.writeFile(dir, 'x');
        await denied(store);
        await assert.rejects(store.begin(R1, 'conversao_docx'));
        assert.equal(await store.markUncertain(R1, 'limpeza_conteiner_incerta'), false);
    }));
    await t.test('diretório com permissões amplas', { skip: process.platform === 'win32' }, () => scope(async (_r, store, dir) => {
        await fs.mkdir(dir); await fs.chmod(dir, 0o755);
        await denied(store);
    }));
});

test('reconcile: still present keeps markers; absent moves (not deletes) and frees; mixed resources', () => scope(async (root, store, dir) => {
    await store.begin(R1, 'conversao_docx'); await store.begin(R2, 'conversao_docx');
    await store.markUncertain(R1, 'limpeza_conteiner_incerta');
    const removed = [];
    let result = await store.reconcile({ remove: async r => { removed.push(r); }, isAbsent: async () => false });
    assert.deepEqual(result, { resolved: [], remaining: [R1, R2] });
    assert.equal((await fs.readdir(dir)).length, 3);
    await denied(store);
    result = await store.reconcile({ remove: async () => {}, isAbsent: async r => r === R1 ? true : 'true',
        now: () => new Date('2026-01-02T03:04:05.678Z') });
    assert.deepEqual(result, { resolved: [R1], remaining: [R2] }); // true estrito
    const resolvedFiles = (await fs.readdir(path.join(root, '.sgtca-blocks-resolved'))).sort();
    assert.deepEqual(resolvedFiles, [`2026-01-02T03-04-05-678Z-${R1}.blocked`, `2026-01-02T03-04-05-678Z-${R1}.pending`]);
    assert.deepEqual(await fs.readdir(dir), [`${R2}.pending`]);
    result = await store.reconcile({ remove: async () => { throw Error('x'); }, isAbsent: async () => true });
    assert.deepEqual(result, { resolved: [R2], remaining: [] });
    await store.assertClear();
}));

test('reconcile script refuses while the worker lock exists and preserves lock and markers', () => scope(async (root, store, dir) => {
    const { main } = require('../scripts/reconcile-document-blocks.cjs');
    await store.begin(R1, 'conversao_docx');
    const lock = path.join(root, '.sgtca-document-worker.lock');
    await fs.writeFile(lock, '', { mode: 0o600, flag: 'wx' });
    const calls = [], out = [];
    const exec = (file, args, options, callback) => { calls.push(args); callback(null, ''); };
    const run = () => main({ argv: ['--confirm'], stdout: { write: v => out.push(JSON.parse(v)) },
        loadConfig: async () => ({ tempRoot: root, dockerPath: '/synthetic/docker' }), exec });
    assert.equal(await run(), 1);
    assert.deepEqual(out.at(-1), { error: 'reconciliacao_indisponivel' });
    assert.deepEqual(calls, []);
    await fs.access(lock); await fs.access(path.join(dir, `${R1}.pending`));
    await fs.unlink(lock);
    assert.equal(await run(), 0);
    assert.equal(out.at(-1).resolved.length, 1);
    assert.ok(calls.some(a => a.includes('rm')) && calls.some(a => a.includes('ls')));
    await assert.rejects(fs.access(lock));
    await store.assertClear();
}));
