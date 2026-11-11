'use strict';
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const STATES = ['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos'];
function teacherPage(input = {}) {
    const invalid = () => new HttpError(400,'INVALID_TEACHER_PAGE','Informe uma página válida de projetos orientados.');
    if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).some(key => !['limit','cursor'].includes(key))) throw invalid();
    const { limit = 20, cursor = null } = input;
    if (!['number','string'].includes(typeof limit) || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(String(limit))) throw invalid();
    if (cursor !== null && (typeof cursor !== 'string' || !UUID_PATTERN.test(cursor))) throw invalid();
    return { limit: Number(limit), cursor: cursor === null ? null : cursor.toLowerCase() };
}
function createTeacherProjectService({ gateway }) {
    return { async dashboard({ professorId, requestId, limit = 20, cursor = null }) {
        const page = teacherPage({ limit, cursor });
        const unavailable = () => new HttpError(503,'TEACHER_CONTEXT_UNAVAILABLE','O painel de orientação está temporariamente indisponível.');
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: professorId, requestId }, async ({ query }) => {
                const profile = await query('SELECT * FROM sgtca.consultar_perfil_orientador()',[]);
                if (!Array.isArray(profile.rows) || profile.rows.length !== 1 || typeof profile.rows[0]?.nome !== 'string' || !profile.rows[0].nome.trim()) throw unavailable();
                const result = await query('SELECT * FROM sgtca.listar_projetos_orientados($1::integer,$2::uuid)',[page.limit,page.cursor]);
                if (!Array.isArray(result.rows) || result.rows.length > page.limit) throw unavailable();
                let previous = page.cursor;
                const projetos = result.rows.map(row => {
                    if (typeof row?.id_projeto !== 'string' || !UUID_PATTERN.test(row.id_projeto) || row.id_projeto !== row.id_projeto.toLowerCase()
                        || (previous !== null && row.id_projeto <= previous) || !STATES.includes(row.estado)
                        || (row.tema !== null && typeof row.tema !== 'string') || (row.aluno_nome !== null && typeof row.aluno_nome !== 'string')) throw unavailable();
                    previous = row.id_projeto;
                    return { id: row.id_projeto, tema_proposto: row.tema, status: row.estado, aluno_info: { nome: row.aluno_nome } };
                });
                return { perfil: { nome: profile.rows[0].nome }, projetos,
                    vaga: { estado:'indisponivel',origem:'legado',motivo:'CONTEXTO_LEGADO_NAO_AUTORIZAVEL',limite_vagas:null,vagas_ocupadas:null },
                    paginacao: { limite: page.limit, proximo_cursor: projetos.length === page.limit ? previous : null } };
            });
        } catch (error) {
            if (error instanceof HttpError) throw error;
            if (error?.code === 'P0001' && ['SGTCA_ACESSO_NEGADO','SGTCA_ATOR_NAO_AUTORIZADO','PERFIL_NAO_AUTORIZADO','PROJETO_NAO_AUTORIZADO'].includes(error.message))
                throw new HttpError(403,'TEACHER_FORBIDDEN','Esta conta não possui acesso ao painel de orientação.');
            if (error?.code === 'P0001' && error.message === 'PROJETO_LIMITE_INVALIDO') throw new HttpError(400,'INVALID_TEACHER_PAGE','Informe uma página válida de projetos orientados.');
            throw unavailable();
        }
    } };
}
module.exports = { createTeacherProjectService, teacherPage };
