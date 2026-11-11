'use strict';
// DOCX sintetico minimo (ZIP/OOXML compacto) para testes; nao e um documento real.
const { deflateRawSync } = require('node:zlib');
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
function syntheticDocx(text = 'sintetico') { return zip([...base, { name: 'word/media.txt', data: text }]); }
module.exports = { zip, syntheticDocx };
