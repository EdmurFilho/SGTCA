'use strict';

// P6: o serviço usa apenas Auth/Storage do cliente administrativo; perfil, projeto orientado, versões,
// revisões e notificações vêm de RPCs sgtca.* executadas com o ator. A autorização SQL é provada em
// database/tests/service-role-reduction-local.cjs; aqui se verificam contrato, tradução e fronteira.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSgtcaService } = require('../src/services/sgtca-service');
const { createPostgresGateway } = require('../src/infra/postgres-gateway');

const student = '123e4567-e89b-42d3-a456-426614174000';
const professor = '123e4567-e89b-42d3-b456-426614174001';
const project = '323e4567-e89b-42d3-a456-426614174003';
const version = '423e4567-e89b-42d3-a456-426614174004';
const marker = text => Object.assign(new Error(text), { code: 'P0001' });

// Gateway de teste: registra ator/opções/SQL e responde por regra.
function recorder(rule) {
    const calls = [];
    const run = (kind) => async (actor, operation) => operation({ async query(sql, values) {
        calls.push({ actor, sql, values, kind });
        return rule(sql, values, actor);
    } });
    return { calls, withActor: run('actor'), withSessionProfile: run('session'), async ready() { calls.push({ ready: true }); } };
}
const profileRow = (overrides = {}) => ({ situacao: 'ativo', id: student, nome: 'Aluno', email: 'a@example.test', funcao: 'aluno', ...overrides });
const service = gateway => createSgtcaService({ auth: {}, storage: null, postgresGateway: gateway });

test('perfil: cada situação da RPC vira o erro HTTP correto e só "ativo" devolve dados', async () => {
    const expectations = {
        inexistente: [403, 'PROFILE_NOT_FOUND'], inativo: [403, 'PROFILE_INACTIVE'], funcao_invalida: [403, 'ROLE_FORBIDDEN'],
        qualquer: [503, 'ACCESS_CONTEXT_UNAVAILABLE'],
    };
    for (const [situacao, [status, code]] of Object.entries(expectations)) {
        const gateway = recorder(() => ({ rows: [{ situacao, id: student, nome: 'vazou', email: 'vazou@example.test', funcao: 'aluno' }] }));
        await assert.rejects(service(gateway).getMyProfile({ userId: student }), error => error.status === status && error.code === code && !JSON.stringify(error).includes('vazou'), situacao);
    }
    const ok = recorder(() => ({ rows: [profileRow({ extra: 'não expor' })] }));
    assert.deepEqual(await service(ok).getMyProfile({ userId: student }), { id: student, nome: 'Aluno', email: 'a@example.test', funcao: 'aluno' });
    for (const rows of [[], [profileRow(), profileRow()], [profileRow({ funcao: 'coordenador' })], [profileRow({ funcao: 'toString' })], [profileRow({ funcao: null })], null]) {
        await assert.rejects(service(recorder(() => ({ rows }))).getMyProfile({ userId: student }), error => error.status === 503, JSON.stringify(rows));
    }
    await assert.rejects(createSgtcaService({ auth: {} }).getMyProfile({ userId: student }), error => error.status === 503 && error.code === 'ACCESS_CONTEXT_UNAVAILABLE');
    await assert.rejects(service(ok).getMyProfile({ userId: '' }), error => error.code === 'PROFILE_NOT_FOUND');
    await assert.rejects(service(recorder(() => ({ rows: [profileRow({ funcao: 'professor' })] }))).getStudentDashboard({ studentId: student }),
        error => error.status === 403 && error.code === 'ROLE_FORBIDDEN');
});

test('withSessionProfile é usado somente pela consulta de perfil da sessão; as demais usam withActor sem opção de dispensa', async () => {
    const gateway = recorder((sql) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow({ funcao: 'professor', id: professor })] };
        if (sql.includes('resolver_projeto_orientado')) return { rows: [{ id: project, id_professor: professor, status: 'em_producao' }] };
        if (sql.includes('listar_versoes_projeto_contextual')) return { rows: [{ versoes: [] }] };
        if (sql.includes('listar_notificacoes')) return { rows: [{ pagina: { itens: [], nao_lidas: 0, ha_mais: false } }] };
        if (sql.includes('marcar_notificacao_lida_ator')) return { rows: [{ id: version, lida_em: '2026-11-02T10:00:00+00:00' }] };
        throw new Error('SQL inesperado: ' + sql);
    });
    const svc = service(gateway);
    await svc.getMyProfile({ userId: professor, requestId: 'r1' });
    await svc.listProfessorProjectVersions({ professorId: professor, projectId: project, requestId: 'r2' });
    await svc.listNotifications({ userId: professor, requestId: 'r3' });
    await svc.markNotificationRead({ userId: professor, requestId: 'r4', notificationId: version });
    for (const call of gateway.calls.filter(c => c.sql)) {
        assert.equal(call.kind, call.sql.includes('consultar_perfil_sessao') ? 'session' : 'actor', call.sql);
        assert.ok(!Object.hasOwn(call.actor, 'requireActiveActor'), 'nenhuma chamada passa a opção legada');
    }
    assert.ok(gateway.calls.filter(c => c.kind === 'session').length >= 4);
    // Gateway sem withSessionProfile (ou só com withActor) nunca cai para um caminho sem ator ativo.
    const legacy = { withActor: async (_actor, operation) => operation({ async query() { return { rows: [profileRow()] }; } }) };
    await assert.rejects(service(legacy).getMyProfile({ userId: student }), error => error.status === 503 && error.code === 'ACCESS_CONTEXT_UNAVAILABLE');
});

function pgFixture(overrides = {}) {
    const calls = [], released = [];
    const principal = { rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false,
        original_role: true, api_member: true, owner_member: false, unexpected_role_member: false, public_create: false, database_create: false, ...overrides.principal };
    const pool = { async connect() {
        if (overrides.connectError) throw new Error('sem rede');
        return { async query(sql, values) {
            calls.push(sql);
            if (sql.includes("set_config('sgtca.auth_time'")) overrides.onConfig?.(values);
            if (sql.includes('conferir_sessao') && overrides.sessionError) throw overrides.sessionError;
            if (sql.includes('FROM pg_catalog.pg_roles')) return { rows: [principal] };
            if (sql === 'SELECT 1 AS ok') return { rows: [{ ok: overrides.probe ?? 1 }] };
            if (sql.includes('exigir_ator') && overrides.actorError) throw overrides.actorError;
            if (sql.includes('exigir_ator')) return { rows: [{ id: student }] };
            return { rows: [] };
        }, release(destroy) { released.push(destroy); } };
    } };
    return { gateway: createPostgresGateway({ pool }), calls, released };
}

test('gateway: withActor sempre exige ator ativo e recusa requireActiveActor; withSessionProfile dispensa só o ator ativo', async () => {
    const strict = pgFixture();
    await strict.gateway.withActor({ userId: student }, async () => {});
    assert.ok(strict.calls.some(sql => sql.includes('sgtca.exigir_ator()')));
    for (const value of [true, false, 'false', 0, null, undefined, {}]) {
        const fixture = pgFixture();
        await assert.rejects(fixture.gateway.withActor({ userId: student, requireActiveActor: value }, async () => {}), TypeError, String(value));
        await assert.rejects(fixture.gateway.withSessionProfile({ userId: student, requireActiveActor: value }, async () => {}), TypeError, String(value));
        assert.deepEqual(fixture.calls, [], 'recusa antes de abrir conexão ou transação');
    }
    await assert.rejects(pgFixture().gateway.withActor(undefined, async () => {}), TypeError);
    const relaxed = pgFixture();
    await relaxed.gateway.withSessionProfile({ userId: student }, async () => {});
    assert.ok(!relaxed.calls.some(sql => sql.includes('exigir_ator')));
    assert.ok(relaxed.calls.includes('SET LOCAL ROLE sgtca_api'), 'withSessionProfile não dispensa o papel sgtca_api');
    assert.ok(relaxed.calls.includes('COMMIT'));
    await assert.rejects(pgFixture().gateway.withSessionProfile({ userId: 'x' }, async () => {}), error => error.status === 401);
    const unsafe = pgFixture({ principal: { rolbypassrls: true } });
    await assert.rejects(unsafe.gateway.withSessionProfile({ userId: student }, async () => {}), error => error.code === 'DATABASE_PRINCIPAL_UNSAFE');
    assert.deepEqual(Object.keys(pgFixture().gateway).sort(), ['ready', 'withActor', 'withPendingPasswordActor', 'withSessionProfile']);
});

test('gateway (066): troca de senha pendente vira 403 PASSWORD_CHANGE_REQUIRED; withPendingPasswordActor só dispensa a troca', async () => {
    const pendingError = Object.assign(new Error('SGTCA_TROCA_SENHA_PENDENTE'), { code: 'P0001' });
    const blocked = pgFixture({ actorError: pendingError });
    let ran = false;
    await assert.rejects(blocked.gateway.withActor({ userId: student }, async () => { ran = true; }),
        error => error.status === 403 && error.code === 'PASSWORD_CHANGE_REQUIRED');
    assert.equal(ran, false, 'a operação não roda');
    assert.ok(blocked.calls.includes('ROLLBACK'));
    const other = Object.assign(new Error('SGTCA_ATOR_NAO_AUTORIZADO'), { code: 'P0001' });
    await assert.rejects(pgFixture({ actorError: other }).gateway.withActor({ userId: student }, async () => {}), error => error === other);
    const pending = pgFixture();
    await pending.gateway.withPendingPasswordActor({ userId: student }, async () => {});
    assert.ok(pending.calls.some(sql => sql.includes('sgtca.exigir_ator_troca_senha()')));
    assert.ok(!pending.calls.some(sql => sql.includes('sgtca.exigir_ator()')));
    for (const value of [true, false, undefined]) {
        const fixture = pgFixture();
        await assert.rejects(fixture.gateway.withPendingPasswordActor({ userId: student, requireActiveActor: value }, async () => {}), TypeError);
        assert.deepEqual(fixture.calls, []);
    }
});

test('gateway (066): sessão revogada vira 401 SESSION_REVOKED (ator e perfil); instante de autenticação vem do contexto', async () => {
    const { runWithAuth, sessionAuthTime } = require('../src/infra/auth-context');
    const revoked = Object.assign(new Error('SGTCA_SESSAO_REVOGADA'), { code: 'P0001' });
    await assert.rejects(pgFixture({ actorError: revoked }).gateway.withActor({ userId: student }, async () => {}),
        error => error.status === 401 && error.code === 'SESSION_REVOKED');
    await assert.rejects(pgFixture({ actorError: revoked }).gateway.withPendingPasswordActor({ userId: student }, async () => {}),
        error => error.status === 401 && error.code === 'SESSION_REVOKED');
    const profile = pgFixture({ sessionError: revoked });
    await assert.rejects(profile.gateway.withSessionProfile({ userId: student }, async () => {}), error => error.status === 401 && error.code === 'SESSION_REVOKED');
    const seen = [];
    const fixture = pgFixture({ onConfig: values => seen.push(values[2]) });
    await fixture.gateway.withActor({ userId: student }, async () => {});
    await runWithAuth({ authTime: 1700000000 }, () => fixture.gateway.withActor({ userId: student }, async () => {}));
    assert.deepEqual(seen, ['', '1700000000']);
    const jwt = payload => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.y`;
    assert.equal(sessionAuthTime(jwt({ amr: [{ method: 'password', timestamp: 1700000001 }, { method: 'totp', timestamp: 1700000005 }] })), 1700000001, '070: vale o primeiro fator; o TOTP não renova a sessão');
    assert.equal(sessionAuthTime(jwt({ iat: 1700000009 })), null, 'sem amr não usa iat (o refresh renovaria o iat)');
    assert.equal(sessionAuthTime('lixo'), null);
    // 070: nível de garantia e MFA obrigatório
    const { sessionAal } = require('../src/infra/auth-context');
    assert.equal(sessionAal(jwt({ aal: 'aal2' })), 'aal2'); assert.equal(sessionAal(jwt({ aal: 'aal9' })), null); assert.equal(sessionAal('x'), null);
    const mfa = Object.assign(new Error('SGTCA_MFA_OBRIGATORIO'), { code: 'P0001' });
    await assert.rejects(pgFixture({ actorError: mfa }).gateway.withActor({ userId: student }, async () => {}), error => error.status === 403 && error.code === 'MFA_REQUIRED');
    const seenAal = [];
    const fx = pgFixture({ onConfig: values => seenAal.push(values[3]) });
    await runWithAuth({ authTime: 1700000000, aal: 'aal2' }, () => fx.gateway.withActor({ userId: student }, async () => {}));
    assert.deepEqual(seenAal, ['aal2']);
});

test('prontidão: conecta, valida o principal e executa SELECT 1 sem tocar em tabelas', async () => {
    const good = pgFixture();
    await good.gateway.ready();
    assert.ok(good.calls.some(sql => sql.includes('pg_roles')) && good.calls.includes('SELECT 1 AS ok'));
    assert.ok(!good.calls.some(sql => /usuarios|FROM public\./i.test(sql)));
    assert.deepEqual(good.released, [false]);
    await assert.rejects(pgFixture({ connectError: true }).gateway.ready(), /sem rede/);
    const unsafe = pgFixture({ principal: { rolsuper: true } });
    await assert.rejects(unsafe.gateway.ready(), error => error.code === 'DATABASE_PRINCIPAL_UNSAFE');
    assert.deepEqual(unsafe.released, [true]);
    await assert.rejects(pgFixture({ probe: 2 }).gateway.ready(), error => error.status === 503);
    const gateway = recorder(() => ({ rows: [] }));
    await service(gateway).checkReadiness();
    assert.deepEqual(gateway.calls, [{ ready: true }]);
    await assert.rejects(service(null).checkReadiness(), error => error.status === 503);
    await assert.rejects(service({ withActor() {} }).checkReadiness(), error => error.status === 503);
});

test('professor: projeto de outro/inexistente vira 404; função indevida vira 403; ator inativo vira 403', async () => {
    const rule = outcome => (sql) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow({ id: professor, funcao: 'professor' })] };
        if (typeof outcome === 'function') return outcome(sql);
        throw marker(outcome);
    };
    const cases = [['PROJETO_NAO_ENCONTRADO', 404, 'PROJECT_NOT_FOUND'], ['PERFIL_NAO_AUTORIZADO', 403, 'ROLE_FORBIDDEN'], ['SGTCA_ATOR_NAO_AUTORIZADO', 403, 'PROFILE_FORBIDDEN']];
    for (const [text, status, code] of cases) {
        const gateway = recorder(rule(text));
        for (const call of [
            s => s.listProfessorProjectMessages({ professorId: professor, projectId: project }),
            s => s.createProfessorVersionDownload({ professorId: professor, projectId: project, versionId: version }),
            s => s.sendProjectToBoard({ professorId: professor, projectId: project, versionId: version }),
        ]) {
            await assert.rejects(call(service(gateway)), error => error.status === status && error.code === code, `${text}`);
        }
    }
    // Retorno divergente da RPC nunca é aceito como autorização.
    for (const rows of [[], [{ id: version, id_professor: professor }], [{ id: project, id_professor: student }], [{ id: project, id_professor: professor }, { id: project, id_professor: professor }]]) {
        const gateway = recorder(rule(() => ({ rows })));
        await assert.rejects(service(gateway).listProfessorProjectMessages({ professorId: professor, projectId: project }),
            error => error.status === 404 && error.code === 'PROJECT_NOT_FOUND', JSON.stringify(rows));
    }
    const notProfessor = recorder((sql) => sql.includes('consultar_perfil_sessao') ? { rows: [profileRow()] } : { rows: [] });
    await assert.rejects(service(notProfessor).sendProjectToBoard({ professorId: student, projectId: project, versionId: version }),
        error => error.status === 403 && error.code === 'ROLE_FORBIDDEN');
    assert.ok(notProfessor.calls.every(call => !call.sql.includes('resolver_projeto_orientado')), 'função indevida não chega à RPC de projeto');
    const resolve = recorder(rule(() => ({ rows: [{ id: project, id_professor: professor, status: 'em_producao' }] })));
    await service(resolve).listProfessorProjectMessages({ professorId: professor, projectId: project }).catch(() => {});
    const resolver = resolve.calls.find(call => call.sql.includes('resolver_projeto_orientado'));
    assert.deepEqual(resolver.values, [project]);
    assert.equal(resolver.actor.userId, professor);
});

test('versões e revisão: SQL contextual, DTO exato (sem campos extras) e erros traduzidos', async () => {
    const dto = {
        id: version, id_projeto: project, numero_versao: 2, nome_original: 'tca.pdf', tipo_original: 'application/pdf', tamanho_original: 14,
        estado: 'pronto', inspecao_estado: 'aprovado', congelada_banca: false, criado_em: '2026-11-02T10:00:00+00:00',
        chave_original: `${project}/${version}/original.pdf`, sha256_original: 'x'.repeat(64), previa_url: '/x',
        revisao: 'ignorado', revisoes: [
            { id: project, id_versao: version, id_professor: professor, numero_revisao: 1, parecer: 'Primeiro', concluida: true, publicada_em: '2026-11-02T10:00:00+00:00',
                justificativa_correcao: null, id_revisao_anterior: null, versao_controle: 1, criado_em: '2026-11-02T10:00:00+00:00', atualizado_em: '2026-11-02T10:00:00+00:00', segredo: 'x' },
            { id: version, id_versao: version, id_professor: professor, numero_revisao: 2, parecer: 'Segundo', concluida: true, publicada_em: '2026-11-02T11:00:00+00:00',
                justificativa_correcao: 'Correção', id_revisao_anterior: project, versao_controle: 2, criado_em: '2026-11-02T11:00:00+00:00', atualizado_em: '2026-11-02T11:00:00+00:00' },
        ],
    };
    const gateway = recorder((sql, values) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow()] };
        if (sql.includes('resolver_projeto_proprio')) return { rows: [{ id: project, id_aluno: student, id_professor: professor, status: 'em_producao' }] };
        if (sql.includes('listar_versoes_projeto_contextual')) return { rows: [{ versoes: values[1] === null || values[1] === version ? [dto] : [] }] };
        throw new Error('SQL inesperado: ' + sql);
    });
    const svc = service(gateway);
    const list = await svc.listStudentVersions({ studentId: student, requestId: 'req.1' });
    assert.deepEqual(Object.keys(list[0]).sort(), ['id', 'id_projeto', 'numero_versao', 'nome_original', 'tipo_original', 'tamanho_original', 'estado',
        'inspecao_estado', 'congelada_banca', 'criado_em', 'documentos', 'revisao', 'revisoes'].sort());
    assert.deepEqual(list[0].documentos, { original: { disponivel: true, tipo: 'application/pdf', nome: 'tca.pdf', tamanho: 14 }, previa: { tipo: 'application/pdf', paginas: null } });
    assert.equal(list[0].revisao.parecer, 'Segundo');
    assert.equal(list[0].revisoes.length, 2);
    assert.ok(!JSON.stringify(list).match(/segredo|chave_original|sha256|previa_url|ignorado/));
    const query = gateway.calls.find(call => call.sql?.includes('listar_versoes_projeto_contextual'));
    assert.deepEqual(query.values, [project, null]);
    assert.equal(query.actor.userId, student);

    const review = await svc.getStudentVersionReview({ studentId: student, versionId: version });
    assert.deepEqual(Object.keys(review).sort(), ['versao', 'visualizacao']);
    assert.equal(review.visualizacao.caminho, `/api/aluno/projeto/versoes/${version}/previa`);
    assert.equal(review.versao.previa_url, undefined);
    assert.deepEqual(gateway.calls.filter(call => call.sql?.includes('listar_versoes')).at(-1).values, [project, version]);
    await assert.rejects(svc.getStudentVersionReview({ studentId: student, versionId: project }), error => error.status === 404 && error.code === 'VERSION_NOT_FOUND');

    for (const [text, status, code] of [['PROJETO_NAO_ENCONTRADO', 404, 'PROJECT_NOT_FOUND'], ['VERSAO_NAO_ENCONTRADA', 404, 'VERSION_NOT_FOUND'], ['PERFIL_NAO_AUTORIZADO', 403, 'ROLE_FORBIDDEN']]) {
        const failing = recorder((sql) => {
            if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow({ id: professor, funcao: 'professor' })] };
            throw marker(text);
        });
        await assert.rejects(service(failing).listProfessorProjectVersions({ professorId: professor, projectId: project }), error => error.status === status && error.code === code, text);
    }
    for (const bad of [[], [{ versoes: null }], [{ versoes: [{ id: version }] }], [{ versoes: {} }]]) {
        const broken = recorder((sql) => sql.includes('consultar_perfil_sessao') ? { rows: [profileRow({ id: professor, funcao: 'professor' })] } : { rows: bad });
        await assert.rejects(service(broken).listProfessorProjectVersions({ professorId: professor, projectId: project }), error => error.status === 503, JSON.stringify(bad));
    }
    const missing = recorder((sql) => { if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow({ id: professor, funcao: 'professor' })] };
        throw Object.assign(new Error('function sgtca.listar_versoes_projeto_contextual(uuid, uuid) does not exist'), { code: '42883' }); });
    await assert.rejects(service(missing).listProfessorProjectVersions({ professorId: professor, projectId: project }), error => error.status === 503 && error.code === 'REPOSITORY_NOT_CONFIGURED');
});

test('42883/42P01: só a ausência da PRÓPRIA RPC vira "não configurado"; o resto é 503 genérico sem detalhes do banco', async () => {
    const asProfessor = (error) => recorder((sql) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow({ id: professor, funcao: 'professor' })] };
        throw error;
    });
    const detail = 'function sgtca._possui_permissao_projeto_contextual(uuid, text, uuid) segredo-interno does not exist';
    const cases = [
        [Object.assign(new Error(detail), { code: '42883' }), 'dependência interna ausente'],
        [Object.assign(new Error('relation "public.notificacoes" does not exist'), { code: '42P01' }), 'relação ausente'],
        [Object.assign(new Error('relation "sgtca.listar_notificacoes" does not exist'), { code: '42P01' }), '42P01 citando o nome da RPC não basta'],
        [Object.assign(new Error('function sgtca.outra_funcao(uuid) does not exist'), { code: '42883' }), 'outra RPC'],
        [Object.assign(new Error('function does not exist'), { code: '42883' }), 'mensagem sem nome'],
    ];
    for (const [error, label] of cases) {
        const calls = [
            s => s.listProfessorProjectVersions({ professorId: professor, projectId: project }),
            s => s.listNotifications({ userId: professor }),
            s => s.markNotificationRead({ userId: professor, notificationId: version }),
            s => s.createProfessorVersionDownload({ professorId: professor, projectId: project, versionId: version }),
        ];
        for (const call of calls) {
            await assert.rejects(call(service(asProfessor(error))), (thrown) => thrown.status === 503 && thrown.code === 'ACCESS_CONTEXT_UNAVAILABLE'
                && !/segredo|relation|function|sgtca\.|notificacoes/.test(JSON.stringify({ message: thrown.message, code: thrown.code, details: thrown.details })), label);
        }
    }
    const own = {
        listProfessorProjectVersions: ['function sgtca.listar_versoes_projeto_contextual(uuid, uuid) does not exist', 'REPOSITORY_NOT_CONFIGURED', s => s.listProfessorProjectVersions({ professorId: professor, projectId: project })],
        listNotifications: ['function sgtca.listar_notificacoes(integer, boolean, timestamp with time zone, uuid) does not exist', 'NOTIFICATIONS_NOT_CONFIGURED', s => s.listNotifications({ userId: professor })],
        markNotificationRead: ['function sgtca.marcar_notificacao_lida_ator(uuid) does not exist', 'NOTIFICATIONS_NOT_CONFIGURED', s => s.markNotificationRead({ userId: professor, notificationId: version })],
    };
    for (const [name, [message, code, call]] of Object.entries(own)) {
        await assert.rejects(call(service(asProfessor(Object.assign(new Error(message), { code: '42883' })))), thrown => thrown.status === 503 && thrown.code === code, name);
        // A mesma mensagem com código diferente de 42883 não é tratada como RPC ausente.
        await assert.rejects(call(service(asProfessor(Object.assign(new Error(message), { code: '42P01' })))), thrown => thrown.code === 'ACCESS_CONTEXT_UNAVAILABLE', name);
    }
});

test('aluno nunca recebe revisão não concluída, mesmo que a RPC a devolva; professor mantém o que a RPC devolve', async () => {
    const review = (id, concluida, parecer) => ({ id, id_versao: version, id_professor: professor, numero_revisao: concluida ? 1 : 2, parecer, concluida,
        publicada_em: concluida ? '2026-11-02T10:00:00+00:00' : null, justificativa_correcao: null, id_revisao_anterior: null, versao_controle: 1,
        criado_em: '2026-11-02T10:00:00+00:00', atualizado_em: '2026-11-02T10:00:00+00:00' });
    const item = { id: version, id_projeto: project, numero_versao: 1, nome_original: 'a.pdf', tipo_original: 'application/pdf', tamanho_original: 5, estado: 'pronto',
        inspecao_estado: 'aprovado', congelada_banca: false, criado_em: '2026-11-02T10:00:00+00:00',
        revisoes: [review(version, true, 'Publicado'), review(project, false, 'RASCUNHO-VAZADO'), { ...review(student, undefined, 'SEM-FLAG'), concluida: undefined }, null].filter(Boolean) };
    const rule = (role) => (sql) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow(role === 'aluno' ? {} : { id: professor, funcao: 'professor' })] };
        if (sql.includes('resolver_projeto_proprio')) return { rows: [{ id: project, id_aluno: student, id_professor: professor, status: 'em_producao' }] };
        if (sql.includes('listar_versoes_projeto_contextual')) return { rows: [{ versoes: [item] }] };
        throw new Error('SQL inesperado: ' + sql);
    };
    const aluno = service(recorder(rule('aluno')));
    const list = await aluno.listStudentVersions({ studentId: student });
    assert.deepEqual(list[0].revisoes.map(r => r.parecer), ['Publicado']);
    assert.equal(list[0].revisao.parecer, 'Publicado');
    assert.ok(!JSON.stringify(list).includes('RASCUNHO-VAZADO') && !JSON.stringify(list).includes('SEM-FLAG'));
    const detail = await aluno.getStudentVersionReview({ studentId: student, versionId: version });
    assert.deepEqual(detail.versao.revisoes.map(r => r.parecer), ['Publicado']);
    assert.equal(detail.versao.revisao.concluida, true);
    const teacher = service(recorder(rule('professor')));
    const own = await teacher.listProfessorProjectVersions({ professorId: professor, projectId: project });
    assert.ok(own[0].revisoes.some(r => r.parecer === 'RASCUNHO-VAZADO'), 'o filtro de rascunho próprio do professor é feito pela RPC');
});

test('notificações: argumentos tipados, cursor com microssegundos preservados, limites e erros', async () => {
    const itens = [
        { id: '00000000-0000-4000-8000-000000000003', tipo: 'sistema', titulo: 'C', corpo: 'c', link: null, lida_em: null, criado_em: '2026-11-02T10:00:00.123456+00:00', chave_dedup: 'privado' },
        { id: '00000000-0000-4000-8000-000000000002', tipo: 'sistema', titulo: 'B', corpo: 'b', link: '/calendar', lida_em: null, criado_em: '2026-11-02T10:00:00.123455+00:00' },
    ];
    const gateway = recorder((sql) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow()] };
        return { rows: [{ pagina: { itens, nao_lidas: 7, ha_mais: true } }] };
    });
    const first = await service(gateway).listNotifications({ userId: student, requestId: 'n1', limit: '2', unread: 'true' });
    assert.equal(first.naoLidas, 7);
    assert.deepEqual(Object.keys(first.itens[0]).sort(), ['corpo', 'criado_em', 'id', 'lida_em', 'link', 'tipo', 'titulo']);
    const list = gateway.calls.find(call => call.sql.includes('listar_notificacoes'));
    assert.deepEqual(list.values, [2, true, null, null]);
    assert.deepEqual(JSON.parse(Buffer.from(first.proximoCursor, 'base64url')), { time: '2026-11-02T10:00:00.123455+00:00', id: itens[1].id });
    await service(gateway).listNotifications({ userId: student, limit: 2, cursor: first.proximoCursor });
    assert.deepEqual(gateway.calls.filter(call => call.sql.includes('listar_notificacoes')).at(-1).values, [2, false, '2026-11-02T10:00:00.123455+00:00', itens[1].id]);
    for (const input of [{ limit: '0' }, { limit: '51' }, { limit: 'x' }, { unread: 'sim' }, { cursor: 'não-base64!' }]) {
        const before = gateway.calls.length;
        await assert.rejects(service(gateway).listNotifications({ userId: student, ...input }), error => error.status === 400 && error.code === 'INVALID_NOTIFICATION_PAGE');
        assert.ok(gateway.calls.slice(before).every(call => !call.sql.includes('listar_notificacoes')), 'recusa antes da RPC');
    }
    for (const pagina of [null, { itens: [], nao_lidas: -1, ha_mais: false }, { itens: [], nao_lidas: 1.5, ha_mais: false }, { itens: [], nao_lidas: 0, ha_mais: true },
        { itens: [], nao_lidas: 0, ha_mais: 'sim' }, { itens: new Array(3).fill(itens[0]), nao_lidas: 0, ha_mais: false }]) {
        const broken = recorder((sql) => sql.includes('consultar_perfil_sessao') ? { rows: [profileRow()] } : { rows: [{ pagina }] });
        await assert.rejects(service(broken).listNotifications({ userId: student, limit: 2 }), error => error.status === 503 && error.code === 'NOTIFICATIONS_UNAVAILABLE');
    }
    const last = recorder((sql) => sql.includes('consultar_perfil_sessao') ? { rows: [profileRow()] } : { rows: [{ pagina: { itens, nao_lidas: 0, ha_mais: false } }] });
    assert.equal((await service(last).listNotifications({ userId: student })).proximoCursor, null);
    const invalid = recorder((sql) => { if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow()] }; throw marker('NOTIFICACAO_PAGINA_INVALIDA'); });
    await assert.rejects(service(invalid).listNotifications({ userId: student }), error => error.status === 400);
});

test('notificação lida: idempotente, só devolve id e lida_em, ausente/de outro vira 404', async () => {
    const readAt = new Date('2026-11-02T10:11:12.123Z');
    const gateway = recorder((sql, values) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow()] };
        if (values[0] !== version) throw marker('NOTIFICACAO_NAO_ENCONTRADA');
        return { rows: [{ id: version, lida_em: readAt, id_usuario: professor, corpo: 'privado' }] };
    });
    const svc = service(gateway);
    const first = await svc.markNotificationRead({ userId: student, notificationId: version });
    const replay = await svc.markNotificationRead({ userId: student, notificationId: version });
    assert.deepEqual(first, { id: version, lida_em: '2026-11-02T10:11:12.123Z' });
    assert.deepEqual(replay, first);
    await assert.rejects(svc.markNotificationRead({ userId: student, notificationId: project }), error => error.status === 404 && error.code === 'NOTIFICATION_NOT_FOUND');
    // Formato idêntico ao da listagem: a RPC já devolve texto jsonb e o serviço o repassa intacto.
    const text = recorder((sql) => sql.includes('consultar_perfil_sessao') ? { rows: [profileRow()] } : { rows: [{ id: version, lida_em: '2026-11-02T10:11:12.123456+00:00' }] });
    assert.deepEqual(await service(text).markNotificationRead({ userId: student, notificationId: version }), { id: version, lida_em: '2026-11-02T10:11:12.123456+00:00' });
    for (const rows of [[], [{ id: version, lida_em: null }], [{ lida_em: readAt }]]) {
        const broken = recorder((sql) => sql.includes('consultar_perfil_sessao') ? { rows: [profileRow()] } : { rows });
        await assert.rejects(service(broken).markNotificationRead({ userId: student, notificationId: version }), error => error.status === 503 && error.code === 'NOTIFICATIONS_UNAVAILABLE');
    }
});

test('dashboard do aluno sem projeto devolve orientadores vazio sem consulta além da resolução de projeto', async () => {
    const gateway = recorder((sql) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow()] };
        throw marker('PROJETO_NAO_ENCONTRADO');
    });
    const result = await service(gateway).getStudentDashboard({ studentId: student });
    assert.deepEqual(result, { perfil: { id: student, nome: 'Aluno', email: 'a@example.test', funcao: 'aluno' }, projeto: null, orientadores: [] });
    assert.ok(gateway.calls.every(call => !/vagas_orientacao|usuarios/.test(call.sql || '')));
    assert.equal(service(gateway).enrollStudent, undefined);
});

test('versões: documentos vêm do banco (PDF, DOCX com derivado, DOCX sem derivado, banco sem 052) e a revisão do aluno decide a prévia', async () => {
    const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const base = (n, extra) => ({ id: n === 1 ? version : n === 2 ? project : professor, id_projeto: project, numero_versao: n, nome_original: 'tca.pdf', tipo_original: 'application/pdf',
        tamanho_original: 14, estado: 'pronto', inspecao_estado: 'aprovado', congelada_banca: false, criado_em: '2026-11-02T10:00:00+00:00', revisao: null, revisoes: [], ...extra });
    const rows = [
        base(1, { previa_pdf: { paginas: null } }),
        base(2, { nome_original: 'a.docx', tipo_original: DOCX, previa_pdf: { paginas: 9 } }),
        base(3, { nome_original: 'b.docx', tipo_original: DOCX, previa_pdf: null }),
        base(4, { nome_original: 'legado.pdf' }), base(5, { nome_original: 'c.docx', tipo_original: DOCX }),
        base(6, { estado: 'quarentena', inspecao_estado: 'pendente', previa_pdf: { paginas: null } }),
    ];
    const gateway = recorder((sql, values) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow()] };
        if (sql.includes('resolver_projeto_proprio')) return { rows: [{ id: project, id_aluno: student, id_professor: professor, status: 'em_producao' }] };
        if (sql.includes('listar_versoes_projeto_contextual')) return { rows: [{ versoes: values[1] === null ? rows : rows.filter(r => r.id === values[1]) }] };
        throw new Error('SQL inesperado: ' + sql);
    });
    const svc = service(gateway);
    const list = await svc.listStudentVersions({ studentId: student });
    const docs = list.map(v => v.documentos);
    const pdf = { tipo: 'application/pdf' };
    assert.deepEqual(docs[0], { original: { disponivel: true, tipo: 'application/pdf', nome: 'tca.pdf', tamanho: 14 }, previa: { ...pdf, paginas: null } });
    assert.deepEqual(docs[1], { original: { disponivel: true, tipo: DOCX, nome: 'a.docx', tamanho: 14 }, previa: { ...pdf, paginas: 9 } });
    assert.deepEqual(docs[2], { original: { disponivel: false, tipo: DOCX, nome: 'b.docx', tamanho: 14 }, previa: null });
    assert.deepEqual(docs[3].previa, { ...pdf, paginas: null });          // banco anterior à 052: PDF mantém prévia
    assert.equal(docs[4].previa, null); assert.equal(docs[4].original.disponivel, false); // DOCX sem campo: falha fechada
    assert.deepEqual(docs[5], { original: { disponivel: false, tipo: 'application/pdf', nome: 'tca.pdf', tamanho: 14 }, previa: null });
    assert.doesNotMatch(JSON.stringify(list), /previa_pdf|sha256|chave|execucao/);
    const caminho = n => svc.getStudentVersionReview({ studentId: student, versionId: rows[n].id });
    const path = id => `/api/aluno/projeto/versoes/${id}/previa`;
    assert.equal((await caminho(0)).visualizacao.caminho, path(rows[0].id));
    assert.equal((await caminho(1)).visualizacao.caminho, path(rows[1].id));
    assert.equal((await caminho(2)).visualizacao.caminho, null);
    assert.equal((await caminho(5)).visualizacao.caminho, null);
    await assert.rejects(service(recorder((sql, values) => {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profileRow()] };
        if (sql.includes('resolver_projeto_proprio')) return { rows: [{ id: project, id_aluno: student, id_professor: professor, status: 'em_producao' }] };
        return { rows: [{ versoes: [base(1, { previa_pdf: { paginas: 'x', hash: 'y' } })] }] };
    })).listStudentVersions({ studentId: student }), e => e.status === 503);
});
