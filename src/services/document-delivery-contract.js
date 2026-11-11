'use strict';
// Contrato v2 de entrega (12 colunas) compartilhado pela previa da preparacao e pela entrega oficial.
// Whitelist estrita: nada vindo do banco e aceito sem correspondencia completa de identidade, tipo e chave.
const { UUID_PATTERN, PDF_MIME, DOCX_MIME } = require('../validation');

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_PAGES = 300;
const FIELDS = ['schema', 'id_projeto', 'id_versao', 'id_tentativa', 'id_execucao', 'artefato', 'nome_entrega', 'tipo_entrega', 'tamanho_entrega', 'chave_entrega', 'sha256_entrega', 'paginas'];
const validId = v => typeof v === 'string' && UUID_PATTERN.test(v) && v === v.toLowerCase();
const validName = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 180 && !/[\\/\u0000-\u001f\u007f]/.test(v);

// owner: id da tentativa (preparacao) ou da versao oficial. use: 'previa' | 'download'.
// Retorna a linha normalizada (tamanho numerico) ou lanca Error('DELIVERY_CONTRACT').
// restrictOriginal (orientador/banca): o DOCX bruto nunca e aceito; o PDF derivado vale para previa E download.
// Sem restricao (aluno), o PDF derivado so serve para previa e o DOCX original so para download.
function normalizeDelivery(row, { preparation = false, projectId = null, ownerId, use, restrictOriginal = false }) {
    const bad = () => { throw new Error('DELIVERY_CONTRACT'); };
    if (!['previa', 'download'].includes(use) || !validId(ownerId) || (preparation && use !== 'previa')) bad();
    if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== FIELDS.length || FIELDS.some(f => !Object.hasOwn(row, f))) bad();
    const size = typeof row.tamanho_entrega === 'string' && /^[1-9][0-9]*$/.test(row.tamanho_entrega) ? Number(row.tamanho_entrega) : row.tamanho_entrega;
    if (row.schema !== 2 || !validId(row.id_projeto) || (projectId && row.id_projeto !== projectId)
        || !Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES
        || typeof row.sha256_entrega !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256_entrega)
        || !validName(row.nome_entrega) || ![PDF_MIME, DOCX_MIME].includes(row.tipo_entrega)) bad();
    if (preparation) {
        if (row.id_versao !== null || row.id_tentativa !== ownerId) bad();
    } else if (row.id_versao !== ownerId || !(row.id_tentativa === ownerId || row.id_tentativa === null)) bad();

    if (row.artefato === 'original') {
        if (row.paginas !== null) bad();
        const docx = row.tipo_entrega === DOCX_MIME;
        if (docx) {
            // DOCX original: somente download oficial, sempre com a conversao aprovada.
            if (restrictOriginal || preparation || use !== 'download' || !validId(row.id_execucao) || row.id_tentativa !== ownerId) bad();
            if (!/\.docx$/i.test(row.nome_entrega)) bad();
        } else if (row.id_execucao !== null) bad();
        if (row.chave_entrega !== `${row.id_projeto}/${ownerId}/original.${docx ? 'docx' : 'pdf'}`) bad();
    } else if (row.artefato === 'pdf_derivado') {
        if (!(use === 'previa' || (restrictOriginal && !preparation)) || row.tipo_entrega !== PDF_MIME || !validId(row.id_execucao) || row.id_tentativa !== ownerId
            || !Number.isInteger(row.paginas) || row.paginas < 1 || row.paginas > MAX_PAGES || !/\.pdf$/i.test(row.nome_entrega)
            || row.chave_entrega !== `${row.id_projeto}/${ownerId}/conversoes/${row.id_execucao}/documento.pdf`) bad();
    } else bad();
    return Object.fromEntries(FIELDS.map(f => [f, f === 'tamanho_entrega' ? size : row[f]]));
}

function signatureMatches(mime, bytes) {
    if (mime === PDF_MIME) return bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-';
    if (mime === DOCX_MIME) return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    return false;
}

const sameDelivery = (a, b) => FIELDS.every(f => a[f] === b[f]);

// DTO publico de disponibilidade por versao ja autorizada. Sem UUID de execucao, hash, chave ou evidencia.
function documentosDto({ tipo, nome, tamanho, originalDisponivel, previa }) {
    const ok = [PDF_MIME, DOCX_MIME].includes(tipo) && typeof nome === 'string' && Number.isSafeInteger(tamanho) && tamanho > 0 && typeof originalDisponivel === 'boolean';
    if (!ok) throw new Error('DELIVERY_CONTRACT');
    let p = null;
    if (previa) {
        if (previa.tipo !== PDF_MIME || !(previa.paginas === null || (Number.isInteger(previa.paginas) && previa.paginas >= 1 && previa.paginas <= MAX_PAGES))) throw new Error('DELIVERY_CONTRACT');
        p = { tipo: PDF_MIME, paginas: previa.paginas };
    }
    return { original: { disponivel: originalDisponivel, tipo, nome, tamanho }, previa: p };
}

module.exports = { FIELDS, MAX_BYTES, MAX_PAGES, validId, validName, normalizeDelivery, signatureMatches, sameDelivery, documentosDto };
