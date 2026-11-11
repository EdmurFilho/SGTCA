'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    DOCX_MIME,
    PDF_MIME,
    validateDocumentUpload,
    validateEnrollment,
    validateProjectTransition,
    validateThemeUpdate,
    validateVersionReview,
    validateMessage,
} = require('../src/validation');

const uuid = '123e4567-e89b-42d3-a456-426614174000';

test('validação de inscrição normaliza espaços do tema', () => {
    assert.deepEqual(validateEnrollment({
        id_professor: uuid,
        tema_proposto: '  Um   estudo sobre tecnologia escolar  ',
    }), {
        professorId: uuid,
        theme: 'Um estudo sobre tecnologia escolar',
    });
});

test('validação rejeita UUID inválido', () => {
    assert.throws(
        () => validateProjectTransition({ id_projeto: '../../outro-projeto' }),
        /UUID válido/,
    );
});

test('validação limita o tamanho do tema', () => {
    assert.throws(
        () => validateEnrollment({ id_professor: uuid, tema_proposto: 'x'.repeat(301) }),
        /entre 10 e 300/,
    );
});

test('validação da alteração de tema normaliza espaços', () => {
    assert.deepEqual(validateThemeUpdate({
        tema_proposto: '  Educação   ambiental e comunidade escolar  ',
    }), {
        theme: 'Educação ambiental e comunidade escolar',
    });
});

test('validação da alteração de tema rejeita texto curto', () => {
    assert.throws(
        () => validateThemeUpdate({ tema_proposto: 'curto' }),
        /entre 10 e 300/,
    );
});

test('validação aceita PDF com nome seguro e assinatura coerente', () => {
    const body = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
    const file = validateDocumentUpload({
        body,
        contentType: PDF_MIME,
        encodedFileName: encodeURIComponent('TCA versão 1.pdf'),
        maxBytes: 1024,
    });
    assert.equal(file.fileName, 'TCA versão 1.pdf');
    assert.equal(file.size, body.length);
});

test('validação rejeita arquivo disfarçado de PDF', () => {
    assert.throws(
        () => validateDocumentUpload({
            body: Buffer.from('não é PDF'),
            contentType: PDF_MIME,
            encodedFileName: 'trabalho.pdf',
            maxBytes: 1024,
        }),
        (error) => error.status === 415 && error.code === 'INVALID_FILE_SIGNATURE',
    );
});

test('validação reconhece estrutura mínima de um DOCX e bloqueia caminhos', () => {
    const docx = Buffer.concat([
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        Buffer.from('[Content_Types].xml word/document.xml'),
    ]);
    assert.equal(validateDocumentUpload({
        body: docx,
        contentType: DOCX_MIME,
        encodedFileName: 'trabalho.docx',
        maxBytes: 1024,
    }).mimeType, DOCX_MIME);
    assert.throws(
        () => validateDocumentUpload({
            body: docx,
            contentType: DOCX_MIME,
            encodedFileName: encodeURIComponent('../trabalho.docx'),
            maxBytes: 1024,
        }),
        /nome do arquivo é inválido/i,
    );
});

test('validação de parecer exige texto e estado booleano', () => {
    const requestId = '123e4567-e89b-42d3-a456-426614174009';
    assert.deepEqual(validateVersionReview({
        parecer: '  Rever a conclusão.\nManter as fontes. ',
        concluida: true,
        versao_esperada: 2,
        requisicao_cliente: requestId,
        justificativa_correcao: '  Corrigir uma referência atribuída incorretamente. ',
    }), {
        feedback: 'Rever a conclusão.\nManter as fontes.',
        completed: true,
        expectedRevision: 2,
        clientRequestId: requestId,
        correctionJustification: 'Corrigir uma referência atribuída incorretamente.',
    });
    assert.throws(
        () => validateVersionReview({ parecer: 'Parecer válido', concluida: 'sim', versao_esperada: 0, requisicao_cliente: requestId }),
        /revisão está concluída/,
    );
    assert.throws(
        () => validateVersionReview({ parecer: 'Parecer válido', concluida: false, versao_esperada: -1, requisicao_cliente: requestId }),
        /versão de controle/,
    );
    assert.throws(
        () => validateVersionReview({ parecer: '<script>ok<\/script>\u0000', concluida: false, versao_esperada: 0, requisicao_cliente: requestId }),
        /caracteres válidos/,
    );
});

test('validação de mensagem preserva linhas e exige chave idempotente', () => {
    assert.deepEqual(validateMessage({
        client_request_id: uuid,
        conteudo: '  Primeira linha\r\nSegunda linha  ',
    }), {
        clientRequestId: uuid,
        versionId: null,
        content: 'Primeira linha\nSegunda linha',
    });
    assert.throws(
        () => validateMessage({ client_request_id: 'repetir', conteudo: 'Olá' }),
        /UUID válido/,
    );
});
