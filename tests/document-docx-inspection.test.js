'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { deflateRawSync } = require('node:zlib');
const { inspectDocxBuffer } = require('../src/document-docx-inspection');

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const value of bytes) { crc ^= value; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    return (crc ^ 0xffffffff) >>> 0;
}
function zip(entries) {
    const locals = [], dirs = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const data = Buffer.from(entry.data);
        const compressed = entry.deflate ? deflateRawSync(data) : data;
        const method = entry.deflate ? 8 : 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(entry.flags || 0, 6);
        local.writeUInt16LE(method, 8); local.writeUInt32LE(crc32(data), 14);
        local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, compressed);
        const dir = Buffer.alloc(46);
        dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(entry.flags || 0, 8);
        dir.writeUInt16LE(method, 10); dir.writeUInt32LE(crc32(data), 16);
        dir.writeUInt32LE(compressed.length, 20); dir.writeUInt32LE(data.length, 24);
        dir.writeUInt16LE(name.length, 28); dir.writeUInt32LE(offset, 42);
        dirs.push(dir, name);
        offset += local.length + name.length + compressed.length;
    }
    const directory = Buffer.concat(dirs);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}
const base = [
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: '_rels/.rels', data: '<Relationships/>' },
    { name: 'word/document.xml', data: '<w:document xmlns:w="urn:test"><w:body/></w:document>' },
];

test('accepts only as structural preflight a compact synthetic OOXML ZIP', () => {
    const result = inspectDocxBuffer(zip(base));
    assert.equal(result.safe, true);
    assert.equal(result.entries, 3);
});
test('rejects malformed, incomplete and oversized ZIP', () => {
    assert.equal(inspectDocxBuffer(Buffer.from('PK\x03\x04')).safe, false);
    assert.equal(inspectDocxBuffer(zip(base.slice(0, 2))).safe, false);
    assert.equal(inspectDocxBuffer(Buffer.alloc(15 * 1024 * 1024 + 1)).safe, false);
});
test('rejects traversal, duplicate case-folded names, encryption and hidden prefix', () => {
    for (const entries of [
        [...base, { name: 'word/../secret.xml', data: '<x/>' }],
        [...base, { name: 'WORD/DOCUMENT.XML', data: '<x/>' }],
        base.map((entry, index) => index === 2 ? { ...entry, flags: 1 } : entry),
        base.map((entry, index) => index === 2 ? { ...entry, flags: 8 } : entry),
    ]) assert.equal(inspectDocxBuffer(zip(entries)).safe, false);
    assert.equal(inspectDocxBuffer(Buffer.concat([Buffer.from('junk'), zip(base)])).safe, false);
});
test('rejects CRC mismatch, local header mismatch, excessive expansion and ZIP bomb', () => {
    const corrupt = zip(base); corrupt[42] ^= 1;
    assert.equal(inspectDocxBuffer(corrupt).safe, false);
    const mismatch = zip(base); mismatch.writeUInt16LE(8, 8);
    assert.equal(inspectDocxBuffer(mismatch).safe, false);
    assert.equal(inspectDocxBuffer(zip([...base, { name: 'word/huge.xml', data: 'a'.repeat(2 * 1024 * 1024), deflate: true }])).safe, false);
});
test('rejects active and external components, DTD and invalid UTF-8', () => {
    for (const entry of [
        { name: 'word/vbaProject.bin', data: 'macro' },
        { name: 'word/activeX/activeX1.xml', data: '<x/>' },
        { name: 'word/embeddings/a.dat', data: 'object' },
        { name: 'word/_rels/document.xml.rels', data: '<Relationships><Relationship TargetMode="External" Target="https://example.test"/></Relationships>' },
        { name: 'word/other.xml', data: '<!DOCTYPE x [<!ENTITY y SYSTEM "file:///etc/passwd">]><x/>' },
        { name: 'word/other.xml', data: Buffer.from([0xff]) },
    ]) assert.equal(inspectDocxBuffer(zip([...base, entry])).safe, false, entry.name);
});
