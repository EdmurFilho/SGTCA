'use strict';
// Real-world DOCX (Word/LibreOffice/python-docx) fixtures plus programmatic negative cases for the ZIP/OPC filter.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { deflateRawSync } = require('node:zlib');
const { inspectDocxBuffer } = require('../src/document-docx-inspection');

const FIXTURES = path.join(__dirname, 'fixtures', 'docx-realistas');

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const value of bytes) { crc ^= value; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    return (crc ^ 0xffffffff) >>> 0;
}
const tlv = (id, size) => { const b = Buffer.alloc(4 + size); b.writeUInt16LE(id, 0); b.writeUInt16LE(size, 2); return b; };

// entry: name, data, deflate, flags, descriptor ('sig' | 'nosig'), descriptorTamper(fn), localZero, localExtra, centralExtra
function zip(entries) {
    const locals = [], dirs = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const data = Buffer.from(entry.data);
        const method = entry.deflate ? 8 : 0;
        const compressed = entry.deflate ? deflateRawSync(data) : data;
        const crc = crc32(data);
        const flags = (entry.flags || 0) | (entry.descriptor ? 8 : 0);
        const localExtra = entry.localExtra || Buffer.alloc(0);
        const centralExtra = entry.centralExtra || Buffer.alloc(0);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
        if (!(entry.descriptor && entry.localZero)) { local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); }
        local.writeUInt16LE(name.length, 26); local.writeUInt16LE(localExtra.length, 28);
        let descriptor = Buffer.alloc(0);
        if (entry.descriptor) {
            const fields = Buffer.alloc(12);
            fields.writeUInt32LE(crc, 0); fields.writeUInt32LE(compressed.length, 4); fields.writeUInt32LE(data.length, 8);
            if (entry.descriptorTamper) entry.descriptorTamper(fields);
            const signature = Buffer.alloc(4); signature.writeUInt32LE(entry.descriptorSignature ?? 0x08074b50, 0);
            descriptor = entry.descriptor === 'sig' ? Buffer.concat([signature, fields]) : fields;
        }
        locals.push(local, name, localExtra, compressed, descriptor);
        const dir = Buffer.alloc(46);
        dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(flags, 8); dir.writeUInt16LE(method, 10);
        dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(compressed.length, 20); dir.writeUInt32LE(data.length, 24);
        dir.writeUInt16LE(name.length, 28); dir.writeUInt16LE(centralExtra.length, 30); dir.writeUInt32LE(offset, 42);
        dirs.push(dir, name, centralExtra);
        offset += local.length + name.length + localExtra.length + compressed.length + descriptor.length;
    }
    const directory = Buffer.concat(dirs);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}

const ROOT_RELS = '<Relationships><Relationship Id="rId1" Type="x" Target="word/document.xml"/></Relationships>';
const base = [
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: '_rels/.rels', data: ROOT_RELS },
    { name: 'word/document.xml', data: '<w:document xmlns:w="urn:test"><w:body/></w:document>' },
];
const withEntry = (extra) => zip([...base, ...(Array.isArray(extra) ? extra : [extra])]);
const withDocEntry = (patch) => zip(base.map((entry, i) => (i === 2 ? { ...entry, ...patch } : entry)));
const accepted = (buffer, message) => assert.equal(inspectDocxBuffer(buffer).safe, true, message);
const refused = (buffer, message) => assert.equal(inspectDocxBuffer(buffer).safe, false, message);
const rels = (target, extraAttrs = '') => ({ name: 'word/_rels/document.xml.rels', data: `<Relationships><Relationship Id="r1" Type="x" ${extraAttrs} Target="${target}"/></Relationships>` });

test('real fixtures: aceitar-* accepted, recusar-* refused', () => {
    const files = fs.readdirSync(FIXTURES).filter(name => name.endsWith('.docx'));
    assert.ok(files.length >= 12);
    for (const file of files) {
        const result = inspectDocxBuffer(fs.readFileSync(path.join(FIXTURES, file)));
        if (file.startsWith('aceitar-')) assert.equal(result.safe, true, `${file}: ${result.reason}`);
        // Field instructions (instrText/fldSimple) are NOT inspected by this structural pre-filter; the Python
        // converter refuses them. The JS layer therefore accepts these fixtures by design.
        else if (file.startsWith('recusar-campo-')) assert.equal(result.safe, true, file);
        else if (file.startsWith('recusar-')) assert.equal(result.safe, false, file);
        else assert.fail(`unexpected fixture prefix: ${file}`);
    }
});

test('ZIP flags: deflate hint bits and UTF-8 accepted; encryption and other bits refused', () => {
    accepted(withDocEntry({ deflate: true, flags: 0x0002 }));
    accepted(withDocEntry({ deflate: true, flags: 0x0004 }));
    accepted(withDocEntry({ flags: 0x0800 }));
    for (const flags of [0x0001, 0x0010, 0x0020, 0x0040, 0x2000, 0x1000]) refused(withDocEntry({ flags }), `flags ${flags}`);
});

test('data descriptor: accepted with deflate (signature or not, zero or full local header)', () => {
    for (const descriptor of ['sig', 'nosig']) for (const localZero of [true, false]) {
        accepted(withDocEntry({ deflate: true, descriptor, localZero }), `${descriptor}/${localZero}`);
    }
    // LibreOffice style: bit 3 + UTF-8
    accepted(withDocEntry({ deflate: true, descriptor: 'sig', localZero: true, flags: 0x0800 }));
});

test('data descriptor: mismatch, wrong signature, truncated and method 0 refused', () => {
    refused(withDocEntry({ deflate: true, descriptor: 'sig', descriptorTamper: f => f.writeUInt32LE((f.readUInt32LE(0) + 1) >>> 0, 0) }), 'crc');
    refused(withDocEntry({ deflate: true, descriptor: 'sig', descriptorTamper: f => f.writeUInt32LE(f.readUInt32LE(4) + 1, 4) }), 'compressed');
    refused(withDocEntry({ deflate: true, descriptor: 'nosig', descriptorTamper: f => f.writeUInt32LE(f.readUInt32LE(8) + 1, 8) }), 'size');
    refused(withDocEntry({ deflate: true, descriptor: 'sig', descriptorSignature: 0x08074b51 }), 'wrong signature');
    refused(withDocEntry({ deflate: false, descriptor: 'sig', localZero: true }), 'bit 3 with stored method');
    refused(withDocEntry({ deflate: true, descriptor: 'sig', descriptorSignature: 0 }), 'zero signature');
});

test('extra fields: UT/ux/NTFS accepted, local and central may differ', () => {
    accepted(withDocEntry({ centralExtra: tlv(0x5455, 5), localExtra: tlv(0x5455, 9) }));
    accepted(withDocEntry({ centralExtra: Buffer.concat([tlv(0x5455, 5), tlv(0x7875, 11)]), localExtra: tlv(0x000a, 32) }));
    accepted(withDocEntry({ deflate: true, descriptor: 'sig', localZero: true, centralExtra: tlv(0x5455, 5), localExtra: tlv(0x7875, 11) }));
});

test('extra fields: ZIP64, unicode path, AES, unknown, truncated, trailing and oversized refused', () => {
    for (const id of [0x0001, 0x7075, 0x9901, 0x1234, 0x0000]) {
        refused(withDocEntry({ centralExtra: tlv(id, 8) }), `central ${id}`);
        refused(withDocEntry({ localExtra: tlv(id, 8) }), `local ${id}`);
    }
    const truncated = tlv(0x5455, 5).subarray(0, 6);
    refused(withDocEntry({ centralExtra: truncated }), 'central truncated');
    refused(withDocEntry({ localExtra: truncated }), 'local truncated');
    refused(withDocEntry({ centralExtra: Buffer.concat([tlv(0x5455, 5), Buffer.from([1, 2])]) }), 'central trailing');
    refused(withDocEntry({ localExtra: Buffer.concat([tlv(0x5455, 5), Buffer.from([1, 2, 3])]) }), 'local trailing');
    refused(withDocEntry({ centralExtra: tlv(0x000a, 125) }), 'central 129 bytes');
    refused(withDocEntry({ localExtra: tlv(0x000a, 125) }), 'local 129 bytes');
    accepted(withDocEntry({ centralExtra: tlv(0x000a, 124) }), 'exactly 128 bytes');
    refused(withDocEntry({ centralExtra: Buffer.concat([tlv(0x5455, 5), tlv(0x5455, 5)]) }), 'repeated id');
});

test('relationship targets: ".." inside the package accepted, escaping or missing refused', () => {
    accepted(withEntry([{ name: 'customXml/item1.xml', data: '<x/>' }, rels('../customXml/item1.xml')]));
    accepted(withEntry([{ name: 'word/styles.xml', data: '<x/>' }, rels('styles.xml')]));
    accepted(withEntry([{ name: 'word/styles.xml', data: '<x/>' }, rels('./styles.xml')]));
    accepted(withEntry([{ name: 'word/media/a.png', data: 'x' }, rels('media/../media/a.png')]));
    refused(withEntry([{ name: 'secret.xml', data: '<x/>' }, rels('../../secret.xml')]), 'escapes root from word/');
    accepted(withEntry([{ name: 'other.xml', data: '<x/>' }, rels('../other.xml')]), 'one level up stays inside the package');
    refused(zip([base[0], { name: '_rels/.rels', data: '<Relationships><Relationship Id="r" Type="x" Target="../word/document.xml"/></Relationships>' }, base[2]]), 'escapes from _rels/.rels');
    refused(withEntry(rels('../customXml/missing.xml')), 'missing entry');
    refused(withEntry(rels('missing.xml')), 'missing entry same folder');
    for (const target of ['/word/styles.xml', 'word\\styles.xml', 'http://x.test/a', 'styles.xml?x=1', 'styles.xml#a', 'a%2e%2e/b', 'a&amp;b', '', 'a//b']) {
        refused(withEntry([{ name: 'word/styles.xml', data: '<x/>' }, rels(target)]), `target ${target}`);
    }
});

test('external targets stay refused: TargetMode of any kind, hyperlinks', () => {
    refused(withEntry(rels('https://example.test/', 'TargetMode="External"')), 'external hyperlink');
    refused(withEntry([{ name: 'word/styles.xml', data: '<x/>' }, rels('styles.xml', 'TargetMode="Internal"')]), 'explicit Internal');
    refused(withEntry(rels('mailto:a@example.test', 'TargetMode="External"')), 'mailto');
    refused(withEntry(rels('file:///etc/passwd', 'TargetMode="External"')), 'file');
});

test('binary parts: only small printerSettings at the canonical path', () => {
    accepted(withEntry({ name: 'word/printerSettings/printerSettings1.bin', data: Buffer.alloc(3072, 7) }));
    accepted(withEntry({ name: 'word/printerSettings/printerSettings12.bin', data: Buffer.alloc(65536, 7) }));
    refused(withEntry({ name: 'word/printerSettings/printerSettings1.bin', data: Buffer.alloc(65537, 7) }), 'above 64 KiB');
    refused(withEntry({ name: 'word/other.bin', data: 'x' }), 'other .bin');
    refused(withEntry({ name: 'word/printerSettings/other.bin', data: 'x' }), 'wrong printer name');
    refused(withEntry({ name: 'word/printerSettings/printerSettings.bin', data: 'x' }), 'no number');
    refused(withEntry({ name: 'printerSettings/printerSettings1.bin', data: 'x' }), 'wrong folder');
    refused(withEntry({ name: 'word/printerSettings/printerSettings1.bin.exe', data: 'x' }), 'double extension');
    refused(withEntry({ name: 'word/printerSettings/printerSettings1.bin', data: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]) }), 'OLE signature');
    for (const name of ['word/vbaProject.bin', 'word/vbaProjectSignature.bin', 'word/embeddings/oleObject1.bin', 'word/a.exe', 'word/a.dll', 'word/a.js', 'word/a.vbs', 'word/a.ps1', 'word/a.swf', 'word/printerSettings/vbaProject.bin']) {
        refused(withEntry({ name, data: 'x' }), name);
    }
});

test('XML content: normal Microsoft markup accepted, DTD/entities and active references refused', () => {
    accepted(withEntry({ name: 'word/other.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:x xmlns:w="urn:test" xmlns:o="urn:schemas-microsoft-com:office:office"/>' }));
    refused(withEntry({ name: 'word/other.xml', data: '<!DOCTYPE x><x/>' }));
    refused(withEntry({ name: 'word/other.xml', data: '<x>&y;</x><!ENTITY y "z">' }));
    refused(withEntry({ name: 'word/other.xml', data: '<?xml-stylesheet href="x"?><x/>' }));
    refused(withEntry({ name: 'word/other.xml', data: '<o:OLEObject Type="Embed" ProgID="Word.Document" r:id="rId9"/>' }));
    refused(withEntry({ name: 'word/_rels/x.rels', data: '<Relationships><Relationship Id="a" Type="http://schemas.microsoft.com/office/2006/relationships/activeX" Target="activeX1.xml"/></Relationships>' }));
    refused(withEntry({ name: 'word/_rels/document.xml.rels', data: '<Relationships><Relationship Id="a" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="x.dotm"/></Relationships>' }));
});
