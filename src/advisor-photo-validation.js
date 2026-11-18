'use strict';
// F1-B (tarefa 1.2b): conferência da foto do orientador, sem dependência nova e sem confiar no navegador.
// Aceita só JPEG ou WebP, reconhecidos pelos primeiros bytes; lê as dimensões do próprio cabeçalho (exatamente
// 512 × 512); recusa PNG, GIF, SVG/texto, animação, dados depois do fim da imagem e marcas óbvias de "poliglota".
// No JPEG, os segmentos de metadados (Exif/XMP, comentários e APPn que não afetam a cor) antes da imagem são removidos
// antes de guardar: o que fica guardado é só a imagem. F1-R2: só JPEG de varredura única (baseline/estendido); o
// progressivo é recusado (o recorte da tela gera WebP ou JPEG baseline) e, depois dos dados da imagem, nada além do
// fim (FF D9) é aceito: metadados ou texto escondidos entre varreduras não passam. O WebP com metadados ou animação é recusado (o recorte não gera isso).
const { HttpError } = require('./errors');

const MAX_BYTES = 400 * 1024;
const MIN_BYTES = 100;
const SIDE = 512;
const TYPES = Object.freeze(['image/jpeg', 'image/webp']);

const MESSAGES = Object.freeze({
    FOTO_VAZIA: [422, 'O arquivo chegou vazio. Escolha a foto de novo.'],
    FOTO_GRANDE: [413, 'A foto passa de 400 KB. Use o recorte desta tela, que prepara um arquivo menor.'],
    FOTO_PNG: [415, 'Arquivos PNG não são guardados direto. Escolha a imagem pela tela de Orientadores, que converte a foto.'],
    FOTO_GIF: [415, 'Imagens GIF não são aceitas. Envie uma foto em JPEG ou WebP.'],
    FOTO_TEXTO: [415, 'Desenhos SVG e arquivos de texto não são aceitos. Envie uma foto em JPEG ou WebP.'],
    FOTO_TIPO: [415, 'Este arquivo não é uma foto em JPEG ou WebP. Escolha outra imagem.'],
    FOTO_TIPO_DIVERGENTE: [415, 'O tipo informado não corresponde ao conteúdo do arquivo. Envie a foto de novo pela tela.'],
    FOTO_INCOMPLETA: [422, 'A foto chegou incompleta. Tente enviar de novo.'],
    FOTO_INVALIDA: [422, 'Não foi possível ler esta foto. Tente com outra imagem.'],
    FOTO_FORMATO_RARO: [422, 'Esta foto usa uma variação de JPEG que não é aceita. Gere a foto de novo pela tela.'],
    FOTO_DIMENSOES: [422, 'A foto precisa ter exatamente 512 × 512 pixels. Use o recorte desta tela, que já prepara esse tamanho.'],
    FOTO_ANIMADA: [422, 'Imagens animadas não são aceitas. Envie uma foto parada.'],
    FOTO_METADADOS: [422, 'A foto traz dados extras (como local ou câmera). Gere a foto de novo pelo recorte desta tela.'],
    FOTO_CONTEUDO_SUSPEITO: [422, 'O arquivo traz conteúdo que não é de imagem e foi recusado. Gere a foto de novo pela tela.'],
});

function refuse(code) {
    const [status, message] = MESSAGES[code];
    return new HttpError(status, code, message);
}

// Marcas de texto que nunca aparecem por acaso numa imagem (5 bytes ou mais, sem diferenciar maiúsculas).
const SUSPICIOUS = Object.freeze(['<script', '<html', '<svg', '<?php', '<!doctype', '<iframe', '<body', '<?xml', '%pdf-', 'javascript:']
    .map(text => Buffer.from(text, 'latin1')));

function hasSuspiciousText(bytes) {
    // Busca ASCII sem diferenciar maiúsculas, sem converter o arquivo inteiro em texto.
    const lower = Buffer.from(bytes);
    for (let i = 0; i < lower.length; i++) { const c = lower[i]; if (c >= 0x41 && c <= 0x5a) lower[i] = c + 32; }
    return SUSPICIOUS.some(marker => lower.indexOf(marker) !== -1);
}

function sniff(bytes) {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    return null;
}

function otherKind(bytes) {
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'FOTO_PNG';
    if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'FOTO_GIF';
    // Texto: SVG, HTML, XML (com ou sem BOM e espaços antes).
    let i = 0;
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
    while (i < bytes.length && i < 64 && [0x09, 0x0a, 0x0d, 0x20].includes(bytes[i])) i++;
    if (bytes[i] === 0x3c) return 'FOTO_TEXTO';
    return 'FOTO_TIPO';
}

// Segmentos APPn que ficam: APP0 (JFIF), APP2 (perfil de cor ICC) e APP14 (Adobe: transformação de cor).
const KEEP_APP = new Set([0xe0, 0xe2, 0xee]);
const SOF_ACCEPTED = new Set([0xc0, 0xc1]);                     // F1-R2: progressivo (C2) fora
const SOF_ANY = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function parseJpeg(bytes) {
    const kept = [bytes.subarray(0, 2)];
    let i = 2, frame = null, removed = false;
    for (;;) {
        if (i >= bytes.length) throw refuse('FOTO_INCOMPLETA');
        if (bytes[i] !== 0xff) throw refuse('FOTO_INVALIDA');
        while (i < bytes.length && bytes[i] === 0xff) i++;          // bytes de preenchimento antes do marcador
        if (i >= bytes.length) throw refuse('FOTO_INCOMPLETA');
        const marker = bytes[i];
        const start = i - 1;
        if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) throw refuse('FOTO_INVALIDA');
        if (i + 2 >= bytes.length) throw refuse('FOTO_INCOMPLETA');
        const length = bytes.readUInt16BE(i + 1);
        if (length < 2) throw refuse('FOTO_INVALIDA');
        const end = i + 1 + length;
        if (end > bytes.length) throw refuse('FOTO_INCOMPLETA');
        if (SOF_ANY.has(marker)) {
            if (frame) throw refuse('FOTO_INVALIDA');
            if (!SOF_ACCEPTED.has(marker)) throw refuse('FOTO_FORMATO_RARO');
            if (length < 8) throw refuse('FOTO_INVALIDA');
            const components = bytes[i + 8];
            if (![1, 3].includes(components) || length !== 8 + 3 * components) throw refuse('FOTO_INVALIDA');
            frame = { height: bytes.readUInt16BE(i + 4), width: bytes.readUInt16BE(i + 6) };
        }
        const metadata = (marker >= 0xe0 && marker <= 0xef && !KEEP_APP.has(marker)) || marker === 0xfe;
        if (metadata) removed = true; else kept.push(bytes.subarray(start, end));
        i = end;
        if (marker === 0xda) break;                                   // início da imagem codificada
    }
    if (!frame) throw refuse('FOTO_INVALIDA');
    // Depois do SOS (única varredura): nos dados codificados, FF só aparece como FF 00 (byte FF), FF D0–D7 (reinício)
    // ou preenchimento; o primeiro outro marcador tem de ser o fim (FF D9), e só como último par de bytes.
    // Comentário/APPn ali é metadado escondido; outro SOS/DHT é varredura extra (progressivo disfarçado).
    let j = bytes.indexOf(0xff, i);
    for (;;) {
        if (j === -1 || j + 1 >= bytes.length) throw refuse('FOTO_INCOMPLETA');
        const next = bytes[j + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { j = bytes.indexOf(0xff, j + 2); continue; }
        if (next === 0xff) { j += 1; continue; }
        if (next === 0xd9) break;
        if ((next >= 0xe0 && next <= 0xef) || next === 0xfe) throw refuse('FOTO_METADADOS');
        throw refuse('FOTO_FORMATO_RARO');
    }
    if (j !== bytes.length - 2) throw refuse('FOTO_CONTEUDO_SUSPEITO');
    kept.push(bytes.subarray(i));
    return { width: frame.width, height: frame.height, bytes: removed ? Buffer.concat(kept) : bytes };
}

function parseWebp(bytes) {
    if (bytes.length < 20) throw refuse('FOTO_INCOMPLETA');
    const riffSize = bytes.readUInt32LE(4);
    if (riffSize + 8 > bytes.length) throw refuse('FOTO_INCOMPLETA');
    if (riffSize + 8 < bytes.length) throw refuse('FOTO_CONTEUDO_SUSPEITO');
    const chunks = [];
    let i = 12;
    while (i < bytes.length) {
        if (i + 8 > bytes.length) throw refuse('FOTO_INCOMPLETA');
        const fourcc = bytes.toString('latin1', i, i + 4);
        const size = bytes.readUInt32LE(i + 4);
        const dataStart = i + 8, dataEnd = dataStart + size;
        if (dataEnd > bytes.length) throw refuse('FOTO_INCOMPLETA');
        chunks.push({ fourcc, data: bytes.subarray(dataStart, dataEnd) });
        i = dataEnd + (size % 2);
        if (i > bytes.length) throw refuse('FOTO_INCOMPLETA');
    }
    if (!chunks.length) throw refuse('FOTO_INVALIDA');
    const image = chunk => {
        const d = chunk.data;
        if (chunk.fourcc === 'VP8 ') {
            if (d.length < 10 || (d[0] & 0x01) !== 0 || d[3] !== 0x9d || d[4] !== 0x01 || d[5] !== 0x2a) throw refuse('FOTO_INVALIDA');
            return { width: d.readUInt16LE(6) & 0x3fff, height: d.readUInt16LE(8) & 0x3fff };
        }
        if (chunk.fourcc === 'VP8L') {
            if (d.length < 5 || d[0] !== 0x2f) throw refuse('FOTO_INVALIDA');
            const bits = d.readUInt32LE(1);
            if ((bits >>> 29) !== 0) throw refuse('FOTO_INVALIDA');
            return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
        }
        throw refuse('FOTO_INVALIDA');
    };
    const [first, ...rest] = chunks;
    if (first.fourcc === 'VP8 ' || first.fourcc === 'VP8L') {
        if (rest.length) throw refuse(rest.some(c => ['EXIF', 'XMP '].includes(c.fourcc)) ? 'FOTO_METADADOS' : 'FOTO_CONTEUDO_SUSPEITO');
        return { ...image(first), bytes };
    }
    if (first.fourcc !== 'VP8X') throw refuse('FOTO_INVALIDA');
    const d = first.data;
    if (d.length !== 10) throw refuse('FOTO_INVALIDA');
    const flags = d[0];
    if (flags & 0x02) throw refuse('FOTO_ANIMADA');
    if (flags & 0x0c) throw refuse('FOTO_METADADOS');
    const canvas = { width: 1 + d.readUIntLE(4, 3), height: 1 + d.readUIntLE(7, 3) };
    let frame = null;
    for (const chunk of rest) {
        if (chunk.fourcc === 'ANIM' || chunk.fourcc === 'ANMF') throw refuse('FOTO_ANIMADA');
        if (chunk.fourcc === 'EXIF' || chunk.fourcc === 'XMP ') throw refuse('FOTO_METADADOS');
        if (chunk.fourcc === 'ICCP' || chunk.fourcc === 'ALPH') { if (frame) throw refuse('FOTO_CONTEUDO_SUSPEITO'); continue; }
        if (chunk.fourcc === 'VP8 ' || chunk.fourcc === 'VP8L') { if (frame) throw refuse('FOTO_CONTEUDO_SUSPEITO'); frame = image(chunk); continue; }
        throw refuse('FOTO_CONTEUDO_SUSPEITO');
    }
    if (!frame) throw refuse('FOTO_INVALIDA');
    if (frame.width !== canvas.width || frame.height !== canvas.height) throw refuse('FOTO_INVALIDA');
    return { ...canvas, bytes };
}

// Confere os bytes recebidos. `declaredType` é o Content-Type da requisição: se disser JPEG/WebP, tem de bater
// com o conteúdo; application/octet-stream não declara nada. Devolve { type, width, height, bytes } (bytes sem
// metadados, no caso do JPEG) ou lança HttpError com frase para a tela.
function inspectAdvisorPhoto(body, { declaredType = null } = {}) {
    if (!Buffer.isBuffer(body) || body.length === 0) throw refuse('FOTO_VAZIA');
    if (body.length > MAX_BYTES) throw refuse('FOTO_GRANDE');
    const type = sniff(body);
    if (!type) throw refuse(otherKind(body));
    if (declaredType && declaredType !== 'application/octet-stream' && declaredType !== type) throw refuse('FOTO_TIPO_DIVERGENTE');
    if (body.length < MIN_BYTES) throw refuse('FOTO_INCOMPLETA');
    const parsed = type === 'image/jpeg' ? parseJpeg(body) : parseWebp(body);
    if (parsed.width !== SIDE || parsed.height !== SIDE) throw refuse('FOTO_DIMENSOES');
    if (hasSuspiciousText(parsed.bytes)) throw refuse('FOTO_CONTEUDO_SUSPEITO');
    return Object.freeze({ type, width: parsed.width, height: parsed.height, bytes: parsed.bytes });
}

module.exports = { inspectAdvisorPhoto, ADVISOR_PHOTO_MAX_BYTES: MAX_BYTES, ADVISOR_PHOTO_SIDE: SIDE, ADVISOR_PHOTO_TYPES: TYPES, ADVISOR_PHOTO_MESSAGES: MESSAGES };
