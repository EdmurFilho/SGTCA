// F4-B: extrai o texto de UM PDF já aprovado pela quarentena. Roda sempre em subprocesso próprio, sem shell,
// com ambiente mínimo e limites de CPU, memória total (vigia em /proc), tempo e saída impostos por quem chama
// (src/infra/version-text-extractor.js). O --max-old-space-size limita só o heap do V8; a memória total é do vigia.
// Uso: node --max-old-space-size=<MB> extract-pdf-text.mjs <arquivo.pdf> <max_caracteres> <max_paginas>
// Saída: UMA linha JSON em stdout: {"situacao":"extraido","paginas":N,"texto":"..."} | {"situacao":"sem_texto","paginas":N}
//   | {"situacao":"grande_demais"} | {"situacao":"falhou","motivo":"estrutura_invalida"}. Nenhum dado vai para stderr.
// Biblioteca: pdfjs-dist, a mesma que o navegador já usa para a prévia (dependência existente; nada novo instalado).
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const MAX_FILE_BYTES = 15 * 1024 * 1024;
// Falta de memória dentro do pdf.js (ArrayBuffer grande demais) é "grande demais", não "estrutura inválida".
const outOfMemory = error => error instanceof RangeError
    || /allocation failed|out of memory|Invalid (typed )?array length|Array buffer/i.test(String(error?.message ?? error));
const failure = error => (outOfMemory(error) ? { situacao: 'grande_demais' } : { situacao: 'falhou', motivo: 'estrutura_invalida' });
const write = value => new Promise(resolve => process.stdout.write(`${JSON.stringify(value)}\n`, resolve));

// Texto legível e estável para comparar: NFC, sem caracteres de controle, espaços simples, no máximo uma linha vazia.
export function normalizeText(value) {
    return String(value).normalize('NFC')
        .replace(/\r\n?/g, '\n')
        .replace(/[\t\f\v  -​  　]/g, ' ')
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f­﻿￾￿]/g, '')
        // Metades de par substituto soltas saem; pares válidos ficam.
        .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
        .replace(/ {2,}/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export async function extract(file, maxChars, maxPages) {
    const info = await stat(file);
    if (!info.isFile() || info.size < 1 || info.size > MAX_FILE_BYTES) return { situacao: 'falhou', motivo: 'estrutura_invalida' };
    const data = new Uint8Array(await readFile(file));
    const require = createRequire(import.meta.url);
    const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const pdfjs = await import(require.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
    const task = pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false, disableFontFace: true, useSystemFonts: false,
        verbosity: 0, cMapUrl: path.join(root, 'cmaps') + path.sep, cMapPacked: true,
        standardFontDataUrl: path.join(root, 'standard_fonts') + path.sep, useWasm: false });
    let doc;
    try {
        try { doc = await task.promise; } catch (error) { return failure(error); }
        if (!Number.isSafeInteger(doc.numPages) || doc.numPages < 1) return { situacao: 'falhou', motivo: 'estrutura_invalida' };
        if (doc.numPages > maxPages) return { situacao: 'grande_demais' };
        const pages = [];
        let size = 0;
        for (let n = 1; n <= doc.numPages; n++) {
            let text = '';
            try {
                const page = await doc.getPage(n);
                const content = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
                for (const item of content.items) {
                    if (typeof item?.str !== 'string') continue;
                    text += item.str;
                    if (item.hasEOL) text += '\n';
                }
                page.cleanup();
            } catch (error) { return failure(error); }
            size += text.length;
            // Teto antes de normalizar (x2: espaços e quebras somem na normalização) para não acumular sem limite.
            if (size > maxChars * 2) return { situacao: 'grande_demais' };
            pages.push(text);
        }
        const texto = normalizeText(pages.join('\n\n'));
        if (!/[\p{L}\p{N}]/u.test(texto)) return { situacao: 'sem_texto', paginas: doc.numPages };
        if (texto.length > maxChars) return { situacao: 'grande_demais' };
        return { situacao: 'extraido', paginas: doc.numPages, texto };
    } finally {
        try { await task.destroy(); } catch { /* já encerrado */ }
    }
}

async function main() {
    const [file, rawChars, rawPages] = process.argv.slice(2);
    const maxChars = Number(rawChars), maxPages = Number(rawPages);
    if (typeof file !== 'string' || !path.isAbsolute(file) || !Number.isSafeInteger(maxChars) || maxChars < 1000 || maxChars > 400000
        || !Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 5000) { process.exitCode = 2; return; }
    let result;
    try { result = await extract(file, maxChars, maxPages); } catch (error) { result = failure(error); }
    await write(result);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
    // pdf.js avisa no console; nada de conteúdo do documento pode sair por stderr.
    console.log = console.warn = console.error = console.info = () => {};
    main().then(() => process.exit(process.exitCode ?? 0), () => process.exit(1));
}
