'use strict';
// F1-I (080): comentários salvos do orientador. Frases que o professor guarda e insere na caixa de comentário da
// revisão. Toda autorização está nas funções SQL (ator vem do token, via gateway.withActor; o dono é sempre o
// ator e nenhuma RPC recebe id de professor); aqui só validamos entrada, conferimos o formato do que volta e
// traduzimos erros. Sem auditoria de conteúdo (decisão da 080).
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const LIMIT = 30, MAX = 300;
const uuid = v => typeof v === 'string' && UUID_PATTERN.test(v);
const date = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
// Mesmos limites da 080: 1 a 300 caracteres (contados por ponto de código, como char_length), sem controle além de \n.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;
const unavailable = () => new HttpError(503, 'SAVED_COMMENTS_UNAVAILABLE', 'Os comentários salvos estão temporariamente indisponíveis.');
const invalid = () => new HttpError(400, 'INVALID_FIELD', 'Escreva um comentário de 1 a 300 caracteres.');
const ERRORS = {
    COMENTARIOS_SALVOS_NEGADO: [403, 'Os comentários salvos são só para orientadores.'],
    COMENTARIO_SALVO_NAO_ENCONTRADO: [404, 'Este comentário salvo não existe mais. Atualize a lista.'],
    COMENTARIO_SALVO_INVALIDO: [400, 'Escreva um comentário de 1 a 300 caracteres.'],
    COMENTARIO_SALVO_DUPLICADO: [409, 'Você já tem um comentário salvo com este texto.'],
    COMENTARIOS_SALVOS_LIMITE: [409, 'Você já tem 30 comentários salvos. Remova um para guardar outro.'],
    SGTCA_ACESSO_NEGADO: [403], SGTCA_ATOR_AUSENTE: [403], SGTCA_ATOR_INVALIDO: [403], SGTCA_PERMISSAO_NEGADA: [403],
    SGTCA_ATOR_NAO_AUTORIZADO: [403], SGTCA_TROCA_SENHA_PENDENTE: [403], SGTCA_MFA_OBRIGATORIO: [403],
};

function normalize(text) {
    if (typeof text !== 'string' || text.length > 4 * MAX) throw invalid();
    const t = text.replace(/\r\n?/g, '\n').replace(/^\s+|\s+$/g, '');
    if (!t || [...t].length > MAX || CONTROL.test(t)) throw invalid();
    return t;
}
function item(x) {
    if (!x || typeof x !== 'object' || !uuid(x.id) || typeof x.texto !== 'string' || !x.texto || [...x.texto].length > MAX
        || !date(x.criado_em) || !date(x.atualizado_em)) throw unavailable();
    return { id: x.id, texto: x.texto, criado_em: x.criado_em, atualizado_em: x.atualizado_em };
}
function body(b, keys) {
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).sort().join() !== keys) throw invalid();
    return b;
}

function createSavedCommentsService({ gateway }) {
    async function run(input, sql, params, shape) {
        if (!uuid(input.userId)) throw new HttpError(400, 'INVALID_FIELD', 'Identificadores inválidos.');
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async ({ query }) => {
                const result = await query(sql, params);
                if (!Array.isArray(result?.rows) || result.rows.length !== 1) throw unavailable();
                return shape(result.rows[0].modelo);
            });
        } catch (error) {
            if (error instanceof HttpError) throw error;
            const known = error?.code === 'P0001' && ERRORS[error.message];
            if (known) throw new HttpError(known[0], error.message, known[1] || 'Você não tem acesso aos comentários salvos.');
            throw unavailable();
        }
    }
    return {
        async list(input) {
            return run(input, 'SELECT sgtca.listar_comentarios_salvos() AS modelo', [], m => {
                if (!m || m.limite !== LIMIT || m.tamanho_maximo !== MAX || !Array.isArray(m.itens) || m.itens.length > LIMIT) throw unavailable();
                const itens = m.itens.map(item);
                if (new Set(itens.map(i => i.id)).size !== itens.length) throw unavailable();
                return { limite: LIMIT, tamanho_maximo: MAX, itens };
            });
        },
        async save(input) {
            if (input.savedId !== null && !uuid(input.savedId)) throw new HttpError(400, 'INVALID_FIELD', 'Identificadores inválidos.');
            const texto = normalize(body(input.body, 'texto').texto);
            return run(input, 'SELECT sgtca.salvar_comentario_salvo($1::uuid,$2::text) AS modelo', [input.savedId, texto], m => {
                const value = item(m);
                if (typeof m.ja_existia !== 'boolean' || value.texto !== texto || (input.savedId && value.id !== input.savedId)) throw unavailable();
                return { ...value, ja_existia: m.ja_existia };
            });
        },
        async remove(input) {
            if (!uuid(input.savedId)) throw new HttpError(400, 'INVALID_FIELD', 'Identificadores inválidos.');
            return run(input, 'SELECT sgtca.remover_comentario_salvo($1::uuid) AS modelo', [input.savedId], m => {
                if (!m || m.id !== input.savedId || m.removido !== true) throw unavailable();
                return { id: m.id, removido: true };
            });
        },
    };
}
module.exports = { createSavedCommentsService, normalizeSavedComment: normalize, SAVED_COMMENTS_LIMIT: LIMIT, SAVED_COMMENT_MAX: MAX };
