'use strict';
// Synthetic isolated PostgreSQL 17 integration; no dotenv or remote service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch, launchHeld} = createLocalTestClient({database});
const ids = Object.fromEntries(['student','teacher','next','stranger','project','version','otherVersion','offer','inscription'].map(k=>[k,randomUUID()]));
const report = {database,scope:'synthetic-local-postgresql-comments',checks:[],migrations:[],limitations:[
 'Synthetic Auth identity and inspection fixtures; no remote Auth/Storage or deployment.',
 'Live teacher reassignment is blocked by existing project identity guards; historical authors are synthetic fixtures.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r=raw(sql,db);assert.equal(r.code,0,r.err);return r.out;}
function actor(id,sql) {return `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(id)},true); ${sql}; COMMIT;`;}
function value(id,sql) {return query(actor(id,sql)).split(/\r?\n/).at(-1);}
function denied(id,sql,marker) {const r=raw(actor(id,sql));assert.notEqual(r.code,0);assert.match(r.err,marker);}
function save(id,{comment=null,action='rascunho',request=randomUUID(),revision=0,text='Comentário sintético',anchor={pagina:null,regiao:null,trecho:null},version=ids.version}={}) {
 const sql=`SELECT sgtca.salvar_comentario_versao(${lit(ids.project)},${lit(version)},${lit(comment)},${lit(action)},${lit(request)},${revision},${lit(text)},${lit(anchor===null?null:JSON.stringify(anchor))})`;
 return {sql,run:()=>JSON.parse(value(id,sql))};
}
function list(id,tail='') {return JSON.parse(value(id,`SELECT sgtca.modelo_comentarios_versao(${lit(ids.project)},${lit(ids.version)}${tail})`));}
function detail(id,c,tail='') {return JSON.parse(value(id,`SELECT sgtca.modelo_comentario_versao(${lit(ids.project)},${lit(ids.version)},${lit(c)}${tail})`));}
async function check(name,fn) {await fn();report.checks.push(name);console.log('PASS '+name);}
async function main() {
 assert.match(query(IDENTITY_SQL,'postgres'),/^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version=query('SHOW server_version;','postgres');
 query(ROLE_SETUP,'postgres');query('CREATE DATABASE '+database+';','postgres');
 query(fs.readFileSync(path.join(__dirname,'local-platform.sql'),'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n"+fs.readFileSync(path.join(root,'sgtca_infraestrutura.sql'),'utf8'));
 query(fs.readFileSync(path.join(root,'rpc_inscrever_aluno.sql'),'utf8'));
 const migrations=fs.readdirSync(path.join(root,'database/migrations')).filter(f=>/^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.length>=44);
 for(const file of migrations) {
  report.stage=file;
  if(file.startsWith('202610060038')) {
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
    (${lit(ids.student)},'Aluno sintético',${lit(ids.student+'@example.test')},'aluno'),
    (${lit(ids.teacher)},'Orientador sintético',${lit(ids.teacher+'@example.test')},'professor'),
    (${lit(ids.next)},'Novo orientador',${lit(ids.next+'@example.test')},'professor'),
    (${lit(ids.stranger)},'Estranho sintético',${lit(ids.stranger+'@example.test')},'avaliador');
    INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
    (${lit(ids.project)},${lit(ids.student)},${lit(ids.teacher)},'Projeto sintético','em_producao');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
    (${lit(ids.student)},'aluno','global','Fixture sintética local 044'),
    (${lit(ids.teacher)},'professor_orientador','global','Fixture sintética local 044'),
    (${lit(ids.next)},'professor_orientador','global','Fixture sintética local 044');`);
   ids.campaign=query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
   ids.stage=query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
   query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)
    VALUES(${lit(ids.offer)},${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.teacher)},'Orientador sintético 044',10,1);
    INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado)
    VALUES(${lit(ids.inscription)},${lit(ids.campaign)},${lit(ids.offer)},${lit(ids.student)},${lit(randomUUID())},${lit(ids.project)});`);
  }
  const source=fs.readFileSync(path.join(root,'database/migrations',file),'utf8');
  query(source);report.migrations.push({file,sha256:createHash('sha256').update(source).digest('hex')});
 }
 query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
 VALUES(${lit(ids.version)},${lit(ids.project)},1,'synthetic.pdf','application/pdf',32,${lit('a'.repeat(64))},${lit(ids.project+'/'+ids.version+'/original.pdf')},'quarentena',${lit(ids.student)});
 UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(ids.version)};`);
 await check('044 gateway grants and no table privileges',()=>{
  for(const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) {
   assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.comentarios_orientacao','SELECT,INSERT,UPDATE,DELETE')`),'f');
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca.salvar_comentario_versao(uuid,uuid,uuid,text,uuid,integer,text,jsonb)','EXECUTE')`),role==='sgtca_api'?'t':'f');
  }
 });
 let draft,published;
 await check('draft author only; strangers and unknown identities denied',()=>{
  draft=save(ids.teacher).run();assert.equal(list(ids.student).itens.length,0);assert.equal(list(ids.teacher).itens.length,1);
  denied(ids.student,`SELECT sgtca.modelo_comentario_versao(${lit(ids.project)},${lit(ids.version)},${lit(draft.id_comentario)})`,/COMENTARIO_NAO_ENCONTRADO/);
  denied(ids.stranger,`SELECT sgtca.modelo_comentarios_versao(${lit(ids.project)},${lit(ids.version)})`,/COMENTARIO_ACESSO_NEGADO/);
  denied(randomUUID(),`SELECT sgtca.modelo_comentarios_versao(${lit(ids.project)},${lit(ids.version)})`,/ATOR|PERFIL/);
 });
 await check('explicit publication, immutable published text, student response and teacher status transitions',()=>{
  published=save(ids.teacher,{comment:draft.id_comentario,action:'publicar',revision:1,text:null,anchor:null}).run();
  assert.equal(published.versao_controle,2);assert.equal(list(ids.student).itens.length,1);
  denied(ids.teacher,save(ids.teacher,{comment:draft.id_comentario,revision:2}).sql,/COMENTARIO_ACESSO_NEGADO/);
  const response=save(ids.student,{comment:draft.id_comentario,action:'responder',revision:2,anchor:null}).run();assert.equal(response.estado,'respondido');
  denied(ids.student,save(ids.student,{comment:draft.id_comentario,action:'resolver',revision:3,text:null,anchor:null}).sql,/COMENTARIO_ACESSO_NEGADO/);
  assert.equal(save(ids.teacher,{comment:draft.id_comentario,action:'resolver',revision:3,text:null,anchor:null}).run().estado,'resolvido');
  denied(ids.student,save(ids.student,{comment:draft.id_comentario,action:'responder',revision:4,anchor:null}).sql,/COMENTARIO_CONFLITO/);
  assert.equal(save(ids.teacher,{comment:draft.id_comentario,action:'reabrir',revision:4,text:null,anchor:null}).run().estado,'reaberto');
  assert.equal(detail(ids.student,draft.id_comentario).eventos.length,4);
 });
 await check('idempotent replay preserves result; divergent actor key conflicts before revision check',()=>{
  const op=save(ids.teacher,{action:'publicar'});const first=op.run();assert.deepEqual(op.run(),first);
  const r=raw(actor(ids.teacher,op.sql.replace('Comentário sintético','Outro comentário')));assert.notEqual(r.code,0);assert.match(r.err,/COMENTARIO_REQUISICAO_CONFLITANTE/);
 });
 await check('invalid anchors, NULLs, cursor pairs and cross-version ids denied',()=>{
  for(const anchor of [{pagina:null,regiao:null,trecho:'invalid'},{pagina:0,regiao:null,trecho:null},{pagina:1,regiao:{x:.9,y:0,largura:.2,altura:1},trecho:null},{pagina:1,regiao:{x:0,y:0,largura:null,altura:1},trecho:null},{}]) denied(ids.teacher,save(ids.teacher,{anchor}).sql,/COMENTARIO_INVALIDO/);
  denied(ids.teacher,save(ids.teacher,{version:ids.otherVersion}).sql,/COMENTARIO_ACESSO_NEGADO/);
  denied(ids.teacher,`SELECT sgtca.modelo_comentarios_versao(NULL,${lit(ids.version)})`,/COMENTARIO_ACESSO_NEGADO/);
  denied(ids.teacher,`SELECT sgtca.modelo_comentarios_versao(${lit(ids.project)},${lit(ids.version)},NULL,NULL,now(),NULL)`,/COMENTARIO_INVALIDO/);
 });
 await check('frozen and uninspected versions readable with false actions but mutations blocked',()=>{
  query(`UPDATE public.versoes_projeto SET congelada_banca=true WHERE id=${lit(ids.version)}`);
  assert.equal(list(ids.teacher).motivo_indisponibilidade,'REVISAO_BLOQUEADA');denied(ids.teacher,save(ids.teacher).sql,/COMENTARIO_BLOQUEADO/);
  query(`UPDATE public.versoes_projeto SET congelada_banca=false,inspecao_estado='pendente' WHERE id=${lit(ids.version)}`);
  assert.equal(list(ids.teacher).motivo_indisponibilidade,'DOCUMENTO_NAO_DISPONIVEL');denied(ids.teacher,save(ids.teacher).sql,/COMENTARIO_BLOQUEADO/);
  query(`UPDATE public.versoes_projeto SET inspecao_estado='aprovado' WHERE id=${lit(ids.version)}`);
 });
 await check('bounded root/event descending pagination and filters',()=>{
  const first=list(ids.teacher,',NULL,NULL,NULL,NULL,1');assert.equal(first.itens.length,1);assert.ok(first.proxima_pagina);
  const next=list(ids.teacher,`,NULL,NULL,${lit(first.proxima_pagina.antes)},${lit(first.proxima_pagina.antes_id)},1`);assert.notEqual(first.itens[0].id,next.itens[0].id);
  const events=detail(ids.teacher,draft.id_comentario,',NULL,NULL,1');assert.ok(events.proxima_pagina);
  assert.equal(list(ids.teacher,`,'reaberto',${lit(ids.teacher)}`).itens.length,1);
 });
 await check('concurrent same expected revision accepts exactly one and audits once',async()=>{
  const c=save(ids.teacher,{action:'publicar'}).run();
  const before=Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(c.id_comentario)}`));
  const options={comment:c.id_comentario,action:'responder',revision:1,anchor:null};
  const results=await Promise.all([launch(actor(ids.teacher,save(ids.teacher,options).sql),'comments_race_a'),launch(actor(ids.student,save(ids.student,options).sql),'comments_race_b')]);
  assert.equal(results.filter(r=>r.code===0).length,1);assert.match(results.find(r=>r.code!==0).err,/COMENTARIO_CONFLITO/);
  assert.equal(Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(c.id_comentario)}`)),before+1);
 });
 await check('rollback removes comment, event, operation and audit atomically',()=>{
  const tables=['comentarios_orientacao','eventos_comentario','operacoes_comentario','eventos_auditoria'];
  const counts=()=>tables.map(t=>query('SELECT count(*) FROM sgtca.'+t));const before=counts();
  const op=save(ids.teacher,{action:'publicar'});query(actor(ids.teacher,op.sql).replace('COMMIT;','ROLLBACK;'));assert.deepEqual(counts(),before);
 });
 await check('mandatory audit failure rolls back comment, publication event and replay operation',()=>{
  const counts=()=>['comentarios_orientacao','eventos_comentario','operacoes_comentario','eventos_auditoria'].map(t=>query('SELECT count(*) FROM sgtca.'+t));
  const before=counts();
  query(`CREATE FUNCTION public.reject_comment_audit_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao LIKE 'comentario.%' THEN RAISE EXCEPTION 'AUDITORIA_FIXTURE_FALHA';END IF;RETURN NEW;END $$;
   CREATE TRIGGER reject_comment_audit_fixture BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.reject_comment_audit_fixture()`);
  try{denied(ids.teacher,save(ids.teacher,{action:'publicar'}).sql,/AUDITORIA_FIXTURE_FALHA/);assert.deepEqual(counts(),before);}
  finally{query('DROP TRIGGER reject_comment_audit_fixture ON sgtca.eventos_auditoria;DROP FUNCTION public.reject_comment_audit_fixture()');}
 });
 await check('owner immutability guards protect published text, events and replay records',()=>{
  for(const sql of [
   `UPDATE sgtca.comentarios_orientacao SET texto='Mudança indevida' WHERE id=${lit(draft.id_comentario)}`,
   'UPDATE sgtca.eventos_comentario SET texto=texto',
   'DELETE FROM sgtca.eventos_comentario',
   'UPDATE sgtca.operacoes_comentario SET resultado=resultado',
   'DELETE FROM sgtca.operacoes_comentario',
   'TRUNCATE sgtca.eventos_comentario','TRUNCATE sgtca.operacoes_comentario']) {
   const r=raw('SET ROLE sgtca_owner;'+sql);assert.notEqual(r.code,0);assert.match(r.err,/COMENTARIO_IMUTAVEL/);
  }
  for(const role of ['sgtca_api','service_role'])for(const table of ['comentarios_orientacao','eventos_comentario','operacoes_comentario']) {
   const r=raw(`SET ROLE ${role};TRUNCATE sgtca.${table}`);assert.notEqual(r.code,0);assert.match(r.err,/permission denied/);
  }
 });
 await check('historical teacher drafts hidden; published authors preserved without changing project identity',()=>{
  const oldDraft=randomUUID(),oldPublished=randomUUID();
  query(`INSERT INTO sgtca.comentarios_orientacao(id,id_versao,id_autor,texto,ancora,publicado_em) VALUES
   (${lit(oldDraft)},${lit(ids.version)},${lit(ids.next)},'Rascunho histórico privado','{"pagina":null,"regiao":null,"trecho":null}',NULL),
   (${lit(oldPublished)},${lit(ids.version)},${lit(ids.next)},'Publicação histórica visível','{"pagina":null,"regiao":null,"trecho":null}',clock_timestamp());`);
  assert.ok(!list(ids.teacher).itens.some(c=>c.id===oldDraft));assert.equal(detail(ids.teacher,oldPublished).comentario.id_autor,ids.next);
  denied(ids.next,`SELECT sgtca.modelo_comentarios_versao(${lit(ids.project)},${lit(ids.version)})`,/COMENTARIO_ACESSO_NEGADO/);
  const transition=save(ids.teacher,{comment:oldPublished,action:'resolver',revision:1,text:null,anchor:null}).run();assert.equal(transition.estado,'resolvido');
 });
 await check('campaign-scoped denial, expired grants and inactive actors block fresh calls and replay',()=>{
  const replay=save(ids.teacher);replay.run();
  const block=randomUUID();query(`INSERT INTO sgtca.bloqueios_permissoes(id,id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo)
   VALUES(${lit(block)},${lit(ids.teacher)},'projeto.orientado.acessar','campanha',${lit(ids.campaign)},'Bloqueio sintético 044')`);
  try{denied(ids.teacher,replay.sql,/COMENTARIO_ACESSO_NEGADO/);}finally{query(`DELETE FROM sgtca.bloqueios_permissoes WHERE id=${lit(block)}`);}
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(ids.teacher)}`);
  try{denied(ids.teacher,replay.sql,/COMENTARIO_ACESSO_NEGADO/);}finally{query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(ids.teacher)}`);}
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.teacher)}`);denied(ids.teacher,replay.sql,/ATOR|PERFIL/);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.teacher)}`);
 });
 await check('permission expiring during project lock wait is denied after the wait',async()=>{
  const replay=save(ids.teacher);replay.run();
  const held=launchHeld(`SELECT pg_advisory_xact_lock(hashtextextended(${lit(ids.project)},0))`,'comments_hold_project');
  await held.ready();
  try {
   query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()+interval '2 seconds' WHERE id_usuario=${lit(ids.teacher)}`);
   const pending=launch(actor(ids.teacher,replay.sql),'comments_expiring_actor');
   await new Promise(resolve=>setTimeout(resolve,2300));held.finish(true);assert.equal((await held.done).code,0);
   const result=await pending;assert.notEqual(result.code,0);assert.match(result.err,/COMENTARIO_ACESSO_NEGADO/);
  } finally {held.finish(false);query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(ids.teacher)}`);}
 });
 await check('root and response limits reject excess without removing history',()=>{
  const rootCount=Number(query(`SELECT count(*) FROM sgtca.comentarios_orientacao WHERE id_versao=${lit(ids.version)}`));
  const fillRoots=`INSERT INTO sgtca.comentarios_orientacao(id_versao,id_autor,texto,ancora) SELECT ${lit(ids.version)},${lit(ids.teacher)},'Fixture limite sintético','{"pagina":null,"regiao":null,"trecho":null}'::jsonb FROM generate_series(1,${200-rootCount})`;
  const excess=raw(`BEGIN;${fillRoots};SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(ids.teacher)},true);${save(ids.teacher).sql}`);
  assert.notEqual(excess.code,0);assert.match(excess.err,/COMENTARIO_LIMITE/);
  assert.equal(Number(query(`SELECT count(*) FROM sgtca.comentarios_orientacao WHERE id_versao=${lit(ids.version)}`)),rootCount);
  const c=save(ids.teacher,{action:'publicar'}).run();
  const fillResponses=`INSERT INTO sgtca.eventos_comentario(id_comentario,id_autor,tipo,texto,estado_anterior,estado_novo) SELECT ${lit(c.id_comentario)},${lit(ids.student)},'resposta','Resposta sintética','aberto','respondido' FROM generate_series(1,200)`;
  const limit=raw(`BEGIN;${fillResponses};SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(ids.student)},true);${save(ids.student,{comment:c.id_comentario,action:'responder',revision:1,anchor:null}).sql}`);
  assert.notEqual(limit.code,0);assert.match(limit.err,/COMENTARIO_LIMITE/);
  assert.equal(detail(ids.teacher,c.id_comentario).eventos.length,1);
 });
 report.ok=true;
}
main().catch(e=>{report.ok=false;report.error=e.message;process.exitCode=1;console.error(e.message);}).finally(()=>{
 fs.writeFileSync(path.join(root,'.local-postgres','review-comments-evidence.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({database,ok:report.ok,checks:report.checks.length}));
});
