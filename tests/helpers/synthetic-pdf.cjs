'use strict';
// PDF sintético mínimo (Helvetica, WinAnsi) para testes: cada página é uma lista de linhas. Sem dados reais.
// pages = [] ou páginas sem linhas geram um PDF "só imagem" (nenhum texto), como um escaneado.
function syntheticPdf(pages) {
    const objects = [];
    const add = body => { objects.push(body); return objects.length; };
    const catalog = add(null), tree = add(null), font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const kids = [];
    for (const lines of (pages.length ? pages : [[]])) {
        const escape = text => text.replace(/[\\()]/g, c => `\\${c}`);
        const ops = lines.length
            ? `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map(line => `(${escape(line)}) Tj T*`).join(' ')} ET`
            : '0.5 g 72 600 200 100 re f';
        const stream = Buffer.from(ops, 'latin1');
        const content = add(`<< /Length ${stream.length} >>\nstream\n${stream.toString('latin1')}\nendstream`);
        kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
    objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n';
    const offsets = [];
    objects.forEach((body, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
}

// F4-R2 (B-1): PDF hostil sintético de 1 página cujo conteúdo é um fluxo FlateDecode de `bytes` bytes, formado por
// `unit` repetida (espaços por padrão), entre `prefix` e `suffix`. Bomba de descompressão: o arquivo tem ~1/1000 do
// tamanho descomprimido. Gerado em memória em poucos décimos de segundo (blocos deflate com Z_FULL_FLUSH repetidos),
// sem dados reais.
function inflatedBombPdf({ bytes, unit = ' ', prefix = '', suffix = '', font = false }) {
    const zlib = require('node:zlib');
    const head = Buffer.from(prefix, 'latin1'), tail = Buffer.from(suffix, 'latin1'), piece = Buffer.from(unit, 'latin1');
    const reps = Math.max(1, Math.floor((bytes - head.length - tail.length) / piece.length));
    const per = Math.max(1, Math.floor((1 << 24) / piece.length));
    const raw = data => zlib.deflateRawSync(data, { level: 9, finishFlush: zlib.constants.Z_FULL_FLUSH });
    let a = 1, b = 0;
    const adler = (data, times = 1) => {
        for (let t = 0; t < times; t++) for (let i = 0; i < data.length; i++) { a = (a + data[i]) % 65521; b = (b + a) % 65521; }
    };
    const parts = [Buffer.from([0x78, 0xda])];
    const push = (data, times) => { const block = raw(data); for (let i = 0; i < times; i++) parts.push(block); };
    if (head.length) { push(head, 1); adler(head); }
    const full = Buffer.alloc(per * piece.length, piece);
    const fullTimes = Math.floor(reps / per), rest = reps % per;
    if (fullTimes) {
        push(full, fullTimes);
        // Adler-32 de `full` repetido sem percorrer todos os bytes: soma s = Σ bytes, e b avança n*a + Σ prefixos.
        let s = 0, w = 0;
        for (let i = 0; i < full.length; i++) { s = (s + full[i]) % 65521; w = (w + (full.length - i) * full[i]) % 65521; }
        const n = full.length % 65521;
        for (let t = 0; t < fullTimes; t++) { b = (b + n * a + w) % 65521; a = (a + s) % 65521; }
    }
    if (rest) { const part = Buffer.alloc(rest * piece.length, piece); push(part, 1); adler(part); }
    if (tail.length) { push(tail, 1); adler(tail); }
    parts.push(Buffer.from([0x03, 0x00]));
    const check = Buffer.alloc(4); check.writeUInt32BE(((b << 16) | a) >>> 0); parts.push(check);
    const stream = Buffer.concat(parts);
    const resources = font ? ' /Resources << /Font << /F1 5 0 R >> >>' : '';
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]${resources} /Contents 4 0 R >>`, null,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
    const chunks = [];
    const offsets = [];
    let size = 0;
    const add = data => { chunks.push(data); size += data.length; };
    add(Buffer.from('%PDF-1.4\n', 'latin1'));
    objects.forEach((body, i) => {
        offsets.push(size);
        if (body) add(Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, 'latin1'));
        else {
            add(Buffer.from(`${i + 1} 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'));
            add(stream); add(Buffer.from('\nendstream\nendobj\n', 'latin1'));
        }
    });
    const xref = size;
    add(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
        + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(chunks);
}

module.exports = { syntheticPdf, inflatedBombPdf };
