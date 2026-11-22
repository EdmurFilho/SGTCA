'use strict';
// B4: gerador mínimo de planilha .xlsx (Office Open XML), sem dependências, usado no navegador e na API.
// Uma ou várias abas (F2-I); cabeçalho em negrito e congelado; textos como "inline string" (nunca fórmula: =, +, - e @ ficam como texto);
// números finitos como número. O ZIP é gravado sem compressão (método "stored"), com CRC-32.
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.sgtcaXlsx = api;
}(typeof self !== 'undefined' ? self : this, function () {
    const CRC_TABLE = (() => {
        const table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
        return table;
    })();
    function crc32(bytes) { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
    const encoder = new TextEncoder();
    // Remove caracteres proibidos em XML 1.0 e escapa os especiais.
    function xml(value) {
        return String(value).replace(/[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu, '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function column(index) { let s = ''; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; }
    function cell(value, ref, style) {
        const s = style ? ' s="1"' : '';
        if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${s}><v>${value}</v></c>`;
        if (value === null || value === undefined || value === '') return '';
        const text = typeof value === 'boolean' ? (value ? 'Sim' : 'Não') : String(value).slice(0, 32767);
        return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
    }
    function sheetName(name) {
        const clean = String(name || 'Planilha').replace(/[\[\]:*?\/\\']/g, ' ').trim().slice(0, 31);
        return clean || 'Planilha';
    }
    function sheetXml(headers, rows) {
        const lines = [headers, ...rows].map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, column(c) + (r + 1), r === 0)).join('')}</row>`);
        const widths = headers.map((h, c) => {
            const longest = Math.max(String(h).length, ...rows.slice(0, 500).map(row => String(row[c] ?? '').length));
            return `<col min="${c + 1}" max="${c + 1}" width="${Math.min(60, Math.max(8, longest + 2))}" customWidth="1"/>`;
        });
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
            + (widths.length ? `<cols>${widths.join('')}</cols>` : '')
            + `<sheetData>${lines.join('')}</sheetData></worksheet>`;
    }
    function zip(files) {
        const parts = [], central = []; let offset = 0;
        for (const { name, data } of files) {
            const nameBytes = encoder.encode(name), crc = crc32(data);
            const local = new DataView(new ArrayBuffer(30));
            local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
            local.setUint16(10, 0, true); local.setUint16(12, 0x21, true); local.setUint32(14, crc, true);
            local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, nameBytes.length, true); local.setUint16(28, 0, true);
            const dir = new DataView(new ArrayBuffer(46));
            dir.setUint32(0, 0x02014b50, true); dir.setUint16(4, 20, true); dir.setUint16(6, 20, true); dir.setUint16(8, 0x0800, true); dir.setUint16(10, 0, true);
            dir.setUint16(12, 0, true); dir.setUint16(14, 0x21, true); dir.setUint32(16, crc, true); dir.setUint32(20, data.length, true); dir.setUint32(24, data.length, true);
            dir.setUint16(28, nameBytes.length, true); dir.setUint32(42, offset, true);
            parts.push(new Uint8Array(local.buffer), nameBytes, data);
            central.push(new Uint8Array(dir.buffer), nameBytes);
            offset += 30 + nameBytes.length + data.length;
        }
        const centralSize = central.reduce((n, p) => n + p.length, 0);
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
        end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
        const all = [...parts, ...central, new Uint8Array(end.buffer)];
        const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0)); let at = 0;
        for (const p of all) { out.set(p, at); at += p.length; }
        return out;
    }
    // Nomes de aba únicos (o Excel ignora maiúsculas) e com até 31 caracteres.
    function uniqueNames(list) {
        const used = new Set();
        return list.map(item => {
            const base = sheetName(item.sheet);
            let name = base;
            for (let n = 2; used.has(name.toLowerCase()); n++) { const tail = ` (${n})`; name = base.slice(0, 31 - tail.length) + tail; }
            used.add(name.toLowerCase());
            return name;
        });
    }
    // build({ sheet, headers: [...], rows: [[...], ...] }) → Uint8Array (.xlsx), uma aba;
    // build({ sheets: [{ sheet, headers, rows }, ...] }) → várias abas, na ordem dada (F2-I).
    function build(input) {
        const list = input && Array.isArray(input.sheets) ? input.sheets : [input || {}];
        if (!list.length || list.length > 64) throw new TypeError('planilha inválida');
        for (const { headers, rows } of list) if (!Array.isArray(headers) || !headers.length || !Array.isArray(rows) || rows.length > 1048575) throw new TypeError('planilha inválida');
        const names = uniqueNames(list).map(xml);
        const text = (n, s) => ({ name: n, data: encoder.encode(s) });
        const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
        const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const styleId = list.length + 1;
        return zip([
            text('[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
                + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                + list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
                + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
            text('_rels/.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                + `<Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
            text('xl/workbook.xml', head + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}">`
                + `<sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
            text('xl/_rels/workbook.xml.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                + list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
                + `<Relationship Id="rId${styleId}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`),
            text('xl/styles.xml', head + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
                + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
                + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
                + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
                + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
                + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'),
            ...list.map((l, i) => text(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(l.headers, l.rows))),
        ]);
    }
    const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return Object.freeze({ build, MIME, crc32 });
}));
