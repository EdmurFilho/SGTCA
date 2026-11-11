'use strict';

const assert = require('node:assert/strict');

module.exports = async function archiveCatalogCases({ query, denied, lit, test, randomUUID }) {
    const manager = randomUUID();
    const student = randomUUID();
    const inactive = randomUUID();
    const reference = `hist-${randomUUID()}`;
    const actorSql = (id, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SET LOCAL sgtca.actor_id=${lit(id)}; SET LOCAL sgtca.request_id='catalog-test'; ${sql}; COMMIT;`;
    const asJson = (id, sql) => JSON.parse(query(actorSql(id, sql)).split(/\r?\n/).find(line => line.startsWith('{')));
    const payload = { origin: 'historico', originRef: reference, title: 'Memória das águas da cidade',
        theme: 'História e sustentabilidade', abstract: 'Trabalho sintético sobre registros hídricos da região.',
        keywords: ['história', 'água'], year: 2020, area: 'Ciências Humanas',
        authors: ['Autora Sintética'], advisor: 'Professor Sintético' };
    const input = obj => `${lit(JSON.stringify(obj))}::jsonb`;
    query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
        (${lit(manager)},'Gestora de acervo',${lit(manager + '@example.test')},'admin',true),
        (${lit(student)},'Aluno de acervo',${lit(student + '@example.test')},'aluno',true),
        (${lit(inactive)},'Gestora inativa',${lit(inactive + '@example.test')},'admin',false);
        INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES
        (${lit(manager)},'coordenacao','Catalogação sintética de acervo'),
        (${lit(student)},'aluno','Consulta sintética de acervo'),
        (${lit(inactive)},'coordenacao','Teste de conta inativa');`);

    await test('P5 catálogo: privilégio de execução só para runtime API', () => {
        for (const role of ['anon', 'authenticated', 'service_role']) {
            denied(`SET ROLE ${role}; SELECT sgtca.listar_rascunhos_acervo();`, /permission denied/);
            denied(`SET ROLE ${role}; SELECT sgtca.criar_rascunho_acervo(${input(payload)});`, /permission denied/);
        }
        denied('SET ROLE sgtca_api; SELECT * FROM sgtca.itens_acervo;', /permission denied/);
    });
    await test('P5 catálogo: aluno, gestor inativo e ator ausente não gerenciam', () => {
        denied(actorSql(student, `SELECT sgtca.criar_rascunho_acervo(${input(payload)})`), /SGTCA_ACESSO_NEGADO/);
        denied(actorSql(inactive, `SELECT sgtca.criar_rascunho_acervo(${input(payload)})`), /SGTCA_ATOR_NAO_AUTORIZADO/);
        denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT sgtca.listar_rascunhos_acervo();`, /SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO/);
    });
    let created;
    await test('P5 catálogo: criação mantém autoria privada, não publica e audita', () => {
        created = asJson(manager, `SELECT sgtca.criar_rascunho_acervo(${input(payload)})`);
        assert.equal(created.state, 'rascunho');
        assert.deepEqual(created.authors, ['Autora Sintética']);
        assert.equal(created.originRef, reference);
        for (const field of ['storageKey', 'chave_arquivo_privado', 'decisao_fundamento', 'authorshipApproved']) {
            assert.equal(Object.hasOwn(created, field), false);
        }
        const row = JSON.parse(query(`SELECT row_to_json(t) FROM (SELECT autores_publicos,autoria_liberada,autores_registro FROM sgtca.itens_acervo WHERE id=${lit(created.id)}) t;`).trim());
        assert.deepEqual(row.autores_publicos, []);
        assert.equal(row.autoria_liberada, false);
        assert.deepEqual(row.autores_registro, ['Autora Sintética']);
        assert.equal(asJson(student, 'SELECT sgtca.pesquisar_acervo()').items.some(x => x.id === created.id), false);
        const audit = JSON.parse(query(`SELECT row_to_json(t) FROM (SELECT acao,id_ator,request_id,metadados FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(created.id)} ORDER BY ocorrido_em DESC LIMIT 1) t;`).trim());
        assert.equal(audit.acao, 'acervo.rascunho_criado');
        assert.equal(audit.id_ator, manager);
        assert.equal(audit.request_id, 'catalog-test');
        assert.equal(JSON.stringify(audit.metadados).includes('Autora Sintética'), false);
    });
    await test('P5 catálogo: duplicidade e promoção pelo cliente recusadas', () => {
        denied(actorSql(manager, `SELECT sgtca.criar_rascunho_acervo(${input(payload)})`), /uq_acervo_origem_ref|duplicate key/);
        denied(actorSql(manager, `SELECT sgtca.criar_rascunho_acervo(${input({...payload, originRef: `other-${randomUUID()}`, state:'publicado'})})`), /SGTCA_ACERVO_CAMPO_PROIBIDO/);
        denied(actorSql(manager, `SELECT sgtca.atualizar_rascunho_acervo(${lit(created.id)},${input({...payload, authorshipApproved:true})})`), /SGTCA_ACERVO_CAMPO_PROIBIDO/);
        denied(actorSql(manager, `SELECT sgtca.atualizar_rascunho_acervo(${lit(created.id)},${input({...payload,originRef:'altered-reference'})})`), /SGTCA_ACERVO_REFERENCIA_IMUTAVEL/);
        denied(actorSql(manager, `SELECT sgtca.atualizar_rascunho_acervo(${lit(created.id)},NULL::jsonb)`), /SGTCA_ACERVO_DADOS_INVALIDOS/);
    });
    await test('P5 catálogo: erro no segundo item desfaz primeiro registro e auditoria do lote', () => {
        const first = `batch-${randomUUID()}`;
        denied(actorSql(manager, `SELECT sgtca.criar_rascunho_acervo(${input({...payload, originRef: first})});
            SELECT sgtca.criar_rascunho_acervo(${input(payload)})`), /uq_acervo_origem_ref|duplicate key/);
        assert.equal(query(`SELECT count(*) FROM sgtca.itens_acervo WHERE origem='historico' AND referencia_origem=${lit(first)};`), '0');
        assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria e
            JOIN sgtca.itens_acervo a ON a.id=e.id_recurso
            WHERE a.referencia_origem=${lit(first)};`), '0');
    });
    await test('P5 catálogo: edição e listagem paginada sob autorização', () => {
        const edited = asJson(manager, `SELECT sgtca.atualizar_rascunho_acervo(${lit(created.id)},${input({...payload,title:'Nova memória das águas'})})`);
        assert.equal(edited.title, 'Nova memória das águas');
        const listed = asJson(manager, 'SELECT sgtca.listar_rascunhos_acervo(1)');
        assert.ok(listed.items.some(x => x.id === created.id));
        denied(actorSql(student, 'SELECT sgtca.listar_rascunhos_acervo(1)'), /SGTCA_ACESSO_NEGADO/);
        denied(actorSql(manager, 'SELECT sgtca.listar_rascunhos_acervo(NULL)'), /SGTCA_FILTRO_INVALIDO/);
        const audit = query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(created.id)} AND acao='acervo.rascunho_editado';`).trim();
        assert.equal(audit, '1');
    });
    await test('P5 catálogo: busca privada por título, tema e referência com filtros e negativas', () => {
        for (const role of ['anon', 'authenticated', 'service_role']) {
            denied(`SET ROLE ${role}; SELECT sgtca.pesquisar_rascunhos_acervo();`, /permission denied/);
        }
        denied(actorSql(student, 'SELECT sgtca.pesquisar_rascunhos_acervo()'), /SGTCA_ACESSO_NEGADO/);
        denied(actorSql(inactive, 'SELECT sgtca.pesquisar_rascunhos_acervo()'), /SGTCA_ATOR_NAO_AUTORIZADO/);
        denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT sgtca.pesquisar_rascunhos_acervo();`, /SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO/);
        for (const q of ['memória', 'sustentabilidade', reference]) {
            const found = asJson(manager, `SELECT sgtca.pesquisar_rascunhos_acervo(${lit(q)},1,NULL,2020)`);
            assert.ok(found.items.some(x => x.id === created.id), q);
            assert.equal(found.items.find(x => x.id === created.id).originRef, reference);
        }
        assert.equal(asJson(manager, `SELECT sgtca.pesquisar_rascunhos_acervo('memória',1,'Outra área',2020)`).total, 0);
        assert.equal(asJson(manager, `SELECT sgtca.pesquisar_rascunhos_acervo('memória',1,NULL,2021)`).total, 0);
        assert.equal(asJson(manager, `SELECT sgtca.pesquisar_rascunhos_acervo('memória',2,NULL,2020)`).items.length, 0);
        denied(actorSql(manager, 'SELECT sgtca.pesquisar_rascunhos_acervo(NULL,0,NULL,NULL)'), /SGTCA_FILTRO_INVALIDO/);
        denied(actorSql(manager, 'SELECT sgtca.pesquisar_rascunhos_acervo(NULL,1,NULL,2101)'), /SGTCA_FILTRO_INVALIDO/);
        assert.equal(asJson(student, `SELECT sgtca.pesquisar_acervo(${lit('memória')})`).items.some(x => x.id === created.id), false);
    });
    await test('P5 catálogo: itens publicados e retirados não aceitam edição', () => {
        query(`UPDATE sgtca.itens_acervo SET estado='publicado',aprovado_em=clock_timestamp(),
            concluido_em=clock_timestamp(),publicavel_decisao_em=clock_timestamp(),
            decisao_fundamento='Decisão sintética de publicação em homologação.',
            arquivo_inspecionado_em=clock_timestamp(), chave_arquivo_privado=${lit('historico/' + created.id + '.pdf')},
            sha256_arquivo=${lit('b'.repeat(64))},tipo_arquivo='application/pdf',
            publicado_em=clock_timestamp() WHERE id=${lit(created.id)};`);
        denied(actorSql(manager, `SELECT sgtca.atualizar_rascunho_acervo(${lit(created.id)},${input(payload)})`), /SGTCA_ACERVO_ESTADO_INVALIDO/);
        query(`UPDATE sgtca.itens_acervo SET estado='retirado', retirado_em=clock_timestamp(),
            motivo_retirada='Retirada sintética para homologação.' WHERE id=${lit(created.id)};`);
        denied(actorSql(manager, `SELECT sgtca.atualizar_rascunho_acervo(${lit(created.id)},${input(payload)})`), /SGTCA_ACERVO_ESTADO_INVALIDO/);
        assert.equal(asJson(manager, 'SELECT sgtca.listar_rascunhos_acervo(1)').items.some(x => x.id === created.id), false);
    });
};
