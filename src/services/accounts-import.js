'use strict';
// F3-B: leitura e conferência da planilha de importação de contas (sem banco). Aceita CSV e .xlsx.
// O .xlsx é lido aqui mesmo, com zlib do Node (é um ZIP com XML), sem dependência nova: só a primeira aba, só texto,
// número e booleano (fórmulas valem pelo último valor salvo). Arquivo cifrado, ZIP64, .xls antigo e .ods são recusados.
// Nada disto grava, registra em log ou guarda o conteúdo: a rota recebe o arquivo, confere e devolve linha a linha.
const crypto = require('node:crypto');
const zlib = require('node:zlib');

class ImportFileError extends Error {}
const fail = message => { throw new ImportFileError(message); };

// ───────────── texto do CSV ─────────────
function decodeText(buffer) {
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer.subarray(2));
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer.subarray(2));
    const body = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? buffer.subarray(3) : buffer;
    try { return new TextDecoder('utf-8', { fatal: true }).decode(body); }
    catch { return new TextDecoder('windows-1252').decode(body); } // CSV salvo pelo Excel em português ("CSV separado por ;")
}

// Separador: o que mais aparece (fora de aspas) na primeira linha com conteúdo; empate fica com ";" (padrão do Excel no Brasil).
function detectDelimiter(text) {
    const counts = { ';': 0, ',': 0, '\t': 0 };
    let quoted = false, seen = false;
    for (const ch of text) {
        if (ch === '"') quoted = !quoted;
        else if (!quoted && (ch === '\n' || ch === '\r')) { if (seen) break; }
        else if (!quoted && ch in counts) { counts[ch]++; seen = true; }
        else if (!quoted && ch.trim()) seen = true;
    }
    return ['\t', ',', ';'].reduce((best, ch) => (counts[ch] >= counts[best] ? ch : best), ';');
}

// CSV no formato RFC 4180 (aspas duplas, "" dentro de aspas, quebra de linha dentro de aspas). Cada registro é uma
// linha da planilha (é o número que a pessoa vê no Excel). Devolve [{ linha, celulas }].
function parseCsv(text, maxRows) {
    const delimiter = detectDelimiter(text);
    const rows = [];
    let cell = '', cells = [], quoted = false, i = 0, line = 1;
    const push = () => {
        cells.push(cell); cell = '';
        if (cells.some(value => value.trim())) {
            rows.push({ linha: line, celulas: cells });
            if (rows.length > maxRows + 1) fail(`A planilha tem mais de ${maxRows} linhas. Divida em arquivos menores e importe um de cada vez.`);
        }
        cells = []; line++;
    };
    while (i < text.length) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 2; continue; }
            if (ch === '"') { quoted = false; i++; continue; }
            cell += ch; i++; continue;
        }
        if (ch === '"' && !cell.trim()) { cell = ''; quoted = true; i++; continue; }
        if (ch === delimiter) { cells.push(cell); cell = ''; i++; continue; }
        if (ch === '\r' || ch === '\n') { push(); i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1; continue; }
        cell += ch; i++;
    }
    if (quoted) fail('O arquivo CSV tem aspas abertas e não fechadas. Confira a planilha e salve de novo.');
    if (cell || cells.length) push();
    return rows;
}

// ───────────── .xlsx (ZIP + XML) ─────────────
// F3-R2 (B-1, I-3): o leitor roda no laço de eventos do Node, então todo custo precisa ser linear e limitado:
//  - o diretório central é lido uma vez, com no máximo XLSX_MAX_ENTRIES entradas; nomes repetidos e entradas que se
//    sobrepõem (duas entradas no mesmo bloco, ou entrada dentro do diretório) são recusados;
//  - só as 4 entradas esperadas são descomprimidas, uma vez cada, dentro de um teto TOTAL (somado entre elas),
//    proporcional ao máximo de linhas (xlsxBudget);
//  - o XML é varrido com indexOf a partir da posição atual, sem expressões que voltem atrás: uma abertura sem o
//    fechamento correspondente encerra a leitura com "Não consegui ler esta planilha".
const NOT_XLSX = 'Não consegui ler esta planilha. Salve como .xlsx (Pasta de Trabalho do Excel) ou CSV e tente de novo.';
const TOO_BIG = 'A planilha é grande demais para importar. Divida em arquivos menores.';
const XLSX_MAX_ENTRIES = 1000;
// Teto total de descompressão: 1 MB fixo (workbook, relações e folga) + 4 KB por linha permitida, entre 2 MB e 16 MB.
// Uma linha com nome, e-mail, tipo e turma ocupa uns 0,3 a 1,5 KB de XML (aba + textos compartilhados); 4 KB cobre
// nomes longos, acentos (2 bytes em UTF-8) e atributos de estilo. Padrão (500 linhas): 3 MB. Máximo (5000): 16 MB.
const XLSX_BUDGET_MIN = 2 * 1024 * 1024, XLSX_BUDGET_MAX = 16 * 1024 * 1024;
function xlsxBudget(maxRows) {
    return Math.min(XLSX_BUDGET_MAX, Math.max(XLSX_BUDGET_MIN, 1024 * 1024 + maxRows * 4 * 1024));
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlText(value) {
    return value.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (all, name) => {
        if (name[0] !== '#') return XML_ENTITIES[name];
        const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

// Diretório central → Map(nome → entrada), conferido por inteiro antes de descomprimir qualquer coisa.
function zipDirectory(buffer) {
    let eocd = -1;
    for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i--) {
        if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) fail(NOT_XLSX);
    const count = buffer.readUInt16LE(eocd + 10), cdSize = buffer.readUInt32LE(eocd + 12), cdOffset = buffer.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff || cdOffset + cdSize > buffer.length) fail(NOT_XLSX);
    if (count > XLSX_MAX_ENTRIES) fail(NOT_XLSX);
    const entries = new Map(), spans = [];
    let p = cdOffset;
    for (let n = 0; n < count; n++) {
        if (p + 46 > cdOffset + cdSize || buffer.readUInt32LE(p) !== 0x02014b50) fail(NOT_XLSX);
        const flags = buffer.readUInt16LE(p + 8), method = buffer.readUInt16LE(p + 10);
        const compressed = buffer.readUInt32LE(p + 20), size = buffer.readUInt32LE(p + 24);
        const nameLength = buffer.readUInt16LE(p + 28), extraLength = buffer.readUInt16LE(p + 30), commentLength = buffer.readUInt16LE(p + 32);
        const local = buffer.readUInt32LE(p + 42);
        if (p + 46 + nameLength > cdOffset + cdSize) fail(NOT_XLSX);
        const name = buffer.subarray(p + 46, p + 46 + nameLength).toString('utf8');
        p += 46 + nameLength + extraLength + commentLength;
        if (entries.has(name)) fail(NOT_XLSX); // o mesmo nome duas vezes: um ZIP de verdade nunca faz isso
        if (local + 30 > cdOffset || buffer.readUInt32LE(local) !== 0x04034b50) fail(NOT_XLSX);
        const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
        if (start + compressed > cdOffset) fail(NOT_XLSX);
        spans.push([local, start + compressed]);
        entries.set(name, { flags, method, compressed, size, start });
    }
    if (p > cdOffset + cdSize) fail(NOT_XLSX);
    spans.sort((a, b) => a[0] - b[0]);
    for (let k = 1; k < spans.length; k++) if (spans[k][0] < spans[k - 1][1]) fail(NOT_XLSX); // blocos sobrepostos
    return entries;
}

// Descompressão com teto total: cada entrada lida consome o que sobrou do orçamento.
function zipReader(buffer, budget) {
    const entries = zipDirectory(buffer);
    let remaining = budget;
    const read = new Map();
    return name => {
        if (read.has(name)) return read.get(name);
        const entry = entries.get(name);
        if (!entry) { read.set(name, undefined); return undefined; }
        if (entry.flags & 1) fail('A planilha está protegida por senha. Tire a proteção, salve e tente de novo.');
        if (entry.method !== 0 && entry.method !== 8) fail(NOT_XLSX);
        if (entry.size > remaining) fail(TOO_BIG);
        const data = buffer.subarray(entry.start, entry.start + entry.compressed);
        let out;
        if (entry.method === 0) out = data;
        else {
            try { out = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, remaining) }); }
            catch (error) { fail(error?.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError ? TOO_BIG : NOT_XLSX); }
        }
        if (out.length > remaining) fail(TOO_BIG);
        if (out.length !== entry.size) fail(NOT_XLSX);
        remaining -= out.length;
        const text = out.toString('utf8');
        read.set(name, text);
        return text;
    };
}

// ── varredura linear do XML ──
const NAME_CHAR = /[A-Za-z0-9_:.\-]/;
// Próximo elemento cujo nome local (sem prefixo) é um dos pedidos, a partir de "from" e antes de "until".
// Devolve { name, local, attrs, inner, end } (end = posição logo depois do elemento) ou null.
// Um elemento achado sem ">" ou sem o fechamento "</nome>" encerra a leitura (arquivo malformado).
function nextElement(xml, locals, from, until = xml.length) {
    let i = from;
    while (i < until) {
        i = xml.indexOf('<', i);
        if (i < 0 || i >= until) return null;
        let j = i + 1;
        while (j < until && NAME_CHAR.test(xml[j])) j++;
        const name = xml.slice(i + 1, j);
        const colon = name.lastIndexOf(':');
        const local = colon >= 0 ? name.slice(colon + 1) : name;
        if (!name || !locals.includes(local) || (j < until && !/[\s/>]/.test(xml[j]))) { i = j > i + 1 ? j : i + 1; continue; }
        const close = xml.indexOf('>', j);
        if (close < 0 || close >= until) fail(NOT_XLSX);
        const selfClosing = xml[close - 1] === '/';
        const attrs = xml.slice(j, selfClosing ? close - 1 : close);
        if (selfClosing) return { name, local, attrs, inner: '', innerStart: close + 1, innerEnd: close + 1, end: close + 1 };
        const endTag = xml.indexOf(`</${name}>`, close + 1);
        if (endTag < 0 || endTag + name.length + 3 > until) fail(NOT_XLSX);
        return { name, local, attrs, innerStart: close + 1, innerEnd: endTag, end: endTag + name.length + 3,
            get inner() { return xml.slice(close + 1, endTag); } };
    }
    return null;
}
// Atributos de uma etiqueta, lidos da esquerda para a direita (nome="valor" ou nome='valor').
function attrsOf(text) {
    const out = new Map();
    let i = 0;
    const n = text.length;
    while (i < n) {
        while (i < n && /\s/.test(text[i])) i++;
        const nameStart = i;
        while (i < n && text[i] !== '=' && !/\s/.test(text[i])) i++;
        const name = text.slice(nameStart, i);
        while (i < n && /\s/.test(text[i])) i++;
        if (text[i] !== '=' || !name) break;
        i++;
        while (i < n && /\s/.test(text[i])) i++;
        const quote = text[i];
        if (quote !== '"' && quote !== "'") break;
        const endQuote = text.indexOf(quote, i + 1);
        if (endQuote < 0) break;
        if (!out.has(name)) out.set(name, xmlText(text.slice(i + 1, endQuote)));
        i = endQuote + 1;
    }
    return out;
}
// Texto de um <si> ou <is>: junta os <t>, inclusive os de <r>, e ignora a leitura fonética (<rPh>).
function textRuns(xml, from, until) {
    let out = '', pos = from;
    for (;;) {
        const el = nextElement(xml, ['t', 'rPh'], pos, until);
        if (!el) return out;
        if (el.local === 't') out += xmlText(xml.slice(el.innerStart, el.innerEnd));
        pos = el.end;
    }
}

function columnIndex(ref) {
    const letters = /^([A-Z]{1,3})\d*$/.exec(ref || '');
    if (!letters) return null;
    let n = 0;
    for (const ch of letters[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
}

function parseXlsx(buffer, maxRows, budget = xlsxBudget(maxRows)) {
    const entry = zipReader(buffer, budget);
    const workbook = entry('xl/workbook.xml'), rels = entry('xl/_rels/workbook.xml.rels'), sst = entry('xl/sharedStrings.xml');
    if (!workbook || !rels) fail(NOT_XLSX);
    const sheet = nextElement(workbook, ['sheet'], 0);
    let relId = null;
    if (sheet) for (const [key, value] of attrsOf(sheet.attrs)) if (/^[\w.-]+:id$/.test(key)) { relId = value; break; }
    if (!relId) fail(NOT_XLSX);
    let target = null;
    for (let pos = 0, rel; (rel = nextElement(rels, ['Relationship'], pos)); pos = rel.end) {
        const a = attrsOf(rel.attrs);
        if (a.get('Id') === relId) { target = a.get('Target') ?? null; break; }
    }
    if (!target) fail(NOT_XLSX);
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`.replace(/\/\.\//g, '/');
    const sheetXml = entry(path);
    if (!sheetXml) fail(NOT_XLSX);

    const shared = [];
    if (sst) for (let pos = 0, si; (si = nextElement(sst, ['si'], pos)); pos = si.end) shared.push(textRuns(sst, si.innerStart, si.innerEnd));
    const rows = [];
    let lastLine = 0;
    for (let pos = 0, row; (row = nextElement(sheetXml, ['row'], pos)); pos = row.end) {
        const declared = Number(attrsOf(row.attrs).get('r'));
        const linha = Number.isSafeInteger(declared) && declared > lastLine ? declared : lastLine + 1;
        lastLine = linha;
        const celulas = [];
        let next = 0;
        for (let cpos = row.innerStart, c; (c = nextElement(sheetXml, ['c'], cpos, row.innerEnd)); cpos = c.end) {
            const a = attrsOf(c.attrs);
            const index = columnIndex(a.get('r')) ?? next;
            next = index + 1;
            if (index > 200) continue;
            const type = a.get('t');
            const vEl = nextElement(sheetXml, ['v'], c.innerStart, c.innerEnd);
            const v = vEl && vEl.local === 'v' ? sheetXml.slice(vEl.innerStart, vEl.innerEnd) : undefined;
            let value = '';
            if (type === 's') value = shared[Number(v)] ?? '';
            else if (type === 'inlineStr') value = textRuns(sheetXml, c.innerStart, c.innerEnd);
            else if (type === 'b') value = v === '1' ? 'VERDADEIRO' : v === '0' ? 'FALSO' : '';
            else if (type === 'e') value = '';
            else value = v === undefined ? '' : xmlText(v);
            celulas[index] = value;
        }
        for (let k = 0; k < celulas.length; k++) if (celulas[k] === undefined) celulas[k] = '';
        if (celulas.some(value => value.trim())) {
            rows.push({ linha, celulas });
            if (rows.length > maxRows + 1) fail(`A planilha tem mais de ${maxRows} linhas. Divida em arquivos menores e importe um de cada vez.`);
        }
    }
    return rows;
}

// ───────────── arquivo → tabela ─────────────
function sniffFormat(buffer, fileName) {
    const name = String(fileName || '').toLowerCase();
    if (buffer.length >= 8 && buffer.readUInt32BE(0) === 0xd0cf11e0) fail('O formato .xls antigo não é aceito. No Excel, use "Salvar como" e escolha .xlsx ou CSV.');
    if (buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50) {
        if (name.endsWith('.ods')) fail('Planilhas .ods não são aceitas. Salve como .xlsx ou CSV e tente de novo.');
        return 'xlsx';
    }
    if (name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.ods')) fail('Não consegui ler esta planilha. Salve como .xlsx (Pasta de Trabalho do Excel) ou CSV e tente de novo.');
    if (buffer.subarray(0, 4096).includes(0) && !(buffer[0] === 0xff || buffer[0] === 0xfe)) fail('Este arquivo não é uma planilha CSV nem .xlsx.');
    return 'csv';
}

const plain = value => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
const HEADERS = {
    nome: ['nome', 'nome completo', 'nome da pessoa'],
    email: ['email', 'e mail', 'endereco de email', 'endereco de e mail', 'correio eletronico'],
    tipo: ['tipo', 'tipo de conta', 'perfil'],
    turma: ['turma', 'codigo da turma', 'turma codigo'],
};
const COLUMN_LABEL = { nome: 'nome', email: 'e-mail', tipo: 'tipo', turma: 'turma' };
function headerKey(value) {
    const p = plain(value);
    return Object.keys(HEADERS).find(key => HEADERS[key].includes(p)) || null;
}

// Primeira linha com conteúdo é o cabeçalho (nome, e-mail, tipo e, se quiser, turma, em qualquer ordem). Sem
// cabeçalho, vale o formato antigo: nome; e-mail; tipo (; turma), reconhecido pelo "@" na segunda coluna.
function toTable(rows) {
    if (!rows.length) fail('A planilha está vazia. Preencha uma conta por linha, com nome, e-mail e tipo.');
    const first = rows[0];
    const keys = first.celulas.map(headerKey);
    let columns, data;
    if (keys.some(Boolean)) {
        columns = {};
        keys.forEach((key, index) => {
            if (!key) return;
            if (key in columns) fail(`A coluna "${COLUMN_LABEL[key]}" aparece mais de uma vez no cabeçalho. Deixe só uma.`);
            columns[key] = index;
        });
        const missing = ['nome', 'email', 'tipo'].filter(key => !(key in columns));
        if (missing.length) fail(`Falta a coluna ${missing.map(key => `"${COLUMN_LABEL[key]}"`).join(' e ')} no cabeçalho. A primeira linha precisa ter: nome, e-mail, tipo (e, se quiser, turma).`);
        data = rows.slice(1);
    } else if (first.celulas.length >= 3 && first.celulas[1].includes('@')) {
        columns = { nome: 0, email: 1, tipo: 2, ...(first.celulas.length >= 4 ? { turma: 3 } : {}) };
        data = rows;
    } else {
        fail('Não encontrei o cabeçalho. A primeira linha precisa ter as colunas nome, e-mail, tipo (e, se quiser, turma).');
    }
    if (!data.length) fail('A planilha só tem o cabeçalho. Preencha uma conta por linha abaixo dele.');
    return { temTurma: 'turma' in columns, linhas: data.map(row => {
        const get = key => (key in columns ? String(row.celulas[columns[key]] ?? '') : '');
        return { linha: row.linha, nome: get('nome'), email: get('email'), tipo: get('tipo'), turma: get('turma') };
    }) };
}

function readSpreadsheet(buffer, fileName, { maxRows, maxBytes }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) fail('O arquivo está vazio.');
    if (buffer.length > maxBytes) fail(`O arquivo é grande demais (máximo de ${formatBytes(maxBytes)}). Divida em arquivos menores.`);
    const formato = sniffFormat(buffer, fileName);
    const rows = formato === 'xlsx' ? parseXlsx(buffer, maxRows) : parseCsv(decodeText(buffer), maxRows);
    const table = toTable(rows);
    if (table.linhas.length > maxRows) fail(`A planilha tem ${table.linhas.length} linhas; o máximo é ${maxRows}. Divida em arquivos menores e importe um de cada vez.`);
    return { formato, hash: crypto.createHash('sha256').update(buffer).digest('hex'), ...table };
}
function formatBytes(bytes) {
    return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB` : `${Math.round(bytes / 1024)} KB`;
}

// ───────────── conferência de cada linha ─────────────
// Mesmas regras do banco (066): nome de 2 a 200 caracteres sem controle; e-mail de 6 a 254, no mesmo formato.
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const TYPE_WORDS = {
    aluno: ['aluno', 'aluna', 'estudante'],
    professor: ['professor', 'professora', 'docente'],
    avaliador: ['avaliador', 'avaliadora', 'avaliador externo', 'avaliadora externa'],
    admin: ['equipe', 'equipe de gestao', 'gestao', 'admin'],
};
function typeOf(value) { const p = plain(value); return Object.keys(TYPE_WORDS).find(key => TYPE_WORDS[key].includes(p)) || null; }
const CONTROL = /[\u0000-\u001f\u007f]/;

// Primeira etapa (sem banco): forma de cada campo e e-mails repetidos dentro da própria planilha.
function checkRows(linhas) {
    const out = linhas.map(row => {
        const erros = [];
        const nome = row.nome.replace(/\s+/g, ' ').trim();
        const email = row.email.trim().toLowerCase();
        const turma = row.turma.trim();
        if (!nome) erros.push('Falta o nome.');
        else if (Array.from(nome).length < 2 || Array.from(nome).length > 200 || CONTROL.test(nome)) erros.push('O nome precisa ter de 2 a 200 caracteres.');
        if (!email) erros.push('Falta o e-mail.');
        else if (email.length < 6 || email.length > 254 || !EMAIL.test(email)) erros.push(`O e-mail "${clip(row.email.trim())}" não é válido. Confira se está escrito certo.`);
        const tipo = typeOf(row.tipo);
        if (!row.tipo.trim()) erros.push('Falta o tipo de conta (aluno, professor, avaliador ou equipe).');
        else if (!tipo) erros.push(`O tipo "${clip(row.tipo.trim())}" não existe. Use aluno, professor, avaliador ou equipe.`);
        const turmaLonga = Array.from(turma).length > 120, turmaInvalida = CONTROL.test(turma);
        if (turma && turmaLonga) erros.push('O nome da turma é longo demais (máximo de 120 caracteres).');
        else if (turma && turmaInvalida) erros.push('A turma tem caracteres inválidos.');
        else if (!turma && tipo === 'aluno') erros.push('Informe o código ou nome da turma do aluno no ciclo vigente.');
        else if (turma && tipo && tipo !== 'aluno') erros.push('Só contas de aluno ficam numa turma. Deixe a turma vazia nesta linha.');
        return { linha: row.linha, nome, email, tipo, turma, consultarTurma: Boolean(turma) && tipo === 'aluno' && !turmaLonga && !turmaInvalida, erros };
    });
    const byEmail = new Map();
    for (const row of out) if (row.email && EMAIL.test(row.email)) byEmail.set(row.email, [...(byEmail.get(row.email) || []), row.linha]);
    for (const row of out) {
        const lines = byEmail.get(row.email);
        if (lines && lines.length > 1) {
            const others = lines.filter(n => n !== row.linha);
            row.erros.push(`O mesmo e-mail aparece também na${others.length > 1 ? 's linhas' : ' linha'} ${listNumbers(others)} da planilha. Deixe só uma linha por pessoa.`);
        }
    }
    return out;
}
function clip(value) { const chars = Array.from(value); return chars.length > 60 ? `${chars.slice(0, 59).join('')}…` : value; }
function listNumbers(numbers) {
    const shown = numbers.slice(0, 5).map(String);
    if (numbers.length > 5) return `${shown.join(', ')} e mais ${numbers.length - 5}`;
    return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} e ${shown.at(-1)}` : shown[0];
}

// O que pedir ao banco: e-mails bem formados e turmas citadas em linhas de aluno.
function lookupKeys(rows) {
    const emails = [...new Set(rows.filter(row => row.email && EMAIL.test(row.email)).map(row => row.email))];
    const turmas = [...new Set(rows.filter(row => row.consultarTurma).map(row => row.turma))];
    return { emails, turmas };
}

// Segunda etapa: o que só o banco sabe (e-mail já cadastrado, turma vigente, permissão para criar equipe e vincular).
function applyLookup(rows, lookup) {
    return rows.map(row => {
        const erros = [...row.erros];
        let idTurma = null, turmaRotulo = null;
        if (row.tipo === 'admin' && !lookup.podeCriarEquipe) erros.push('Sua conta não pode criar contas de equipe. Só o gestor de permissões cria esse tipo.');
        if (row.email && lookup.emailsEmUso.has(row.email)) erros.push('Já existe uma conta com este e-mail.');
        if (row.consultarTurma) {
            const t = lookup.turmas.get(row.turma);
            if (!t || t.encontradas === 0) erros.push(`A turma "${clip(row.turma)}" não foi encontrada no ciclo vigente. Confira o código ou o nome da turma no cadastro da escola.`);
            else if (t.encontradas > 1) erros.push(`Há mais de uma turma chamada "${clip(row.turma)}". Use o código da turma.`);
            else if (!t.podeVincular) erros.push(`Sua conta não pode colocar alunos na turma ${t.rotulo}. Peça ajuda à coordenação.`);
            else { idTurma = t.id; turmaRotulo = t.rotulo; }
        }
        return { linha: row.linha, nome: row.nome, email: row.email, tipo: row.tipo, turma: row.turma, turmaRotulo, idTurma, ok: erros.length === 0, erros };
    });
}

// ───────────── confirmação: a importação só aceita o arquivo que acabou de ser conferido ─────────────
// Código assinado (HMAC com chave sorteada quando o servidor sobe) que amarra quem conferiu, o hash do arquivo e a
// validade. Reiniciar o servidor invalida os códigos: basta conferir de novo.
function createConfirmation({ key = crypto.randomBytes(32), ttlMs = 30 * 60 * 1000, now = Date.now } = {}) {
    const sign = (userId, hash, expires) => crypto.createHmac('sha256', key).update(`contas-importacao\n${userId}\n${hash}\n${expires}`).digest('base64url');
    return {
        issue(userId, hash) { const expires = now() + ttlMs; return `${expires}.${sign(userId, hash, expires)}`; },
        verify(token, userId, hash) {
            if (typeof token !== 'string' || !/^\d{13}\.[A-Za-z0-9_-]{43}$/.test(token)) return 'invalido';
            const [expires, mac] = token.split('.');
            const expected = Buffer.from(sign(userId, hash, Number(expires))), given = Buffer.from(mac);
            if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return 'invalido';
            return Number(expires) < now() ? 'expirado' : 'ok';
        },
    };
}

module.exports = { readSpreadsheet, xlsxBudget, XLSX_MAX_ENTRIES, checkRows, lookupKeys, applyLookup, createConfirmation, ImportFileError, parseCsv, parseXlsx, decodeText, formatBytes };
