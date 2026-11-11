'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { validateWorkerTempAcl } = require('../src/infra/document-worker-temp-acl');
const { validateWorkerTempRoot } = require('../src/document-worker-config');
const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');

const currentSid = 'S-1-5-21-123-456-789-1001';
const rule = { sid: currentSid, type: 0, rights: 2032127, inheritance: 3, propagation: 0, inherited: false };
const valid = () => ({ currentSid, ownerSid: currentSid, canonical: true, daclPresent: true, rules: [{ ...rule }] });
const check = value => validateWorkerTempAcl('synthetic-path', { platform: 'win32', probe: async () => JSON.stringify(value) });

test('Windows temp ACL permits current user, SYSTEM and Administrators, including private inheritance', async () => {
    for (const inherited of [false, true]) {
        const acl = valid();
        acl.rules = [currentSid, 'S-1-5-18', 'S-1-5-32-544'].map(sid => ({ ...rule, sid, inherited }));
        await check(acl);
    }
});

test('Windows temp ACL fails closed for broad, missing, denied, malformed and noncanonical access', async () => {
    const invalid = [null, {}, { ...valid(), ownerSid: 'S-1-5-18' }, { ...valid(), canonical: false },
        { ...valid(), daclPresent: false }, { ...valid(), rules: [] }, { ...valid(), rules: null },
        ...['S-1-1-0', 'S-1-5-32-545', 'S-1-5-11', 'S-1-5-21-100-200-300-400'].map(sid =>
            ({ ...valid(), rules: [{ ...rule }, { ...rule, sid }] })),
        ...[{ type: 1 }, { rights: 1179785 }, { rights: -1 }, { rights: 2147483648 },
            { inheritance: 4 }, { propagation: 4 }, { inherited: null }, { sid: null }, { type: 'Allow' },
            { propagation: 2 }, { propagation: 1 }, { inheritance: 0 }].map(change => ({ ...valid(), rules: [{ ...rule, ...change }] }))];
    for (const acl of invalid) await assert.rejects(check(acl), { message: 'document_worker_temp_acl_invalid' });
});

test('Windows temp ACL probe failures and invalid output disclose no paths or native details', async () => {
    for (const probe of [async () => { throw new Error('synthetic private native error'); },
        async () => '{invalid', async () => 'x'.repeat(65537), async () => null]) {
        await assert.rejects(validateWorkerTempAcl('synthetic-private-path', { platform: 'win32', probe }),
            error => error.message === 'document_worker_temp_acl_invalid'
                && !error.stack.includes('synthetic-private'));
    }
    await validateWorkerTempAcl('unused', { platform: 'linux', probe: () => { throw Error('must not probe'); } });
});

test('real Windows ACL accepts a private new directory and rejects added Users access',
    { skip: process.platform !== 'win32' }, async t => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-acl-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        await secureTestTempRoot(root);
        assert.equal(await validateWorkerTempRoot(root), root);
        await secureTestTempRoot(root, { broaden: true });
        await assert.rejects(validateWorkerTempRoot(root), { message: 'document_worker_temp_acl_invalid' });
    });

test('real Windows ACL probe fails closed when native executable is unavailable',
    { skip: process.platform !== 'win32', concurrency: false }, async () => {
        const prior = process.env.SystemRoot;
        process.env.SystemRoot = 'C:\\sgtca-nonexistent-synthetic-systemroot';
        try {
            await assert.rejects(validateWorkerTempAcl('synthetic-private-path'),
                { message: 'document_worker_temp_acl_invalid' });
        } finally { process.env.SystemRoot = prior; }
    });
