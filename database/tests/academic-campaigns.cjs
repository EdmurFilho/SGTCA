'use strict';

const assert = require('node:assert/strict');

// Casos exportáveis para o runner PostgreSQL. A migração 009 deve ser aplicada
// pelo coordenador antes desta suíte; este arquivo deliberadamente não altera o runner.
module.exports = async function academicCampaigns({
    query, denied, lit, test, randomUUID, race, migrationSql,
}) {
    const ids = Object.fromEntries([
        'manager','student','student2','student3','student4','outsider','teacher','teacher2','teacher3',
        'cycle','unit','stage','stage2','classroom','classroom2','campaign','offer','offer2','raceOffer','stage2Offer',
    ].map(name => [name, randomUUID()]));
    const runtimeBody = (actor, sql, requestId = randomUUID()) => `
        SET LOCAL ROLE sgtca_api;
        SET LOCAL sgtca.actor_id=${lit(actor)};
        SET LOCAL sgtca.request_id=${lit(requestId)};
        ${sql};`;
    const runtime = (actor, sql, requestId = randomUUID()) =>
        `BEGIN; ${runtimeBody(actor, sql, requestId)} COMMIT;`;
    const grant = (actor, role, scope = 'global', scopeId = null) => query(`
        INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao)
        VALUES(${lit(actor)},${lit(role)},${lit(scope)},${scopeId ? lit(scopeId) : 'NULL'},
          'Concessão sintética da homologação de campanhas.');`);

    query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
      (${lit(ids.manager)},'Coordenação sintética',${lit(ids.manager+'@example.test')},'professor',true),
      (${lit(ids.student)},'Aluno sintético A',${lit(ids.student+'@example.test')},'aluno',true),
      (${lit(ids.student2)},'Aluno sintético B',${lit(ids.student2+'@example.test')},'aluno',true),
      (${lit(ids.student3)},'Aluno sintético C',${lit(ids.student3+'@example.test')},'aluno',true),
      (${lit(ids.student4)},'Aluno sintético D',${lit(ids.student4+'@example.test')},'aluno',true),
      (${lit(ids.outsider)},'Aluno inelegível',${lit(ids.outsider+'@example.test')},'aluno',true),
      (${lit(ids.teacher)},'Orientador sintético A',${lit(ids.teacher+'@example.test')},'professor',true),
      (${lit(ids.teacher2)},'Orientador sintético B',${lit(ids.teacher2+'@example.test')},'professor',true),
      (${lit(ids.teacher3)},'Orientador sintético C',${lit(ids.teacher3+'@example.test')},'professor',true);`);
    grant(ids.manager,'coordenacao');
    grant(ids.student,'aluno'); grant(ids.student2,'aluno'); grant(ids.student3,'aluno'); grant(ids.student4,'aluno'); grant(ids.outsider,'aluno');
    grant(ids.teacher,'professor_orientador'); grant(ids.teacher2,'professor_orientador'); grant(ids.teacher3,'professor_orientador');

    await test('F03: runtime só recebe RPCs e mantém as cinco RPCs públicas da 008', () => {
        for (const signature of [
            'exigir_ator()','exigir_permissao(text,text[],uuid[])','contexto_sessao()',
            'conceder_funcao(uuid,text,text,uuid,timestamp with time zone,timestamp with time zone,text)',
            'revogar_funcao(uuid,text)','listar_campanhas()','consultar_campanha(uuid)',
            'consultar_administracao_campanha(uuid)','inscrever_em_campanha(uuid,uuid,uuid)',
            'cancelar_inscricao_campanha(uuid,text)','reatribuir_inscricao_campanha(uuid,uuid,text)',
        ]) assert.equal(query(`SELECT has_function_privilege('sgtca_api','sgtca.${signature}','EXECUTE');`),'t');
        denied('SET ROLE sgtca_api; SELECT * FROM sgtca.campanhas_academicas;',/permission denied/);
        denied('SET ROLE authenticated; SELECT sgtca.listar_campanhas();',/permission denied/);
    });

    await test('F03: coordenação cria catálogos e campanha por RPC', () => {
        ids.cycle=query(runtime(ids.manager,`SELECT sgtca.criar_ciclo_academico('C-2027','Ciclo 2027','2027-01-01','2027-12-31')`));
        ids.unit=query(runtime(ids.manager,`SELECT sgtca.criar_unidade_academica('U-01','Unidade sintética')`));
        ids.stage=query(runtime(ids.manager,`SELECT sgtca.criar_etapa_academica(${lit(ids.unit)},'E-01','Etapa um')`));
        ids.stage2=query(runtime(ids.manager,`SELECT sgtca.criar_etapa_academica(${lit(ids.unit)},'E-02','Etapa dois')`));
        ids.classroom=query(runtime(ids.manager,`SELECT sgtca.criar_turma_academica(${lit(ids.cycle)},${lit(ids.stage)},'T-01','Turma um')`));
        ids.classroom2=query(runtime(ids.manager,`SELECT sgtca.criar_turma_academica(${lit(ids.cycle)},${lit(ids.stage2)},'T-02','Turma dois')`));
        ids.campaign=query(runtime(ids.manager,`SELECT sgtca.criar_campanha(${lit(ids.cycle)},'ORIENT-2027','Orientação 2027')`));
        for (const value of [ids.cycle,ids.unit,ids.stage,ids.classroom,ids.campaign]) assert.match(value,/^[0-9a-f-]{36}$/);
    });

    await test('F03: gestão exige perfil ativo, função acumulável e escopo aplicável', () => {
        denied(runtime(ids.outsider,`SELECT sgtca.criar_campanha(${lit(ids.cycle)},'NEGADO','Campanha negada')`),/SGTCA_ACESSO_NEGADO/);
        query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,criado_por,motivo)
          VALUES(${lit(ids.manager)},'campanhas.gerenciar','campanha',${lit(ids.campaign)},${lit(ids.manager)},
          'Bloqueio sintético específico para negar a campanha.');`);
        denied(runtime(ids.manager,`SELECT sgtca.definir_elegibilidade_turma(${lit(ids.campaign)},${lit(ids.classroom)},NULL)`),/SGTCA_ACESSO_NEGADO/);
        query(`UPDATE sgtca.bloqueios_permissoes SET revogada_em=clock_timestamp(),revogado_por=${lit(ids.manager)},
          motivo_revogacao='Revogação sintética após verificar precedência do bloqueio.'
          WHERE id_usuario=${lit(ids.manager)} AND escopo_id=${lit(ids.campaign)};`);
    });

    await test('F03: cadastro escolar deriva elegibilidade e professor por permissões', () => {
        query(runtime(ids.manager,`SELECT sgtca.vincular_aluno_turma(${lit(ids.student)},${lit(ids.classroom)},clock_timestamp()-interval '1 day')`));
        query(runtime(ids.manager,`SELECT sgtca.vincular_aluno_turma(${lit(ids.student2)},${lit(ids.classroom)},clock_timestamp()-interval '1 day')`));
        query(runtime(ids.manager,`SELECT sgtca.vincular_aluno_turma(${lit(ids.student3)},${lit(ids.classroom)},clock_timestamp()-interval '1 day')`));
        query(runtime(ids.manager,`SELECT sgtca.vincular_aluno_turma(${lit(ids.student4)},${lit(ids.classroom)},clock_timestamp()-interval '1 day')`));
        query(runtime(ids.manager,`SELECT sgtca.definir_elegibilidade_turma(${lit(ids.campaign)},${lit(ids.classroom)},NULL)`));
        ids.offer=query(runtime(ids.manager,`SELECT sgtca.criar_oferta_orientacao(${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.teacher)},'Orientador A',1,'Área A',NULL)`));
        ids.offer2=query(runtime(ids.manager,`SELECT sgtca.criar_oferta_orientacao(${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.teacher2)},'Orientador B',2,'Área B',NULL)`));
        ids.raceOffer=query(runtime(ids.manager,`SELECT sgtca.criar_oferta_orientacao(${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.teacher3)},'Orientador corrida',1,'Área concorrente',NULL)`));
        ids.stage2Offer=query(runtime(ids.manager,`SELECT sgtca.criar_oferta_orientacao(${lit(ids.campaign)},${lit(ids.stage2)},${lit(ids.teacher)},'Orientador etapa dois',1,'Área fora da etapa',NULL)`));
        assert.notEqual(ids.raceOffer,ids.offer,'A oferta da corrida deve ter orientador próprio');
        assert.equal(query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(ids.raceOffer)};`),'0');
    });

    await test('F03: abertura requer elegibilidade e usa horário do servidor', () => {
        const dto=JSON.parse(query(runtime(ids.manager,`SELECT sgtca.configurar_campanha(${lit(ids.campaign)},'aberta',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour',NULL)`)));
        assert.equal(dto.estado,'aberta'); assert.ok(dto.agora_servidor);
        const studentDto=JSON.parse(query(runtime(ids.student,`SELECT sgtca.consultar_campanha(${lit(ids.campaign)})`)));
        assert.equal(studentDto.elegivel,true); assert.equal(studentDto.acoes.inscrever,true);
        assert.equal(studentDto.ofertas.some(o=>o.id===ids.stage2Offer),false,'Oferta de outra etapa vazou no detalhe');
        denied(runtime(ids.outsider,`SELECT sgtca.consultar_campanha(${lit(ids.campaign)})`),/SGTCA_ACESSO_NEGADO/);
        const list=JSON.parse(query(runtime(ids.outsider,'SELECT sgtca.listar_campanhas()')));
        assert.equal(list.campanhas.some(c=>c.id===ids.campaign),false,'Campanha vazou na lista inelegível');
    });

    await test('F03/014: armazenamento recusa cancelamento sem justificativa', () => {
        assert.equal(query(`SELECT convalidated FROM pg_constraint
          WHERE conrelid='sgtca.inscricoes_campanhas'::regclass
            AND conname='chk_inscricao_cancelada_motivo_presente';`),'t');
        denied(`INSERT INTO sgtca.inscricoes_campanhas(
          id_campanha,id_oferta,id_aluno,requisicao_id,estado,cancelada_em,cancelada_por,motivo_cancelamento
        ) VALUES(
          ${lit(ids.campaign)},${lit(ids.offer2)},${lit(ids.outsider)},${lit(randomUUID())},
          'cancelada',clock_timestamp(),${lit(ids.manager)},NULL
        );`,/chk_inscricao_cancelada_motivo_presente/);
    });

    let enrollment;
    await test('F03: inscrição deriva ator, dispensa tema e replay é idempotente', () => {
        const request=randomUUID();
        const first=JSON.parse(query(runtime(ids.student,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer)},${lit(request)})`,request)));
        const replay=JSON.parse(query(runtime(ids.student,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer)},${lit(request)})`,request)));
        enrollment=first.id_inscricao;
        assert.equal(first.replay,false); assert.equal(replay.replay,true); assert.equal(replay.id_inscricao,enrollment);
        assert.equal(query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(ids.offer)};`),'1');
        denied(runtime(ids.student,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer2)},${lit(randomUUID())})`),/SGTCA_INSCRICAO_EXISTENTE/);
        denied(runtime(ids.outsider,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer2)},${lit(randomUUID())})`),/SGTCA_ALUNO_NAO_ELEGIVEL|SGTCA_ACESSO_NEGADO/);
    });

    if (typeof race === 'function') await test('F03: dois alunos disputam a última vaga sem overbooking', async () => {
        const call=(student,standalone)=>{
            const request=randomUUID();
            const sql=`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.raceOffer)},${lit(request)})`;
            return standalone ? runtime(student,sql,request) : runtimeBody(student,sql,request);
        };
        await race(call(ids.student2,false),call(ids.student3,true),/SGTCA_VAGAS_ESGOTADAS/);
        assert.equal(query(`SELECT ocupadas=1 AND capacidade=1 FROM sgtca.ofertas_orientacao WHERE id=${lit(ids.raceOffer)};`),'t');
    });

    await test('F03: bloqueio de inscrição prevalece e não cria registro', () => {
        query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,criado_por,motivo)
          VALUES(${lit(ids.student3)},'campanhas.inscrever','campanha',${lit(ids.campaign)},${lit(ids.manager)},
          'Bloqueio sintético para validar negação de inscrição.');`);
        denied(runtime(ids.student3,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer2)},${lit(randomUUID())})`),/SGTCA_ACESSO_NEGADO/);
        assert.equal(query(`SELECT count(*) FROM sgtca.inscricoes_campanhas WHERE id_campanha=${lit(ids.campaign)} AND id_aluno=${lit(ids.student3)};`),'0');
    });

    if (typeof race === 'function') await test('F03/011: prazo expirado enquanto inscrição aguarda oferta é recusado', async () => {
        const waiting=randomUUID();
        query(`UPDATE sgtca.bloqueios_permissoes SET revogada_em=clock_timestamp(),revogado_por=${lit(ids.manager)},
          motivo_revogacao='Revogação sintética para testar expiração durante espera.'
          WHERE id_usuario=${lit(ids.student3)} AND permissao_codigo='campanhas.inscrever' AND revogada_em IS NULL;
          UPDATE sgtca.campanhas_academicas SET encerra_em=clock_timestamp()+interval '6 seconds' WHERE id=${lit(ids.campaign)};`);
        // Prazo com folga (6 s) para o processo subir mesmo em maquina carregada; o gancho afterLock espera o relogio passar do
        // prazo (sem tomar lock) ANTES de liberar a oferta, entao a inscricao so reavalia o prazo depois de expirado.
        await race(`UPDATE sgtca.ofertas_orientacao SET atualizada_em=atualizada_em WHERE id=${lit(ids.offer2)};`,
          runtime(ids.student3,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer2)},${lit(waiting)})`),
          /SGTCA_CAMPANHA_FECHADA/,
          {afterLock: () => query(`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM (SELECT encerra_em - clock_timestamp() FROM sgtca.campanhas_academicas WHERE id=${lit(ids.campaign)})) + 0.2));`)});
        query(`UPDATE sgtca.campanhas_academicas SET encerra_em=clock_timestamp()+interval '1 hour' WHERE id=${lit(ids.campaign)};`);
    });

    await test('F03/011: professor inativo ou revogado não aparece nem recebe inscrição', () => {
        query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.teacher2)};`);
        const detail=JSON.parse(query(runtime(ids.student3,`SELECT sgtca.consultar_campanha(${lit(ids.campaign)})`)));
        assert.equal(detail.ofertas.some(o=>o.id===ids.offer2),false,'Professor inativo apareceu na oferta');
        denied(runtime(ids.student3,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer2)},${lit(randomUUID())})`),/SGTCA_OFERTA_INVALIDA/);
        query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.teacher2)};
          UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(ids.manager)},
            motivo_revogacao='Revogação sintética de orientador para homologação.'
          WHERE id_usuario=${lit(ids.teacher2)} AND funcao_codigo='professor_orientador' AND revogada_em IS NULL;`);
        const revoked=JSON.parse(query(runtime(ids.student3,`SELECT sgtca.consultar_campanha(${lit(ids.campaign)})`)));
        assert.equal(revoked.ofertas.some(o=>o.id===ids.offer2),false,'Professor revogado apareceu na oferta');
        denied(runtime(ids.student3,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer2)},${lit(randomUUID())})`),/SGTCA_OFERTA_INVALIDA/);
    });

    await test('F03: intervenção exige motivo e atualiza contadores na mesma transação', () => {
        denied(runtime(ids.manager,`SELECT sgtca.cancelar_inscricao_campanha(${lit(enrollment)},NULL)`),/SGTCA_JUSTIFICATIVA_OBRIGATORIA/);
        denied(runtime(ids.manager,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(enrollment)},${lit(ids.offer2)},'curto')`),/SGTCA_JUSTIFICATIVA_OBRIGATORIA/);
        query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.teacher2)};`);
        denied(runtime(ids.manager,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(enrollment)},${lit(ids.offer2)},'Destino inativo deve ser recusado.')`),/SGTCA_DESTINO_INVALIDO/);
        query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.teacher2)};
          UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(ids.manager)},
            motivo_revogacao='Revogação sintética anterior à tentativa de reatribuição.'
          WHERE id_usuario=${lit(ids.teacher2)} AND funcao_codigo='professor_orientador' AND revogada_em IS NULL;`);
        denied(runtime(ids.manager,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(enrollment)},${lit(ids.offer2)},'Destino revogado deve ser recusado.')`),/SGTCA_DESTINO_INVALIDO/);
        grant(ids.teacher2,'professor_orientador');
        query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,criado_por,motivo)
          VALUES(${lit(ids.student)},'campanhas.inscrever','campanha',${lit(ids.campaign)},${lit(ids.manager)},
          'Bloqueio sintético do aluno antes da reatribuição.');`);
        denied(runtime(ids.manager,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(enrollment)},${lit(ids.offer2)},'Aluno bloqueado deve ser recusado.')`),/SGTCA_DESTINO_INVALIDO/);
        query(`UPDATE sgtca.bloqueios_permissoes SET revogada_em=clock_timestamp(),revogado_por=${lit(ids.manager)},
          motivo_revogacao='Revogação sintética após validar bloqueio do aluno.'
          WHERE id_usuario=${lit(ids.student)} AND permissao_codigo='campanhas.inscrever' AND revogada_em IS NULL;`);
        const justification='Correção administrativa sintética autorizada.';
        const moved=JSON.parse(query(runtime(ids.manager,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(enrollment)},${lit(ids.offer2)},${lit(justification)})`)));
        assert.equal(moved.id_oferta,ids.offer2);
        assert.equal(query(`SELECT (SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(ids.offer)})=0
          AND (SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(ids.offer2)})=1;`),'t');
        query(runtime(ids.manager,`SELECT sgtca.cancelar_inscricao_campanha(${lit(enrollment)},'Cancelamento administrativo sintético autorizado.')`));
        assert.equal(query(`SELECT estado FROM sgtca.inscricoes_campanhas WHERE id=${lit(enrollment)};`),'cancelada');
        assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(enrollment)}
          AND acao IN ('campanha.inscricao_reatribuida','campanha.inscricao_cancelada');`),'2');
        assert.equal(query(`SELECT metadados->>'justificativa' FROM sgtca.eventos_auditoria
          WHERE id_recurso=${lit(enrollment)} AND acao='campanha.inscricao_reatribuida';`),justification);
        const studentDto=JSON.parse(query(runtime(ids.student,`SELECT sgtca.consultar_campanha(${lit(ids.campaign)})`)));
        assert.equal(JSON.stringify(studentDto).includes(justification),false,'Justificativa restrita vazou no DTO do aluno');
    });

    if (typeof race === 'function') await test('F03/013: vigência da coordenação expira enquanto reatribuição aguarda lock', async () => {
        const source=JSON.parse(query(runtime(ids.student4,`SELECT sgtca.inscrever_em_campanha(${lit(ids.campaign)},${lit(ids.offer)},${lit(randomUUID())})`)));
        // A vigencia expira DEPOIS que a reatribuicao ja espera o lock (gancho afterLock), nao por um prazo fixo de 500 ms
        // que dependia da velocidade de subida do processo (falhava em maquina carregada).
        await race(`UPDATE sgtca.ofertas_orientacao SET atualizada_em=atualizada_em WHERE id=${lit(ids.offer2)};`,
          runtime(ids.manager,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(source.id_inscricao)},${lit(ids.offer2)},'Vigência expirada durante espera deve negar.')`),
          /SGTCA_ACESSO_NEGADO/,
          {afterLock: () => query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()
            WHERE id_usuario=${lit(ids.manager)} AND funcao_codigo='coordenacao' AND revogada_em IS NULL;`)});
        assert.equal(query(`SELECT id_oferta=${lit(ids.offer)} FROM sgtca.inscricoes_campanhas WHERE id=${lit(source.id_inscricao)};`),'t');
        grant(ids.manager,'coordenacao');
    });

    await test('F03: DTO administrativo traz agrupadores sem acesso bruto', () => {
        const dto=JSON.parse(query(runtime(ids.manager,`SELECT sgtca.consultar_administracao_campanha(${lit(ids.campaign)})`)));
        assert.equal(dto.id,ids.campaign); assert.ok(Array.isArray(dto.ofertas)); assert.ok(Array.isArray(dto.inscricoes));
        assert.ok(Array.isArray(dto.elegibilidades)); assert.equal(dto.acoes.gerenciar,true);
    });

    if (migrationSql) await test('F03: replay não reimporta legado criado depois da fotografia', () => {
        const lateStudent=randomUUID(), lateProject=randomUUID();
        query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
          (${lit(lateStudent)},'Aluno legado tardio',${lit(lateStudent+'@example.test')},'aluno',true);
          INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status)
          VALUES(${lit(lateProject)},${lit(lateStudent)},${lit(ids.teacher)},'Projeto posterior à fotografia','em_producao');`);
        query(migrationSql);
        assert.equal(query(`SELECT count(*) FROM sgtca.inscricoes_campanhas WHERE id_projeto_legado=${lit(lateProject)};`),'0');
        assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='campanha.legado_identificado';`),'1');
    });
};
