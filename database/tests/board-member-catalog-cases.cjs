'use strict';
const assert=require('node:assert/strict');

module.exports=async function boardMemberCatalogCases({query,denied,lit,test,randomUUID}) {
 const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
 const list=(actor,limit=50,cursor='NULL')=>api(actor,`SELECT id_banca::text||'|'||posicao||'|'||estado_acesso||'|'||coalesce(tema,'<NULL>')||'|'||coalesce(id_versao::text,'<NULL>') FROM sgtca.listar_minhas_bancas(${limit},${cursor});`);
 const f=Object.fromEntries(['student','professor','specialist','third','coordinator','outsider','project','version'].map(k=>[k,randomUUID()]));
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
  (${lit(f.student)},'Aluno membro',${lit(f.student+'@example.test')},'aluno'),
  (${lit(f.professor)},'Orientador membro',${lit(f.professor+'@example.test')},'professor'),
  (${lit(f.specialist)},'Especialista membro',${lit(f.specialist+'@example.test')},'avaliador'),
  (${lit(f.third)},'Terceiro membro',${lit(f.third+'@example.test')},'avaliador'),
  (${lit(f.coordinator)},'Gestão de banca',${lit(f.coordinator+'@example.test')},'admin'),
  (${lit(f.outsider)},'Avaliador alheio',${lit(f.outsider+'@example.test')},'avaliador');
  INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES
  (${lit(f.student)},'aluno','Teste sintético'),(${lit(f.professor)},'professor_orientador','Teste sintético'),
  (${lit(f.specialist)},'avaliador','Teste sintético'),(${lit(f.third)},'avaliador','Teste sintético'),
  (${lit(f.outsider)},'avaliador','Teste sintético'),(${lit(f.coordinator)},'coordenacao','Teste sintético');
  INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)
  VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;
  INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status)
  VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Tema confidencial de teste','em_producao');
  INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
  VALUES(${lit(f.version)},${lit(f.project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(f.project+'/'+f.version+'/original.pdf')},'quarentena',${lit(f.student)});
  UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(f.version)};`);
 const prepare=()=>query(api(f.coordinator,`SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)});`));
 const send=()=>query(api(f.professor,`SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)});`));
 prepare(); f.board=query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`);
 const release=(read,evaluate=false,start='NULL',end='NULL')=>query(api(f.coordinator,`SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},${read},${evaluate},${start},${end},'Liberação sintética de teste');`));
 const rows=(actor,limit=50,cursor='NULL')=>query(list(actor,limit,cursor)).split(/\r?\n/).filter(x=>x.includes('|'));

 await test('P4 minhas bancas: descoberta mínima antes do envio e da leitura',()=>{
  const prepared=rows(f.specialist);
  assert.deepEqual(prepared,[`${f.board}|especialista|aguardando_envio|<NULL>|<NULL>`]);
  assert.deepEqual(rows(f.professor),[`${f.board}|orientador|aguardando_envio|<NULL>|<NULL>`]);
  for(const actor of [f.student,f.coordinator,f.outsider]) assert.deepEqual(rows(actor),[]);
  send();
  assert.deepEqual(rows(f.specialist),[`${f.board}|especialista|aguardando_leitura|<NULL>|<NULL>`]);
  assert.doesNotMatch(query(list(f.specialist)),/Tema confidencial|@example\.test|original\.pdf/);
 });
 await test('P4 minhas bancas: leitura válida libera só tema e versão; avaliação exige janela',()=>{
  release(true);
  assert.deepEqual(rows(f.specialist),[`${f.board}|especialista|leitura_liberada|Tema confidencial de teste|${f.version}`]);
  assert.deepEqual(rows(f.third),[`${f.board}|terceiro|leitura_liberada|Tema confidencial de teste|${f.version}`]);
  assert.deepEqual(rows(f.outsider),[]);
  // A janela é decidida no banco, sem publicar rubrica ou pareceres neste catálogo.
  release(true,false,"clock_timestamp()+interval '1 hour'","clock_timestamp()+interval '2 hours'");
  assert.match(rows(f.specialist)[0],/\|leitura_liberada\|/);
  release(false);
  assert.deepEqual(rows(f.specialist),[`${f.board}|especialista|aguardando_leitura|<NULL>|<NULL>`]);
 });
 await test('P4 minhas bancas: versão volta à quarentena e oculta campos mesmo com flag de leitura',()=>{
  release(true);
  query(`UPDATE public.versoes_projeto SET estado='quarentena',inspecao_estado='pendente' WHERE id=${lit(f.version)};`);
  assert.deepEqual(rows(f.specialist),[`${f.board}|especialista|aguardando_leitura|<NULL>|<NULL>`]);
 });
 await test('P4 minhas bancas: paginação UUID ordenada sem mistura de bancas',()=>{
  const student=randomUUID(),professor=randomUUID(),project=randomUUID();
  query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
   (${lit(student)},'Outro aluno',${lit(student+'@example.test')},'aluno'),
   (${lit(professor)},'Outro orientador',${lit(professor+'@example.test')},'professor');
   INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao)
   VALUES(${lit(professor)},'professor_orientador','Teste sintético');
   INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status)
   VALUES(${lit(project)},${lit(student)},${lit(professor)},'Outro tema privado','em_producao');`);
  query(api(f.coordinator,`SELECT id FROM sgtca.preparar_banca_projeto(${lit(project)},${lit(f.specialist)},${lit(f.third)});`));
  const all=rows(f.specialist),first=rows(f.specialist,1);
  assert.equal(all.length,2); assert.equal(first.length,1);
  assert.equal(all[0],first[0]);
  const second=rows(f.specialist,1,lit(first[0].split('|')[0]));
  assert.deepEqual(second,[all[1]]);
  assert.ok(all[0].split('|')[0]<all[1].split('|')[0]);
  assert.deepEqual(rows(f.specialist,50,lit(all[1].split('|')[0])),[]);
 });
 await test('P4 minhas bancas: vínculos, função e conta revogados deixam de aparecer',()=>{
  query(`DELETE FROM sgtca.membros_banca WHERE id_banca=${lit(f.board)} AND id_usuario=${lit(f.third)};`);
  assert.ok(rows(f.third).every(row=>!row.startsWith(f.board+'|')));
  query(`UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(f.coordinator)},motivo_revogacao='Revogação sintética' WHERE id_usuario=${lit(f.specialist)};`);
  assert.deepEqual(rows(f.specialist),[]);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.professor)};`);
  denied(list(f.professor),/SGTCA_ATOR_NAO_AUTORIZADO/);
 });
 await test('P4 minhas bancas: limite, cursor e grants negam acesso indevido',()=>{
  for(const limit of [0,51,'NULL']) denied(list(f.outsider,limit),/BANCA_LIMITE_INVALIDO/);
  assert.deepEqual(rows(f.outsider,50,lit(randomUUID())),[]);
  denied(`SET ROLE sgtca_api; SELECT * FROM sgtca.listar_minhas_bancas(10,NULL);`,/SGTCA_ATOR_AUSENTE/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker']) {
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.listar_minhas_bancas(10,NULL);`,/permission denied/);
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.membros_banca;`,/permission denied/);
  }
 });
};
