'use strict';
const assert=require('node:assert/strict');
module.exports=async function boardReleaseCases({query,denied,lit,test,randomUUID,race}) {
 const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
 const gate=(f,kind='leitura',actor=f.specialist)=>api(actor,`SELECT id_versao FROM sgtca.autorizar_acesso_banca(${lit(f.board)},${lit(kind)});`);
 const configure=(f,{read='true',evaluate='false',start='NULL',end='NULL',reason="'Liberação sintética para teste'",actor=f.coordinator}={})=>api(actor,
  `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},${read},${evaluate},${start},${end},${reason});`);
 const open={evaluate:'true',start:"clock_timestamp()-interval '1 hour'",end:"clock_timestamp()+interval '1 hour'"};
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
 // Concessão somente no banco sintético; migração não concede poder automático.
 query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");
 await test('P4 liberações: envio não libera leitura nem avaliação automaticamente',()=>{
  const f=fixture();
  assert.equal(query(`SELECT leitura_liberada::text||'|'||avaliacao_liberada::text FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'false|false');
  denied(gate(f),/BANCA_LEITURA_NAO_LIBERADA/);denied(gate(f,'avaliacao'),/BANCA_LEITURA_NAO_LIBERADA/);
  query(configure(f));
  for(const actor of [f.professor,f.specialist,f.third])assert.equal(query(gate(f,'leitura',actor)).split(/\r?\n/).at(-1),f.version);
  denied(gate(f,'avaliacao'),/BANCA_AVALIACAO_NAO_LIBERADA/);
 });
 await test('P4 liberações: janela e habilitação explícita são cumulativas',()=>{
  const f=fixture();
  denied(configure(f,open),/BANCA_LEITURA_NAO_LIBERADA/);
  query(configure(f,{...open,evaluate:'false'}));denied(gate(f,'avaliacao'),/BANCA_AVALIACAO_NAO_LIBERADA/);
  query(configure(f,{evaluate:'true',start:"clock_timestamp()+interval '1 hour'",end:"clock_timestamp()+interval '2 hours'"}));
  denied(gate(f,'avaliacao'),/BANCA_AVALIACAO_NAO_LIBERADA/);
  query(configure(f,{evaluate:'true',start:"clock_timestamp()-interval '2 hours'",end:"clock_timestamp()-interval '1 hour'"}));
  denied(gate(f,'avaliacao'),/BANCA_AVALIACAO_NAO_LIBERADA/);
  query(configure(f,open));assert.equal(query(gate(f,'avaliacao')).split(/\r?\n/).at(-1),f.version);
  query(configure(f,{read:'false'}));denied(gate(f),/BANCA_LEITURA_NAO_LIBERADA/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.board)} AND acao='banca.liberacao_configurada';`),'5');
 });
 await test('P4 liberações: NULL, janela inválida e motivo ausente não alteram estado',()=>{
  const f=fixture();
  for(const invalid of [{read:'NULL'},{evaluate:'NULL'},{reason:'NULL'},{reason:"'curto'"},{evaluate:'true'},
   {...open,read:'false'},{start:"clock_timestamp()"},{start:"'infinity'::timestamptz",end:"'infinity'::timestamptz"},
   {start:"clock_timestamp()+interval '1 hour'",end:'clock_timestamp()'}])
   denied(configure(f,invalid),/BANCA_LIBERACAO_ENTRADA_INVALIDA|BANCA_JANELA_INVALIDA/);
  denied(api(f.specialist,`SELECT * FROM sgtca.autorizar_acesso_banca(${lit(f.board)},NULL);`),/BANCA_ACESSO_ENTRADA_INVALIDA/);
  denied(gate(f,'desconhecida'),/BANCA_ACESSO_ENTRADA_INVALIDA/);
  assert.equal(query(`SELECT leitura_liberada FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'f');
 });
 await test('P4 liberações: avaliador global, aluno e coordenação não ganham leitura sem atribuição',()=>{
  const f=fixture();query(configure(f));query(configure(f,open));
  for(const actor of [f.outsider,f.student,f.coordinator])denied(gate(f,'leitura',actor),/BANCA_NAO_AUTORIZADA/);
  denied(configure(f,{actor:f.specialist}),/SGTCA_ACESSO_NEGADO/);
  const other=fixture();query(configure(other));
  denied(gate(other,'leitura',f.specialist),/BANCA_NAO_AUTORIZADA/);
 });
 await test('P4 liberações: membro removido, inativo ou sem função perde acesso',()=>{
  for(const type of ['removed','inactive','revoked']) {
   const f=fixture();query(configure(f));query(configure(f,open));
   if(type==='removed')query(`DELETE FROM sgtca.membros_banca WHERE id_banca=${lit(f.board)} AND id_usuario=${lit(f.specialist)};`);
   if(type==='inactive')query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.specialist)};`);
   if(type==='revoked')query(`UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(f.coordinator)},motivo_revogacao='Revogação sintética para teste' WHERE id_usuario=${lit(f.specialist)};`);
   denied(gate(f),/BANCA_NAO_AUTORIZADA|SGTCA_ATOR_NAO_AUTORIZADO|SGTCA_ACESSO_NEGADO/);
  }
 });
 await test('P4 liberações: versão reprovada e vínculo de orientação alterado bloqueiam acesso',()=>{
  const f=fixture();query(configure(f));
  query(`UPDATE public.versoes_projeto SET inspecao_estado='pendente',estado='quarentena' WHERE id=${lit(f.version)};`);
  denied(gate(f),/BANCA_VERSAO_INVALIDA/);
  denied(configure(f,open),/BANCA_VERSAO_INVALIDA/);
  query(configure(f,{read:'false'}));
  const g=fixture();query(configure(g));
  const replacement=randomUUID();
  query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(replacement)},'Substituto sintético',${lit(replacement+'@example.test')},'professor');
   UPDATE public.projetos_tca SET id_professor=${lit(replacement)} WHERE id=${lit(g.project)};`);
  denied(gate(g,'leitura',g.professor),/BANCA_NAO_AUTORIZADA/);
  const prepared=fixture(false);denied(configure(prepared),/BANCA_ESTADO_INVALIDO/);
 });
 await test('P4 liberações: RPCs e tabelas negam outros papéis e ator ausente',()=>{
  const f=fixture();
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker']) {
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.autorizar_acesso_banca(${lit(f.board)},'leitura');`,/permission denied/);
   denied(`SET ROLE ${role}; SELECT sgtca.configurar_liberacao_banca(${lit(f.board)},true,false,NULL,NULL,'Motivo sintético válido');`,/permission denied/);
  }
  denied(`SET ROLE sgtca_api; SELECT * FROM sgtca.autorizar_acesso_banca(${lit(f.board)},'leitura');`,/SGTCA_ATOR_AUSENTE/);
  denied(`SET ROLE sgtca_api; UPDATE sgtca.bancas_projeto SET leitura_liberada=true;`,/permission denied/);
 });
 await test('P4 liberações: falha de auditoria desfaz liberação e impede gate',()=>{
  const f=fixture();
  query(`CREATE FUNCTION sgtca.test_release_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao IN ('banca.liberacao_configurada','banca.gate_autorizado') THEN RAISE EXCEPTION 'AUDIT_RELEASE_FAIL'; END IF; RETURN NEW; END $$;
   CREATE TRIGGER test_release_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION sgtca.test_release_audit_fail();`);
  try {denied(configure(f),/AUDIT_RELEASE_FAIL/);
   assert.equal(query(`SELECT leitura_liberada FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'f');
   query(`UPDATE sgtca.bancas_projeto SET leitura_liberada=true WHERE id=${lit(f.board)};`);
   denied(gate(f),/AUDIT_RELEASE_FAIL/);
  } finally {query('DROP TRIGGER test_release_audit_fail ON sgtca.eventos_auditoria; DROP FUNCTION sgtca.test_release_audit_fail();');}
 });
 await test('P4 entrega: somente membro liberado recebe metadados da versão congelada',()=>{
  const f=fixture();
  const delivery=(actor=f.specialist,version=f.version,usage='download')=>api(actor,
   `SELECT id_versao::text||'|'||id_projeto::text||'|'||chave_original FROM sgtca.autorizar_entrega_banca(${lit(f.board)},${lit(version)},${lit(usage)});`);
  denied(delivery(),/BANCA_LEITURA_NAO_LIBERADA/);
  query(configure(f));
  assert.equal(query(delivery()).split(/\r?\n/).at(-1),`${f.version}|${f.project}|${f.project}/${f.version}/original.pdf`);
  assert.equal(query(delivery(f.third,f.version,'previa')).split(/\r?\n/).at(-1),`${f.version}|${f.project}|${f.project}/${f.version}/original.pdf`);
  denied(delivery(f.outsider),/BANCA_NAO_AUTORIZADA/);
  denied(delivery(f.specialist,randomUUID()),/BANCA_VERSAO_INVALIDA/);
  denied(delivery(f.specialist,f.version,'outro'),/BANCA_ENTREGA_ENTRADA_INVALIDA/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE recurso='versao_projeto'
    AND id_recurso=${lit(f.version)} AND acao LIKE 'banca.documento.%';`),'2');
  query(configure(f,{read:'false'}));
  denied(delivery(),/BANCA_LEITURA_NAO_LIBERADA/);
 });
 await test('P4 entrega: alteração de chave e falha de auditoria não entregam metadados',()=>{
  const f=fixture();query(configure(f));
  const delivery=api(f.specialist,`SELECT * FROM sgtca.autorizar_entrega_banca(${lit(f.board)},${lit(f.version)},'download');`);
  query(`UPDATE public.versoes_projeto SET chave_original='caminho-indevido.pdf' WHERE id=${lit(f.version)};`);
  denied(delivery,/BANCA_VERSAO_INVALIDA/);
  query(`UPDATE public.versoes_projeto SET chave_original=${lit(f.project+'/'+f.version+'/original.pdf')} WHERE id=${lit(f.version)};`);
  query(`CREATE FUNCTION sgtca.test_board_delivery_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN IF NEW.acao='banca.documento.download_autorizado' THEN RAISE EXCEPTION 'BOARD_DELIVERY_AUDIT_FAIL'; END IF; RETURN NEW; END $$;
   CREATE TRIGGER test_board_delivery_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria
    FOR EACH ROW EXECUTE FUNCTION sgtca.test_board_delivery_audit_fail();`);
  try {denied(delivery,/BOARD_DELIVERY_AUDIT_FAIL/);}
  finally {query('DROP TRIGGER test_board_delivery_audit_fail ON sgtca.eventos_auditoria; DROP FUNCTION sgtca.test_board_delivery_audit_fail();');}
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker'])
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.autorizar_entrega_banca(${lit(f.board)},${lit(f.version)},'download');`,/permission denied/);
 });
 if(race) await test('P4 liberações: revogação concorrente da leitura prevalece após espera',async()=>{
  const f=fixture();query(configure(f));query(configure(f,open));
  const close=`SET ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.coordinator)},false); SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},false,false,NULL,NULL,'Revogação concorrente sintética');`;
  const access=`SET ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.specialist)},false); SELECT * FROM sgtca.autorizar_acesso_banca(${lit(f.board)},'leitura');`;
  await race(close,access,/BANCA_LEITURA_NAO_LIBERADA/);
 });
};
