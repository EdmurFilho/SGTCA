'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const xlsx = require('../public/xlsx-writer');

// Lê um ZIP "stored" pelo diretório central e confere CRC/tamanhos.
function unzip(buf) {
    const b = Buffer.from(buf), files = {};
    const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    assert.ok(end > 0);
    let at = b.readUInt32LE(end + 16);
    for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
        assert.equal(b.readUInt32LE(at), 0x02014b50);
        const size = b.readUInt32LE(at + 24), nameLen = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42), crc = b.readUInt32LE(at + 16);
        const name = b.slice(at + 46, at + 46 + nameLen).toString('utf8');
        const dataAt = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
        const data = b.slice(dataAt, dataAt + size);
        assert.equal(zlib.crc32 ? zlib.crc32(data) : xlsx.crc32(data), crc, name);
        files[name] = data.toString('utf8');
        at += 46 + nameLen + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
    }
    return files;
}

test('B4 xlsx: pacote válido, textos nunca viram fórmula, números numéricos, XML escapado, nome de aba saneado', () => {
    const out = xlsx.build({ sheet: 'Prorrogações: 2026/1 [teste] muito longo demais para aba', headers: ['Nome', 'Total'],
        rows: [['=HYPERLINK("http://x")', 3], ['<b>Ana & "Bia"</b>\u0001', 2.5], ['', null], [true, -1]] });
    assert.equal(xlsx.crc32(Buffer.from('123456789')), 0xCBF43926);
    const f = unzip(out);
    for (const name of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']) assert.ok(f[name], name);
    const sheet = f['xl/worksheets/sheet1.xml'];
    assert.doesNotMatch(sheet, /<f>/, 'nenhuma fórmula');
    assert.match(sheet, /t="inlineStr"><is><t xml:space="preserve">=HYPERLINK\(&quot;http:\/\/x&quot;\)<\/t>/);
    assert.match(sheet, /&lt;b&gt;Ana &amp; &quot;Bia&quot;&lt;\/b&gt;<\/t>/); assert.doesNotMatch(sheet, /\u0001/);
    assert.match(sheet, /<c r="B2"><v>3<\/v><\/c>/); assert.match(sheet, /<c r="B3"><v>2.5<\/v><\/c>/);
    assert.match(sheet, /<row r="4"><\/row>/, 'vazios e nulos não geram célula');
    assert.match(sheet, />Sim</); assert.match(sheet, /state="frozen"/); assert.match(sheet, /<c r="A1" t="inlineStr" s="1">/);
    const name = f['xl/workbook.xml'].match(/sheet name="([^"]+)"/)[1];
    assert.ok(name.length <= 31 && !/[\[\]:*?\/\\]/.test(name), name);
    assert.throws(() => xlsx.build({ headers: [], rows: [] }), TypeError);
});

test('F2-I xlsx: várias abas, na ordem, nomes únicos e saneados, nenhuma fórmula em nenhuma aba', () => {
    const out = xlsx.build({ sheets: [
        { sheet: 'Inscrições', headers: ['Aluno'], rows: [['=1+1'], ['+cmd'], ['-2+3'], ['@SOMA(A1)']] },
        { sheet: 'inscrições', headers: ['N'], rows: [[1]] },
        { sheet: 'Vagas/orientador', headers: ['Orientador', 'Vagas'], rows: [['Prof', 3]] },
        { sheet: 'Vazia', headers: ['X'], rows: [] }] });
    const f = unzip(out);
    const names = [...f['xl/workbook.xml'].matchAll(/sheet name="([^"]+)" sheetId="(\d+)" r:id="rId(\d+)"/g)].map(m => m.slice(1));
    assert.deepEqual(names, [['Inscrições', '1', '1'], ['inscrições (2)', '2', '2'], ['Vagas orientador', '3', '3'], ['Vazia', '4', '4']]);
    for (let i = 1; i <= 4; i++) {
        assert.ok(f[`xl/worksheets/sheet${i}.xml`], `sheet${i}`);
        assert.doesNotMatch(f[`xl/worksheets/sheet${i}.xml`], /<f[ >]/);
        assert.match(f['[Content_Types].xml'], new RegExp(`/xl/worksheets/sheet${i}\\.xml`));
        assert.match(f['xl/_rels/workbook.xml.rels'], new RegExp(`Id="rId${i}"[^>]*worksheets/sheet${i}\\.xml`));
    }
    assert.match(f['xl/_rels/workbook.xml.rels'], /Id="rId5"[^>]*styles\.xml/);
    for (const v of ['=1+1', '+cmd', '-2+3', '@SOMA(A1)']) assert.ok(f['xl/worksheets/sheet1.xml'].includes(`t="inlineStr"><is><t xml:space="preserve">${v}</t>`), v);
    assert.throws(() => xlsx.build({ sheets: [] }), TypeError);
    assert.throws(() => xlsx.build({ sheets: [{ sheet: 'A', headers: [], rows: [] }] }), TypeError);
});
