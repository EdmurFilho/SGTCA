'use strict';

const { HttpError } = require('./errors');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PDF_MIME = 'application/pdf';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOCUMENT_MIME_TYPES = Object.freeze([PDF_MIME, DOCX_MIME]);

function requireObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new HttpError(400, 'INVALID_BODY', 'O corpo da requisição deve ser um objeto JSON.');
    }
    return value;
}

function requireUuid(value, label) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
        throw new HttpError(400, 'INVALID_FIELD', `${label} deve ser um UUID válido.`);
    }
    return value.toLowerCase();
}

function requireTrimmedText(value, label, min, max) {
    if (typeof value !== 'string') {
        throw new HttpError(400, 'INVALID_FIELD', `${label} é obrigatório.`);
    }
    const text = value.trim().replace(/\s+/g, ' ');
    if (text.length < min || text.length > max) {
        throw new HttpError(400, 'INVALID_FIELD', `${label} deve conter entre ${min} e ${max} caracteres.`);
    }
    return text;
}

function validateEnrollment(body) {
    const input = requireObject(body);
    return {
        professorId: requireUuid(input.id_professor, 'O orientador'),
        theme: requireTrimmedText(input.tema_proposto, 'O tema', 10, 300),
    };
}

function validateProjectTransition(body) {
    const input = requireObject(body);
    return { projectId: requireUuid(input.id_projeto, 'O projeto') };
}

function validateThemeUpdate(body) {
    const input = requireObject(body);
    return { theme: requireTrimmedText(input.tema_proposto, 'O tema', 10, 300) };
}

function validateVersionId(value) {
    return requireUuid(value, 'A versão');
}

function validateNotificationId(value) {
    return requireUuid(value, 'A notificação');
}

function validateVersionReview(body) {
    const input = requireObject(body);
    if (typeof input.concluida !== 'boolean') {
        throw new HttpError(400, 'INVALID_FIELD', 'Informe se a revisão está concluída.');
    }
    if (!Number.isSafeInteger(input.versao_esperada) || input.versao_esperada < 0) {
        throw new HttpError(400, 'INVALID_FIELD', 'A versão de controle do parecer é inválida. Atualize a página.');
    }
    let correctionJustification = null;
    if (input.justificativa_correcao !== undefined && input.justificativa_correcao !== null
        && input.justificativa_correcao !== '') {
        correctionJustification = requireSafeMultilineText(
            input.justificativa_correcao,
            'A justificativa da correção',
            10,
            1000,
        );
    }
    return {
        feedback: requireSafeMultilineText(input.parecer, 'O parecer', 5, 5000),
        completed: input.concluida,
        expectedRevision: input.versao_esperada,
        clientRequestId: requireUuid(input.requisicao_cliente, 'O identificador da alteração'),
        correctionJustification,
    };
}

function requireSafeMultilineText(value, label, min, max) {
    if (typeof value !== 'string') {
        throw new HttpError(400, 'INVALID_FIELD', `${label} é obrigatório.`);
    }
    const text = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
    if (text.length < min || text.length > max || /[\0\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
        throw new HttpError(400, 'INVALID_FIELD', `${label} deve conter entre ${min} e ${max} caracteres válidos.`);
    }
    return text;
}

function validateMessage(body) {
    const input = requireObject(body);
    if (Object.keys(input).some(key => !['client_request_id', 'id_versao', 'conteudo'].includes(key))) {
        throw new HttpError(400, 'INVALID_FIELD', 'A mensagem contém campos não permitidos.');
    }
    const clientRequestId = requireUuid(input.client_request_id, 'O identificador da mensagem');
    let versionId = null;
    if (input.id_versao !== undefined && input.id_versao !== null && input.id_versao !== '') {
        versionId = requireUuid(input.id_versao, 'A versão associada');
    }
    if (typeof input.conteudo !== 'string') {
        throw new HttpError(400, 'INVALID_FIELD', 'A mensagem é obrigatória.');
    }
    const content = input.conteudo.normalize('NFC').replace(/\r\n?/g, '\n').trim();
    if (content.length < 1 || content.length > 2000 || /[\0\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content)) {
        throw new HttpError(400, 'INVALID_FIELD', 'A mensagem deve conter entre 1 e 2000 caracteres válidos.');
    }
    return { clientRequestId, versionId, content };
}

function decodeFileName(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 600) {
        throw new HttpError(400, 'INVALID_FILE_NAME', 'Informe o nome do arquivo no cabeçalho X-File-Name.');
    }
    try {
        return decodeURIComponent(value);
    } catch {
        throw new HttpError(400, 'INVALID_FILE_NAME', 'O nome do arquivo está codificado incorretamente.');
    }
}

function validateDocumentUpload({ body, contentType, encodedFileName, maxBytes }) {
    const mimeType = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
    if (!DOCUMENT_MIME_TYPES.includes(mimeType)) {
        throw new HttpError(415, 'UNSUPPORTED_FILE_TYPE', 'Envie somente arquivos PDF ou DOCX.');
    }
    if (!Buffer.isBuffer(body) || body.length === 0) {
        throw new HttpError(400, 'EMPTY_FILE', 'Selecione um arquivo não vazio.');
    }
    if (body.length > maxBytes) {
        throw new HttpError(413, 'FILE_TOO_LARGE', `O arquivo excede o limite de ${Math.floor(maxBytes / 1048576)} MB.`);
    }

    const fileName = decodeFileName(encodedFileName).normalize('NFC').trim();
    if (!fileName || fileName.length > 180 || /[\\/\0-\x1f\x7f]/.test(fileName) || fileName === '.' || fileName === '..') {
        throw new HttpError(400, 'INVALID_FILE_NAME', 'O nome do arquivo é inválido ou muito longo.');
    }

    const expectedExtension = mimeType === PDF_MIME ? '.pdf' : '.docx';
    if (!fileName.toLowerCase().endsWith(expectedExtension)) {
        throw new HttpError(415, 'FILE_EXTENSION_MISMATCH', `A extensão deve ser ${expectedExtension}.`);
    }

    if (mimeType === PDF_MIME) {
        const headerValid = body.subarray(0, 5).equals(Buffer.from('%PDF-'));
        const tail = body.subarray(Math.max(0, body.length - 2048)).toString('latin1');
        if (!headerValid || !tail.includes('%%EOF')) {
            throw new HttpError(415, 'INVALID_FILE_SIGNATURE', 'O conteúdo não corresponde a um PDF válido.');
        }
    } else {
        const isZip = body.length >= 4 && body[0] === 0x50 && body[1] === 0x4b
            && ((body[2] === 0x03 && body[3] === 0x04) || (body[2] === 0x05 && body[3] === 0x06));
        const archiveIndex = body.toString('latin1');
        if (!isZip || !archiveIndex.includes('[Content_Types].xml') || !archiveIndex.includes('word/document.xml')) {
            throw new HttpError(415, 'INVALID_FILE_SIGNATURE', 'O conteúdo não corresponde a um documento DOCX válido.');
        }
    }

    return { buffer: body, fileName, mimeType, size: body.length };
}

module.exports = {
    UUID_PATTERN,
    PDF_MIME,
    DOCX_MIME,
    DOCUMENT_MIME_TYPES,
    validateEnrollment,
    validateDocumentUpload,
    validateProjectTransition,
    validateThemeUpdate,
    validateVersionId,
    validateVersionReview,
    validateMessage,
    validateNotificationId,
};
