'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { loadDocumentWorkerConfig } = require('../src/document-worker-config');
const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');

async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-config-'));
    await fs.chmod(root, 0o700);
    await secureTestTempRoot(root);
    const docker = path.join(root, process.platform === 'win32' ? 'docker.exe' : 'docker');
    await fs.writeFile(docker, 'synthetic executable, never run', { mode: 0o700 });
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    return { DOCUMENT_WORKER_DATABASE_URL: 'postgresql://document_login:synthetic@127.0.0.1/synthetic',
        DOCUMENT_WORKER_STORAGE_URL: 'https://storage.example.test', DOCUMENT_WORKER_STORAGE_KEY: 'synthetic',
        DOCUMENT_WORKER_TEMP_ROOT: root, DOCUMENT_WORKER_DOCKER_PATH: docker,
        DOCUMENT_WORKER_IMAGE_ID: `sha256:${'a'.repeat(64)}` };
}

test('worker configuration uses explicit worker variables and defaults', async t => {
    const env = await fixture(t);
    const config = await loadDocumentWorkerConfig({ ...env, DATABASE_URL: 'ignored', SUPABASE_SERVICE_ROLE_KEY: 'ignored' });
    assert.equal(config.maxDatabaseAgeHours, 24);
    assert.equal(config.databaseUrl, env.DOCUMENT_WORKER_DATABASE_URL);
    await assert.rejects(loadDocumentWorkerConfig({ DATABASE_URL: env.DOCUMENT_WORKER_DATABASE_URL }),
        { message: 'document_worker_configuration_invalid' });
});

test('invalid URLs, administrative login, GUC options and malformed bounds fail without values', async t => {
    const env = await fixture(t);
    const invalid = [
        ['DOCUMENT_WORKER_DATABASE_URL', 'postgresql://postgres:secret@localhost/db'],
        ['DOCUMENT_WORKER_DATABASE_URL', 'postgresql://login:secret@localhost/db?options=-crole=postgres'],
        ['DOCUMENT_WORKER_DATABASE_URL', 'postgresql://login:secret@localhost/db#secret'],
        ['DOCUMENT_WORKER_DATABASE_URL', 'https://login:secret@localhost/db'],
        ['DOCUMENT_WORKER_STORAGE_URL', 'http://storage.example.test'],
        ['DOCUMENT_WORKER_STORAGE_URL', 'http://172.32.0.1'],
        ['DOCUMENT_WORKER_STORAGE_URL', 'http://2130706433'],
        ['DOCUMENT_WORKER_STORAGE_URL', 'http://0x7f000001'],
        ['DOCUMENT_WORKER_STORAGE_URL', 'https://secret@storage.example.test'],
        ['DOCUMENT_WORKER_STORAGE_URL', 'https://storage.example.test?key=secret'],
        ['DOCUMENT_WORKER_STORAGE_KEY', ''],
        ['DOCUMENT_WORKER_IMAGE_ID', 'latest'],
        ['DOCUMENT_WORKER_DB_MAX_AGE_HOURS', '49'],
        ['DOCUMENT_WORKER_DB_MAX_AGE_HOURS', '24x'],
        ['DOCUMENT_WORKER_DB_MAX_AGE_HOURS', '0'],
        ['DOCUMENT_WORKER_TEMP_ROOT', './relative'],
        ['DOCUMENT_WORKER_DOCKER_PATH', process.execPath],
    ];
    for (const [key, value] of invalid) {
        await assert.rejects(loadDocumentWorkerConfig({ ...env, [key]: value }),
            error => error.message === 'document_worker_configuration_invalid', key);
    }
});

test('HTTP storage is restricted to literal private IPv4 or loopback', async t => {
    const env = await fixture(t);
    for (const host of ['localhost', '127.0.0.1', '[::1]', '10.1.2.3', '172.16.0.1', '192.168.1.5']) {
        assert.ok(await loadDocumentWorkerConfig({ ...env, DOCUMENT_WORKER_STORAGE_URL: `http://${host}:8000` }));
    }
});

test('database accepts only literal canonical loopback hosts for local development', async t => {
    const env = await fixture(t);
    for (const host of ['localhost', '127.0.0.1', '127.1.2.3', '127.255.255.254', '[::1]']) {
        const config = await loadDocumentWorkerConfig({ ...env,
            DOCUMENT_WORKER_DATABASE_URL: `postgresql://document_login:synthetic@${host}:5432/synthetic` });
        assert.equal(config.maxDatabaseAgeHours, 24);
    }
    const rejectedHosts = ['database.example.test', '10.0.0.1', '172.16.0.1', '192.168.1.1',
        '8.8.8.8', '[2001:db8::1]', '[::ffff:127.0.0.1]', 'localhost.example.test', 'localhost.',
        '2130706433', '0x7f000001', '0177.0.0.1', '127.1', '127.00.0.1', '%31%32%37.0.0.1'];
    for (let index = 0; index < rejectedHosts.length; index++) {
        await assert.rejects(loadDocumentWorkerConfig({ ...env,
            DOCUMENT_WORKER_DATABASE_URL: `postgresql://document_login:synthetic-private-password@${rejectedHosts[index]}:5432/synthetic` }),
        error => error.message === 'document_worker_configuration_invalid'
            && !String(error.stack).includes('synthetic-private-password'), `host case ${index}`);
    }
});

test('private root cannot be a symbolic link or traverse a linked ancestor', async t => {
    const env = await fixture(t);
    const link = path.join(env.DOCUMENT_WORKER_TEMP_ROOT, 'link');
    await fs.symlink(env.DOCUMENT_WORKER_TEMP_ROOT, link, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(loadDocumentWorkerConfig({ ...env, DOCUMENT_WORKER_TEMP_ROOT: link }));
    if (process.platform !== 'win32') {
        await fs.chmod(env.DOCUMENT_WORKER_TEMP_ROOT, 0o755);
        await assert.rejects(loadDocumentWorkerConfig(env));
    }
});

test('converter image is optional, canonical and distinct from the inspector image', async t => {
    const env = await fixture(t);
    assert.equal((await loadDocumentWorkerConfig(env)).converterImageId, null);
    assert.equal((await loadDocumentWorkerConfig({ ...env, DOCUMENT_WORKER_CONVERTER_IMAGE_ID: '' })).converterImageId, null);
    const converter = `sha256:${'b'.repeat(64)}`;
    assert.equal((await loadDocumentWorkerConfig({ ...env, DOCUMENT_WORKER_CONVERTER_IMAGE_ID: converter })).converterImageId, converter);
    for (const value of ['latest', 'sha256:ABC', `sha256:${'b'.repeat(63)}`, ` ${converter}`, env.DOCUMENT_WORKER_IMAGE_ID]) {
        await assert.rejects(loadDocumentWorkerConfig({ ...env, DOCUMENT_WORKER_CONVERTER_IMAGE_ID: value }),
            error => error.message === 'document_worker_configuration_invalid', value);
    }
});

test('bucket do acervo: padrão acervo-tca; nome inválido ou igual ao dos projetos é recusado', async t => {
    const env = await fixture(t);
    assert.equal((await loadDocumentWorkerConfig(env)).archiveBucket, 'acervo-tca');
    assert.equal((await loadDocumentWorkerConfig({ ...env, DOCUMENT_WORKER_ARCHIVE_BUCKET: 'acervo-escola' })).archiveBucket, 'acervo-escola');
    for (const value of ['documentos-tca', 'A B', 'x']) {
        await assert.rejects(loadDocumentWorkerConfig({ ...env, DOCUMENT_WORKER_ARCHIVE_BUCKET: value }), { message: 'document_worker_configuration_invalid' });
    }
});
