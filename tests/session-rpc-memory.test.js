'use strict';

// Fidelidade mínima do adaptador de memória às RPCs de sessão (exigir_ator, perfil sem ator ativo, permissão
// contextual, formato de lida_em). A autorização real é provada em database/tests/service-role-reduction-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sessionGateway, createSgtcaService } = require('./helpers/session-rpc-memory.cjs');
const { createMemoryAdmin, ids } = require('./helpers/active-accounts-admin.cjs');

const CALLS = {
    resolver: ['SELECT * FROM sgtca.resolver_projeto_orientado($1::uuid)', [ids.project]],
    versoes: ['SELECT sgtca.listar_versoes_projeto_contextual($1::uuid,$2::uuid) AS versoes', [ids.project, null]],
    listar: ['SELECT sgtca.listar_notificacoes($1::integer,$2::boolean,$3::timestamptz,$4::uuid) AS pagina', [20, false, null, null]],
    marcar: ['SELECT * FROM sgtca.marcar_notificacao_lida_ator($1::uuid)', [ids.notification]],
};
const actorQuery = (gateway, userId, [sql, values]) => gateway.withActor({ userId }, ({ query }) => query(sql, values));
const isMarker = (text) => (error) => error.code === 'P0001' && error.message === text;

test('exigir_ator simulado: ator inativo ou inexistente é negado em todas as RPCs de sessão, mas o perfil o distingue', async () => {
    const db = createMemoryAdmin();
    db.tables.usuarios.find((user) => user.id === ids.student).ativo = false;
    const gateway = sessionGateway(db.client, null);
    for (const userId of [ids.student, '123e4567-e89b-42d3-a456-4266141740ff']) {
        for (const [name, call] of Object.entries(CALLS)) {
            await assert.rejects(actorQuery(gateway, userId, call), isMarker('SGTCA_ATOR_NAO_AUTORIZADO'), `${name} ${userId}`);
        }
    }
    const profile = (userId) => gateway.withSessionProfile({ userId }, ({ query }) => query('SELECT * FROM sgtca.consultar_perfil_sessao()', []));
    assert.equal((await profile(ids.student)).rows[0].situacao, 'inativo');
    assert.equal((await profile('123e4567-e89b-42d3-a456-4266141740ff')).rows[0].situacao, 'inexistente');
    assert.equal((await profile(ids.professor)).rows[0].situacao, 'ativo');
});

test('perfil só por withSessionProfile; as demais RPCs só por withActor; a opção requireActiveActor não existe', async () => {
    const gateway = sessionGateway(createMemoryAdmin().client, null);
    await assert.rejects(gateway.withActor({ userId: ids.student }, ({ query }) => query('SELECT * FROM sgtca.consultar_perfil_sessao()', [])), /withSessionProfile/);
    await assert.rejects(gateway.withSessionProfile({ userId: ids.student }, ({ query }) => query(...CALLS.listar)), /só atende/);
    await assert.rejects(gateway.withActor({ userId: ids.student, requireActiveActor: false }, async () => {}), TypeError);
    await assert.rejects(gateway.withSessionProfile({ userId: ids.student, requireActiveActor: true }, async () => {}), TypeError);
});

test('permissão contextual revogada ou projeto sem estado nega aluno e professor como PROJETO_NAO_ENCONTRADO', async () => {
    const db = createMemoryAdmin();
    const gateway = sessionGateway(db.client, null);
    assert.equal((await actorQuery(gateway, ids.professor, CALLS.resolver)).rows[0].id, ids.project);
    db.client.revokedContextual = new Set([`${ids.professor}:${ids.project}`]);
    await assert.rejects(actorQuery(gateway, ids.professor, CALLS.resolver), isMarker('PROJETO_NAO_ENCONTRADO'));
    await assert.rejects(actorQuery(gateway, ids.professor, CALLS.versoes), isMarker('PROJETO_NAO_ENCONTRADO'));
    assert.equal((await actorQuery(gateway, ids.student, CALLS.versoes)).rows[0].versoes.length, 1, 'revogação é por usuário e projeto');
    db.client.revokedContextual.add(`${ids.student}:${ids.project}`);
    await assert.rejects(actorQuery(gateway, ids.student, CALLS.versoes), isMarker('PROJETO_NAO_ENCONTRADO'));
    db.client.revokedContextual.clear();
    db.tables.projetos_tca.find((project) => project.id === ids.project).status = null;
    await assert.rejects(actorQuery(gateway, ids.professor, CALLS.resolver), isMarker('PROJETO_NAO_ENCONTRADO'));
});

test('marcar lida devolve o mesmo texto de lida_em que a listagem devolve depois', async () => {
    const db = createMemoryAdmin();
    const service = createSgtcaService({ supabaseAdmin: db.client });
    const marked = await service.markNotificationRead({ userId: ids.student, notificationId: ids.notification });
    assert.match(marked.lida_em, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?\+00:00$/);
    assert.ok(!marked.lida_em.endsWith('Z'));
    const row = db.tables.notificacoes.find((item) => item.id === ids.notification);
    assert.equal(new Date(marked.lida_em).getTime(), new Date(row.lida_em).getTime());
});
