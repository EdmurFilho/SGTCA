'use strict';
const assert=require('node:assert/strict');
module.exports=async function boardRubricCases({query,denied,lit,test,randomUUID,race}) {
 const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
 const sample=[{ordem:1,nome:'Clareza',peso:2.5},{ordem:2,nome:'Metodologia',descricao:'Método utilizado',peso:3.25}];
 const json=value=>lit(JSON.stringify(value))+'::jsonb';
 const edit=(f,version=0,criteria=sample,actor=f.coordinator)=>api(actor,
  `SELECT estado||'|'||versao||'|'||peso_total FROM sgtca.configurar_rubrica_banca(${lit(f.board)},${version},${json(criteria)},'Configuração sintética justificada');`);
 const publish=(f,version=1,actor=f.coordinator)=>api(actor,
  `SELECT estado||'|'||versao||'|'||peso_total FROM sgtca.publicar_rubrica_banca(${lit(f.board)},${version},'Publicação sintética justificada');`);
 const read=(f,actor=f.coordinator)=>api(actor,
  `SELECT estado||'|'||versao||'|'||quantidade_criterios||'|'||peso_total||'|'||criterios::text FROM sgtca.consultar_rubrica_gestao_banca(${lit(f.board)});`);
 function fixture(sent=true) {
  const f=Object.fromEntries(['student','professor','specialist','third','coordinator','outsider','project','version'].map(k=>[k,randomUUID()]));
  for(const [key,role,institutional] of [['student','aluno','aluno'],['professor','professor','professor_orientador'],['specialist','avaliador','avaliador'],['third','avaliador','avaliador'],['coordinator','admin','coordenacao'],['outsider','avaliador','avaliador']]) {
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(f[key])},'Pessoa sintética',${lit(f[key]+'@example.test')},${lit(role)});
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(f[key])},${lit(institutional)},'Atribuição sintética para teste');`);
  }
  query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Projeto sintético','em_producao');
   INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(f.version)},${lit(f.project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(f.project+'/'+f.version+'/original.pdf')},'quarentena',${lit(f.student)});
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(f.version)};`);
  query(api(f.coordinator,`SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)});`));
  f.board=query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`);
  if(sent)query(api(f.professor,`SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)});`));
  return f;
 }
 query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");
 await test('P4 rubrica: rascunho, consulta e publicação congelam pesos sem presumir soma 100',()=>{
  const f=fixture();assert.match(query(read(f)),/ausente\|0\|0\|0\.0000\|\[\]/);
  assert.match(query(edit(f)),/rascunho\|1\|5\.7500/);
  assert.match(query(read(f)),/rascunho\|1\|2\|5\.7500/);
  assert.match(query(publish(f)),/publicada\|1\|5\.7500/);
  assert.match(query(read(f)),/publicada\|1\|2\|5\.7500/);
  assert.match(query(publish(f)),/publicada\|1\|5\.7500/);
  denied(edit(f,1),/BANCA_RUBRICA_IMUTAVEL/);
  denied(`UPDATE sgtca.criterios_rubrica_banca SET nome='Alteração indevida' WHERE id_banca=${lit(f.board)};`,/BANCA_RUBRICA_IMUTAVEL/);
  denied(`DELETE FROM sgtca.criterios_rubrica_banca WHERE id_banca=${lit(f.board)};`,/BANCA_RUBRICA_IMUTAVEL/);
  denied(`INSERT INTO sgtca.criterios_rubrica_banca(id_banca,ordem,nome,peso) VALUES(${lit(f.board)},3,'Novo',1);`,/BANCA_RUBRICA_IMUTAVEL/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.board)} AND acao IN ('banca.rubrica_configurada','banca.rubrica_publicada');`),'2');
 });
 await test('P4 rubrica: avaliação exige rubrica publicada, leitura continua independente',()=>{
  const f=fixture();const readRelease=api(f.coordinator,`SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,false,NULL,NULL,'Leitura sintética justificada');`);
  const evalRelease=api(f.coordinator,`SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,true,clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour','Avaliação sintética justificada');`);
  query(readRelease);denied(evalRelease,/BANCA_RUBRICA_NAO_PUBLICADA/);
  query(edit(f));denied(evalRelease,/BANCA_RUBRICA_NAO_PUBLICADA/);
  query(publish(f));query(evalRelease);
  assert.equal(query(`SELECT avaliacao_liberada FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'t');
 });
 await test('P4 rubrica: escopo, identidade inativa e papéis sem grants são negados',()=>{
  const f=fixture();const other=fixture();
  denied(edit(f,0,sample,f.outsider),/SGTCA_ACESSO_NEGADO/);
  denied(read(f,f.outsider),/SGTCA_ACESSO_NEGADO/);
  denied(read(other,f.outsider),/SGTCA_ACESSO_NEGADO/);
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,criado_por,motivo)
   VALUES(${lit(f.coordinator)},'banca.gerenciar','projeto',${lit(other.project)},${lit(f.coordinator)},'Bloqueio sintético deste projeto');`);
  denied(read(other,f.coordinator),/SGTCA_ACESSO_NEGADO/);
  assert.match(query(read(f,f.coordinator)),/ausente\|0/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker']) {
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.consultar_rubrica_gestao_banca(${lit(f.board)});`,/permission denied/);
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.configurar_rubrica_banca(${lit(f.board)},0,'[]'::jsonb,'Motivo sintético válido');`,/permission denied/);
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.publicar_rubrica_banca(${lit(f.board)},1,'Motivo sintético válido');`,/permission denied/);
  }
  denied(`SET ROLE sgtca_api; SELECT * FROM sgtca.consultar_rubrica_gestao_banca(${lit(f.board)});`,/SGTCA_ATOR_AUSENTE/);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.coordinator)};`);
  denied(read(f),/SGTCA_ATOR_NAO_AUTORIZADO|SGTCA_ACESSO_NEGADO/);
  denied(edit(f),/SGTCA_ATOR_NAO_AUTORIZADO|SGTCA_ACESSO_NEGADO/);
 });
 await test('P4 rubrica: entradas inválidas, CAS e estado não alteram rascunho',()=>{
  const f=fixture(false);
  denied(publish(f),/BANCA_ESTADO_INVALIDO/);
  for(const criteria of [[],[{}],[{ordem:1,nome:' ',peso:1}],
    [{ordem:1,nome:'A',peso:0}], [{ordem:1,nome:'A',peso:1},{ordem:1,nome:'B',peso:2}],
    [{ordem:1,nome:'A',peso:1},{ordem:2,nome:'a',peso:2}],
    [{ordem:1,nome:'A',peso:1,extra:true}],
    [{ordem:1,nome:'A',peso:1.12345}]])
   denied(edit(f,0,criteria),/BANCA_RUBRICA_ENTRADA_INVALIDA|BANCA_RUBRICA_CRITERIO_INVALIDO|duplicate key/);
  denied(api(f.coordinator,`SELECT * FROM sgtca.configurar_rubrica_banca(${lit(f.board)},NULL,${json(sample)},'Motivo sintético válido');`),/BANCA_RUBRICA_ENTRADA_INVALIDA/);
  denied(api(f.coordinator,`SELECT * FROM sgtca.configurar_rubrica_banca(${lit(f.board)},0,NULL,'Motivo sintético válido');`),/BANCA_RUBRICA_ENTRADA_INVALIDA/);
  assert.match(query(edit(f)),/rascunho\|1/);
  denied(edit(f,0),/BANCA_RUBRICA_VERSAO_DIVERGENTE/);
  denied(publish(f,2),/BANCA_ESTADO_INVALIDO|BANCA_RUBRICA_VERSAO_DIVERGENTE/);
  assert.equal(query(`SELECT count(*) FROM sgtca.criterios_rubrica_banca WHERE id_banca=${lit(f.board)};`),'2');
 });
 await test('P4 rubrica: falha de auditoria desfaz configuração e publicação',()=>{
  const f=fixture();
  query(`CREATE FUNCTION sgtca.test_rubric_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao IN ('banca.rubrica_configurada','banca.rubrica_publicada') THEN RAISE EXCEPTION 'AUDIT_RUBRIC_FAIL'; END IF; RETURN NEW; END $$;
   CREATE TRIGGER test_rubric_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION sgtca.test_rubric_audit_fail();`);
  try {denied(edit(f),/AUDIT_RUBRIC_FAIL/);
   assert.equal(query(`SELECT rubrica_versao FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'0');
   assert.equal(query(`SELECT count(*) FROM sgtca.criterios_rubrica_banca WHERE id_banca=${lit(f.board)};`),'0');
  } finally {query('DROP TRIGGER test_rubric_audit_fail ON sgtca.eventos_auditoria;');}
  query(edit(f));
  query(`CREATE TRIGGER test_rubric_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION sgtca.test_rubric_audit_fail();`);
  try {denied(publish(f),/AUDIT_RUBRIC_FAIL/);
   assert.equal(query(`SELECT rubrica_publicada FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'f');
  } finally {query('DROP TRIGGER test_rubric_audit_fail ON sgtca.eventos_auditoria; DROP FUNCTION sgtca.test_rubric_audit_fail();');}
 });
 await test('P4 rubrica: publicação concorrente não congela revisão desatualizada',async()=>{
  const f=fixture();query(edit(f));
  const first=`SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.coordinator)},true);
   SELECT versao FROM sgtca.configurar_rubrica_banca(${lit(f.board)},1,${json([{ordem:1,nome:'Nova revisão',peso:7}])},'Revisão sintética concorrente');`;
  await race(first,publish(f,1),/BANCA_RUBRICA_VERSAO_DIVERGENTE/);
  assert.equal(query(`SELECT rubrica_versao::text||'|'||rubrica_publicada::text FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'2|false');
 });
};
