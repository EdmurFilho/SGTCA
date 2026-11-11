'use strict';
// J04/A1: envio privado de PDF do acervo. O banco decide permissão, estado do item, limite configurado e idempotência;
// a API só confere tipo/assinatura PDF, calcula o hash e grava o objeto no bucket privado do acervo (sem upsert).
// A inspeção (estrutura + antimalware) acontece no worker isolado; o arquivo só vira o arquivo do item se aprovado.
const { createHash } = require('node:crypto');
const { HttpError } = require('../errors');
const { UUID_PATTERN, validateDocumentUpload } = require('../validation');

const API_MAX_BYTES = 15 * 1024 * 1024;
const STATES = ['recebendo', 'quarentena', 'aprovado', 'reprovado', 'falhou', 'descartado', 'expirado', 'substituido'];
const MESSAGES = new Map([
    ['ARQUIVO_ACERVO_GRANDE', [413, 'O arquivo excede o limite configurado para o acervo. Comprima o PDF e tente novamente.']],
    ['ARQUIVO_ACERVO_EM_ANDAMENTO', [409, 'Já existe um envio em andamento para este trabalho. Aguarde a inspeção ou descarte-o.']],
    ['ARQUIVO_ACERVO_REQUISICAO_CONFLITANTE', [409, 'Esta requisição já foi usada com outro arquivo.']],
    ['ARQUIVO_ACERVO_EM_INSPECAO', [409, 'O arquivo está sendo inspecionado agora. Tente de novo em instantes.']],
    ['ARQUIVO_ACERVO_ESTADO_INVALIDO', [409, 'O arquivo não está em um estado que permita esta ação.']],
    ['ARQUIVO_ACERVO_NAO_ENCONTRADO', [404, 'Arquivo não encontrado para este trabalho.']],
    ['ACERVO_ITEM_NAO_EDITAVEL', [409, 'Só é possível enviar arquivo para trabalhos em rascunho.']],
    ['ACERVO_ITEM_NAO_ENCONTRADO', [404, 'Trabalho não encontrado no acervo.']],
    ['ARQUIVO_ACERVO_ENTRADA_INVALIDA', [400, 'Os dados do arquivo são inválidos.']],
    ['ARQUIVO_ACERVO_INDISPONIVEL', [404, 'O arquivo deste trabalho não está disponível.']],
    ['SGTCA_ACERVO_NAO_ENCONTRADO', [404, 'Trabalho não encontrado no acervo.']],
    ['SGTCA_ACERVO_ARQUIVO_DIVERGENTE', [409, 'Itens do sistema só aceitam a versão final confirmada do projeto. Use "Copiar versão final".']],
    ['SGTCA_ACERVO_RETIRADA_PENDENTE', [409, 'O autor pediu a retirada deste TCA; aguarde o pedido.']],
    ['SGTCA_ACERVO_PROJETO_NAO_PRONTO', [409, 'O projeto não está mais pronto para o acervo (aprovado, com versão final e autorização do aluno vigente).']],
    ['SGTCA_ACERVO_ESTADO_INVALIDO', [409, 'Só trabalhos do sistema ainda não excluídos recebem a cópia da versão final.']],
]);

function fail(status = 503, code = 'ARCHIVE_FILE_UNAVAILABLE', message = 'O envio de arquivos do acervo está temporariamente indisponível.') {
    return new HttpError(status, code, message);
}
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = String(error?.message || '');
    const marker = [...MESSAGES.keys()].find(code => text.includes(code));
    if (error?.code === 'P0001' && marker) { const [s, m] = MESSAGES.get(marker); return new HttpError(s, marker, m); }
    if (error?.code === 'P0001' && /SGTCA_(ATOR|ACESSO|PERMISSAO)/.test(text)) return new HttpError(403, 'ARCHIVE_FORBIDDEN', 'Sua conta não tem permissão para esta ação no acervo.');
    return fail();
}
const uuid = value => {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new HttpError(400, 'INVALID_FIELD', 'Identificador inválido.');
    return value.toLowerCase();
};
function dto(row, itemId) {
    if (!row || typeof row !== 'object' || !UUID_PATTERN.test(row.id || '') || row.id_item !== itemId || !STATES.includes(row.estado)
        || !Number.isSafeInteger(Number(row.tamanho)) || !/^[0-9a-f]{64}$/.test(row.sha256 || '') || typeof row.nome !== 'string') throw fail();
    return { id: row.id, nome: row.nome, tamanho: Number(row.tamanho), sha256: row.sha256, estado: row.estado,
        motivo: row.motivo ?? null, criado_em: row.criado_em ?? null, inspecionado_em: row.inspecionado_em ?? null, atual: row.atual === true };
}

function createArchiveFileService({ gateway, storage, bucket = 'acervo-tca', maxBytes = API_MAX_BYTES, sourceStorage = null, sourceBucket = 'documentos-tca' }) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > API_MAX_BYTES) throw new TypeError('maxBytes inválido.');
    async function call(input, sql, values) {
        if (!gateway || typeof gateway.withActor !== 'function') throw fail();
        try {
            return await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async tx => {
                const result = await tx.query(sql, values);
                if (result.rows?.length !== 1) throw new Error('resposta');
                return result.rows[0].resultado;
            });
        } catch (error) { throw mapError(error); }
    }
    function objectBucket() {
        if (!storage || typeof storage.from !== 'function') throw fail();
        return storage.from(bucket);
    }
    async function verifyExisting(b, key, size, hash) {
        let response;
        try { response = await b.download(key, {}, { signal: AbortSignal.timeout(30000) }); } catch { throw fail(503, 'ARCHIVE_FILE_UNCERTAIN'); }
        const blob = response?.data;
        if (response?.error || !blob || blob.size !== size || typeof blob.arrayBuffer !== 'function') throw fail(503, 'ARCHIVE_FILE_UNCERTAIN');
        const bytes = Buffer.from(await blob.arrayBuffer());
        if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== hash) throw fail(409, 'ARCHIVE_FILE_CONFLICT', 'Já existe outro conteúdo gravado para este envio.');
    }
    const api = ({
        async upload(input) {
            const itemId = uuid(input.itemId); const key = uuid(input.idempotencyKey);
            const file = validateDocumentUpload({ body: input.file?.buffer, contentType: input.file?.mimeType,
                encodedFileName: input.file?.encodedFileName, maxBytes });
            if (file.mimeType !== 'application/pdf') throw new HttpError(415, 'ARCHIVE_PDF_REQUIRED', 'O acervo aceita somente PDF.');
            const hash = createHash('sha256').update(file.buffer).digest('hex');
            return store(input, itemId, key, file, hash);
        },
        // 062: item do sistema. O banco autoriza (coordenação, item 'sgtca', projeto ainda pronto) e devolve a chave do
        // PDF oficial da versão final; a API lê do bucket documental (somente download), confere tamanho/hash/assinatura e
        // grava no acervo pelo mesmo fluxo do envio manual — o arquivo passa pela inspeção do acervo antes de publicar.
        async copyFinalVersion(input) {
            const itemId = uuid(input.itemId); const key = uuid(input.idempotencyKey);
            if (!gateway || typeof gateway.withActor !== 'function') throw fail();
            let source;
            try {
                source = await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async tx => {
                    const r = await tx.query('SELECT chave, sha256, tamanho, nome FROM sgtca.autorizar_copia_versao_final_acervo($1::uuid)', [itemId]);
                    if (r.rows?.length !== 1) throw new Error('resposta');
                    return r.rows[0];
                });
            } catch (error) { throw mapError(error); }
            const size = Number(source.tamanho);
            if (typeof source.chave !== 'string' || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/original\.pdf$/.test(source.chave)
                || !/^[0-9a-f]{64}$/.test(source.sha256 || '') || !Number.isSafeInteger(size) || size < 1 || size > maxBytes
                || typeof source.nome !== 'string') {
                if (Number.isSafeInteger(size) && size > maxBytes) throw new HttpError(413, 'ARQUIVO_ACERVO_GRANDE', MESSAGES.get('ARQUIVO_ACERVO_GRANDE')[1]);
                throw fail();
            }
            if (!sourceStorage || typeof sourceStorage.from !== 'function') throw fail();
            let response;
            try { const storage = sourceStorage; response = await storage.from(sourceBucket).download(source.chave, {}, { signal: AbortSignal.timeout(30000) }); }
            catch { throw fail(503, 'ARCHIVE_SOURCE_UNAVAILABLE', 'Não foi possível ler a versão final do projeto. Tente novamente.'); }
            const blob = response?.data;
            if (response?.error || !blob || blob.size !== size || typeof blob.arrayBuffer !== 'function') {
                throw fail(503, 'ARCHIVE_SOURCE_UNAVAILABLE', 'Não foi possível ler a versão final do projeto. Tente novamente.');
            }
            const buffer = Buffer.from(await blob.arrayBuffer());
            if (buffer.length !== size || !buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))
                || createHash('sha256').update(buffer).digest('hex') !== source.sha256) {
                throw fail(409, 'ARCHIVE_SOURCE_MISMATCH', 'A versão final armazenada não confere com o registro. Avise o suporte.');
            }
            return store(input, itemId, key, { buffer, fileName: source.nome, size }, source.sha256);
        },
    });
    async function store(input, itemId, key, file, hash) {
        {
            const row = await call(input, 'SELECT sgtca.reservar_arquivo_acervo($1::uuid,$2::uuid,$3::text,$4::bigint,$5::text) AS resultado',
                [itemId, key, file.fileName, file.size, hash]);
            const reserved = dto(row, itemId);
            if (row.chave !== `${itemId}/${reserved.id}/original.pdf` || reserved.sha256 !== hash || reserved.tamanho !== file.size) throw fail();
            if (reserved.estado === 'recebendo') {
                const b = objectBucket(); let uploaded;
                try { uploaded = await b.upload(row.chave, file.buffer, { contentType: 'application/pdf', cacheControl: '0', upsert: false }); }
                catch { uploaded = { error: true }; }
                if (uploaded?.error || !uploaded?.data) await verifyExisting(b, row.chave, file.size, hash);
            } else if (['descartado', 'expirado'].includes(reserved.estado)) {
                throw new HttpError(409, 'ARQUIVO_ACERVO_ESTADO_INVALIDO', 'Este envio não está mais disponível. Envie o arquivo novamente.');
            }
            return dto(await call(input, 'SELECT sgtca.concluir_recebimento_arquivo_acervo($1::uuid,$2::uuid,$3::uuid) AS resultado',
                [itemId, reserved.id, key]), itemId);
        }
    }
    return Object.freeze({
        upload: api.upload, copyFinalVersion: api.copyFinalVersion,
        async list(input) {
            const itemId = uuid(input.itemId);
            const data = await call(input, 'SELECT sgtca.listar_arquivos_acervo($1::uuid) AS resultado', [itemId]);
            if (!data || data.id_item !== itemId || !Array.isArray(data.arquivos) || data.arquivos.length > 20
                || !Number.isSafeInteger(Number(data.limite_bytes))) throw fail();
            return { id_item: itemId, estado_item: data.estado_item, limite_bytes: Number(data.limite_bytes),
                arquivo_inspecionado_em: data.arquivo_inspecionado_em ?? null, arquivos: data.arquivos.map(a => dto(a, itemId)) };
        },
        async discard(input) {
            const itemId = uuid(input.itemId); const fileId = uuid(input.fileId);
            const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
            if (reason.length < 10 || reason.length > 1000) throw new HttpError(400, 'INVALID_FIELD', 'Informe um motivo de 10 a 1000 caracteres.');
            return dto(await call(input, 'SELECT sgtca.descartar_arquivo_acervo($1::uuid,$2::uuid,$3::text) AS resultado',
                [itemId, fileId, reason]), itemId);
        },
        // J04/A3: leitura do arquivo publicado. Autoriza (auditado), lê do bucket privado, confere tamanho/hash/assinatura
        // e reconfirma antes de devolver os bytes; qualquer divergência falha fechada sem expor a chave.
        async readerAccess(input) {
            const itemId = uuid(input.itemId);
            const data = await call(input, 'SELECT sgtca.consultar_acesso_arquivo_acervo($1::uuid) AS resultado', [itemId]);
            if (!data || typeof data.disponivel !== 'boolean' || typeof data.pode_baixar !== 'boolean') throw fail();
            return { disponivel: data.disponivel, pode_baixar: data.disponivel && data.pode_baixar,
                tamanho: data.disponivel ? Number(data.tamanho) : null };
        },
        async openForReader(input) {
            const itemId = uuid(input.itemId);
            if (!['previa', 'download'].includes(input.use)) throw new HttpError(400, 'INVALID_FIELD', 'Uso inválido.');
            const authorize = async rpc => {
                if (!gateway || typeof gateway.withActor !== 'function') throw fail();
                let r;
                try {
                    r = await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async tx => {
                        const result = await tx.query(`SELECT chave, sha256, tamanho, tipo, nome FROM sgtca.${rpc}($1::uuid,$2::text)`, [itemId, input.use]);
                        if (result.rows?.length !== 1) throw new Error('resposta');
                        return result.rows[0];
                    });
                } catch (error) { throw mapError(error); }
                const size = Number(r.tamanho);
                if (typeof r.chave !== 'string' || !r.chave.startsWith(`${itemId}/`) || !/\/original\.pdf$/.test(r.chave)
                    || !/^[0-9a-f]{64}$/.test(r.sha256 || '') || !Number.isSafeInteger(size) || size < 1 || size > API_MAX_BYTES
                    || r.tipo !== 'application/pdf' || typeof r.nome !== 'string') throw fail();
                return { key: r.chave, sha256: r.sha256, size, name: r.nome };
            };
            const before = await authorize('autorizar_arquivo_acervo');
            let response;
            try { response = await objectBucket().download(before.key, {}, { signal: AbortSignal.timeout(30000) }); }
            catch { throw fail(503, 'ARCHIVE_FILE_UNAVAILABLE'); }
            const blob = response?.data;
            if (response?.error || !blob || blob.size !== before.size || typeof blob.arrayBuffer !== 'function') throw fail(503, 'ARCHIVE_FILE_UNAVAILABLE');
            const bytes = Buffer.from(await blob.arrayBuffer());
            if (bytes.length !== before.size || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))
                || createHash('sha256').update(bytes).digest('hex') !== before.sha256) throw fail(503, 'ARCHIVE_FILE_UNAVAILABLE');
            const after = await authorize('reconfirmar_arquivo_acervo');
            if (after.key !== before.key || after.sha256 !== before.sha256 || after.size !== before.size) throw fail();
            return { blob: new Blob([bytes], { type: 'application/pdf' }), size: bytes.length, mimeType: 'application/pdf',
                fileName: after.name, preview: input.use === 'previa' };
        },
    });
}
module.exports = { createArchiveFileService, ARCHIVE_API_MAX_BYTES: API_MAX_BYTES };
