'use strict';
// F3-B: importação de contas por planilha — leitura de CSV e .xlsx, conferência linha a linha sem gravar (ensaio),
// código de confirmação amarrado ao arquivo, importação em partes e registro na auditoria.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const fs = require('node:fs');
const express = require('express');
const { readSpreadsheet, checkRows, lookupKeys, applyLookup, createConfirmation, ImportFileError, xlsxBudget, XLSX_MAX_ENTRIES } = require('../src/services/accounts-import');
const { createAccountsService } = require('../src/services/accounts-service');
const { accountsRouter, IMPORT_PATHS, importBodyLimit } = require('../src/routes/accounts');
const { loadConfig } = require('../src/config');

const ACTOR = '11111111-1111-4111-8111-111111111111';
const OTHER = '55555555-5555-4555-8555-555555555555';
const TURMA = '66666666-6666-4666-8666-666666666666';
const LIMITS = { maxRows: 500, maxBytes: 1024 * 1024 };
const read = (text, name = 'contas.csv', limits = LIMITS) => readSpreadsheet(Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8'), name, limits);
const rejects = (fn, pattern) => assert.throws(fn, error => error instanceof ImportFileError && pattern.test(error.message));

// ───────────── .xlsx sintético (ZIP escrito aqui, sem dependência) ─────────────
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files, { encrypted = false, lie = null } = {}) {
    const locals = [], centrals = []; let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const raw = Buffer.from(content, 'utf8'), data = zlib.deflateRawSync(raw), nameBuf = Buffer.from(name);
        const size = lie && lie[name] ? lie[name] : raw.length;
        const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(encrypted ? 1 : 0, 6);
        local.writeUInt16LE(8, 8); local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(nameBuf.length, 26);
        const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(encrypted ? 1 : 0, 8);
        central.writeUInt16LE(8, 10); central.writeUInt32LE(crc32(raw), 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
        locals.push(local, nameBuf, data); centrals.push(central, nameBuf); offset += 30 + nameBuf.length + data.length;
    }
    const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}
function xlsx(sheetRows, options) {
    return zip({
        '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
        'xl/workbook.xml': '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Contas" sheetId="1" r:id="rId3"/><sheet name="Outra" sheetId="2" r:id="rId4"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId4" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/sharedStrings.xml': '<?xml version="1.0"?><sst><si><t>Nome</t></si><si><t>E-mail</t></si><si><r><t>Ti</t></r><r><t>po</t></r></si><si><t>Turma</t></si><si><t xml:space="preserve">Ana &amp; Lima</t><rPh><t>fonética</t></rPh></si><si><t>aluno</t></si></sst>',
        'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet><sheetData>${sheetRows}</sheetData></worksheet>`,
        'xl/worksheets/sheet2.xml': '<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>outra aba</t></is></c></row></sheetData></worksheet>',
    }, options);
}
const HEADER = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>';

test('CSV: BOM, separador ";" ou ",", aspas com separador e quebra de linha, linhas vazias puladas, número da linha da planilha', () => {
    const out = read('﻿E-mail;Nome;Tipo;Turma\r\nana@example.test;"Lima; Ana";Aluno;3A\r\n\r\n;;;\r\n"bia@example.test";"Bia\nSouza";professora;\r\n');
    assert.equal(out.formato, 'csv'); assert.equal(out.temTurma, true); assert.match(out.hash, /^[0-9a-f]{64}$/);
    assert.deepEqual(out.linhas, [
        { linha: 2, nome: 'Lima; Ana', email: 'ana@example.test', tipo: 'Aluno', turma: '3A' },
        { linha: 5, nome: 'Bia\nSouza', email: 'bia@example.test', tipo: 'professora', turma: '' }]);
    const comma = read('nome,email,tipo\n"Silva, Caio",caio@example.test,aluno\n');
    assert.deepEqual(comma.linhas, [{ linha: 2, nome: 'Silva, Caio', email: 'caio@example.test', tipo: 'aluno', turma: '' }]);
    assert.equal(comma.temTurma, false);
    // Sem cabeçalho: o formato antigo (nome;email;tipo) continua aceito.
    assert.deepEqual(read('Ana Lima;ana@example.test;aluno\n').linhas, [{ linha: 1, nome: 'Ana Lima', email: 'ana@example.test', tipo: 'aluno', turma: '' }]);
    // Excel em português salva CSV em Windows-1252; UTF-16 com BOM também é lido.
    const latin = Buffer.concat([Buffer.from('nome;email;tipo\n'), Buffer.from([0x4a, 0x6f, 0xe3, 0x6f]), Buffer.from(';joao@example.test;aluno\n')]);
    assert.equal(read(latin).linhas[0].nome, 'João');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('nome\temail\ttipo\r\nJoão\tjoao@example.test\taluno\r\n', 'utf16le')]);
    assert.equal(read(utf16).linhas[0].nome, 'João');
});

test('CSV: cabeçalho e arquivo inválidos são explicados; limites de tamanho e de linhas', () => {
    rejects(() => read(''), /vazio/);
    rejects(() => read('\n;;\n'), /vazia/);
    rejects(() => read('nome;email;tipo\n'), /só tem o cabeçalho/);
    rejects(() => read('nome;tipo\nAna;aluno\n'), /Falta a coluna "e-mail"/);
    rejects(() => read('nome;email;email;tipo\nA;a@b.cc;a@b.cc;aluno\n'), /"e-mail" aparece mais de uma vez/);
    rejects(() => read('coluna1;coluna2\nx;y\n'), /cabeçalho/);
    rejects(() => read('nome;email;tipo\n"Ana;ana@example.test;aluno\n'), /aspas/);
    rejects(() => read(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), 'velha.xls'), /\.xls antigo/);
    rejects(() => read(Buffer.from([1, 2, 0, 4, 5]), 'foto.png'), /não é uma planilha/);
    rejects(() => read('nome;email;tipo\n' + 'A'.repeat(2000), 'a.csv', { maxRows: 10, maxBytes: 1024 }), /grande demais \(máximo de 1 KB\)/);
    const many = 'nome;email;tipo\n' + Array.from({ length: 4 }, (_, i) => `Pessoa ${i};p${i}@example.test;aluno`).join('\n');
    assert.equal(read(many, 'a.csv', { maxRows: 4, maxBytes: 1e6 }).linhas.length, 4);
    rejects(() => read(many, 'a.csv', { maxRows: 3, maxBytes: 1e6 }), /mais de 3 linhas|máximo é 3/);
});

test('.xlsx sem dependência: primeira aba pelo workbook, textos compartilhados e em linha, números, células puladas e entidades', () => {
    const sheet = HEADER
        + '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="str"><v>ANA@example.test</v></c><c r="C2" t="s"><v>5</v></c><c r="D2"><v>301</v></c></row>'
        + '<row r="3"/>'
        + '<row r="7"><c r="B7" t="inlineStr"><is><t>bia@example.test</t></is></c><c r="A7" t="inlineStr"><is><t>Bia &#233; &lt;Souza&gt;</t></is></c><c r="C7" t="inlineStr"><is><t>professor</t></is></c></row>';
    const out = read(xlsx(sheet), 'contas.xlsx');
    assert.equal(out.formato, 'xlsx'); assert.equal(out.temTurma, true);
    assert.deepEqual(out.linhas, [
        { linha: 2, nome: 'Ana & Lima', email: 'ANA@example.test', tipo: 'aluno', turma: '301' },
        { linha: 7, nome: 'Bia é <Souza>', email: 'bia@example.test', tipo: 'professor', turma: '' }]);
    // Extensão não decide o formato: o conteúdo decide.
    assert.equal(read(xlsx(sheet), 'sem-extensao').formato, 'xlsx');
    rejects(() => read(xlsx(sheet, { encrypted: true }), 'c.xlsx'), /protegida por senha/);
    rejects(() => read(xlsx(sheet, { lie: { 'xl/worksheets/sheet1.xml': 900 * 1024 * 1024 } }), 'c.xlsx'), /grande demais/);
    rejects(() => read(Buffer.from('PK\u0003\u0004 quebrado'), 'c.xlsx'), /Não consegui ler esta planilha/);
    rejects(() => read(zip({ 'content.xml': '<x/>' }), 'c.ods'), /\.ods não são aceitas/);
    // Arquivo-bomba: o XML descomprimido passa do teto mesmo mentindo o tamanho no diretório do ZIP.
    const bomb = zip({ 'xl/workbook.xml': '<workbook/>', 'xl/_rels/workbook.xml.rels': '<r/>', 'xl/sharedStrings.xml': '<sst>' + ' '.repeat(9 * 1024 * 1024) + '</sst>' }, { lie: { 'xl/sharedStrings.xml': 10 } });
    rejects(() => read(bomb, 'c.xlsx', { maxRows: 10, maxBytes: 64 * 1024 }), /grande demais/);
});

// ───────────── F3-R2 (B-1, I-3): arquivos hostis ─────────────
// ZIP montado à mão: entradas em lista (o mesmo nome pode repetir) e, com "mesmoBloco", várias entradas do diretório
// central apontando para o mesmo bloco comprimido (o truque que fazia cada repetição ser descomprimida de novo).
function rawZip(entries, { mesmoBloco = null, copias = 0 } = {}) {
    const locals = [], centrals = []; let offset = 0, count = 0;
    const central = (nameBuf, raw, data, at, crc = crc32(raw)) => {
        const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
        c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(at, 42);
        centrals.push(c, nameBuf); count++;
    };
    for (const [name, content] of entries) {
        const raw = Buffer.from(content, 'utf8'), data = zlib.deflateRawSync(raw, { level: 9 }), nameBuf = Buffer.from(name);
        const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
        local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
        const crc = crc32(raw);
        central(nameBuf, raw, data, offset, crc);
        if (name === mesmoBloco) for (let k = 0; k < copias; k++) central(nameBuf, raw, data, offset, crc);
        locals.push(local, nameBuf, data); offset += 30 + nameBuf.length + data.length;
    }
    const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Math.min(count, 0xfffe), 8); end.writeUInt16LE(Math.min(count, 0xfffe), 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}
const WB = '<workbook xmlns:r="r"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>';
const RELS = '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>';
const hostil = (sheetXml, sst = '<sst/>') => rawZip([['xl/workbook.xml', WB], ['xl/_rels/workbook.xml.rels', RELS], ['xl/sharedStrings.xml', sst], ['xl/worksheets/sheet1.xml', sheetXml]]);
// Termina em menos de 1 s (ou é recusado); o tempo é medido em volta da leitura inteira.
function rapido(buffer, pattern, limits = LIMITS) {
    const start = process.hrtime.bigint();
    let error = null;
    try { readSpreadsheet(buffer, 'h.xlsx', limits); } catch (e) { error = e; }
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 1000, `levou ${ms.toFixed(0)} ms`);
    if (pattern) assert.ok(error instanceof ImportFileError && pattern.test(error.message), `esperava recusa ${pattern}, veio ${error?.message}`);
    return { ms, error };
}

test('B-1: .xlsx de cerca de 1 KB (o de 944 bytes da revisão) com 60 mil <row> sem fechamento é recusado em menos de 1 s (antes: 3,3 s)', () => {
    const file = hostil('<worksheet><sheetData>' + '<row>'.repeat(60000));
    assert.ok(file.length < 1200, `arquivo de ${file.length} bytes`);
    rapido(file, /Não consegui ler esta planilha/);
});

test('B-1: .xlsx de cerca de 3 KB com 400 mil aberturas (<row>, <si>, <c>, <t>) é recusado em menos de 1 s (antes: mais de 60 s)', () => {
    const rows = hostil('<worksheet><sheetData>' + '<row>'.repeat(400000));
    assert.ok(rows.length < 4096, `arquivo de ${rows.length} bytes`);
    rapido(rows, /Não consegui ler esta planilha/);
    rapido(hostil('<worksheet><sheetData/></worksheet>', '<sst>' + '<si>'.repeat(400000)), /Não consegui ler esta planilha/);
    rapido(hostil('<worksheet><sheetData><row r="1">' + '<c r="A1">'.repeat(200000) + '</row></sheetData></worksheet>'), /Não consegui ler esta planilha/);
    rapido(hostil('<worksheet><sheetData/></worksheet>', '<sst><si>' + '<t>'.repeat(400000) + '</si></sst>'), /Não consegui ler esta planilha/);
    // Muitas aberturas BEM fechadas (sem ser recusa): a varredura é linear e termina rápido.
    rapido(hostil('<worksheet><sheetData>' + '<row/>'.repeat(400000) + '</sheetData></worksheet>'), /planilha está vazia/);
    // Etiqueta sem ">" e atributo com aspas abertas também terminam.
    rapido(hostil('<worksheet><sheetData><row r="1' + ' r="1'.repeat(200000)), /Não consegui ler esta planilha/);
});

test('B-1: ZIP com entradas repetidas, sobrepostas ou numerosas demais é recusado sem descomprimir', () => {
    const big = '<sst>' + ' '.repeat(2 * 1024 * 1024) + '</sst>';
    // A mesma entrada listada 3 mil vezes no diretório central, todas no mesmo bloco comprimido.
    const repetida = rawZip([['xl/workbook.xml', WB], ['xl/_rels/workbook.xml.rels', RELS], ['xl/sharedStrings.xml', big], ['xl/worksheets/sheet1.xml', '<worksheet/>']],
        { mesmoBloco: 'xl/sharedStrings.xml', copias: 999 - 4 });
    rapido(repetida, /Não consegui ler esta planilha/);
    // Duas entradas de nomes diferentes no mesmo bloco (sobrepostas).
    const sobreposta = rawZip([['xl/workbook.xml', WB], ['xl/_rels/workbook.xml.rels', RELS], ['xl/worksheets/sheet1.xml', '<worksheet/>']]);
    {
        // reescreve o diretório: acrescenta "xl/sharedStrings.xml" apontando para o bloco da aba
        const eocd = sobreposta.length - 22, cdOffset = sobreposta.readUInt32LE(eocd + 16), cdSize = sobreposta.readUInt32LE(eocd + 12);
        const cd = sobreposta.subarray(cdOffset, cdOffset + cdSize);
        let p = 0, last = null; for (let n = 0; n < 3; n++) { last = p; p += 46 + cd.readUInt16LE(p + 28); }
        const copy = Buffer.from(cd.subarray(last, last + 46)), name = Buffer.from('xl/sharedStrings.xml'); copy.writeUInt16LE(name.length, 28);
        const newCd = Buffer.concat([cd, copy, name]), end = Buffer.from(sobreposta.subarray(eocd));
        end.writeUInt16LE(4, 8); end.writeUInt16LE(4, 10); end.writeUInt32LE(newCd.length, 12);
        rapido(Buffer.concat([sobreposta.subarray(0, cdOffset), newCd, end]), /Não consegui ler esta planilha/);
    }
    // Mais entradas do que o limite (cada uma pequena e distinta).
    const muitas = rawZip([['xl/workbook.xml', WB], ['xl/_rels/workbook.xml.rels', RELS], ['xl/worksheets/sheet1.xml', '<worksheet/>'],
        ...Array.from({ length: XLSX_MAX_ENTRIES }, (_, k) => [`xl/media/x${k}.xml`, 'x'])]);
    rapido(muitas, /Não consegui ler esta planilha/);
});

test('I-3: teto de descompressão é total (somado entre as entradas) e proporcional ao máximo de linhas', () => {
    assert.equal(xlsxBudget(500), 1024 * 1024 + 500 * 4096, 'padrão (500 linhas): 1 MB + 4 KB por linha, cerca de 3 MB');
    assert.equal(xlsxBudget(1), 2 * 1024 * 1024, 'mínimo: 2 MB');
    assert.equal(xlsxBudget(5000), 16 * 1024 * 1024, 'máximo: 16 MB, qualquer que seja a configuração');
    // Cada entrada abaixo do teto, mas a soma passa: recusada.
    const meio = ' '.repeat(1600 * 1024);
    rapido(hostil(`<worksheet>${meio}<sheetData/></worksheet>`, `<sst>${meio}</sst>`), /grande demais/);
    // Só a aba, abaixo do teto: lida.
    rapido(hostil(`<worksheet>${meio}<sheetData/></worksheet>`), /planilha está vazia/);
    // Uma planilha de verdade com o máximo de linhas cabe com folga no teto.
    const linhas = Array.from({ length: 500 }, (_, k) => `<row r="${k + 2}"><c r="A${k + 2}" t="inlineStr"><is><t>Pessoa Fictícia de Nome Bem Comprido Número ${k}</t></is></c><c r="B${k + 2}" t="inlineStr"><is><t>pessoa${k}@example.test</t></is></c><c r="C${k + 2}" t="inlineStr"><is><t>aluno</t></is></c><c r="D${k + 2}" t="inlineStr"><is><t>3A</t></is></c></row>`).join('');
    const ok = rapido(hostil(`<worksheet><sheetData>${HEADER}${linhas}</sheetData></worksheet>`, '<sst><si><t>Nome</t></si><si><t>E-mail</t></si><si><t>Tipo</t></si><si><t>Turma</t></si></sst>'));
    assert.equal(ok.error, null);
});

test('conferência das linhas: frases claras para cada problema, repetidos na planilha e o que só o banco sabe', () => {
    const { linhas } = read([
        'nome;email;tipo;turma',
        'Ana Lima;ANA@example.test;Aluna;3A', 'Bia Souza;bia@example.test;professor;3A', 'Caio;ana@example.test;aluno;',
        'D;sem-arroba;diretor;', 'Eva Reis;eva@example.test;equipe;', 'Fábio Dias;fabio@example.test;aluno;9Z',
        'Gil Melo;gil@example.test;aluno;TURMA DUPLA', 'Hugo Paz;hugo@example.test;aluno;3B', 'Iara Luz;iara@example.test;avaliador externo;',
        'Joana Rios;ja.existe@example.test;aluno;', ';;professor;'].join('\n'));
    const rows = checkRows(linhas);
    assert.deepEqual(lookupKeys(rows), { emails: ['ana@example.test', 'bia@example.test', 'eva@example.test', 'fabio@example.test', 'gil@example.test', 'hugo@example.test', 'iara@example.test', 'ja.existe@example.test'], turmas: ['3A', '9Z', 'TURMA DUPLA', '3B'] });
    const out = applyLookup(rows, { podeCriarEquipe: false, emailsEmUso: new Set(['ja.existe@example.test']), turmas: new Map([
        ['3A', { encontradas: 1, id: TURMA, rotulo: '3º A (3A)', podeVincular: true }], ['9Z', { encontradas: 0 }],
        ['TURMA DUPLA', { encontradas: 2 }], ['3B', { encontradas: 1, id: TURMA, rotulo: '3º B (3B)', podeVincular: false }]]) });
    const by = n => out.find(row => row.linha === n);
    assert.deepEqual(by(2).erros, ['O mesmo e-mail aparece também na linha 4 da planilha. Deixe só uma linha por pessoa.']);
    assert.deepEqual(by(4).erros, ['Informe o código ou nome da turma do aluno no ciclo vigente.', 'O mesmo e-mail aparece também na linha 2 da planilha. Deixe só uma linha por pessoa.']);
    assert.deepEqual(by(3).erros, ['Só contas de aluno ficam numa turma. Deixe a turma vazia nesta linha.']);
    assert.deepEqual(by(5).erros, ['O nome precisa ter de 2 a 200 caracteres.', 'O e-mail "sem-arroba" não é válido. Confira se está escrito certo.', 'O tipo "diretor" não existe. Use aluno, professor, avaliador ou equipe.']);
    assert.deepEqual(by(6).erros, ['Sua conta não pode criar contas de equipe. Só o gestor de permissões cria esse tipo.']);
    assert.deepEqual(by(7).erros, ['A turma "9Z" não foi encontrada no ciclo vigente. Confira o código ou o nome da turma no cadastro da escola.']);
    assert.deepEqual(by(8).erros, ['Há mais de uma turma chamada "TURMA DUPLA". Use o código da turma.']);
    assert.deepEqual(by(9).erros, ['Sua conta não pode colocar alunos na turma 3º B (3B). Peça ajuda à coordenação.']);
    assert.equal(by(10).ok, true); assert.equal(by(10).tipo, 'avaliador');
    assert.deepEqual(by(11).erros, ['Informe o código ou nome da turma do aluno no ciclo vigente.', 'Já existe uma conta com este e-mail.']);
    assert.deepEqual(by(12).erros, ['Falta o nome.', 'Falta o e-mail.']);
    // Quem pode criar equipe: a mesma linha passa.
    assert.equal(applyLookup(rows, { podeCriarEquipe: true, emailsEmUso: new Set(), turmas: new Map() }).find(row => row.linha === 6).ok, true);
    const okTurma = applyLookup(checkRows(read('nome;email;tipo;turma\nAna Lima;ana@example.test;aluno;3a\n').linhas),
        { podeCriarEquipe: false, emailsEmUso: new Set(), turmas: new Map([['3a', { encontradas: 1, id: TURMA, rotulo: '3º A (3A)', podeVincular: true }]]) })[0];
    assert.equal(okTurma.ok, true); assert.equal(okTurma.idTurma, TURMA); assert.equal(okTurma.turmaRotulo, '3º A (3A)');
});

test('código de confirmação: só vale para quem conferiu, para o mesmo arquivo e dentro do prazo', () => {
    let now = 1_800_000_000_000;
    const c = createConfirmation({ now: () => now, ttlMs: 60_000 });
    const token = c.issue(ACTOR, 'a'.repeat(64));
    assert.equal(c.verify(token, ACTOR, 'a'.repeat(64)), 'ok');
    assert.equal(c.verify(token, OTHER, 'a'.repeat(64)), 'invalido', 'outra conta');
    assert.equal(c.verify(token, ACTOR, 'b'.repeat(64)), 'invalido', 'arquivo mudado');
    assert.equal(c.verify(token.replace(/^\d+/, String(now + 10 ** 9)), ACTOR, 'a'.repeat(64)), 'invalido', 'validade adulterada');
    for (const bad of [undefined, '', 'x', `${now}.curto`, 42]) assert.equal(c.verify(bad, ACTOR, 'a'.repeat(64)), 'invalido');
    now += 60_001;
    assert.equal(c.verify(token, ACTOR, 'a'.repeat(64)), 'expirado');
    assert.equal(createConfirmation().verify(token, ACTOR, 'a'.repeat(64)), 'invalido', 'outra chave (servidor reiniciado)');
});

test('serviço: ensaio é uma chamada de leitura; importar grava conta e matrícula em uma chamada; turma que deixou de vigorar reverte a credencial', async () => {
    const log = [];
    let vinculoFalha = false;
    const gateway = { async withActor(options, op) { return op({ query: async (sql, values) => {
        const name = sql.match(/sgtca\.([a-z0-9_]+)\(/)[1]; log.push([name, values]);
        if (name === 'ensaiar_importacao_contas_115' || name === 'ensaiar_importacao_contas_092') return { rows: [{ r: { pode_criar_equipe: false, emails_em_uso: ['x@example.test', 7],
            turmas: [{ chave: '3A', encontradas: 1, id: TURMA.toUpperCase(), rotulo: '3º A (3A)', pode_vincular: true }, { chave: 'X', encontradas: 1, id: 'não-uuid' }, { chave: 'D', encontradas: 2, id: null }] } }] };
        if (name === 'preparar_criacao_conta_115') return { rows: [{ r: { email: values[0], tipo: values[1] } }] };
        if (name === 'registrar_conta_115' && vinculoFalha) throw Object.assign(new Error('TURMAS_NAO_VIGENTE'), { code: 'P0001' });
        if (name === 'registrar_conta_115') return { rows: [{ r: { id: values[0], nome: values[1], email: values[2], tipo: values[3], id_turma: values[5], ativo: true, troca_senha_pendente: true } }] };
        if (name === 'registrar_importacao_contas_092') return { rows: [{ r: crypto.randomUUID() }] };
        throw new Error(name);
    } }); }, async withPendingPasswordActor() { throw new Error('não usado'); } };
    let n = 0;
    const warnings = [];
    const authAdmin = { async createUser() { n++; return `7777777${n}-7777-4777-8777-777777777777`; }, async deleteUser(id) { log.push(['compensacao', id]); } };
    const service = createAccountsService({ gateway, authAdmin, logger: { warn: line => warnings.push(line) } });
    const lookup = await service.checkImport({ userId: ACTOR, requestId: 'r' }, { emails: ['x@example.test'], turmas: ['3A', 'X', 'D'] });
    assert.deepEqual([...lookup.emailsEmUso], ['x@example.test']);
    assert.deepEqual(lookup.turmas.get('3A'), { encontradas: 1, id: TURMA, rotulo: '3º A (3A)', podeVincular: true });
    assert.deepEqual(lookup.turmas.get('X'), { encontradas: 0, id: null, rotulo: null, podeVincular: false }, 'resposta malformada não vira turma');
    assert.equal(lookup.turmas.get('D').encontradas, 2);
    assert.deepEqual(log.map(item => item[0]), ['ensaiar_importacao_contas_115'], 'o ensaio não chama nada que grava');
    // F3-R2 (B-1): conferir só a permissão é a mesma função com listas vazias (nenhum e-mail, nenhuma turma consultada).
    log.length = 0;
    await service.authorizeImport({ userId: ACTOR, requestId: 'r' });
    assert.deepEqual(log, [['ensaiar_importacao_contas_092', [[], []]]]);

    log.length = 0;
    const out = await service.importRows({ userId: ACTOR, requestId: 'r' }, [{ linha: 4, nome: 'Ana Lima', email: 'ana@example.test', tipo: 'aluno', idTurma: TURMA }, { linha: 9, nome: 'Bia', email: 'bia@example.test', tipo: 'professor', idTurma: null }]);
    assert.deepEqual(log.map(item => item[0]), ['preparar_criacao_conta_115', 'registrar_conta_115', 'preparar_criacao_conta_115', 'registrar_conta_115']);
    assert.equal(log[1][1][4], 'importacao', 'origem da conta: importação (regra de criação inalterada)');
    assert.deepEqual(out.resultados.map(item => [item.linha, item.ok, item.turma]), [[4, true, { ok: true }], [9, true, undefined]]);
    vinculoFalha = true;
    const semTurma = await service.importRows({ userId: ACTOR, requestId: 'r' }, [{ linha: 2, nome: 'Caio', email: 'caio@example.test', tipo: 'aluno', idTurma: TURMA }]);
    assert.equal(semTurma.resultados[0].ok, false); assert.equal(semTurma.resultados[0].senhaTemporaria, undefined);
    assert.equal(semTurma.resultados[0].codigo, 'TURMAS_NAO_VIGENTE');
    assert.equal(log.at(-1)[0], 'compensacao');
    assert.ok(!warnings.some(line => /[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-/.test(line)), 'senha nunca vai para o log');
});

// ───────────── rotas ─────────────
async function server(service, options = {}) {
    const app = express();
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => { req.auth = { userId: req.get('x-conta') || ACTOR, email: 'secretaria@example.test' }; next(); };
    app.use('/api', accountsRouter({ accountsService: service, authenticate, passwordLimiter: (req, res, next) => next(), ...options }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const srv = http.createServer(app);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (path, body, conta = ACTOR) => {
        const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-conta': conta }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null), cache: response.headers.get('cache-control') };
    };
    return { call, close: () => new Promise(resolve => srv.close(resolve)) };
}
const arquivo = (text, nome = 'contas.csv') => ({ nome, conteudo: Buffer.from(text, 'utf8').toString('base64') });
const PLANILHA = ['nome;email;tipo;turma', 'Ana Lima;ana@example.test;aluno;3A', 'Bia Souza;bia@example.test;professor;', 'Caio Melo;ja@example.test;aluno;',
    'Duda Reis;duda@example.test;aluno;3A', 'Eva Paz;eva@example.test;zzz;'].join('\n');
function fakeService({ emUso = ['ja@example.test'], denied = false, recordFails = false } = {}) {
    const seen = [];
    const negar = () => { const e = new Error('Sua conta não pode realizar esta operação.'); e.status = 403; e.code = 'ACCOUNTS_FORBIDDEN'; throw e; };
    return { seen, service: {
        async authorizeImport() { seen.push(['authorizeImport']); if (denied) negar(); },
        async checkImport(who, keys) { seen.push(['checkImport', keys]); if (denied) negar();
            return { podeCriarEquipe: false, emailsEmUso: new Set(emUso), turmas: new Map([['3A', { encontradas: 1, id: TURMA, rotulo: '3º A (3A)', podeVincular: true }]]) }; },
        async importRows(who, linhas) { seen.push(['importRows', linhas]);
            return { resultados: linhas.map(l => ({ linha: l.linha, ok: true, conta: { nome: l.nome, email: l.email, tipo: l.tipo }, senhaTemporaria: 'Abcd-Efgh-2345-Jkmn', ...(l.idTurma ? { turma: { ok: true } } : {}) })), criadas: linhas.length, interrompida: false }; },
        async recordImport(who, resumo) { seen.push(['recordImport', resumo]); if (recordFails) throw Object.assign(new Error('fora'), { code: 'ACCOUNTS_UNAVAILABLE' }); return 'id'; },
    } };
}

test('rota conferir: devolve cada linha (ok ou as frases) e um código; não cria nem registra nada; sem permissão, nada por linha', async () => {
    const fake = fakeService();
    const { call, close } = await server(fake.service);
    try {
        const out = await call('/accounts/import/check', { arquivo: arquivo(PLANILHA) });
        assert.equal(out.status, 200); assert.match(out.cache, /no-store/);
        const d = out.body.data;
        assert.equal(d.formato, 'csv'); assert.equal(d.total, 5); assert.equal(d.validas, 3); assert.equal(d.comErro, 2); assert.equal(d.limitePorPedido, 25);
        assert.equal(d.hash, crypto.createHash('sha256').update(PLANILHA).digest('hex'));
        assert.match(d.confirmacao, /^\d{13}\.[\w-]{43}$/);
        assert.deepEqual(d.linhas.map(l => [l.linha, l.ok]), [[2, true], [3, true], [4, false], [5, true], [6, false]]);
        assert.deepEqual(d.linhas[2].erros, ['Informe o código ou nome da turma do aluno no ciclo vigente.', 'Já existe uma conta com este e-mail.']);
        assert.equal(d.linhas[0].turmaRotulo, '3º A (3A)');
        assert.equal(d.linhas[0].idTurma, undefined, 'identificador da turma não sai na resposta');
        assert.deepEqual(Object.keys(d.linhas[2]).sort(), ['email', 'erros', 'linha', 'nome', 'ok', 'tipo', 'turma', 'turmaRotulo'], 'sobre a conta existente, só a frase');
        assert.deepEqual(fake.seen.map(item => item[0]), ['authorizeImport', 'checkImport'], 'conferir: permissão antes de ler; não cria nem registra');
        assert.deepEqual(fake.seen[1][1], { emails: ['ana@example.test', 'bia@example.test', 'ja@example.test', 'duda@example.test', 'eva@example.test'], turmas: ['3A'] });

        const vazia = await call('/accounts/import/check', { arquivo: arquivo('nome;email;tipo\nX;x;y\n') });
        assert.equal(vazia.body.data.validas, 0); assert.equal(vazia.body.data.confirmacao, null, 'sem linha válida, sem código');
        assert.equal((await call('/accounts/import/check', { arquivo: arquivo('nome;tipo\nA;aluno\n') })).body.error.startsWith('Falta a coluna'), true);
        for (const body of [{}, { arquivo: 'x' }, { arquivo: { nome: 'a', conteudo: '***' } }, { arquivo: { conteudo: 'QQ==', extra: 1 } }, { arquivo: arquivo(PLANILHA), extra: 1 }])
            assert.equal((await call('/accounts/import/check', body)).status, 400);
    } finally { await close(); }

    const denied = fakeService({ denied: true });
    const d = await server(denied.service);
    try {
        const out = await d.call('/accounts/import/check', { arquivo: arquivo(PLANILHA) });
        assert.equal(out.status, 403); assert.equal(out.body.data, undefined, 'sem permissão, nenhuma linha volta');
        assert.deepEqual(denied.seen.map(item => item[0]), ['authorizeImport'], 'sem permissão, o arquivo nem é lido');
        // F3-R2 (B-1): o .xlsx hostil de uma conta sem permissão volta 403 (e não o 400 da leitura) em menos de 100 ms.
        const hostile = hostil('<worksheet><sheetData>' + '<row>'.repeat(400000));
        for (const path of ['/accounts/import/check', '/accounts/import']) {
            denied.seen.length = 0;
            const t0 = process.hrtime.bigint();
            const r = await d.call(path, { arquivo: { nome: 'h.xlsx', conteudo: hostile.toString('base64') }, ...(path.endsWith('check') ? {} : { confirmacao: 'x', linhas: [2] }) });
            const ms = Number(process.hrtime.bigint() - t0) / 1e6;
            assert.equal(r.status, 403, path); assert.equal(r.body.code, 'ACCOUNTS_FORBIDDEN');
            assert.ok(ms < 100, `${path}: ${ms.toFixed(0)} ms`);
            assert.deepEqual(denied.seen.map(item => item[0]), ['authorizeImport']);
        }
    } finally { await d.close(); }
});

test('rota importar: só o arquivo conferido, sem mudanças, pela mesma conta; cria só as linhas válidas pedidas, em partes, e registra na auditoria', async () => {
    const fake = fakeService();
    const { call, close } = await server(fake.service, { importBatch: 2 });
    try {
        const check = (await call('/accounts/import/check', { arquivo: arquivo(PLANILHA) })).body.data;
        assert.equal(check.limitePorPedido, 2);
        const base = { arquivo: arquivo(PLANILHA), confirmacao: check.confirmacao };
        fake.seen.length = 0;
        // Arquivo mudado depois da conferência (um e-mail trocado): recusado antes de qualquer coisa.
        const mudado = await call('/accounts/import', { ...base, arquivo: arquivo(PLANILHA.replace('duda@', 'dora@')), linhas: [2] });
        assert.equal(mudado.status, 409); assert.equal(mudado.body.code, 'ACCOUNTS_IMPORT_CHANGED'); assert.match(mudado.body.error, /não é a mesma que foi conferida/);
        assert.equal((await call('/accounts/import', { ...base, linhas: [2] }, OTHER)).body.code, 'ACCOUNTS_IMPORT_CHANGED', 'código de outra conta');
        assert.equal((await call('/accounts/import', { ...base, confirmacao: undefined, linhas: [2] })).status, 409);
        assert.deepEqual(fake.seen.filter(item => item[0] !== 'authorizeImport'), [], 'nada conferido, criado nem registrado');
        assert.equal((await call('/accounts/import', { ...base, linhas: [2, 3, 5] })).status, 400, 'mais linhas que o limite por pedido');
        assert.equal((await call('/accounts/import', { ...base, linhas: [] })).status, 400);
        assert.equal((await call('/accounts/import', { ...base, linhas: [2, 2] })).status, 400);
        assert.equal((await call('/accounts/import', { ...base, linhas: ['2'] })).status, 400);
        assert.equal((await call('/accounts/import', { ...base, linhas: [99] })).status, 400, 'linha que não existe');

        fake.seen.length = 0;
        const p1 = await call('/accounts/import', { ...base, linhas: [2, 4] });
        assert.equal(p1.status, 200);
        assert.deepEqual(fake.seen.map(item => item[0]), ['authorizeImport', 'checkImport', 'importRows', 'recordImport'], 'permissão, confere de novo antes de criar');
        assert.deepEqual(fake.seen[2][1], [{ linha: 2, nome: 'Ana Lima', email: 'ana@example.test', tipo: 'aluno', idTurma: TURMA }], 'linha inválida (4) não é criada');
        assert.deepEqual(p1.body.data.resultados.map(r => [r.linha, r.ok]), [[2, true], [4, false]]);
        assert.match(p1.body.data.resultados[1].erro, /Já existe uma conta com este e-mail/);
        assert.equal(p1.body.data.resultados[0].senhaTemporaria, 'Abcd-Efgh-2345-Jkmn');
        assert.deepEqual(fake.seen[3][1], { hash: check.hash, formato: 'csv', linhas: 2, criadas: 1, recusadas: 1, vinculadas: 1 });
        assert.equal(p1.body.data.auditada, true);
        const p2 = await call('/accounts/import', { ...base, linhas: [3, 5] });
        assert.deepEqual(p2.body.data.resultados.map(r => r.linha), [3, 5]);
    } finally { await close(); }

    const semAuditoria = fakeService({ recordFails: true });
    const logs = [];
    const s = await server(semAuditoria.service, { logger: { warn: line => logs.push(line) } });
    try {
        const check = (await s.call('/accounts/import/check', { arquivo: arquivo(PLANILHA) })).body.data;
        const out = await s.call('/accounts/import', { arquivo: arquivo(PLANILHA), confirmacao: check.confirmacao, linhas: [2] });
        assert.equal(out.status, 200); assert.equal(out.body.data.auditada, false); assert.equal(out.body.data.resultados[0].senhaTemporaria, 'Abcd-Efgh-2345-Jkmn', 'a senha gerada não se perde');
        // F3-R2 (M-6): o log leva só o código do erro, sem nada da planilha nem senhas.
        assert.deepEqual(logs.map(line => JSON.parse(line)), [{ level: 'warn', event: 'contas_importacao_auditoria_falhou', code: 'ACCOUNTS_UNAVAILABLE' }]);
        assert.ok(!logs.join('').includes('example.test') && !logs.join('').includes('Abcd-'));
    } finally { await s.close(); }

    let now = Date.now();
    const vencida = fakeService();
    const v = await server(vencida.service, { confirmation: createConfirmation({ now: () => now, ttlMs: 1000 }) });
    try {
        const check = (await v.call('/accounts/import/check', { arquivo: arquivo(PLANILHA) })).body.data;
        now += 2000;
        const out = await v.call('/accounts/import', { arquivo: arquivo(PLANILHA), confirmacao: check.confirmacao, linhas: [2] });
        assert.equal(out.status, 409); assert.equal(out.body.code, 'ACCOUNTS_IMPORT_EXPIRED'); assert.match(out.body.error, /expirou/);
    } finally { await v.close(); }
});

test('limites: arquivo e linhas vêm da configuração (padrão e faixa validados); o corpo da importação tem leitor próprio no app', async () => {
    const fake = fakeService();
    const big = 'nome;email;tipo\n' + Array.from({ length: 30 }, (_, i) => `Pessoa ${i};p${i}@example.test;aluno`).join('\n');
    const { call, close } = await server(fake.service, { importMaxRows: 20, importMaxBytes: 64 * 1024 });
    try {
        const out = await call('/accounts/import/check', { arquivo: arquivo(big) });
        assert.equal(out.status, 400); assert.match(out.body.error, /mais de 20 linhas|máximo é 20/);
        assert.equal((await call('/accounts/import/check', { arquivo: arquivo('x'.repeat(66 * 1024)) })).body.error, 'O arquivo é grande demais (máximo de 64 KB). Divida em arquivos menores.');
        const enorme = await call('/accounts/import/check', { arquivo: arquivo('x'.repeat(200 * 1024)) });
        assert.equal(enorme.status, 413, 'corpo acima do limite calculado nem é lido');
        assert.equal(enorme.body.error, 'O arquivo é grande demais (máximo de 64 KB). Divida em arquivos menores.');
    } finally { await close(); }
    assert.ok(importBodyLimit(1024 * 1024) > (1024 * 1024 * 4) / 3);
    assert.deepEqual(IMPORT_PATHS, ['/api/accounts/import/check', '/api/accounts/import']);
    assert.match(fs.readFileSync('src/app.js', 'utf8'), /ACCOUNTS_IMPORT_PATHS\.includes\(req\.path\)/);
    const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true', CORS_ORIGIN: 'https://sgtca.escola.test',
        SUPABASE_URL: 'https://supabase.escola.test', SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };
    const config = loadConfig(env);
    assert.deepEqual([config.accountsImportMaxRows, config.accountsImportMaxKb, config.accountsImportBatch], [500, 1024, 25]);
    assert.deepEqual((({ accountsImportMaxRows, accountsImportMaxKb, accountsImportBatch }) => [accountsImportMaxRows, accountsImportMaxKb, accountsImportBatch])(
        loadConfig({ ...env, ACCOUNTS_IMPORT_MAX_ROWS: '5000', ACCOUNTS_IMPORT_MAX_KB: '16', ACCOUNTS_IMPORT_BATCH: '50' })), [5000, 16, 50]);
    for (const bad of [{ ACCOUNTS_IMPORT_MAX_ROWS: '0' }, { ACCOUNTS_IMPORT_MAX_ROWS: '5001' }, { ACCOUNTS_IMPORT_MAX_KB: '15' }, { ACCOUNTS_IMPORT_MAX_KB: '10241' },
        { ACCOUNTS_IMPORT_BATCH: '0' }, { ACCOUNTS_IMPORT_BATCH: '51' }, { ACCOUNTS_IMPORT_BATCH: 'x' }])
        assert.throws(() => loadConfig({ ...env, ...bad }), /ACCOUNTS_IMPORT_/);
    const example = fs.readFileSync('.env.example', 'utf8');
    for (const name of ['ACCOUNTS_IMPORT_MAX_ROWS', 'ACCOUNTS_IMPORT_MAX_KB', 'ACCOUNTS_IMPORT_BATCH']) assert.match(example, new RegExp(`# ${name}=`));
});

test('migração 092: ensaio só lê e devolve só quais e-mails estão em uso; auditoria sem dados pessoais; permissões só para a API', () => {
    const sql = fs.readFileSync('database/migrations/202611210092_accounts_import_check.sql', 'utf8');
    const ensaio = sql.slice(sql.indexOf('CREATE FUNCTION sgtca.ensaiar_importacao_contas_092'), sql.indexOf('CREATE FUNCTION sgtca.registrar_importacao_contas_092'));
    assert.match(ensaio, /_exigir_gestao_contas_066\(NULL, NULL\)/, 'mesma permissão de quem lista contas');
    assert.doesNotMatch(ensaio, /\b(INSERT|UPDATE|DELETE|_registrar_evento)\b/, 'o ensaio não grava');
    assert.doesNotMatch(ensaio, /u\.(nome|id|funcao|ativo)\b/, 'sobre contas existentes, nada além de "em uso"');
    const registro = sql.slice(sql.indexOf('CREATE FUNCTION sgtca.registrar_importacao_contas_092'));
    assert.match(registro, /'conta\.importacao_lote'/);
    assert.doesNotMatch(registro, /email|nome|senha/i);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION %s TO sgtca_api/);
    assert.doesNotMatch(sql, /CREATE OR REPLACE FUNCTION/, 'nenhuma função existente é trocada');
});
