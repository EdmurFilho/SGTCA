'use strict';
// F4-D (104): marca de "já viu" do guia de primeiro acesso, por conta e por guia. Toda autorização está nas funções SQL
// (o ator vem do token, via gateway.withActor; nenhuma RPC recebe id de conta); aqui só validamos a entrada, conferimos o
// formato do que volta e traduzimos erros. A marca não dá nem tira acesso a nada: o guia só orienta.
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const GUIDES = Object.freeze(['aluno', 'orientador', 'coordenacao', 'secretaria']);
const uuid = v => typeof v === 'string' && UUID_PATTERN.test(v);
const date = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
const unavailable = () => new HttpError(503, 'GUIDES_UNAVAILABLE', 'O guia de primeiro acesso está temporariamente indisponível.');
const ERRORS = {
    GUIA_INVALIDO: [400, 'Guia desconhecido.'],
    SGTCA_ACESSO_NEGADO: [403], SGTCA_ATOR_AUSENTE: [403], SGTCA_ATOR_INVALIDO: [403], SGTCA_PERMISSAO_NEGADA: [403],
    SGTCA_ATOR_NAO_AUTORIZADO: [403], SGTCA_TROCA_SENHA_PENDENTE: [403], SGTCA_MFA_OBRIGATORIO: [403],
};

function createFirstAccessService({ gateway }) {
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
            if (known) throw new HttpError(known[0], error.message, known[1] || 'Você não tem acesso a este recurso agora.');
            throw unavailable();
        }
    }
    const item = x => {
        if (!x || typeof x !== 'object' || !GUIDES.includes(x.guia) || !date(x.visto_em)) throw unavailable();
        return { guia: x.guia, visto_em: x.visto_em };
    };
    return {
        async list(input) {
            return run(input, 'SELECT sgtca.listar_guias_vistos() AS modelo', [], m => {
                if (!m || !Array.isArray(m.itens) || m.itens.length > GUIDES.length) throw unavailable();
                const itens = m.itens.map(item);
                if (new Set(itens.map(i => i.guia)).size !== itens.length) throw unavailable();
                return { itens };
            });
        },
        async markSeen(input) {
            if (!GUIDES.includes(input.guide)) throw new HttpError(400, 'INVALID_FIELD', 'Guia desconhecido.');
            return run(input, 'SELECT sgtca.marcar_guia_visto($1::text) AS modelo', [input.guide], m => {
                const value = item(m);
                if (value.guia !== input.guide || typeof m.ja_existia !== 'boolean') throw unavailable();
                return { ...value, ja_existia: m.ja_existia };
            });
        },
    };
}
module.exports = { createFirstAccessService, FIRST_ACCESS_GUIDES: GUIDES };
