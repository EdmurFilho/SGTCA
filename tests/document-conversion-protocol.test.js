'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { PassThrough } = require('node:stream');
const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');
const { MAGIC, consumeConversionFrame, parseFlatJson } = require('../src/document-conversion-protocol');
const pdf = Buffer.from('%PDF-1.7\nsynthetic');
const input = 'a'.repeat(64);
const header = () => ({ schema: 1, outcome: 'clean', inputSha256: input,
    outputSha256: createHash('sha256').update(pdf).digest('hex'), outputSize: pdf.length, pages: 1,
    libreOfficeVersion: '25.2', qpdfVersion: '12.0', clamavVersion: '1.4.6',
    databaseVersion: 123, databaseTimestamp: new Date().toISOString() });
function frame(value, body = pdf) {
    const json = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
    const size = Buffer.alloc(4); size.writeUInt32BE(json.length);
    return Buffer.concat([MAGIC, size, json, body]);
}
async function* chunks(buffer, size) { for (let i = 0; i < buffer.length; i += size) yield buffer.subarray(i, i + size); }
async function scope(fn) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-conversion-protocol-'));
    await fs.chmod(root, 0o700);
    await secureTestTempRoot(root);
    try { await fn(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}
test('framing accepts arbitrary chunk boundaries and stores exactly the PDF', () => scope(async root => {
    for (const size of [1, 2, 11, 4096]) {
        const result = await consumeConversionFrame(chunks(frame(header()), size), { tempRoot: root, expectedHash: input });
        assert.deepEqual(await fs.readFile(result.outputPath), pdf);
        assert.equal(path.dirname(result.outputPath), root);
        await fs.unlink(result.outputPath);
    }
}));
test('flat JSON denies duplicate escaped keys, invalid UTF8, nesting and null', () => {
    for (const source of ['{"schema":1,"schema":2}', '{"schema":1,"sch\\u0065ma":2}', '{"x":null}', '{"x":{}}', '{"x":[]}']) {
        assert.throws(() => parseFlatJson(Buffer.from(source)));
    }
    assert.throws(() => parseFlatJson(Buffer.from([123, 34, 120, 34, 58, 34, 255, 34, 125])));
});
test('all malformed, mismatched and truncated frames fail and delete partial files', () => scope(async root => {
    const valid = frame(header());
    const wrong = [Buffer.from('wrong'), valid.subarray(0, -1), Buffer.concat([valid, Buffer.from('x')]),
        frame({ ...header(), outputSha256: 'b'.repeat(64) }), frame({ ...header(), inputSha256: 'c'.repeat(64) }),
        frame({ ...header(), pages: 301 }), frame({ ...header(), pages: null }), frame({ ...header(), outputSize: 15 * 1024 * 1024 + 1 }),
        frame({ ...header(), outputPath: '/unexpected' }), frame({ ...header(), databaseTimestamp: '2000-01-01T00:00:00Z' }),
        frame({ ...header(), libreOfficeVersion: 'bad\nvalue' }), frame({ schema: 1, outcome: 'rejected', reason: 'malware' }),
        frame({ schema: 1, outcome: 'transient', reason: '__proto__' }, Buffer.alloc(0)),
        frame(' '.repeat(4097))];
    for (const bytes of wrong) {
        await assert.rejects(consumeConversionFrame(chunks(bytes, 7), { tempRoot: root, expectedHash: input }));
        assert.deepEqual(await fs.readdir(root), []);
    }
}));
test('document rejection requires exact schema and zero body', () => scope(async root => {
    const value = { schema: 1, outcome: 'rejected', reason: 'malware' };
    const result = await consumeConversionFrame(chunks(frame(value, Buffer.alloc(0)), 1), { tempRoot: root, expectedHash: input });
    assert.deepEqual(result.header, value); assert.equal(result.outputPath, undefined);
}));
test('partial writes are completed; write failures remove partial files', () => scope(async root => {
    const openFile = async (...args) => {
        const file = await fs.open(...args);
        return { close: () => file.close(), write: (buffer, offset) => file.write(buffer, offset, 1) };
    };
    const result = await consumeConversionFrame(chunks(frame(header()), 6000), { tempRoot: root, expectedHash: input, openFile });
    assert.deepEqual(await fs.readFile(result.outputPath), pdf); await fs.unlink(result.outputPath);
    const broken = async (...args) => { const file = await fs.open(...args); return { close: () => file.close(), write: async () => ({ bytesWritten: 0 }) }; };
    await assert.rejects(consumeConversionFrame(chunks(frame(header()), 6000), { tempRoot: root, expectedHash: input, openFile: broken }));
    assert.deepEqual(await fs.readdir(root), []);
}));
test('abort interrupts a stalled stream with no chunks or EOF and removes partial PDF', () => scope(async root => {
    for (const partial of [false,true]) {
        const stream = new PassThrough();
        const controller = new AbortController();
        let timer;
        const originalIterator=stream[Symbol.asyncIterator].bind(stream);
        stream[Symbol.asyncIterator]=()=>{const iterator=originalIterator();return {
            next(){timer??=setTimeout(()=>controller.abort(),50);return iterator.next();},
            return(){return iterator.return();}
        };};
        const result = consumeConversionFrame(stream,{tempRoot:root,expectedHash:input,signal:controller.signal});
        if (partial) stream.write(frame(header()).subarray(0,-3));
        try { await assert.rejects(result,/conversion_cancelled/); }
        finally { clearTimeout(timer); }
        assert.equal(stream.destroyed,true);
        assert.deepEqual(await fs.readdir(root),[]);
    }
}));
test('file creation is exclusive and private, and invalid UTF8 never creates output', () => scope(async root => {
    let opened;
    const result = await consumeConversionFrame(chunks(frame(header()),1000),{tempRoot:root,expectedHash:input,
        openFile:async(...args)=>{opened=args;return fs.open(...args);}});
    assert.equal(opened[1],'wx');assert.equal(opened[2],0o600);
    await fs.unlink(result.outputPath);
    const json=Buffer.from('{"schema":1,"outcome":"clean","x":"\xff"}','latin1');
    const size=Buffer.alloc(4);size.writeUInt32BE(json.length);
    await assert.rejects(consumeConversionFrame(chunks(Buffer.concat([MAGIC,size,json]),1000),{tempRoot:root,expectedHash:input}));
    assert.deepEqual(await fs.readdir(root),[]);
}));
