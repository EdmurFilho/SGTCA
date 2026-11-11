'use strict';

const assert = require('node:assert/strict');

// Contrato para o runner PostgreSQL local. `race` é opcional e possui o mesmo
// contrato do helper atual: race(firstSql, secondSql, expectedSecondError).
module.exports = async function permissionsFoundation({
    query, raw, denied, lit, test, randomUUID, race,
}) {
    const ids = Object.fromEntries([
        'manager', 'student', 'other', 'inactive', 'legacyAdmin',
        'projectA', 'projectB',
    ].map((name) => [name, randomUUID()]));

    const runtimeBody = (actor, sql, requestId = randomUUID()) => `
        SET LOCAL ROLE sgtca_api;
        SET LOCAL sgtca.actor_id = ${lit(actor)};
        SET LOCAL sgtca.request_id = ${lit(requestId)};
        DO $guard$ BEGIN PERFORM sgtca.exigir_ator(); END $guard$;
        ${sql}`;
    const runtime = (actor, sql, requestId) => `
        BEGIN;
        ${runtimeBody(actor, sql, requestId)};
        COMMIT;`;
    const asRole = (role, sql) => `SET ROLE ${role}; ${sql}`;

    query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
        (${lit(ids.manager)},'Gestor sintético',${lit(ids.manager + '@example.test')},'professor',true),
        (${lit(ids.student)},'Aluno permissões',${lit(ids.student + '@example.test')},'aluno',true),
        (${lit(ids.other)},'Outro usuário',${lit(ids.other + '@example.test')},'avaliador',true),
        (${lit(ids.inactive)},'Usuário inativo',${lit(ids.inactive + '@example.test')},'aluno',false),
        (${lit(ids.legacyAdmin)},'Admin legado',${lit(ids.legacyAdmin + '@example.test')},'admin',true);`);

    await test('P1/P6: papéis dedicados têm atributos restritos e não herdam outros papéis', () => {
        assert.equal(query(`SELECT bool_and(
            NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb
            AND NOT rolcreaterole AND NOT rolinherit AND NOT rolreplication
            AND NOT rolbypassrls
        ) FROM pg_roles WHERE rolname IN ('sgtca_owner','sgtca_api');`), 't');
        assert.equal(query(`SELECT count(*) FROM pg_auth_members m
            JOIN pg_roles r ON r.oid=m.member
            WHERE r.rolname IN ('sgtca_owner','sgtca_api');`), '0');
    });

    await test('P1/P6: schema, tabelas e funções pertencem ao dono dedicado', () => {
        assert.equal(query(`SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='sgtca';`), 'sgtca_owner');
        assert.equal(query(`SELECT bool_and(pg_get_userbyid(c.relowner)='sgtca_owner' AND c.relrowsecurity AND c.relforcerowsecurity)
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='sgtca' AND c.relkind='r';`), 't');
        assert.equal(query(`SELECT bool_and(pg_get_userbyid(p.proowner)='sgtca_owner'
                AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp'])
            FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname='sgtca';`), 't');
    });

    await test('P1/P6: dono enxerga somente colunas mínimas do perfil legado', () => {
        assert.equal(query(`SELECT has_column_privilege('sgtca_owner','public.usuarios','id','SELECT')
            AND has_column_privilege('sgtca_owner','public.usuarios','ativo','SELECT')
            AND has_column_privilege('sgtca_owner','public.usuarios','funcao','SELECT')
            AND NOT has_column_privilege('sgtca_owner','public.usuarios','nome','SELECT')
            AND NOT has_column_privilege('sgtca_owner','public.usuarios','email','SELECT')
            AND NOT has_column_privilege('sgtca_owner','public.usuarios','senha_hash','SELECT');`), 't');
    });

    await test('P1/P6: dono bloqueia perfil com FOR SHARE sem poder alterar identidade', () => {
        assert.equal(query(`BEGIN; SET LOCAL ROLE sgtca_owner;
            SELECT id FROM public.usuarios WHERE id=${lit(ids.manager)} FOR SHARE;
            ROLLBACK;`), ids.manager);
        const before = query(`SELECT to_jsonb(u) FROM public.usuarios u
            WHERE id=${lit(ids.manager)};`);
        const replacement = randomUUID();
        denied(`BEGIN; SET LOCAL ROLE sgtca_owner;
            UPDATE public.usuarios SET id=id WHERE id=${lit(ids.manager)};`, /row-level security policy|permission denied for function/i);
        denied(`BEGIN; SET LOCAL ROLE sgtca_owner;
            UPDATE public.usuarios SET id=${lit(replacement)} WHERE id=${lit(ids.manager)};`, /row-level security policy|permission denied for function/i);
        assert.equal(query(`SELECT to_jsonb(u) FROM public.usuarios u
            WHERE id=${lit(ids.manager)};`), before);
        assert.equal(query(`SELECT count(*) FROM public.usuarios
            WHERE id=${lit(replacement)};`), '0');
    });

    if (typeof race === 'function') {
        await test('P1/P6: lock do ator ativo serializa desativação e chamada seguinte nega', async () => {
            await race(
                runtimeBody(ids.manager, 'SELECT sgtca.exigir_ator();'),
                `UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.manager)};`,
            );
            denied(runtime(ids.manager, 'SELECT sgtca.contexto_sessao();'), /SGTCA_ATOR_NAO_AUTORIZADO/);
            query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.manager)};`);
        });
    }

    await test('P1/P6: runtime não possui DDL nem acesso bruto aos catálogos', () => {
        for (const table of [
            'funcoes_institucionais', 'permissoes', 'funcoes_permissoes',
            'atribuicoes_funcoes', 'bloqueios_permissoes', 'eventos_auditoria',
        ]) {
            denied(asRole('sgtca_api', `SELECT * FROM sgtca.${table};`), /permission denied/);
            denied(asRole('sgtca_api', `INSERT INTO sgtca.${table} DEFAULT VALUES;`), /permission denied/);
        }
        denied(asRole('sgtca_api', 'CREATE TABLE sgtca.injecao(id int);'), /permission denied/);
        denied(asRole('sgtca_api', 'CREATE TABLE public.injecao(id int);'), /permission denied/);
    });

    await test('P1/P6: anon, authenticated e service_role não recebem execução nova', () => {
        for (const role of ['anon', 'authenticated', 'service_role']) {
            denied(asRole(role, 'SELECT sgtca.exigir_ator();'), /permission denied/);
            denied(asRole(role, 'SELECT sgtca.contexto_sessao();'), /permission denied/);
        }
        assert.equal(query(`SELECT bool_and(NOT has_schema_privilege(r,'sgtca','USAGE'))
            FROM unnest(ARRAY['anon','authenticated','service_role']) r;`), 't');
    });

    await test('P1/P6: identidade ausente, inválida e inativa é recusada', () => {
        denied(asRole('sgtca_api', 'SELECT sgtca.exigir_ator();'), /SGTCA_ATOR_AUSENTE/);
        denied(`BEGIN; SET LOCAL ROLE sgtca_api; SET LOCAL sgtca.actor_id='invalido'; SELECT sgtca.exigir_ator();`, /SGTCA_ATOR_INVALIDO/);
        denied(runtime(ids.inactive, 'SELECT sgtca.contexto_sessao();'), /SGTCA_ATOR_NAO_AUTORIZADO/);
    });

    await test('P1/P6: admin legado não recebe autoridade automaticamente', () => {
        denied(runtime(ids.legacyAdmin, `SELECT sgtca.exigir_permissao('permissoes.gerenciar');`), /SGTCA_ACESSO_NEGADO/);
        assert.equal(query(`SELECT count(*) FROM sgtca.atribuicoes_funcoes
            WHERE id_usuario=${lit(ids.legacyAdmin)};`), '0');
    });

    let managerGrant;
    await test('P1/P6: primeiro gestor exige ação explícita do migrador e é único', () => {
        managerGrant = query(`SELECT sgtca.inicializar_primeiro_gestor(
            ${lit(ids.manager)}, 'Designação sintética aprovada para homologação local.'
        );`);
        assert.match(managerGrant, /^[0-9a-f-]{36}$/);
        denied(`SELECT sgtca.inicializar_primeiro_gestor(
            ${lit(ids.other)}, 'Segunda designação sintética indevida para teste.'
        );`, /SGTCA_PRIMEIRO_GESTOR_JA_EXISTE/);
        assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria
            WHERE acao='permissoes.primeiro_gestor' AND id_recurso=${lit(managerGrant)};`), '1');
    });

    await test('P1/P6: contexto retorna somente identidade, funções e concessões vigentes', () => {
        const context = JSON.parse(query(runtime(ids.manager, 'SELECT sgtca.contexto_sessao();')));
        assert.equal(context.ator_id, ids.manager);
        assert.ok(context.funcoes.some((item) => item.codigo === 'gestor_permissoes'));
        assert.ok(context.concessoes.some((item) => item.permissao === 'permissoes.gerenciar'));
        assert.deepEqual(Object.keys(context).sort(), ['ator_id', 'concessoes', 'funcoes']);
    });

    if (typeof race === 'function') {
        await test('P1/P6: contexto calcula vigência depois de aguardar lock do perfil', async () => {
            query(runtime(ids.manager, `SELECT sgtca.conceder_funcao(
                ${lit(ids.other)}, 'avaliador', 'projeto', ${lit(ids.projectB)},
                clock_timestamp() - interval '1 minute', clock_timestamp() + interval '500 milliseconds',
                'Vínculo sintético que expira durante a espera do contexto.'
            );`));
            const raced = await race(
                `UPDATE public.usuarios SET nome=nome WHERE id=${lit(ids.other)};`,
                runtime(ids.other, 'SELECT sgtca.contexto_sessao();'),
            );
            const context = JSON.parse(raced.second.out);
            assert.equal(context.funcoes.some((item) =>
                item.codigo === 'avaliador' && item.escopo_id === ids.projectB), false);
        });
    }

    await test('P1/P6: ausência e permissão desconhecida negam por padrão', () => {
        denied(runtime(ids.student, `SELECT sgtca.exigir_permissao('permissoes.gerenciar');`), /SGTCA_ACESSO_NEGADO/);
        denied(runtime(ids.manager, `SELECT sgtca.exigir_permissao('acao.inexistente');`), /SGTCA_ACESSO_NEGADO/);
    });

    let scopedGrant;
    await test('P1/P6: concessão contextual respeita escopo e vigência', () => {
        scopedGrant = query(runtime(ids.manager, `SELECT sgtca.conceder_funcao(
            ${lit(ids.other)}, 'avaliador', 'projeto', ${lit(ids.projectA)},
            clock_timestamp() - interval '1 minute', clock_timestamp() + interval '1 hour',
            'Vínculo sintético temporário com o projeto A.'
        );`));
        assert.match(scopedGrant, /^[0-9a-f-]{36}$/);
        assert.equal(query(runtime(ids.other, `SELECT sgtca.exigir_permissao(
            'banca.atribuida.acessar', ARRAY['projeto'], ARRAY[${lit(ids.projectA)}::uuid]
        );`)), ids.other);
        denied(runtime(ids.other, `SELECT sgtca.exigir_permissao(
            'banca.atribuida.acessar', ARRAY['projeto'], ARRAY[${lit(ids.projectB)}::uuid]
        );`), /SGTCA_ACESSO_NEGADO/);

        query(runtime(ids.manager, `SELECT sgtca.conceder_funcao(
            ${lit(ids.student)}, 'avaliador', 'projeto', ${lit(ids.projectB)},
            clock_timestamp() - interval '2 hours', clock_timestamp() - interval '1 hour',
            'Concessão sintética já expirada para caso negativo.'
        );`));
        denied(runtime(ids.student, `SELECT sgtca.exigir_permissao(
            'banca.atribuida.acessar', ARRAY['projeto'], ARRAY[${lit(ids.projectB)}::uuid]
        );`), /SGTCA_ACESSO_NEGADO/);
    });

    await test('P1/P6: escopos malformados são recusados', () => {
        denied(runtime(ids.other, `SELECT sgtca.exigir_permissao(
            'banca.atribuida.acessar', ARRAY['projeto'], ARRAY[]::uuid[]
        );`), /SGTCA_ESCOPOS_INVALIDOS/);
        denied(runtime(ids.other, `SELECT sgtca.exigir_permissao(
            'banca.atribuida.acessar', ARRAY['global'], ARRAY[${lit(ids.projectA)}::uuid]
        );`), /SGTCA_ESCOPOS_INVALIDOS/);
    });

    await test('P1/P6: bloqueio explícito no escopo prevalece sobre concessão global', () => {
        query(runtime(ids.manager, `SELECT sgtca.conceder_funcao(
            ${lit(ids.student)}, 'professor_orientador', 'global', NULL,
            clock_timestamp(), NULL, 'Concessão global sintética para testar bloqueio explícito.'
        );`));
        query(`INSERT INTO sgtca.bloqueios_permissoes(
            id_usuario,permissao_codigo,escopo_tipo,escopo_id,criado_por,motivo
        ) VALUES (
            ${lit(ids.student)},'projeto.orientado.acessar','projeto',${lit(ids.projectA)},
            ${lit(ids.manager)},'Bloqueio sintético específico do projeto A.'
        );`);
        denied(runtime(ids.student, `SELECT sgtca.exigir_permissao(
            'projeto.orientado.acessar',ARRAY['projeto'],ARRAY[${lit(ids.projectA)}::uuid]
        );`), /SGTCA_ACESSO_NEGADO/);
        assert.equal(query(runtime(ids.student, `SELECT sgtca.exigir_permissao(
            'projeto.orientado.acessar',ARRAY['projeto'],ARRAY[${lit(ids.projectB)}::uuid]
        );`)), ids.student);
    });

    await test('P1/P6: gestão sem permissoes.gerenciar é negada sem efeito parcial', () => {
        const before = query(`SELECT count(*) FROM sgtca.atribuicoes_funcoes
            WHERE id_usuario=${lit(ids.other)} AND funcao_codigo='secretaria';`);
        denied(runtime(ids.student, `SELECT sgtca.conceder_funcao(
            ${lit(ids.other)},'secretaria','global',NULL,clock_timestamp(),NULL,
            'Tentativa sintética sem autoridade suficiente.'
        );`), /SGTCA_ACESSO_NEGADO/);
        assert.equal(query(`SELECT count(*) FROM sgtca.atribuicoes_funcoes
            WHERE id_usuario=${lit(ids.other)} AND funcao_codigo='secretaria';`), before);
    });

    await test('P1/P6: falha da auditoria reverte a concessão inteira', () => {
        const oversizedRequest = 'r'.repeat(101);
        denied(runtime(ids.manager, `SELECT sgtca.conceder_funcao(
            ${lit(ids.other)},'secretaria','global',NULL,clock_timestamp(),NULL,
            'Concessão sintética que deve reverter com evento inválido.'
        );`, oversizedRequest), /chk_evento_request/);
        assert.equal(query(`SELECT count(*) FROM sgtca.atribuicoes_funcoes
            WHERE id_usuario=${lit(ids.other)} AND funcao_codigo='secretaria';`), '0');
        assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria
            WHERE request_id=${lit(oversizedRequest)};`), '0');
    });

    await test('P1/P6: revogação remove acesso e registra evento transacional', () => {
        query(runtime(ids.manager, `SELECT sgtca.revogar_funcao(
            ${lit(scopedGrant)}, 'Revogação sintética do vínculo temporário de avaliação.'
        );`));
        denied(runtime(ids.other, `SELECT sgtca.exigir_permissao(
            'banca.atribuida.acessar', ARRAY['projeto'], ARRAY[${lit(ids.projectA)}::uuid]
        );`), /SGTCA_ACESSO_NEGADO/);
        assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria
            WHERE acao='funcao.revogada' AND id_recurso=${lit(scopedGrant)};`), '1');
    });

    await test('P1/P6: auditoria é append-only inclusive para o dono/migrador', () => {
        denied(`UPDATE sgtca.eventos_auditoria SET acao=acao WHERE id_recurso=${lit(managerGrant)};`, /SGTCA_AUDITORIA_APPEND_ONLY/);
        denied(`DELETE FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(managerGrant)};`, /SGTCA_AUDITORIA_APPEND_ONLY/);
        denied('TRUNCATE sgtca.eventos_auditoria;', /SGTCA_AUDITORIA_APPEND_ONLY/);
        denied(asRole('sgtca_api', 'DELETE FROM sgtca.eventos_auditoria;'), /permission denied/);
    });

    if (typeof race === 'function') {
        await test('P1/P6: revogações concorrentes não produzem dois eventos', async () => {
            const grant = query(runtime(ids.manager, `SELECT sgtca.conceder_funcao(
                ${lit(ids.other)},'secretaria','global',NULL,clock_timestamp(),NULL,
                'Concessão sintética destinada ao teste concorrente.'
            );`));
            const revoke = runtimeBody(ids.manager, `SELECT sgtca.revogar_funcao(
                ${lit(grant)}, 'Revogação concorrente sintética e auditada.'
            );`);
            await race(revoke, `BEGIN; ${revoke}; COMMIT;`, /SGTCA_ATRIBUICAO_JA_REVOGADA/);
            assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria
                WHERE acao='funcao.revogada' AND id_recurso=${lit(grant)};`), '1');
        });
    }

    await test('P1/P6: catálogo mínimo existe sem leitura administrativa de textos', () => {
        assert.equal(query(`SELECT count(*) FROM sgtca.funcoes_institucionais
            WHERE codigo IN ('aluno','professor_orientador','avaliador','coordenacao',
                'secretaria','administrador_tecnico','gestor_permissoes');`), '7');
        assert.equal(query(`SELECT count(*) FROM sgtca.permissoes
            WHERE codigo='permissoes.gerenciar';`), '1');
        assert.equal(query(`SELECT count(*) FROM sgtca.funcoes_permissoes fp
            WHERE fp.funcao_codigo='administrador_tecnico'
              AND fp.permissao_codigo NOT LIKE 'infraestrutura.%';`), '0');
    });

    // Garante que o helper raw também permaneça parte explícita do contrato.
    assert.equal(raw('SELECT 1;').code, 0);
};
