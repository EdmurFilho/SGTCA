'use strict';
const assert=require('node:assert/strict');

module.exports=async function boardFoundationCases({query,denied,lit,test,randomUUID,race}) {
  const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
  const prepare=(f,member=f.specialist,third=f.third,actor=f.coordinator)=>api(actor,
    `SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(member)},${lit(third)});`);
  const send=(f,version=f.version,actor=f.professor)=>api(actor,
    `SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(version)});`);
  function fixture() {
    const f=Object.fromEntries(['student','professor','replacement','specialist','third','coordinator','project','version'].map(k=>[k,randomUUID()]));
    query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
      (${lit(f.student)},'Aluno banca',${lit(f.student+'@example.test')},'aluno'),
      (${lit(f.professor)},'Orientador banca',${lit(f.professor+'@example.test')},'professor'),
      (${lit(f.replacement)},'Orientador substituto',${lit(f.replacement+'@example.test')},'professor'),
      (${lit(f.specialist)},'Especialista',${lit(f.specialist+'@example.test')},'avaliador'),
      (${lit(f.third)},'Terceiro membro',${lit(f.third+'@example.test')},'avaliador'),
      (${lit(f.coordinator)},'Coordenador',${lit(f.coordinator+'@example.test')},'admin');
      INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status)
        VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Banca sintética','em_producao');
      INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por,inspecao_estado)
        VALUES(${lit(f.version)},${lit(f.project)},1,'tca.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(f.project+'/'+f.version+'/original.pdf')},'pronto',${lit(f.student)},'aprovado');
      INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES
        (${lit(f.professor)},'professor_orientador','Vínculo sintético de orientador'),
        (${lit(f.replacement)},'professor_orientador','Vínculo sintético de orientador'),
        (${lit(f.specialist)},'avaliador','Vínculo sintético de avaliador'),
        (${lit(f.third)},'avaliador','Vínculo sintético de avaliador'),
        (${lit(f.coordinator)},'coordenacao','Vínculo sintético de coordenação');
      -- O gatilho de upload força quarentena; esta atualização é uma transição
      -- sintética privilegiada do banco de teste, não uma API de aprovação.
      UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado'
        WHERE id=${lit(f.version)};`);
    return f;
  }
  await test('P4: catálogo não concede gestão de banca automaticamente',()=>{
    const f=fixture();
    denied(prepare(f),/SGTCA_ACESSO_NEGADO/);
    assert.equal(query(`SELECT count(*) FROM sgtca.funcoes_permissoes WHERE permissao_codigo='banca.gerenciar';`),'0');
  });
  query(`INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)
    VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;`);
  await test('P4: composição e congelamento persistem três pessoas e versão exata',()=>{
    const f=fixture();
    query(prepare(f));
    assert.equal(query(`SELECT string_agg(posicao,',' ORDER BY posicao) FROM sgtca.membros_banca WHERE id_banca=(SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)});`),'especialista,orientador,terceiro');
    assert.equal(query(send(f)).split(/\r?\n/).at(-1),query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`));
    assert.equal(query(`SELECT status FROM public.projetos_tca WHERE id=${lit(f.project)};`),'enviado_banca');
    assert.equal(query(`SELECT id_versao_congelada::text||'|'||estado FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`),`${f.version}|enviada`);
    assert.equal(query(`SELECT congelada_banca FROM public.versoes_projeto WHERE id=${lit(f.version)};`),'t');
    assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE recurso='banca' AND id_recurso=(SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)});`),'2');
    denied(send(f),/BANCA_NAO_AUTORIZADA/);
  });
  await test('P4: membros distintos, ativos e habilitados são obrigatórios',()=>{
    for(const kind of ['same','missing','inactive','not-evaluator']) {
      const f=fixture();
      if(kind==='inactive') query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.third)};`);
      if(kind==='not-evaluator') query(`UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(f.coordinator)},motivo_revogacao='Teste sintético de revogação' WHERE id_usuario=${lit(f.third)};`);
      denied(prepare(f,f.specialist,kind==='same'?f.specialist:kind==='missing'?randomUUID():f.third),
        /BANCA_MEMBROS_REPETIDOS|BANCA_MEMBRO_INATIVO|BANCA_MEMBRO_NAO_HABILITADO/);
      assert.equal(query(`SELECT count(*) FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`),'0');
    }
  });
  await test('P4: versão pendente, desconhecida e vínculo alterado bloqueiam envio',()=>{
    for(const kind of ['pending','unknown','replacement']) {
      const f=fixture();query(prepare(f));
      if(kind==='pending') query(`UPDATE public.versoes_projeto SET estado='quarentena',inspecao_estado='pendente' WHERE id=${lit(f.version)};`);
      if(kind==='replacement') query(`UPDATE public.projetos_tca SET id_professor=${lit(f.replacement)} WHERE id=${lit(f.project)};`);
      denied(send(f,kind==='unknown'?randomUUID():f.version),/BANCA_VERSAO_INVALIDA|BANCA_NAO_AUTORIZADA/);
      assert.equal(query(`SELECT estado FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`),'preparada');
    }
  });
  await test('P4: grants negam acesso direto a outros papéis',()=>{
    const f=fixture();
    for(const role of ['anon','authenticated','service_role','sgtca_document_worker']) {
      denied(`SET ROLE ${role}; SELECT sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)});`,/permission denied/);
      denied(`SET ROLE ${role}; SELECT sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)});`,/permission denied/);
    }
    denied(`SET ROLE service_role; SELECT public.enviar_projeto_banca(${lit(f.professor)},${lit(f.project)});`,/permission denied/);
    denied(`SET ROLE sgtca_api; SELECT sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)});`,/SGTCA_ATOR_AUSENTE/);
    denied(`SET ROLE sgtca_api; UPDATE sgtca.bancas_projeto SET estado='enviada' WHERE id_projeto=${lit(f.project)};`,/permission denied/);
  });
  await test('P4: auditoria falha e faz rollback de composição',()=>{
    const f=fixture();
    query(`CREATE OR REPLACE FUNCTION sgtca.test_board_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao='banca.preparada' THEN RAISE EXCEPTION 'AUDIT_FAIL_TEST'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_board_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION sgtca.test_board_audit_fail();`);
    try { denied(prepare(f),/AUDIT_FAIL_TEST/); }
    finally { query('DROP TRIGGER test_board_audit_fail ON sgtca.eventos_auditoria; DROP FUNCTION sgtca.test_board_audit_fail();'); }
    assert.equal(query(`SELECT count(*) FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`),'0');
  });
  await test('P4: upload reservado antes do envio não confirma depois do congelamento',()=>{
    const f=fixture();query(prepare(f));
    const request=randomUUID(),digest='b'.repeat(64);
    query(api(f.student,`SELECT id_versao FROM sgtca.reservar_upload_documento(${lit(f.project)},${lit(request)},'novo.pdf','application/pdf',32,${lit(digest)});`));
    query(send(f));
    denied(api(f.student,`SELECT id FROM sgtca.confirmar_upload_documento(${lit(request)});`),/UPLOAD_BLOQUEADO_PELO_ESTADO/);
  });
  await test('P4: confirmação concorrente antes do envio invalida a versão anterior',async()=>{
    const f=fixture();query(prepare(f));
    const request=randomUUID();
    query(api(f.student,`SELECT id_versao FROM sgtca.reservar_upload_documento(${lit(f.project)},${lit(request)},'novo.pdf','application/pdf',32,'${'c'.repeat(64)}');`));
    const confirm=`SET ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.student)},false);
      SELECT id FROM sgtca.confirmar_upload_documento(${lit(request)});`;
    const finish=`SET ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.professor)},false);
      SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)});`;
    await race(confirm,finish,/BANCA_VERSAO_INVALIDA/);
    assert.equal(query(`SELECT estado FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`),'preparada');
  });
  await test('P4: troca concorrente do orientador invalida envio em espera',async()=>{
    const f=fixture();query(prepare(f));
    const replace=`UPDATE public.projetos_tca SET id_professor=${lit(f.replacement)} WHERE id=${lit(f.project)};`;
    const finish=`SET ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.professor)},false);
      SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)});`;
    await race(replace,finish,/BANCA_NAO_AUTORIZADA/);
    assert.equal(query(`SELECT estado FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`),'preparada');
  });
};
