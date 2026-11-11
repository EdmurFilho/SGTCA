'use strict';
// Contrato sintético para UI/HTTP; não comprova autorização PostgreSQL.
const { createPermissionsService } = require('../../src/services/permissions-service');
const managerId = '123e4567-e89b-42d3-a456-426614174090';
function createAccessAdminMemory(profiles) {
    const grants = new Set([managerId]); // Concessão global exclusiva, não derivada da função legada.
    const model = { acoes: ['pesquisar_pessoas', 'consultar_acessos'], funcoes: [{ codigo: 'gestor_acessos', nome: 'Gestão de acessos', ativa: true }, { codigo: 'professor_orientador', nome: 'Orientação', ativa: true }], permissoes: [{ codigo: 'permissoes.gerenciar', ativa: true }, { codigo: 'projeto.ler', ativa: true }], tipos_escopo: ['global','ciclo','turma','campanha','projeto','banca'] };
    const entries = profiles.filter(person => person.id === managerId).map((person, i) => ({ personId: person.id, id: `123e4567-e89b-42d3-a456-${String(426614175000 + i)}`, tipo: 'funcao', funcao: 'gestor_acessos', escopo_tipo: 'global', escopo_id: null, escopo_rotulo: 'Escola inteira', inicia_em: '2026-09-01T00:00:00Z', termina_em: null, revogada_em: null, situacao: 'vigente' }));
    function fail(marker) { throw Object.assign(new Error(marker), { code: 'P0001' }); }
    function page(rows, limit, cursor) {
        if (cursor && !rows.some(row => row.id === cursor)) fail('ACESSOS_CURSOR_INVALIDO');
        const start = cursor ? rows.findIndex(row => row.id === cursor) + 1 : 0;
        const result = rows.slice(start, start + limit);
        return { rows: result, cursor: start + limit < rows.length ? result.at(-1).id : null };
    }
    const gateway = { async withActor({ userId }, operation) {
        if (!profiles.some(profile => profile.id === userId && profile.ativo === true) || !grants.has(userId)) fail('SGTCA_ACESSO_NEGADO');
        return operation({ async query(sql, values) {
            let result;
            if (sql.includes('modelo_painel_acessos')) result = model;
            else if (sql.includes('pesquisar_pessoas_acessos')) {
                const [search, limit, cursor] = values;
                const people = profiles.filter(person => person.nome.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR'))).sort((a,b) => a.id.localeCompare(b.id)).map(({ id, nome, ativo }) => ({ id, nome, ativo }));
                const selected = page(people, limit, cursor); result = { pessoas: selected.rows, proximo_cursor: selected.cursor };
            } else if (sql.includes('consultar_acessos_pessoa')) {
                const [id, limit, functionCursor, blockCursor] = values;
                const person = profiles.find(person => person.id === id); if (!person) fail('ACESSOS_PESSOA_NAO_ENCONTRADA');
                const functions = page(entries.filter(row => row.personId === id), limit, functionCursor), blocks = page([], limit, blockCursor);
                result = { pessoa: { id, nome: person.nome, ativo: person.ativo }, atribuicoes: functions.rows, bloqueios: blocks.rows, proximo_cursor_funcao: functions.cursor, proximo_cursor_bloqueio: blocks.cursor };
            } else throw new Error('RPC de demonstração desconhecida.');
            return { rows: [{ resultado: structuredClone(result) }] };
        } });
    } };
    return { service: createPermissionsService({ gateway }), grants, entries, model };
}
module.exports = { managerId, createAccessAdminMemory };
