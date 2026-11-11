'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { inspectPdfFile, runCommand, MAX_FILE_BYTES } = require('../src/document-inspection');

async function withFile(bytes, callback) {
    const dir = await mkdtemp(path.join(tmpdir(), 'sgtca-inspect-'));
    const filePath = path.join(dir, 'document.pdf');
    try {
        await writeFile(filePath, bytes);
        return await callback(filePath, createHash('sha256').update(bytes).digest('hex'));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

const valid = Buffer.from('%PDF-1.7\nsynthetic fixture');
const cleanPdf = { code: 0, stdout: JSON.stringify({ qpdf: [{ jsonversion: 2 }, { 'obj:1 0 R': { value: { '/Type': '/Catalog' } } }] }) };
const cleanAv = { code: 0, stdout: '' };
function fakeRunner(pdf = cleanPdf, av = cleanAv) {
    const calls = [];
    return {
        calls,
        runner: async (exe, args) => {
            calls.push({ exe, args });
            return exe === 'qpdf' ? pdf : av;
        }
    };
}

test('approves only after structural JSON and antivirus succeed', async () => withFile(valid, async (filePath, expectedSha256) => {
    const { runner, calls } = fakeRunner();
    const result = await inspectPdfFile({ filePath, expectedSha256, pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: runner });
    assert.equal(result.outcome, 'clean');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args.slice(0, 3), ['--json=2', '--json-stream-data=none', '--json-key=qpdf']);
}));

test('missing tool, timeout, and malformed checker output remain blocked', async () => withFile(valid, async (filePath, expectedSha256) => {
    const base = { filePath, expectedSha256, pdfCheckerPath: 'qpdf', clamavPath: 'clamscan' };
    assert.equal((await inspectPdfFile({ ...base, clamavPath: '' })).outcome, 'transient');
    assert.equal((await inspectPdfFile({ ...base, runCommand: fakeRunner({ error: 'timeout' }).runner })).outcome, 'transient');
    assert.equal((await inspectPdfFile({ ...base, runCommand: fakeRunner({ code: 0, stdout: 'not JSON' }).runner })).outcome, 'transient');
    assert.equal((await inspectPdfFile({ ...base, runCommand: fakeRunner({ code: 0, stdout: JSON.stringify({ objects: {} }) }).runner })).outcome, 'transient');
    assert.equal((await inspectPdfFile({ ...base, runCommand: fakeRunner(cleanPdf, { error: 'spawn' }).runner })).outcome, 'transient');
}));

test('invalid PDF, active action, and malware are rejected', async () => withFile(valid, async (filePath, expectedSha256) => {
    const base = { filePath, expectedSha256, pdfCheckerPath: 'qpdf', clamavPath: 'clamscan' };
    assert.equal((await inspectPdfFile({ ...base, runCommand: fakeRunner({ code: 2, stdout: '' }).runner })).reason, 'invalid_pdf');
    const active = { code: 0, stdout: JSON.stringify({ qpdf: [{ jsonversion: 2 }, { catalog: { value: { '/OpenAction': '2 0 R' } } }] }) };
    const activeRun = fakeRunner(active);
    assert.equal((await inspectPdfFile({ ...base, runCommand: activeRun.runner })).reason, 'active_pdf');
    assert.equal(activeRun.calls.length, 1);
    assert.equal((await inspectPdfFile({ ...base, runCommand: fakeRunner(cleanPdf, { code: 1, stdout: '' }).runner })).reason, 'malware');
    assert.equal((await inspectPdfFile({ ...base, runCommand: fakeRunner(cleanPdf, { code: 2, stdout: '' }).runner })).outcome, 'transient');
}));

test('hash mismatch and oversize never invoke tools', async () => {
    await withFile(valid, async (filePath) => {
        const run = fakeRunner();
        assert.equal((await inspectPdfFile({ filePath, expectedSha256: '0'.repeat(64), pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: run.runner })).reason, 'hash_mismatch');
        assert.equal(run.calls.length, 0);
    });
    await withFile(Buffer.alloc(MAX_FILE_BYTES + 1), async (filePath, expectedSha256) => {
        const run = fakeRunner();
        assert.equal((await inspectPdfFile({ filePath, expectedSha256, pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: run.runner })).reason, 'oversize');
        assert.equal(run.calls.length, 0);
    });
});

test('child process does not inherit application secrets', async () => {
    process.env.SGTCA_INSPECTION_TEST_SECRET = 'secret';
    try {
        const result = await runCommand(process.execPath, ['-e', 'process.stdout.write(String(process.env.SGTCA_INSPECTION_TEST_SECRET))']);
        assert.equal(result.code, 0);
        assert.equal(result.stdout, 'undefined');
    } finally {
        delete process.env.SGTCA_INSPECTION_TEST_SECRET;
    }
});

test('subprocess output cap blocks excessive output', async () => {
    const result = await runCommand(process.execPath, ['-e', 'process.stdout.write("a".repeat(50000))'], { maxOutputBytes: 1024 });
    assert.equal(result.error, 'output_limit');
});

// Regra de /OpenAction: apenas destino explícito para página, no catálogo.
function openActionPdf({ openAction, catalog = {}, page = { '/Type': '/Page' }, catalogType = '/Catalog', action = { '/S': '/GoTo' } }) {
    const body = { '/Type': catalogType, '/Pages': '2 0 R', ...(openAction === undefined ? {} : { '/OpenAction': openAction }), ...catalog };
    return { code: 0, stdout: JSON.stringify({ qpdf: [{ jsonversion: 2 }, {
        'obj:1 0 R': { value: page },
        'obj:2 0 R': { value: { '/Type': '/Pages', '/Kids': ['1 0 R'], '/Count': 1 } },
        'obj:3 0 R': { value: action },
        'obj:4 0 R': { value: body },
        trailer: { value: { '/Root': '4 0 R' } }
    }] }) };
}

test('catalog /OpenAction accepts only explicit view destinations to a page', async () => withFile(valid, async (filePath, expectedSha256) => {
    const base = { filePath, expectedSha256, pdfCheckerPath: 'qpdf', clamavPath: 'clamscan' };
    const outcome = async (spec) => (await inspectPdfFile({ ...base, runCommand: fakeRunner(openActionPdf(spec)).runner }));
    for (const openAction of [['1 0 R', '/XYZ', null, null, 0], ['1 0 R', '/Fit'], ['1 0 R', '/FitB'], ['1 0 R', '/FitH', 10.5],
        ['1 0 R', '/FitV', null], ['1 0 R', '/FitBH', 0], ['1 0 R', '/FitBV', 0], ['1 0 R', '/FitR', 0, 0, 10, 10]]) {
        assert.equal((await outcome({ openAction })).outcome, 'clean', JSON.stringify(openAction));
    }
    const rejected = [
        { openAction: { '/S': '/JavaScript', '/JS': 'app.alert(1)' } },
        { openAction: '3 0 R' },
        { openAction: '3 0 R', action: { '/S': '/JavaScript', '/JS': 'x' } },
        { openAction: '(texto)' }, { openAction: 'destino' },
        { openAction: ['1 0 R', '/XYZ', null, 0] }, { openAction: ['1 0 R', '/Fit', 0] }, { openAction: ['1 0 R', '/FitR', 0, 0, 10] },
        { openAction: ['1 0 R', '/XYZ', null, null, 'x'] }, { openAction: ['1 0 R', '/XYZ', null, null, true] },
        { openAction: ['1 0 R', '/Bogus'] }, { openAction: ['1 0 R'] }, { openAction: [] },
        { openAction: ['1 0 Z', '/Fit'] }, { openAction: ['9 0 R', '/Fit'] }, { openAction: ['3 0 R', '/Fit'] },
        { openAction: ['1 0 R', '/Fit'], page: { '/Type': '/Pages' } },
        { openAction: ['1 0 R', '/Fit'], catalogType: '/Pages' },
        { openAction: ['1 0 R', '/Fit'], catalog: { '/AA': { '/O': '3 0 R' } } },
        { openAction: ['1 0 R', '/Fit'], catalog: { '/Names': { '/JavaScript': '3 0 R' } } },
        { openAction: ['1 0 R', '/Fit'], catalog: { '/URI': 'x' } },
        { openAction: ['1 0 R', '/Fit'], page: { '/Type': '/Page', '/OpenAction': ['1 0 R', '/Fit'] } }
    ];
    for (const spec of rejected) {
        const result = await outcome(spec);
        assert.equal(result.reason, 'active_pdf', JSON.stringify(spec));
    }
    assert.equal((await outcome({})).outcome, 'clean');
}));

test('real qpdf JSON keeps the LibreOffice-style catalog destination accepted (skipped without qpdf)', async (t) => {
    const { spawnSync } = require('node:child_process');
    const qpdf = ['/usr/bin/qpdf', '/usr/local/bin/qpdf'].find((p) => require('node:fs').existsSync(p));
    if (!qpdf) return t.skip('qpdf indisponível');
    const build = (catalogExtra) => {
        const objects = ['<< /Type /Catalog /Pages 2 0 R ' + catalogExtra + ' >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
            '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'];
        let pdf = '%PDF-1.4\n'; const offsets = [];
        objects.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
        const xref = pdf.length;
        pdf += `xref\n0 4\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
        return pdf;
    };
    for (const [extra, expected] of [['/OpenAction [3 0 R /XYZ null null 0]', 'clean'], ['', 'clean'],
        ['/OpenAction << /S /JavaScript /JS (x) >>', 'active_pdf'], ['/OpenAction 3 0 R', 'active_pdf'],
        ['/OpenAction [3 0 R /XYZ null null 0] /AA << >>', 'active_pdf']]) {
        await withFile(Buffer.from(build(extra), 'latin1'), async (filePath, expectedSha256) => {
            const json = spawnSync(qpdf, ['--json=2', '--json-stream-data=none', '--json-key=qpdf', filePath], { encoding: 'utf8' });
            assert.equal(json.status, 0);
            const result = await inspectPdfFile({ filePath, expectedSha256, pdfCheckerPath: 'qpdf', clamavPath: 'clamscan',
                runCommand: fakeRunner({ code: 0, stdout: json.stdout }).runner });
            assert.equal(result.outcome === 'clean' ? 'clean' : result.reason, expected, extra);
        });
    }
});
