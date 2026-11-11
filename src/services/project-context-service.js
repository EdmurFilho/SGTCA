'use strict';
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const STATES = ['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos'];
function mapProjectError(error) {
    if (error instanceof HttpError) return error;
    const statuses = { SGTCA_ACESSO_NEGADO:403, PROJETO_LIMITE_INVALIDO:400, PROJETO_NAO_AUTORIZADO:403, PERFIL_NAO_AUTORIZADO:403, SGTCA_ATOR_NAO_AUTORIZADO:403, PROJETO_NAO_ENCONTRADO:404, PROJETO_CONTEXTO_AMBIGUO:409, PROJETO_ESTADO_INVALIDO:409, TEMA_INVALIDO:400 };
    const status = error?.code === 'P0001' && statuses[error.message];
    return status ? new HttpError(status,error.message,'Não foi possível acessar o projeto no contexto solicitado.') : new HttpError(503,'PROJECT_CONTEXT_UNAVAILABLE','A seleção de projetos está temporariamente indisponível.');
}
function createProjectContextService({ gateway }) {
    async function run(studentId, operation, requestId) {
        if (!gateway || typeof gateway.withActor !== 'function') throw new HttpError(503,'PROJECT_CONTEXT_UNAVAILABLE','A seleção de projetos está temporariamente indisponível.');
        try { return await gateway.withActor({ userId:studentId, ...(requestId === undefined ? {} : { requestId }) },operation); } catch(error) { throw mapProjectError(error); }
    }
    function projectId(value) {
        if(typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new HttpError(400,'INVALID_PROJECT_ID','Selecione um projeto válido.');
        return value.toLowerCase();
    }
    async function resolveIn(tx, studentId, id) {
        const result=await tx.query('SELECT * FROM sgtca.resolver_projeto_proprio($1::uuid)',[id]);
        const project=result.rows?.[0];
        if(result.rows?.length !== 1 || typeof project?.id !== 'string' || !UUID_PATTERN.test(project.id)
            || (id !== null && project.id !== id) || project?.id_aluno !== studentId.toLowerCase() || !UUID_PATTERN.test(project?.id_professor || '') || !['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos'].includes(project?.status)) throw new HttpError(403,'PROJETO_NAO_AUTORIZADO','O projeto não está autorizado para esta conta.');
        return { id: project.id, id_aluno: project.id_aluno, id_professor: project.id_professor, status: project.status };
    }
    return {
        async dashboard({ studentId, projectId:id, requestId }) {
            const selected = id == null ? null : projectId(id);
            return run(studentId, async tx => {
                const result = await tx.query('SELECT * FROM sgtca.consultar_projeto_proprio($1::uuid)', [selected]);
                const row = result.rows?.[0];
                if (result.rows?.length !== 1 || typeof row?.id !== 'string' || !UUID_PATTERN.test(row.id)
                    || (selected !== null && row.id !== selected) || !STATES.includes(row.status)
                    || (row.tema_proposto !== null && typeof row.tema_proposto !== 'string')
                    || (row.orientador_nome !== null && typeof row.orientador_nome !== 'string')) throw new Error('Invalid project dashboard');
                return { id:row.id, tema_proposto:row.tema_proposto, status:row.status,
                    usuarios_professor: row.orientador_nome === null ? null : { nome:row.orientador_nome } };
            }, requestId);
        },
        resolve:({ studentId,projectId:id,requestId })=>run(studentId,tx=>resolveIn(tx,studentId,id == null ? null : projectId(id)),requestId),
        async list({ studentId,limit=20,cursor=null,requestId }) {
            if(typeof limit !== 'number' && (typeof limit !== 'string' || !/^[1-9][0-9]*$/.test(limit))) throw new HttpError(400,'PROJETO_LIMITE_INVALIDO','Informe um limite válido.');
            limit=Number(limit);
            if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw new HttpError(400,'PROJETO_LIMITE_INVALIDO','Informe um limite de 1 a 50.');
            if(cursor!==null) cursor=projectId(cursor);
            return run(studentId,async tx=>{
                const result=await tx.query('SELECT * FROM sgtca.listar_projetos_proprios($1::integer,$2::uuid)',[limit,cursor]);
                if (!Array.isArray(result.rows) || result.rows.length > limit) throw new Error('Invalid project list');
                const projects=result.rows.map(row=>({id_projeto:row.id_projeto,tema:row.tema,estado:row.estado,orientador_nome:row.orientador_nome}));
                if(projects.some(row=>!UUID_PATTERN.test(row.id_projeto || '') || !STATES.includes(row.estado)
                    || (row.tema !== null && typeof row.tema !== 'string') || (row.orientador_nome !== null && typeof row.orientador_nome !== 'string')))throw new Error('Invalid project list');
                return { projetos:projects, proximo_cursor:projects.length===limit ? projects.at(-1).id_projeto : null };
            },requestId);
        },
        async updateTheme({studentId,projectId:id,theme,requestId}) {
            id=projectId(id);
            return run(studentId,async tx=>{
                const result=await tx.query('SELECT * FROM sgtca.alterar_tema_projeto_contextual($1::uuid,$2::text)',[id,theme]);
                const row=result.rows?.[0];
                if(result.rows?.length!==1 || row?.id!==id || row.tema_proposto !== theme || !['inscrito','em_producao'].includes(row.status))throw new Error('Invalid contextual theme result');
                return { id: row.id, tema_proposto: row.tema_proposto, status: row.status };
            },requestId);
        },
    };
}
module.exports={createProjectContextService,mapProjectError};
