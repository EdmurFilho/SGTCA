'use strict';
const assert=require('node:assert/strict');
module.exports=async function({query,denied,lit,test,randomUUID,race,launchHeld}) {
 const api=(actor,sql)=>`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(actor)},true);${sql} COMMIT;`;
 const parse=sql=>JSON.parse(query(sql).split(/\r?\n/).find(x=>x.startsWith('{')));
 const model=(f,actor=f.student,id=f.project)=>api(actor,`SELECT sgtca.modelo_canal_mensagens(${lit(id)});`);
 const send=(f,{actor=f.student,project=f.project,version=null,request=randomUUID(),content='Texto privado sintético'}={})=>api(actor,`SELECT sgtca.enviar_mensagem_canal(${lit(project)},${lit(version)},${lit(request)},${lit(content)});`);
 function fixture() {
  const f=Object.fromEntries(['student','professor','peer','project'].map(k=>[k,randomUUID()]));
  for(const [k,role] of [['student','aluno'],['professor','professor'],['peer','aluno']])query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(f[k])},'Nome sintético',${lit(f[k]+'@example.test')},${lit(role)});`);
  for(const [k,role] of [['student','aluno'],['professor','professor_orientador']])query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(f[k])},${lit(role)},'Concessão sintética');`);
  query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Tema sintético','em_producao');`);
  return f;
 }
 await test('M01 037 modelo mínimo, projeto explícito e resolução única',()=>{
  const f=fixture(),m=parse(model(f));assert.deepEqual(Object.keys(m).sort(),['acoes','limites','projeto','retorno']);
  assert.deepEqual(m.projeto,{id:f.project});assert.deepEqual(m.limites,{pagina:30,confirmacao:50,conteudo:2000});
  assert.deepEqual(m.acoes,['listar_mensagens','confirmar_leitura','enviar_mensagem']);
  assert.deepEqual(m.retorno,{href:'/project?project='+f.project,rotulo:'Voltar ao projeto'});
  assert.deepEqual(parse(model(f,f.student,null)),m);
  assert.deepEqual(parse(model(f,f.professor)).retorno,{href:'/teacher',rotulo:'Voltar aos projetos'});
  denied(model(f,f.professor,null),/CANAL_PROJETO_OBRIGATORIO/);denied(model(f,f.peer,null),/CANAL_NAO_AUTORIZADO/);
  denied(model(f,f.peer),/CANAL_NAO_AUTORIZADO/);
 });
 await test('M01 037 envio DTO, versão, replay e aviso mínimo contextual',()=>{
  const f=fixture(),request=randomUUID(),sql=send(f,{request}),m=parse(sql);
  assert.deepEqual(Object.keys(m).sort(),['autor','conteudo','criado_em','enviado_por','id','id_projeto','id_versao','ordem_canal']);
  assert.deepEqual(Object.keys(m.autor).sort(),['funcao','id','nome']);assert.equal(m.enviado_por,f.student);assert.equal(m.ordem_canal,'1');
  assert.deepEqual(parse(sql),m);assert.deepEqual(parse(send(f,{request,content:' Texto privado sintético '})),m);
  denied(send(f,{request,content:'Alterado'}),/REQUISICAO_REUTILIZADA/);
  const notice=JSON.parse(query(`SELECT jsonb_build_object('corpo',corpo,'link',link) FROM public.notificacoes WHERE chave_dedup=${lit('message:'+m.id)};`));
  assert.deepEqual(notice,{corpo:'Há uma nova mensagem no canal do projeto.',link:'/messages?project='+f.project});
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE chave_dedup=${lit('message:'+m.id)};`),'1');
  query(`UPDATE public.notificacoes SET corpo='Aviso histórico sintético',link='/messages' WHERE chave_dedup=${lit('message:'+m.id)};`);
  parse(sql);assert.equal(query(`SELECT corpo FROM public.notificacoes WHERE chave_dedup=${lit('message:'+m.id)};`),'Aviso histórico sintético');
  const other=fixture(),version=randomUUID();query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por) VALUES(${lit(version)},${lit(other.project)},1,'sintetico.pdf','application/pdf',32,${lit('a'.repeat(64))},${lit(other.project+'/'+version+'/original.pdf')},'quarentena',${lit(other.student)});`);
  denied(send(f,{version}),/VERSAO_INVALIDA/);denied(send(other,{request,actor:f.student}),/CANAL_NAO_AUTORIZADO/);
  for(const content of [null,'','   ','x'.repeat(2001)])denied(send(f,{content}),/CANAL_CONTEUDO_INVALIDO/);
  denied(send(f,{request:null}),/CANAL_REQUISICAO_INVALIDA/);
  for(const code of [8,127])denied(api(f.student,`SELECT sgtca.enviar_mensagem_canal(${lit(f.project)},NULL,${lit(randomUUID())},'Texto'||chr(${code}));`),/CANAL_CONTEUDO_INVALIDO/);
 });
 await test('M01 037 bloqueio, revogação, inatividade, troca e ator ausente negam modelo/envio/replay',()=>{
  const f=fixture(),request=randomUUID();parse(send(f,{request}));
  const reject=(pattern=/CANAL_NAO_AUTORIZADO/)=>{denied(model(f),pattern);denied(send(f,{request}),pattern);};
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(f.student)},'projeto.proprio.acessar','projeto',${lit(f.project)},'Bloqueio sintético');`);reject();
  query(`DELETE FROM sgtca.bloqueios_permissoes WHERE id_usuario=${lit(f.student)};UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(f.student)};`);reject();
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.student)};`);reject(/SGTCA_ATOR_NAO_AUTORIZADO/);
  denied(model(f,''),/SGTCA_ATOR/);denied(send(f,{actor:''}),/SGTCA_ATOR/);
  denied(send(f,{actor:f.peer}),/CANAL_NAO_AUTORIZADO/);
  const other=fixture();query(`UPDATE public.projetos_tca SET id_professor=${lit(other.professor)} WHERE id=${lit(f.project)};`);
  denied(model(f,f.professor),/CANAL_NAO_AUTORIZADO/);denied(send(f,{actor:f.professor}),/CANAL_NAO_AUTORIZADO/);
 });
 await test('M01 037 grants efetivos API-only e owner sem escrita direta',()=>{
  const f=fixture();for(const role of ['anon','authenticated','service_role','sgtca_document_worker']){
   denied(`SET ROLE ${role};SELECT sgtca.modelo_canal_mensagens(${lit(f.project)});`,/permission denied/);
   denied(`SET ROLE ${role};SELECT sgtca.enviar_mensagem_canal(${lit(f.project)},NULL,${lit(randomUUID())},'Sintético');`,/permission denied/);
  }
  for(const role of ['sgtca_api','sgtca_owner'])denied(`SET ROLE ${role};INSERT INTO public.mensagens_projeto(id,id_projeto,enviado_por,requisicao_cliente,conteudo) VALUES(${lit(randomUUID())},${lit(f.project)},${lit(f.student)},${lit(randomUUID())},'Sintético');`,/permission denied/);
  denied(api(f.student,`SELECT public.enviar_mensagem_projeto(${lit(randomUUID())},${lit(f.project)},NULL,${lit(f.student)},${lit(randomUUID())},'Sintético');`),/permission denied/);
 });
 await test('M01 037 notificação obrigatória reverte mensagem e contador',()=>{
  const f=fixture();query(`CREATE FUNCTION sgtca.test_model_notice_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id_usuario=${lit(f.professor)} THEN RAISE EXCEPTION 'MODEL_NOTICE_FAIL';END IF;RETURN NEW;END $$;CREATE TRIGGER test_model_notice_failure BEFORE INSERT ON public.notificacoes FOR EACH ROW EXECUTE FUNCTION sgtca.test_model_notice_failure();`);
  try{denied(send(f),/MODEL_NOTICE_FAIL/);assert.equal(query(`SELECT count(*) FROM public.mensagens_projeto WHERE id_projeto=${lit(f.project)};`),'0');assert.equal(query(`SELECT count(*) FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)};`),'0');}
  finally{query('DROP TRIGGER test_model_notice_failure ON public.notificacoes;DROP FUNCTION sgtca.test_model_notice_failure();');}
 });
 await test('M01 037 corridas envio/replay e revogação antes/depois do envio',async()=>{
  const f=fixture(),request=randomUUID(),manager=randomUUID();
  query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(manager)},'Gestor sintético',${lit(manager+'@example.test')},'admin');
   INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(manager)},'gestor_permissoes','Concessão sintética explícita');`);
  const grant=actor=>query(`SELECT id FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(actor)} AND funcao_codigo='aluno' AND revogada_em IS NULL;`);
  const revokeBody=assignment=>`SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(manager)},true);SELECT sgtca.revogar_funcao(${lit(assignment)},'Revogação sintética de concorrência');`;
  const revoke=assignment=>`BEGIN;${revokeBody(assignment)} COMMIT;`;
  // Replay usa o mesmo protocolo de identidade e a mesma chave de envio.
  await race(`SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(f.student)},true);SELECT sgtca.enviar_mensagem_canal(${lit(f.project)},NULL,${lit(request)},'Texto privado sintético');`,send(f,{request}));
  assert.equal(query(`SELECT count(*) FROM public.mensagens_projeto WHERE id_projeto=${lit(f.project)};`),'1');
  // A RPC revogadora real possui o lock auth do alvo até confirmar a transação.
  const firstGrant=grant(f.student);
  await race(revokeBody(firstGrant),send(f,{request}),/CANAL_NAO_AUTORIZADO/);
  assert.equal(query(`SELECT revogada_em IS NOT NULL FROM sgtca.atribuicoes_funcoes WHERE id=${lit(firstGrant)};`),'t');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='funcao.revogada' AND id_recurso=${lit(firstGrant)};`),'1');
  const g=fixture(),secondGrant=grant(g.student);
  const holder=launchHeld(`SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(g.student)},true);SELECT sgtca.enviar_mensagem_canal(${lit(g.project)},NULL,${lit(randomUUID())},'Texto privado sintético');`,'m01_send_first_'+randomUUID().slice(0,8));
  try{
   await holder.ready();
   // Gestão usa try-lock: conflito recuperável imediato, sem revogação/auditoria.
   denied(revoke(secondGrant),/SGTCA_AUTORIZACAO_OCUPADA/);
   assert.equal(query(`SELECT revogada_em IS NULL FROM sgtca.atribuicoes_funcoes WHERE id=${lit(secondGrant)};`),'t');
   assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='funcao.revogada' AND id_recurso=${lit(secondGrant)};`),'0');
   holder.finish(true);assert.equal((await holder.done).code,0);
  }finally{holder.finish(false);await holder.done;}
  assert.equal(query(`SELECT count(*) FROM public.mensagens_projeto WHERE id_projeto=${lit(g.project)};`),'1');
  // Nova tentativa explícita após o commit revoga; envios seguintes são negados.
  query(revoke(secondGrant));
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='funcao.revogada' AND id_recurso=${lit(secondGrant)};`),'1');
  denied(send(g),/CANAL_NAO_AUTORIZADO/);
 });
 await test('M01 037 versão própria e vigência expirada durante lock negam envio/replay sem efeitos',async()=>{
  for(const replay of [false,true]) {
   const f=fixture(),version=randomUUID(),request=randomUUID();
   query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por) VALUES(${lit(version)},${lit(f.project)},1,'sintetico.pdf','application/pdf',32,${lit('c'.repeat(64))},${lit(f.project+'/'+version+'/original.pdf')},'quarentena',${lit(f.student)});`);
   const original=parse(send(f,{version,request:replay?request:randomUUID()}));
   assert.equal(original.id_versao,version);assert.equal(original.enviado_por,f.student);
   const snapshot=()=>query(`SELECT jsonb_build_object('mensagens',(SELECT jsonb_agg(to_jsonb(m) ORDER BY ordem_canal) FROM public.mensagens_projeto m WHERE id_projeto=${lit(f.project)}),'contador',(SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)}),'avisos',(SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM public.notificacoes n WHERE id_usuario=${lit(f.professor)}));`);
   const before=snapshot(),holder=launchHeld(`SELECT id FROM public.versoes_projeto WHERE id=${lit(version)} FOR UPDATE;`,'m01_version_holder_'+randomUUID().slice(0,8));
   let sender;
   try {
    await holder.ready();
    query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()+interval '4 seconds' WHERE id_usuario=${lit(f.student)};`);
    const app='m01_version_sender_'+randomUUID().slice(0,8);
    sender=launchHeld(`SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(f.student)},true);SELECT sgtca.enviar_mensagem_canal(${lit(f.project)},${lit(version)},${lit(request)},'Texto privado sintético');`,app);
    // Barreiras observáveis: remetente espera Lock e a concessão ainda vale.
    const until=Date.now()+3000;let waiting=false;
    while(Date.now()<until) {
     if(query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name=${lit(app)} AND wait_event_type='Lock');`)==='t'){waiting=true;break;}
     await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(waiting,true,'Envio não alcançou a espera da versão antes da expiração');
    assert.equal(query(`SELECT bool_and(fim_em>clock_timestamp()) FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(f.student)};`),'t');
    // Espera pela condição SQL, limitada, sem assumir atraso fixo do processo.
    query(`DO $$ DECLARE deadline timestamptz:=clock_timestamp()+interval '6 seconds';BEGIN WHILE EXISTS(SELECT 1 FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(f.student)} AND fim_em>clock_timestamp()) LOOP IF clock_timestamp()>deadline THEN RAISE EXCEPTION 'TEST_EXPIRY_TIMEOUT';END IF;PERFORM pg_sleep(0.02);END LOOP;END $$;`);
    holder.finish(true);assert.equal((await holder.done).code,0);
    sender.finish(true);const result=await sender.done;assert.notEqual(result.code,0);assert.match(result.err,/CANAL_NAO_AUTORIZADO/);
    assert.equal(snapshot(),before,'Expiração deixou efeitos parciais de mensagem/ordem/aviso');
   } finally {holder.finish(false);if(sender)sender.finish(false);await Promise.all([holder.done,...(sender?[sender.done]:[])]);}
  }
 });
};
