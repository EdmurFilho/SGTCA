'use strict';
const assert=require('node:assert/strict');
module.exports=async function boardScheduleCases({query,denied,lit,test,randomUUID,race}) {
 const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
 const start='2030-10-01T13:00:00Z',end='2030-10-01T14:00:00Z';
 const statement=(f,{version=0,inicio=start,fim=end,local='Sala sintética',formato='presencial',motivo='Agendamento sintético justificado'}={})=>
  `SELECT versao FROM sgtca.configurar_agenda_banca(${lit(f.board)},${version===null?'NULL':version},${lit(inicio)},${lit(fim)},${lit(local)},${lit(formato)},${lit(motivo)});`;
 const edit=(f,options={},actor=f.coordinator)=>api(actor,statement(f,options));
 const read=(f,actor=f.coordinator)=>api(actor,`SELECT row_to_json(a) FROM sgtca.consultar_agenda_gestao_banca(${lit(f.board)}) a;`);
 function fixture(sent=true,shared={}) {
  const f=Object.fromEntries(['student','professor','specialist','third','coordinator','outsider','project','version'].map(k=>[k,randomUUID()]));
  Object.assign(f,shared);
  for(const [key,role,institutional] of [['student','aluno','aluno'],['professor','professor','professor_orientador'],['specialist','avaliador','avaliador'],['third','avaliador','avaliador'],['coordinator','admin','coordenacao'],['outsider','avaliador','avaliador']]) {
   if(shared[key])continue;
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(f[key])},'Pessoa sintética',${lit(f[key]+'@example.test')},${lit(role)});
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(f[key])},${lit(institutional)},'Atribuição sintética para teste');`);
  }
  query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Projeto sintético','em_producao');
   INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(f.version)},${lit(f.project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(f.project+'/'+f.version+'/original.pdf')},'quarentena',${lit(f.student)});
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(f.version)};`);
  query(api(f.coordinator,`SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)});`));
  f.board=query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`);
  if(sent)send(f);
  return f;
 }
 function send(f){query(api(f.professor,`SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)});`));}
 const snapshot=f=>query(`SELECT agenda_versao||'|'||leitura_liberada||'|'||avaliacao_liberada||'|'||rubrica_publicada||'|'||coalesce((avaliacao_inicio AT TIME ZONE 'UTC')::text,'NULL')||'|'||coalesce((avaliacao_fim AT TIME ZONE 'UTC')::text,'NULL') FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`);
 query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");
 await test('P4/P5 agenda: preparada armazena agenda sem janela nem liberações; envio transporta janela',()=>{
  const f=fixture(false);const empty=JSON.parse(query(read(f)).split(/\r?\n/).at(-1));
  assert.deepEqual(empty,{id_banca:f.board,versao:0,inicio:null,fim:null,local:null,formato:null});
  query(edit(f));assert.equal(snapshot(f),'1|false|false|false|NULL|NULL');
  const dto=JSON.parse(query(read(f)).split(/\r?\n/).at(-1));
  assert.deepEqual(Object.keys(dto),['id_banca','versao','inicio','fim','local','formato']);
  assert.equal(dto.versao,1);assert.equal(dto.local,'Sala sintética');
  send(f);assert.equal(snapshot(f),'1|false|false|false|2030-10-01 13:00:00|2030-10-01 14:00:00');
 });
 await test('P4/P5 agenda: reagendar enviada desabilita avaliação e preserva leitura e rubrica',()=>{
  const f=fixture();query(edit(f));
  query(api(f.coordinator,`SELECT * FROM sgtca.configurar_rubrica_banca(${lit(f.board)},0,'[{"ordem":1,"nome":"Clareza","peso":1}]','Rubrica sintética justificada');
   SELECT * FROM sgtca.publicar_rubrica_banca(${lit(f.board)},1,'Publicação sintética justificada');
   SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,false,NULL,NULL,'Leitura sintética justificada');
   SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,true,${lit(start)},${lit(end)},'Avaliação sintética justificada');`));
  query(edit(f,{version:1,inicio:'2030-10-02T13:00:00Z',fim:'2030-10-02T14:00:00Z',formato:'remoto'}));
  assert.equal(snapshot(f),'2|true|false|true|2030-10-02 13:00:00|2030-10-02 14:00:00');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.board)} AND acao='banca.agenda_configurada' AND metadados->'anterior'->>'versao'='1' AND metadados->'novo'->>'versao'='2' AND metadados->>'motivo'='Agendamento sintético justificado';`),'1');
 });
 await test('P4/P5 agenda: entradas inválidas e CAS não alteram agenda',()=>{
  const f=fixture();
  for(const bad of [{version:null},{version:-1},{inicio:null},{fim:null},{inicio:'infinity'},{fim:'infinity'},
   {fim:start},{inicio:end},{local:null},{local:' '},{local:'x'.repeat(301)},
   {formato:null},{formato:'desconhecido'},{motivo:null},{motivo:'curto'},{motivo:'x'.repeat(1001)}])
   denied(edit(f,bad),/BANCA_AGENDA_ENTRADA_INVALIDA/);
  query(edit(f));denied(edit(f),/BANCA_AGENDA_VERSAO_DIVERGENTE/);
  assert.equal(query(`SELECT agenda_versao FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'1');
  denied(`BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.coordinator)},true); ${statement(f,{version:1})}`,/BANCA_AGENDA_ISOLAMENTO_INVALIDO/);
 });
 await test('P4/P5 agenda: autorização contextual, ator inativo e acesso direto negados',()=>{
  const f=fixture();denied(edit(f,{},f.outsider),/SGTCA_ACESSO_NEGADO/);denied(read(f,f.outsider),/SGTCA_ACESSO_NEGADO/);
  query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_tipo='projeto',escopo_id=${lit(randomUUID())} WHERE id_usuario=${lit(f.coordinator)};`);
  denied(edit(f),/SGTCA_ACESSO_NEGADO/);denied(read(f),/SGTCA_ACESSO_NEGADO/);
  query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_id=${lit(f.project)} WHERE id_usuario=${lit(f.coordinator)};`);
  query(edit(f));query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.coordinator)};`);
  denied(edit(f,{version:1}),/SGTCA_ATOR_NAO_AUTORIZADO/);denied(read(f),/SGTCA_ATOR_NAO_AUTORIZADO/);
  denied(`SET ROLE sgtca_api; SELECT * FROM sgtca.consultar_agenda_gestao_banca(${lit(f.board)});`,/SGTCA_ATOR_AUSENTE/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker']) {
   denied(`SET ROLE ${role}; ${statement(f)}`,/permission denied/);
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.consultar_agenda_gestao_banca(${lit(f.board)});`,/permission denied/);
  }
  denied(`SET ROLE sgtca_api; UPDATE sgtca.bancas_projeto SET agenda_local='Indevido';`,/permission denied/);
 });
 await test('P4/P5 agenda: conflito de cada membro e adjacência; demais bancas preservadas',()=>{
  const a=fixture();query(edit(a));
  for(const pos of ['professor','specialist','third']) {
   const b=fixture(true,{[pos]:a[pos]});
   denied(edit(b),/BANCA_AGENDA_CONFLITO/);
   query(edit(b,{inicio:'2030-10-01T14:00:00Z',fim:'2030-10-01T15:00:00Z',formato:'hibrido'}));
   assert.equal(query(`SELECT agenda_versao FROM sgtca.bancas_projeto WHERE id=${lit(a.board)};`),'1');
  }
  const unrelated=fixture();query(edit(unrelated));
 });
 await test('P4/P5 agenda: aluno que também avalia conflita nas duas ordens sem alterar projeto único',()=>{
  for(const reverse of [false,true]) {
   const a=fixture();
   query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao)
    VALUES(${lit(a.student)},'avaliador','Aluno também avaliador sintético');`);
   const b=fixture(true,{third:a.student});
   const first=reverse?b:a,second=reverse?a:b;
   query(edit(first));denied(edit(second),/BANCA_AGENDA_CONFLITO/);
   query(edit(second,{inicio:end,fim:'2030-10-01T15:00:00Z'}));
   assert.equal(query(`SELECT count(*) FROM public.projetos_tca WHERE id_aluno=${lit(a.student)};`),'1');
  }
 });
 await test('P4/P5 agenda: conflitos concorrentes entre projetos são recusados',async()=>{
  const a=fixture(),b=fixture(true,{specialist:a.specialist});
  await race(`SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(a.coordinator)},true); ${statement(a)}`,edit(b),/BANCA_AGENDA_CONFLITO/);
  assert.equal(query(`SELECT agenda_versao FROM sgtca.bancas_projeto WHERE id=${lit(b.board)};`),'0');
 });
 await test('P4/P5 agenda: CAS concorrente e vínculos revalidados depois da espera',async()=>{
  const f=fixture();await race(`SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.coordinator)},true); ${statement(f)}`,edit(f),/BANCA_AGENDA_VERSAO_DIVERGENTE/);
  const other=fixture();await race(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(other.specialist)};`,edit(other),/BANCA_MEMBRO_INATIVO/);
 });
 await test('P4/P5 agenda: falha da auditoria desfaz agenda e janela',()=>{
  const f=fixture();query(edit(f));const before=snapshot(f);
  query(`CREATE FUNCTION sgtca.test_schedule_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao='banca.agenda_configurada' THEN RAISE EXCEPTION 'AUDIT_SCHEDULE_FAIL'; END IF; RETURN NEW; END $$;
   CREATE TRIGGER test_schedule_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION sgtca.test_schedule_audit_fail();`);
  try{denied(edit(f,{version:1,inicio:'2030-10-03T13:00:00Z',fim:'2030-10-03T14:00:00Z'}),/AUDIT_SCHEDULE_FAIL/);assert.equal(snapshot(f),before);}
  finally{query('DROP TRIGGER test_schedule_audit_fail ON sgtca.eventos_auditoria; DROP FUNCTION sgtca.test_schedule_audit_fail();');}
 });
};
