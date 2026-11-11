'use strict';
// Simulação de contrato; não executa SQL nem comprova permissões reais do banco.
function resolveProjectMemory(memory, userId, projectId) {
    const fail = message => { throw Object.assign(new Error(message), { code: 'P0001' }); };
    const actor = memory.tables.usuarios.find(row => row.id === userId);
    if (actor?.ativo !== true || actor.funcao !== 'aluno') fail('SGTCA_ATOR_NAO_AUTORIZADO');
    const owned = memory.tables.projetos_tca.filter(row => row.id_aluno === userId && (projectId === null || row.id === projectId));
    const permitted = owned.filter(row => ['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos'].includes(row.status)
        && !memory.state?.deniedProjectIds?.includes(row.id));
    if (!permitted.length) fail(projectId !== null || owned.length ? 'PROJETO_NAO_AUTORIZADO' : 'PROJETO_NAO_ENCONTRADO');
    if (permitted.length > 1) fail('PROJETO_CONTEXTO_AMBIGUO');
    const project = permitted[0];
    return { rows: [structuredClone(project)] };
}
function dashboardProjectMemory(memory, userId, projectId) {
    const selected = resolveProjectMemory(memory, userId, projectId).rows[0];
    const advisor = memory.tables.usuarios.find(row => row.id === selected.id_professor
        && row.ativo === true && row.funcao === 'professor');
    return { rows: [{ id: selected.id, tema_proposto: selected.tema_proposto ?? null,
        status: selected.status, orientador_nome: advisor?.nome ?? null }] };
}
function projectGateway(memory) {
    return { async withActor({ userId }, operation) {
        return operation({ async query(sql, values) {
            if (sql.includes('consultar_projeto_proprio')) return dashboardProjectMemory(memory, userId, values[0]);
            if (!sql.includes('resolver_projeto_proprio')) throw new Error('RPC contextual não simulada');
            return resolveProjectMemory(memory, userId, values[0]);
        } });
    } };
}
module.exports = { resolveProjectMemory, dashboardProjectMemory, projectGateway };
