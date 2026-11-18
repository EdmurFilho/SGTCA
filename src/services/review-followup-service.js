'use strict';
// F1-G (076): acompanhamento das correções. Marca do aluno por correção ('a_fazer'|'feito') e "visto pelo aluno"
// no parecer. Toda autorização está nas funções SQL (ator vem do token, via gateway.withActor); aqui só validamos
// entrada, conferimos o formato do que volta e traduzimos erros. Nada de identificador vindo do corpo além do comentário.
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const uuid = v => typeof v === 'string' && UUID_PATTERN.test(v);
const date = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
const MARKS = ['a_fazer', 'feito'];
const ROLES = ['aluno', 'orientador', 'coordenacao'];
const unavailable = () => new HttpError(503, 'FOLLOWUP_UNAVAILABLE', 'O acompanhamento das correções está temporariamente indisponível.');
const invalid = () => new HttpError(400, 'INVALID_FIELD', 'Os dados da correção são inválidos.');
const ERRORS = {
    ACOMPANHAMENTO_ACESSO_NEGADO: 403, COMENTARIO_ACESSO_NEGADO: 403, COMENTARIO_INVALIDO: 400, COMENTARIO_NAO_ENCONTRADO: 404,
    SGTCA_ACESSO_NEGADO: 403, SGTCA_ATOR_AUSENTE: 403, SGTCA_ATOR_INVALIDO: 403, SGTCA_PERMISSAO_NEGADA: 403,
    SGTCA_ATOR_NAO_AUTORIZADO: 403, PERFIL_NAO_AUTORIZADO: 403, PROJETO_NAO_AUTORIZADO: 403,
};

function parecer(p) {
    if (p === null || p === undefined) return null;
    if (typeof p !== 'object' || !Number.isSafeInteger(p.numero_revisao) || p.numero_revisao < 1 || !(p.visto_em === null || date(p.visto_em))) throw unavailable();
    return { numero_revisao: p.numero_revisao, visto_em: p.visto_em };
}
function resposta(r) {
    if (!r || !uuid(r.id) || typeof r.texto !== 'string' || r.texto.length > 2000 || !date(r.criado_em) || typeof r.do_aluno !== 'boolean'
        || !(r.nome_autor === null || typeof r.nome_autor === 'string' && r.nome_autor.length <= 200)) throw unavailable();
    return { id: r.id, texto: r.texto, criado_em: r.criado_em, do_aluno: r.do_aluno, nome_autor: r.nome_autor };
}
function followupModel(m, input) {
    if (!m || typeof m !== 'object' || !ROLES.includes(m.papel) || m.versao?.id !== input.versionId || m.versao?.id_projeto !== input.projectId
        || !Number.isSafeInteger(m.versao?.numero_versao) || !Array.isArray(m.marcas) || m.marcas.length > 200) throw unavailable();
    const seen = new Set();
    const marcas = m.marcas.map(x => {
        if (!x || !uuid(x.id_comentario) || seen.has(x.id_comentario) || !MARKS.includes(x.estado) || !(x.marcado_em === null || date(x.marcado_em))
            || !Array.isArray(x.respostas) || x.respostas.length > 3 || (m.papel === 'coordenacao' && x.respostas.length)) throw unavailable();
        seen.add(x.id_comentario);
        return { id_comentario: x.id_comentario, estado: x.estado, marcado_em: x.marcado_em, respostas: x.respostas.map(resposta) };
    });
    return { papel: m.papel, versao: { id: m.versao.id, id_projeto: m.versao.id_projeto, numero_versao: m.versao.numero_versao }, marcas, parecer: parecer(m.parecer) };
}

function createReviewFollowupService({ gateway }) {
    async function run(input, sql, params, shape) {
        if (![input.userId, input.projectId, input.versionId].every(uuid)) throw invalid();
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async ({ query }) => {
                const result = await query(sql, params);
                if (!Array.isArray(result?.rows) || result.rows.length !== 1) throw unavailable();
                return shape(result.rows[0].modelo);
            });
        } catch (error) {
            if (error instanceof HttpError) throw error;
            const status = error?.code === 'P0001' && ERRORS[error.message];
            if (status) throw new HttpError(status, error.message, status === 404 ? 'Correção não encontrada nesta versão.'
                : status === 400 ? 'Os dados da correção são inválidos.' : 'Você não tem acesso a estas correções.');
            throw unavailable();
        }
    }
    return {
        async get(input) {
            return run(input, 'SELECT sgtca.acompanhamento_correcoes_versao($1::uuid,$2::uuid) AS modelo', [input.projectId, input.versionId],
                m => followupModel(m, input));
        },
        async mark(input) {
            if (!uuid(input.commentId) || !input.body || typeof input.body !== 'object' || Array.isArray(input.body)
                || Object.keys(input.body).join() !== 'estado' || !MARKS.includes(input.body.estado)) throw invalid();
            return run(input, 'SELECT sgtca.marcar_correcao_aluno($1::uuid,$2::uuid,$3::uuid,$4::text) AS modelo',
                [input.projectId, input.versionId, input.commentId, input.body.estado], m => {
                    if (!m || m.id_comentario !== input.commentId || m.estado !== input.body.estado || !date(m.marcado_em)) throw unavailable();
                    return { id_comentario: m.id_comentario, estado: m.estado, marcado_em: m.marcado_em };
                });
        },
        async seen(input) {
            return run(input, 'SELECT sgtca.registrar_parecer_visto($1::uuid,$2::uuid) AS modelo', [input.projectId, input.versionId], m => {
                if (!m || typeof m.registrado_agora !== 'boolean') throw unavailable();
                const p = parecer(m.parecer);
                if (p && p.visto_em === null || !p && m.registrado_agora) throw unavailable();
                return { parecer: p, registrado_agora: m.registrado_agora };
            });
        },
    };
}
module.exports = { createReviewFollowupService, followupModel };
