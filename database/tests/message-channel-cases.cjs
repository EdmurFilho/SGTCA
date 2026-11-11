'use strict';
const assert=require('node:assert/strict');
module.exports=async function({query,denied,lit,test,randomUUID,race,launchHeld}) {
 const api=(actor,sql)=>`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(actor)},true);${sql} COMMIT;`;
 const parse=sql=>JSON.parse(query(sql).split(/\r?\n/).find(x=>x.startsWith('{')));
 const list=(f,{actor=f.student,limit=50,before=null,after=null}={})=>api(actor,`SELECT sgtca.listar_mensagens_canal(${lit(f.project)},${limit===null?'NULL':limit},${lit(before)},${lit(after)}) AS resultado;`);
 const ack=(f,ids,{actor=f.student}={})=>api(actor,`SELECT sgtca.confirmar_leitura_canal(${lit(f.project)},${ids===null?'NULL':`ARRAY[${ids.map(lit).join(',')}]::uuid[]`});`);
 const insert=(f,id=randomUUID(),{actor=f.professor,time='2026-01-01T12:00:00Z',order=null}={})=>`INSERT INTO public.mensagens_projeto(id,id_projeto,enviado_por,requisicao_cliente,conteudo,criado_em${order===null?'':',ordem_canal'}) VALUES(${lit(id)},${lit(f.project)},${lit(actor)},${lit(randomUUID())},'Mensagem sintética',${lit(time)}${order===null?'':','+order});`;
 function fixture() {
  const f=Object.fromEntries(['student','professor','peer','project'].map(k=>[k,randomUUID()]));
  for(const [key,role] of [['student','aluno'],['professor','professor'],['peer','aluno']])query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(f[key])},'Nome sintético',${lit(f[key]+'@example.test')},${lit(role)});`);
  for(const [key,role] of [['student','aluno'],['professor','professor_orientador']])query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(f[key])},${lit(role)},'Concessão sintética');`);
  query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Tema inicial sintético','em_producao');`);
  return f;
 }
 await test('M01 páginas: recentes, anteriores, poll e empate sem salto',()=>{
  const f=fixture(),ids=Array.from({length:125},randomUUID);ids.forEach(id=>query(insert(f,id)));
  const recent=parse(list(f));assert.deepEqual(recent.mensagens.map(m=>m.id),ids.slice(75));
  assert.equal(recent.cursor_anterior,ids[75]);assert.equal(recent.cursor_posterior,null);assert.equal(recent.limite_superior,ids[124]);
  assert.ok(recent.mensagens.every(m=>/^[1-9][0-9]*$/.test(m.ordem_canal)));assert.equal(recent.nao_lidas,125);
  const middle=parse(list(f,{before:recent.cursor_anterior}));assert.deepEqual(middle.mensagens.map(m=>m.id),ids.slice(25,75));
  const old=parse(list(f,{before:middle.cursor_anterior}));assert.deepEqual(old.mensagens.map(m=>m.id),ids.slice(0,25));assert.equal(old.cursor_anterior,null);
  const poll=parse(list(f,{after:ids[0]}));assert.deepEqual(poll.mensagens.map(m=>m.id),ids.slice(1,51));assert.equal(poll.cursor_posterior,ids[50]);
  assert.equal(parse(list(f,{after:ids[124]})).mensagens.length,0);
  const dto=recent.mensagens[0];assert.deepEqual(Object.keys(dto).sort(),['autor','conteudo','criado_em','enviado_por','id','id_projeto','id_versao','ordem_canal']);
  assert.deepEqual(Object.keys(dto.autor).sort(),['funcao','id','nome']);
 });
 await test('M01 recibos: só lote explícito visto, sem confirmar página perdida ou chegada nova',()=>{
  const f=fixture(),a=randomUUID(),b=randomUUID(),c=randomUUID();query(insert(f,a));query(insert(f,b));
  parse(list(f)); // Página retornada, mas a interface pode não renderizar a primeira mensagem.
  query(insert(f,c));assert.equal(parse(ack(f,[b])).nao_lidas,2);
  assert.equal(query(`SELECT lida_em IS NULL FROM sgtca.recibos_mensagens_canal WHERE id_mensagem=${lit(a)};`),'t');
  denied(ack(f,[c]),/CANAL_LEITURA_INVALIDA/);
  parse(list(f,{after:b}));assert.equal(parse(ack(f,[c])).nao_lidas,1);
  const replay=parse(ack(f,[b]));assert.equal(replay.id_mensagem,c);assert.equal(replay.nao_lidas,1);
  assert.equal(parse(ack(f,[a])).id_mensagem,c);assert.equal(parse(ack(f,[a])).nao_lidas,0);
 });
 await test('M01 canal vazio, próprias e contagem independente do timestamp legado',()=>{
  const f=fixture();assert.deepEqual(parse(list(f)),{mensagens:[],cursor_anterior:null,cursor_posterior:null,limite_superior:null,nao_lidas:0});
  const own=randomUUID(),foreign=randomUUID();query(insert(f,own,{actor:f.student}));query(insert(f,foreign));
  query(`INSERT INTO public.leituras_canal(id_projeto,id_usuario,lido_ate) VALUES(${lit(f.project)},${lit(f.student)},'2099-01-01');`);
  const p=parse(list(f));assert.equal(p.nao_lidas,1);assert.equal(parse(ack(f,[own])).nao_lidas,1);assert.equal(parse(ack(f,[foreign])).nao_lidas,0);
 });
 await test('M01 negativos: participantes, perfil, permissão, cursores e ACK',()=>{
  const f=fixture(),other=fixture(),id=randomUUID(),foreign=randomUUID();query(insert(f,id));query(insert(other,foreign));
  for(const actor of [f.peer,randomUUID(),''])denied(list(f,{actor}),/CANAL_NAO_AUTORIZADO|SGTCA_ATOR/);
  for(const n of [null,0,-1,51])denied(list(f,{limit:n}),/CANAL_LIMITE_INVALIDO/);
  denied(list(f,{before:id,after:id}),/CANAL_CURSOR_INVALIDO/);
  for(const cursor of [foreign,randomUUID()])denied(list(f,{after:cursor}),/CANAL_CURSOR_INVALIDO/);
  denied(list(f,{after:'malformado'}),/invalid input syntax/);
  for(const ids of [null,[],[id,id],[null],[foreign],[randomUUID()],Array.from({length:51},randomUUID)])denied(ack(f,ids),/CANAL_LEITURA_INVALIDA/);
  denied(ack(f,[id]),/CANAL_LEITURA_INVALIDA/);parse(list(f));
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(f.student)},'projeto.proprio.acessar','projeto',${lit(f.project)},'Bloqueio sintético');`);
  denied(list(f),/CANAL_NAO_AUTORIZADO/);denied(ack(f,[id]),/CANAL_NAO_AUTORIZADO/);
  query(`DELETE FROM sgtca.bloqueios_permissoes WHERE id_usuario=${lit(f.student)};UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(f.student)};`);
  denied(list(f),/CANAL_NAO_AUTORIZADO/);query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.professor)};`);
  denied(list(f,{actor:f.professor}),/SGTCA_ATOR_NAO_AUTORIZADO/);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(f.professor)};`);assert.equal(parse(list(f,{actor:f.professor})).mensagens[0].id,id);
  query(`UPDATE public.usuarios SET funcao='avaliador' WHERE id=${lit(f.professor)};`);denied(list(f,{actor:f.professor}),/CANAL_NAO_AUTORIZADO/);
  query(`UPDATE public.usuarios SET funcao='professor' WHERE id=${lit(f.professor)};`);
  query(`UPDATE public.projetos_tca SET id_professor=${lit(other.professor)} WHERE id=${lit(f.project)};`);
  denied(list(f,{actor:f.professor}),/CANAL_NAO_AUTORIZADO/);
 });
 await test('M01 API-only e integridade de ordem/cursor sob INSERT legado',()=>{
  const f=fixture(),id=randomUUID();query(`SET ROLE service_role;${insert(f,id,{order:999})}`);
  assert.equal(query(`SELECT ordem_canal FROM public.mensagens_projeto WHERE id=${lit(id)};`),'1');
  for(const change of [`ordem_canal=999`,`id=${lit(randomUUID())}`,`id_projeto=${lit(fixture().project)}`,`criado_em=clock_timestamp()`])denied(`SET ROLE service_role;UPDATE public.mensagens_projeto SET ${change} WHERE id=${lit(id)};`,/CANAL_MENSAGEM_IMUTAVEL/);
  denied(`SET ROLE sgtca_api;${insert(f)}`,/permission denied/);
  denied(`SET ROLE sgtca_owner;${insert(f,randomUUID(),{order:999})}`,/permission denied/);
  denied(`SET ROLE service_role;DELETE FROM public.mensagens_projeto WHERE id=${lit(id)};`,/CANAL_MENSAGEM_IMUTAVEL/);
  denied('SET ROLE service_role;TRUNCATE public.mensagens_projeto;',/foreign key constraint|permission denied/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker'])denied(`SET ROLE ${role};SELECT sgtca.listar_mensagens_canal(${lit(f.project)},50,NULL,NULL);`,/permission denied/);
  denied(`SET ROLE sgtca_api;SELECT * FROM sgtca.recibos_mensagens_canal;`,/permission denied/);
 });
 await test('M01 035: autoria, versão e chave imutáveis não reduzem contagem nem falsificam recibos',()=>{
  const f=fixture(),id=randomUUID(),version=randomUUID();query(insert(f,id));
  query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por) VALUES(${lit(version)},${lit(f.project)},1,'sintetico.pdf','application/pdf',32,${lit('b'.repeat(64))},${lit(f.project+'/'+version+'/original.pdf')},'quarentena',${lit(f.student)});`);
  assert.equal(parse(list(f)).nao_lidas,1);
  const snapshot=()=>query(`SELECT jsonb_build_object('mensagem',(SELECT to_jsonb(m) FROM public.mensagens_projeto m WHERE id=${lit(id)}),'recibos',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY id_usuario) FROM sgtca.recibos_mensagens_canal r WHERE id_mensagem=${lit(id)}),'[]'::jsonb),'watermarks',COALESCE((SELECT jsonb_agg(to_jsonb(w) ORDER BY id_usuario) FROM sgtca.watermarks_canal w WHERE id_projeto=${lit(f.project)}),'[]'::jsonb));`);
  const before=snapshot();
  for(const change of [`enviado_por=${lit(f.student)}`,`enviado_por=NULL`,`id_versao=${lit(version)}`,`requisicao_cliente=${lit(randomUUID())}`,`requisicao_cliente=NULL`]) {
   denied(`SET ROLE service_role;UPDATE public.mensagens_projeto SET ${change} WHERE id=${lit(id)};`,/CANAL_MENSAGEM_IMUTAVEL/);
   denied(`SET ROLE sgtca_owner;UPDATE public.mensagens_projeto SET ${change} WHERE id=${lit(id)};`,/permission denied/);
   assert.equal(snapshot(),before);assert.equal(parse(list(f)).nao_lidas,1);
  }
  // Fault injection transacional na base sintética: caso um futuro grant/policy
  // amplie UPDATE do owner, o trigger ainda barra identidade. O erro reverte
  // grant e policy juntamente; não se enfraquece a configuração persistente.
  denied(`BEGIN;GRANT UPDATE(enviado_por,id_versao,requisicao_cliente) ON public.mensagens_projeto TO sgtca_owner;CREATE POLICY test_message_owner_update ON public.mensagens_projeto FOR UPDATE TO sgtca_owner USING(true) WITH CHECK(true);SET LOCAL ROLE sgtca_owner;UPDATE public.mensagens_projeto SET enviado_por=${lit(f.student)} WHERE id=${lit(id)};COMMIT;`,/CANAL_MENSAGEM_IMUTAVEL/);
  assert.equal(query(`SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='mensagens_projeto' AND policyname='test_message_owner_update';`),'0');
  assert.equal(snapshot(),before);assert.equal(parse(list(f)).nao_lidas,1);
  query(`SET ROLE service_role;UPDATE public.mensagens_projeto SET enviado_por=enviado_por,id_versao=id_versao,requisicao_cliente=requisicao_cliente WHERE id=${lit(id)};`);
  assert.equal(snapshot(),before);assert.equal(parse(ack(f,[id])).nao_lidas,0);
  assert.equal(query(`SELECT enviado_por FROM public.mensagens_projeto WHERE id=${lit(id)};`),f.professor);
  // Replay legítimo após falhas mantém autoria, versão/chave e ordem originais.
  const sent=randomUUID(),request=randomUUID();
  const send=()=>`SET ROLE service_role;SELECT row_to_json(m) FROM public.enviar_mensagem_projeto(${lit(sent)},${lit(f.project)},${lit(version)},${lit(f.student)},${lit(request)},'Texto sintético de identidade') m;`;
  const original=query(send());assert.equal(query(send()),original);
  denied(`SET ROLE service_role;UPDATE public.mensagens_projeto SET id_versao=NULL WHERE id=${lit(sent)};`,/CANAL_MENSAGEM_IMUTAVEL/);
  assert.equal(query(send()),original);
 });
 await test('M01 chegada tardia: transação começou antes, commit depois e poll encontra',async()=>{
  const f=fixture(),old=randomUUID(),late=randomUUID();query(insert(f,old));
  const pending=launchHeld('SELECT now();','m01_started_'+randomUUID().slice(0,8));await pending.ready();
  try {const page=parse(list(f));assert.equal(page.limite_superior,old);
   // A barreira mantém uma transação antiga aberta; a inserção adicional usa
   // sua sessão original, e NOW() pode ser anterior à página.
   pending.execute(`INSERT INTO public.mensagens_projeto(id,id_projeto,enviado_por,requisicao_cliente,conteudo) VALUES(${lit(late)},${lit(f.project)},${lit(f.professor)},${lit(randomUUID())},'Mensagem sintética tardia');`);
   pending.finish(true);assert.equal((await pending.done).code,0);
   assert.equal(query(`SELECT criado_em<(SELECT retornada_em FROM sgtca.recibos_mensagens_canal WHERE id_mensagem=${lit(old)} AND id_usuario=${lit(f.student)}) FROM public.mensagens_projeto WHERE id=${lit(late)};`),'t');
   assert.equal(parse(ack(f,[old])).nao_lidas,1);
   assert.equal(parse(list(f,{after:old})).mensagens[0].id,late);
  } finally {pending.finish(false);}
 });
 await test('M01 ordem alocada após espera, rollback de INSERT e replay de envio',async()=>{
  const f=fixture(),a=randomUUID(),b=randomUUID();
  await race(`SELECT pg_advisory_xact_lock(hashtextextended(${lit(f.project)},0));${insert(f,a)}`,`SET ROLE service_role;${insert(f,b,{order:999})}`);
  assert.equal(query(`SELECT string_agg(id::text,',' ORDER BY ordem_canal) FROM public.mensagens_projeto WHERE id_projeto=${lit(f.project)};`),a+','+b);
  const snapshot=query(`SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)};`);
  const bad=randomUUID();denied(`SET ROLE service_role;${insert(f,bad).replace("'Mensagem sintética'","''")}`,/check constraint/);
  assert.equal(query(`SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)};`),snapshot);
  const request=randomUUID(),sent=randomUUID();
  const send=(content='Texto sintético',version=null)=>`SET ROLE service_role;SELECT id FROM public.enviar_mensagem_projeto(${lit(sent)},${lit(f.project)},${lit(version)},${lit(f.student)},${lit(request)},${lit(content)});`;
  assert.equal(query(send()),sent);const order=query(`SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)};`);
  assert.equal(query(send(' Texto sintético ')),sent);assert.equal(query(`SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)};`),order);
  denied(send('Texto diferente'),/REQUISICAO_REUTILIZADA/);
  const version=randomUUID();query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por) VALUES(${lit(version)},${lit(f.project)},1,'sintetico.pdf','application/pdf',32,${lit('a'.repeat(64))},${lit(f.project+'/'+version+'/original.pdf')},'quarentena',${lit(f.student)});`);
  denied(send('Texto sintético',version),/REQUISICAO_REUTILIZADA/);
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE chave_dedup=${lit('message:'+sent)};`),'1');
  const failed=randomUUID();query(`CREATE FUNCTION sgtca.test_canal_send_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.chave_dedup=${lit('message:'+failed)} THEN RAISE EXCEPTION 'CANAL_NOTIFICATION_FAIL';END IF;RETURN NEW;END $$;CREATE TRIGGER test_canal_send_failure BEFORE INSERT ON public.notificacoes FOR EACH ROW EXECUTE FUNCTION sgtca.test_canal_send_failure();`);
  try {denied(`SET ROLE service_role;SELECT id FROM public.enviar_mensagem_projeto(${lit(failed)},${lit(f.project)},NULL,${lit(f.student)},${lit(randomUUID())},'Texto sintético de falha');`,/CANAL_NOTIFICATION_FAIL/);
   assert.equal(query(`SELECT count(*) FROM public.mensagens_projeto WHERE id=${lit(failed)};`),'0');assert.equal(query(`SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)};`),order);
  } finally {query('DROP TRIGGER test_canal_send_failure ON public.notificacoes;DROP FUNCTION sgtca.test_canal_send_failure();');}
 });
 await test('M01 rollback de página e ACK; recibos preservam FK e auditoria obrigatória',()=>{
  const f=fixture(),id=randomUUID();query(insert(f,id));
  denied(api(f.student,`SELECT sgtca.listar_mensagens_canal(${lit(f.project)},50,NULL,NULL);SELECT 1/0;`),/division by zero/);
  assert.equal(query(`SELECT count(*) FROM sgtca.recibos_mensagens_canal WHERE id_projeto=${lit(f.project)};`),'0');
  parse(list(f));
  query(`CREATE FUNCTION sgtca.test_canal_ack_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id_recurso=${lit(f.project)} AND NEW.acao='canal.leitura_confirmada' THEN RAISE EXCEPTION 'CANAL_EVENT_FAIL';END IF;RETURN NEW;END $$;CREATE TRIGGER test_canal_ack_failure BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION sgtca.test_canal_ack_failure();`);
  try {denied(ack(f,[id]),/CANAL_EVENT_FAIL/);assert.equal(query(`SELECT lida_em IS NULL FROM sgtca.recibos_mensagens_canal WHERE id_mensagem=${lit(id)};`),'t');assert.equal(query(`SELECT count(*) FROM sgtca.watermarks_canal WHERE id_projeto=${lit(f.project)};`),'0');}
  finally {query('DROP TRIGGER test_canal_ack_failure ON sgtca.eventos_auditoria;DROP FUNCTION sgtca.test_canal_ack_failure();');}
  const other=fixture();denied(`INSERT INTO sgtca.recibos_mensagens_canal(id_projeto,id_usuario,id_mensagem) VALUES(${lit(other.project)},${lit(f.student)},${lit(id)});`,/foreign key constraint/);
  assert.equal(parse(ack(f,[id])).nao_lidas,0);
  const future=randomUUID();query(insert(f,future,{time:'2099-01-01T00:00:00Z'}));
  denied(ack(f,[future]),/CANAL_LEITURA_INVALIDA/);parse(list(f));const confirmed=parse(ack(f,[future]));
  assert.equal(query(`SELECT ${lit(confirmed.lido_ate)}::timestamptz<=clock_timestamp();`),'t');
 });
 await test('M01 ACK concorrente mantém watermark máximo sem confirmação indireta',async()=>{
  const f=fixture(),a=randomUUID(),b=randomUUID();query(insert(f,a));query(insert(f,b));parse(list(f));
  await race(`SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(f.student)},true);SELECT sgtca.confirmar_leitura_canal(${lit(f.project)},ARRAY[${lit(b)}]::uuid[]);`,ack(f,[a]));
  assert.equal(parse(ack(f,[a])).id_mensagem,b);assert.equal(parse(list(f)).nao_lidas,0);
 });
 await test('M01 volume sintético: contagem exata sem carregar textos no relatório',()=>{
  const f=fixture();query(`INSERT INTO public.mensagens_projeto(id,id_projeto,enviado_por,requisicao_cliente,conteudo) SELECT gen_random_uuid(),${lit(f.project)},${lit(f.professor)},gen_random_uuid(),'Mensagem sintética de volume' FROM generate_series(1,2000);`);
  const start=Date.now(),page=parse(list(f));assert.equal(page.nao_lidas,2000);assert.equal(page.mensagens.length,50);
  console.log(`M01 volume: 2000 mensagens, 50 itens, listagem/contagem ${Date.now()-start} ms; sem meta de produção.`);
 });
 await test('M01 revogação e confirmação concorrentes em PostgreSQL real',async()=>{
  const f=fixture(),id=randomUUID();query(insert(f,id));parse(list(f));
  await race(`SELECT pg_advisory_xact_lock(hashtextextended('sgtca:auth:'||${lit(f.student)},0));UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(f.student)},motivo_revogacao='Revogação sintética' WHERE id_usuario=${lit(f.student)};`,ack(f,[id]),/CANAL_NAO_AUTORIZADO/);
  assert.equal(query(`SELECT count(*) FROM sgtca.recibos_mensagens_canal WHERE id_usuario=${lit(f.student)} AND lida_em IS NOT NULL;`),'0');
 });
};
