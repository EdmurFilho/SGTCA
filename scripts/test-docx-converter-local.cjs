'use strict';
// Manual, synthetic-only real-container rehearsal of the isolated DOCX converter and the independent
// PDF inspection of its output. No dotenv, database, Storage, credentials or real documents.
// Usage: node scripts/test-docx-converter-local.cjs <docker-path> <converter-image-id> <inspector-image-id> [report.json] [samples-dir]
// samples-dir (optional): every *.docx in it is converted and inspected; a name starting with 'aceitar-' must be converted clean,
// 'recusar-' must be rejected, any other name is only reported. Use SYNTHETIC documents only (no student data).
// SGTCA_IMAGES_OFFICIAL=1 declares the images are the official ones (signed ClamAV base): the synthetic marker case is then skipped.
// The report records the image IDs and the tool/signature evidence returned by preflight. An image built
// from infrastructure/document-conversion/synthetic-test is NOT antimalware evidence (unsigned marker DB).
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { crc32 } = require('node:zlib');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { performance } = require('node:perf_hooks');
const { createDocumentConversionContainer } = require('../src/infra/document-conversion-container');
const { createDocumentInspectionContainer } = require('../src/infra/document-inspection-container');
const { secureTestTempRoot } = require('../tests/helpers/document-worker-private-temp');
const { inspectPdfFile } = require('../src/document-inspection');
const exec = promisify(execFile);

const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function zip(parts) {
    const files = [], central = [];
    let offset = 0;
    for (const [name, value] of Object.entries(parts)) {
        const data = Buffer.from(value), nameBytes = Buffer.from(name), crc = crc32(data);
        const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
        const header = Buffer.alloc(46); header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(20, 6);
        header.writeUInt32LE(crc, 16); header.writeUInt32LE(data.length, 20); header.writeUInt32LE(data.length, 24); header.writeUInt16LE(nameBytes.length, 28); header.writeUInt32LE(offset, 42);
        files.push(local, nameBytes, data); central.push(header, nameBytes);
        offset += 30 + nameBytes.length + data.length;
    }
    const directory = Buffer.concat(central), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...files, directory, end]);
}
function docx(body, extra = {}) {
    return zip({
        '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
        '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}" Target="word/document.xml"/></Relationships>`,
        'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${WORD}"><w:body>${body}</w:body></w:document>`,
        ...extra
    });
}
const p = text => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const portuguese = Array.from({ length: 40 }, (_, i) => p(`Parágrafo ${i + 1}: orientação sintética com acentuação — ação, coração, avaliação, ç, ã, õ, é.`)).join('')
    + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + p('Segunda página do documento sintético.');

async function main() {
    const [dockerPath, converterImage, inspectorImage, reportPath, samplesDir] = process.argv.slice(2);
    const official = process.env.SGTCA_IMAGES_OFFICIAL === '1';
    assert.ok(path.isAbsolute(dockerPath || '')); assert.match(converterImage || '', /^sha256:[a-f0-9]{64}$/); assert.match(inspectorImage || '', /^sha256:[a-f0-9]{64}$/);
    const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
    const docker = async args => (await exec(dockerPath, ['--host', host, ...args], { shell: false, windowsHide: true, timeout: 30000, maxBuffer: 1 << 20 })).stdout.trim();
    const report = { scope: 'synthetic-local-docx-conversion-real-container', imagesOfficial: official, platform: process.platform, converterImage, inspectorImage, cases: [], limitations: [
        'Synthetic DOCX fixtures only; no real documents, database, Storage or deployment.',
        'If either image was built from infrastructure/document-conversion/synthetic-test, ClamAV used an UNSIGNED single-marker database and a fabricated --version line: NOT antimalware evidence.',
        'Memory/OOM and orphan-process escape were not forced in this rehearsal.'
    ] };
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-docx-real-'));
    await fs.chmod(root, 0o700);
    await secureTestTempRoot(root); // Windows: restrict ACL like the production temp root; no-op elsewhere
    try {
        const converter = createDocumentConversionContainer({ dockerPath, imageId: converterImage, tempRoot: root });
        const inspector = createDocumentInspectionContainer({ dockerPath, imageId: inspectorImage, tempRoot: root });
        const info = await converter.preflight(); assert.equal(info.error, undefined, 'converter preflight: ' + info.error);
        report.converterEvidence = info;
        const inspectorInfo = await inspector.preflight(); assert.equal(inspectorInfo.error, undefined, 'inspector preflight: ' + inspectorInfo.error);
        report.inspectorEvidence = inspectorInfo;
        const cases = [
            ['portuguese', docx(portuguese), 'clean'],
            ['macro_vba', docx(p('Macro'), { 'word/vbaProject.bin': 'x' }), 'rejected:conteudo_ativo'],
            ['external_relationship', docx(p('Externo'), { 'word/_rels/document.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="x" TargetMode="External" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.invalid/x"/></Relationships>` }), 'rejected:conteudo_ativo'],
            ['field_instruction', docx('<w:p><w:r><w:instrText>INCLUDETEXT "x"</w:instrText></w:r></w:p>'), 'rejected:conteudo_ativo'],
            ['xml_entity', zip({ '[Content_Types].xml': `<Types xmlns="${CT}"/>`, '_rels/.rels': '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>', 'word/document.xml': '<a/>' }), 'rejected:estrutura_invalida'],
            ['not_zip', Buffer.from('não é um arquivo zip'), 'rejected:estrutura_invalida'],
            ...(official ? [] : [['scanner_marker', docx(p('SGTCATESTSIGNATUREONLY')), 'rejected:malware']]),
            ['timeout_budget', docx(portuguese), 'timeout', 11000]
        ];
        for (const [name, bytes, expected, timeoutMs = 240000] of cases) {
            if (!converter || (await converter.preflight()).error) throw Error('preflight_lost_' + name);
            const file = path.join(root, `${randomUUID()}.docx`);
            await fs.writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
            const sha = createHash('sha256').update(bytes).digest('hex');
            const start = performance.now();
            const result = await converter.convert({ inputPath: file, expectedHash: sha, timeoutMs });
            const entry = { name, expected, elapsedMs: Math.round(performance.now() - start) };
            if (result.error) entry.error = result.error;
            else { entry.outcome = result.header.outcome; entry.reason = result.header.reason; entry.pages = result.header.pages; entry.pdfBytes = result.header.outputSize ?? 0; }
            if (expected === 'clean') {
                assert.equal(entry.outcome, 'clean', JSON.stringify(entry));
                const pdf = await fs.readFile(result.outputPath);
                assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
                assert.equal(createHash('sha256').update(pdf).digest('hex'), result.header.outputSha256);
                entry.pages >= 2 || assert.fail('expected at least two pages');
                // Independent inspection: separate inspector container, separate preflight, PDF only.
                const independent = await inspectPdfFile({ filePath: result.outputPath, expectedSha256: result.header.outputSha256,
                    pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: inspector.runCommand });
                entry.independentInspection = { outcome: independent.outcome, reason: independent.reason };
                assert.equal(independent.outcome, 'clean', JSON.stringify(independent));
                const tampered = Buffer.from(pdf); tampered[Math.floor(tampered.length / 2)] ^= 1;
                const tamperedFile = path.join(root, `${randomUUID()}.pdf`); await fs.writeFile(tamperedFile, tampered, { mode: 0o600, flag: 'wx' });
                const mismatch = await inspectPdfFile({ filePath: tamperedFile, expectedSha256: result.header.outputSha256, pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: inspector.runCommand });
                entry.tamperedOutputInspection = mismatch.outcome + ':' + mismatch.reason; assert.notEqual(mismatch.outcome, 'clean');
                await fs.unlink(tamperedFile); await fs.unlink(result.outputPath);
            } else if (expected === 'timeout') {
                assert.equal(entry.error, 'conversion_timeout_or_cancelled', JSON.stringify(entry));
            } else {
                const [outcome, reason] = expected.split(':');
                assert.equal(entry.outcome, outcome, JSON.stringify(entry)); assert.equal(entry.reason, reason, JSON.stringify(entry)); assert.equal(entry.pdfBytes || 0, 0);
            }
            assert.equal(await docker(['container', 'ls', '--all', '--filter', 'name=^/sgtca-', '--format', '{{.Names}}']), '', 'containers left after ' + name);
            await fs.unlink(file);
            report.cases.push(entry);
        }
        const hashCase = path.join(root, `${randomUUID()}.docx`); await fs.writeFile(hashCase, docx(p('hash')), { mode: 0o600, flag: 'wx' });
        const hashResult = await converter.convert({ inputPath: hashCase, expectedHash: 'f'.repeat(64), timeoutMs: 60000 });
        assert.equal(hashResult.error, 'conversion_failed'); report.cases.push({ name: 'expected_hash_mismatch', error: hashResult.error, launched: false });
        await fs.unlink(hashCase);
        const left = (await fs.readdir(root)).filter(n => n !== '.sgtca-blocks');
        assert.deepEqual(left, []); await fs.access(path.join(root, '.sgtca-blocks')).then(() => assert.fail('durable block left behind'), () => {});
        if (samplesDir) {
            // Realistic synthetic documents (Word/LibreOffice/Google Docs): every file is converted and independently inspected.
            report.samples = [];
            const names = (await fs.readdir(samplesDir)).filter(n => n.toLowerCase().endsWith('.docx')).sort();
            for (const name of names) {
                const bytes = await fs.readFile(path.join(samplesDir, name));
                const expected = name.startsWith('aceitar-') ? 'clean' : name.startsWith('recusar-') ? 'rejected' : 'report';
                const entry = { name, expected, bytes: bytes.length };
                const file = path.join(root, `${randomUUID()}.docx`);
                await fs.writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
                const start = performance.now();
                const result = await converter.convert({ inputPath: file, expectedHash: createHash('sha256').update(bytes).digest('hex'), timeoutMs: 240000 });
                entry.elapsedMs = Math.round(performance.now() - start);
                if (result.error) entry.error = result.error;
                else {
                    entry.outcome = result.header.outcome; entry.reason = result.header.reason; entry.pages = result.header.pages;
                    if (result.header.outcome === 'clean') {
                        const independent = await inspectPdfFile({ filePath: result.outputPath, expectedSha256: result.header.outputSha256,
                            pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: inspector.runCommand });
                        entry.independentInspection = `${independent.outcome}:${independent.reason}`;
                        await fs.unlink(result.outputPath);
                    }
                }
                const actual = entry.outcome === 'clean' && entry.independentInspection?.startsWith('clean') ? 'clean' : entry.outcome === 'rejected' ? 'rejected' : 'other';
                entry.match = expected === 'report' ? null : actual === expected;
                await fs.unlink(file);
                report.samples.push(entry);
            }
            report.sampleMismatches = report.samples.filter(e => e.match === false).length;
            assert.equal(report.sampleMismatches, 0, 'sample expectations violated: ' + report.samples.filter(e => e.match === false).map(e => e.name).join(', '));
        }
        report.ok = true;
    } catch (error) { report.ok = false; report.error = String(error.message).slice(0, 400); process.exitCode = 1; }
    finally {
        report.completedAt = new Date().toISOString();
        await fs.rm(root, { recursive: true, force: true }).catch(() => {});
        const text = JSON.stringify(report, null, 2);
        if (reportPath) await fs.writeFile(reportPath, text); console.log(text);
    }
}
main();
