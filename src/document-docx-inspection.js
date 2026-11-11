'use strict';

// Conservative OOXML preflight. This is not an antivirus scan, XML schema
// validator, or authorization to publish/convert the document.
const fs = require('node:fs/promises');
const { inflateRawSync } = require('node:zlib');

const MAX_INPUT = 15 * 1024 * 1024;
const MAX_EXPANDED = 60 * 1024 * 1024;
const MAX_ENTRY = 15 * 1024 * 1024;
const MAX_ENTRIES = 1000;
const MAX_RATIO = 100;
const MAX_PRINTER_SETTINGS = 65536;
const MAX_EXTRA = 128;
// Closed lists: bits 1/2 are deflate level hints, bit 3 data descriptor, bit 11 UTF-8.
const ALLOWED_FLAGS = 0x0002 | 0x0004 | 0x0008 | 0x0800;
// Extra fields: Info-ZIP UT (timestamps), ux (uid/gid) and NTFS times only.
const ALLOWED_EXTRA_IDS = new Set([0x5455, 0x7875, 0x000a]);
const PRINTER_SETTINGS = /^word\/printerSettings\/printerSettings[0-9]+\.bin$/;
const decoder = new TextDecoder('utf-8', { fatal: true });

function fail(reason) { return { safe: false, approved: false, reason }; }
function crc32(bytes) {
    let crc = 0xffffffff;
    for (const value of bytes) {
        crc ^= value;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

// Well-formed TLVs only, IDs from the closed list, no repeats, <= MAX_EXTRA bytes.
function validExtra(buffer, start, length) {
    if (length > MAX_EXTRA) return false;
    const seen = new Set();
    let at = start;
    const end = start + length;
    while (at < end) {
        if (at + 4 > end) return false;
        const id = buffer.readUInt16LE(at);
        const size = buffer.readUInt16LE(at + 2);
        if (!ALLOWED_EXTRA_IDS.has(id) || seen.has(id) || at + 4 + size > end) return false;
        seen.add(id);
        at += 4 + size;
    }
    return at === end;
}

// OPC resolution: relative to the folder of the source part, must stay inside the package.
function resolveTarget(relsName, target) {
    if (!target || target.startsWith('/') || /[\\:&%?#]/.test(target)) return null;
    let base;
    if (relsName === '_rels/.rels') base = [];
    else {
        const parts = relsName.split('/');
        if (parts.length < 2 || parts[parts.length - 2] !== '_rels') return null;
        base = parts.slice(0, -2);
    }
    const stack = [...base];
    for (const part of target.split('/')) {
        if (part === '' ) return null;
        if (part === '.') continue;
        if (part === '..') { if (!stack.length) return null; stack.pop(); continue; }
        stack.push(part);
    }
    return stack.length ? stack.join('/') : null;
}

function inspectDocxBuffer(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > MAX_INPUT) return fail('input_size');
    try {
        const end = buffer.length;
        let eocd = -1;
        for (let at = end - 22; at >= Math.max(0, end - 22 - 65535); at--) {
            if (buffer.readUInt32LE(at) === 0x06054b50 && at + 22 + buffer.readUInt16LE(at + 20) === end) { eocd = at; break; }
        }
        if (eocd < 0 || buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0) return fail('zip_directory');
        const entries = buffer.readUInt16LE(eocd + 10);
        const countDisk = buffer.readUInt16LE(eocd + 8);
        const dirSize = buffer.readUInt32LE(eocd + 12);
        const dirOffset = buffer.readUInt32LE(eocd + 16);
        if (!entries || entries > MAX_ENTRIES || countDisk !== entries || dirSize === 0xffffffff || dirOffset === 0xffffffff || dirOffset + dirSize !== eocd) return fail('zip_directory');
        const names = new Set();
        const exactNames = new Set();
        const relationTargets = [];
        const ranges = [];
        let expanded = 0;
        let at = dirOffset;
        for (let i = 0; i < entries; i++) {
            if (at + 46 > eocd || buffer.readUInt32LE(at) !== 0x02014b50) return fail('zip_directory');
            const flags = buffer.readUInt16LE(at + 8);
            const method = buffer.readUInt16LE(at + 10);
            const checksum = buffer.readUInt32LE(at + 16);
            const compressed = buffer.readUInt32LE(at + 20);
            const size = buffer.readUInt32LE(at + 24);
            const nameLength = buffer.readUInt16LE(at + 28);
            const extraLength = buffer.readUInt16LE(at + 30);
            const commentLength = buffer.readUInt16LE(at + 32);
            const localOffset = buffer.readUInt32LE(at + 42);
            const next = at + 46 + nameLength + extraLength + commentLength;
            if (next > eocd || !nameLength || nameLength > 512 || localOffset === 0xffffffff || compressed === 0xffffffff || size === 0xffffffff) return fail('zip_directory');
            // Data descriptors (bit 3) only with deflate and are checked against the central directory below.
            const hasDescriptor = (flags & 0x0008) !== 0;
            if ((flags & ~ALLOWED_FLAGS) !== 0 || ![0, 8].includes(method) || (hasDescriptor && method !== 8)) return fail('zip_unsupported');
            // Refuse ZIP64, Unicode aliases, AES and unknown extra fields.
            if (!validExtra(buffer, at + 46 + nameLength, extraLength) || buffer.readUInt16LE(at + 36) !== 0 || buffer.readUInt16LE(at + 34) !== 0) return fail('zip_unsupported');
            const name = decoder.decode(buffer.subarray(at + 46, at + 46 + nameLength));
            if (Buffer.byteLength(name) !== nameLength || !/^[\x20-\x7e]+$/.test(name) || name.includes('\\') || name.includes(':') || name.startsWith('/') || name.includes('//') || name.split('/').some(p => p === '.' || p === '..') || name.endsWith('/')) return fail('entry_name');
            const lower = name.toLowerCase();
            if (names.has(lower)) return fail('duplicate_entry');
            names.add(lower);
            exactNames.add(name);
            if (size > MAX_ENTRY || (compressed === 0 && size !== 0) || (compressed > 0 && size / compressed > MAX_RATIO) || (expanded += size) > MAX_EXPANDED) return fail('expansion_limit');
            if (localOffset + 30 > dirOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) return fail('zip_local');
            const localFlags = buffer.readUInt16LE(localOffset + 6);
            const localMethod = buffer.readUInt16LE(localOffset + 8);
            const localNameLength = buffer.readUInt16LE(localOffset + 26);
            const localExtraLength = buffer.readUInt16LE(localOffset + 28);
            const dataStart = localOffset + 30 + localNameLength + localExtraLength;
            const dataEnd = dataStart + compressed;
            if (localFlags !== flags || localMethod !== method || localNameLength !== nameLength || dataEnd > dirOffset || !buffer.subarray(localOffset + 30, localOffset + 30 + nameLength).equals(buffer.subarray(at + 46, at + 46 + nameLength))) return fail('zip_local');
            if (!validExtra(buffer, localOffset + 30 + localNameLength, localExtraLength)) return fail('zip_unsupported');
            const localCrc = buffer.readUInt32LE(localOffset + 14);
            const localCompressed = buffer.readUInt32LE(localOffset + 18);
            const localSize = buffer.readUInt32LE(localOffset + 22);
            let rangeEnd = dataEnd;
            if (!hasDescriptor) {
                if (localCrc !== checksum || localCompressed !== compressed || localSize !== size) return fail('zip_local');
            } else {
                const zeroed = localCrc === 0 && localCompressed === 0 && localSize === 0;
                const same = localCrc === checksum && localCompressed === compressed && localSize === size;
                if (!zeroed && !same) return fail('zip_local');
                // Descriptor: optional signature, then crc32 + compressed + uncompressed (4 bytes each, no ZIP64).
                const matches = (position) => position + 12 <= dirOffset
                    && buffer.readUInt32LE(position) === checksum && buffer.readUInt32LE(position + 4) === compressed && buffer.readUInt32LE(position + 8) === size;
                if (dataEnd + 4 <= dirOffset && buffer.readUInt32LE(dataEnd) === 0x08074b50 && matches(dataEnd + 4)) rangeEnd = dataEnd + 16;
                else if (matches(dataEnd)) rangeEnd = dataEnd + 12;
                else return fail('zip_local');
            }
            ranges.push([localOffset, rangeEnd]);
            const raw = buffer.subarray(dataStart, dataEnd);
            const data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: size + 1 });
            if (data.length !== size || crc32(data) !== checksum) return fail('zip_integrity');
            if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return fail('active_content');
            if (/(?:^|\/)(?:vbaproject(?:signature)?\.bin|activex\/|embeddings\/|oleobject|macros\/)/i.test(name)) return fail('active_content');
            if (/\.(?:bin|exe|dll|js|vbs|ps1|swf)$/i.test(name)) {
                // Only the Word printer settings part, small, at its canonical path.
                if (!PRINTER_SETTINGS.test(name) || size > MAX_PRINTER_SETTINGS) return fail('active_content');
            }
            if (/\.(?:xml|rels)$/i.test(name) || name === '[Content_Types].xml') {
                const xml = decoder.decode(data);
                if (/<!|<\?(?!xml\s)|\u0000/i.test(xml)) return fail('xml_unsupported');
                if (/\b(?:vbaProject|activeX|oleObject|externalLink|attachedTemplate)\b/i.test(xml)) return fail('active_content');
                if (/\.rels$/i.test(name)) {
                    if (/\bTargetMode\s*=/i.test(xml)) return fail('external_relationship');
                    for (const match of xml.matchAll(/\bTarget\s*=\s*(['"])(.*?)\1/gi)) {
                        const resolved = resolveTarget(name, match[2]);
                        if (!resolved) return fail('external_relationship');
                        relationTargets.push(resolved);
                    }
                }
            }
            at = next;
        }
        if (at !== eocd || !names.has('[content_types].xml') || !names.has('_rels/.rels') || !names.has('word/document.xml')) return fail('ooxml_structure');
        if (relationTargets.some(target => !exactNames.has(target))) return fail('external_relationship');
        ranges.sort((a, b) => a[0] - b[0]);
        if (ranges[0][0] !== 0 || ranges[ranges.length - 1][1] !== dirOffset || ranges.some((range, i) => i && range[0] !== ranges[i - 1][1])) return fail('zip_overlap_or_hidden_data');
        return { safe: true, approved: false, entries, expandedBytes: expanded };
    } catch {
        return fail('malformed_or_unsupported');
    }
}

async function inspectDocxFile(path) {
    const stat = await fs.stat(path);
    if (!stat.isFile() || stat.size > MAX_INPUT) return fail('input_size');
    return inspectDocxBuffer(await fs.readFile(path));
}

module.exports = { inspectDocxBuffer, inspectDocxFile, MAX_INPUT };
