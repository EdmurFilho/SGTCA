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
const report = {database,scope:'synthetic-local-postgresql-preparations',checks:[],migrations:[],limitations:[
 'Synthetic Auth identity and inspection fixtures; no remote Auth/Storage or deployment.',
 'Storage removal/late object are modeled by SQL claims and confirmed absence; no remote Storage was accessed.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r=raw(sql,db);assert.equal(r.code,0,r.err);return r.out;}
function actor(id,sql) {return `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(id)},true); ${sql}; COMMIT;`;}
function value(id,sql) {return query(actor(id,sql)).split(/\r?\n/).at(-1);}
function denied(id,sql,marker) {const r=raw(actor(id,sql));assert.notEqual(r.code,0);assert.match(r.err,marker);}
async function check(name,fn) {await fn();report.checks.push(name);console.log('PASS '+name);}
async function main() {
 assert.match(query(IDENTITY_SQL,'postgres'),/^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version=query('SHOW server_version;','postgres');
 query(ROLE_SETUP,'postgres');query('CREATE DATABASE '+database+';','postgres');
 query(fs.readFileSync(path.join(__dirname,'local-platform.sql'),'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n"+fs.readFileSync(path.join(root,'sgtca_infraestrutura.sql'),'utf8'));
 query(fs.readFileSync(path.join(root,'rpc_inscrever_aluno.sql'),'utf8'));
 const migrations=fs.readdirSync(path.join(root,'database/migrations')).filter(f=>/^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.length>=45);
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
  if(file.startsWith('202610290045')) {
   query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(ids.version)},${lit(ids.project)},1,'legacy.pdf','application/pdf',32,${lit('a'.repeat(64))},${lit(ids.project+'/'+ids.version+'/original.pdf')},'quarentena',${lit(ids.student)});`);
   const claim=JSON.parse(query('SET ROLE sgtca_document_worker;SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento() t;'));
   query(`SET ROLE sgtca_document_worker;SELECT sgtca.concluir_inspecao_documento(${lit(claim.id_tarefa)},${lit(claim.posse)},'limpo',${lit('a'.repeat(64))},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}');`);
   report.legacyBefore=snapshot();
  }
  const source=fs.readFileSync(path.join(root,'database/migrations',file),'utf8');
  query(source);report.migrations.push({file,sha256:createHash('sha256').update(source).digest('hex')});
 }
 await check('045 preserves all legacy version and inspection result columns',()=>{report.legacyAfter=snapshot();assert.deepEqual(report.legacyAfter,report.legacyBefore);});
 await check('runtime allowlist, forced RLS and legacy RPC closure',()=>{
  for(const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) {
   for(const table of ['tentativas_documento','operacoes_tentativa_documento','configuracao_preparacao_documento'])assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.${table}','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')`),'f');
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca.reservar_tentativa_documento(uuid,uuid,text,text,bigint,text)','EXECUTE')`),role==='sgtca_api'?'t':'f');
  }
  assert.equal(query("SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class WHERE oid IN ('sgtca.tentativas_documento'::regclass,'sgtca.operacoes_tentativa_documento'::regclass)"),'t');
  denied(ids.student,`SELECT sgtca.reservar_upload_documento(${lit(ids.project)},${lit(randomUUID())},'x.pdf','application/pdf',32,${lit(hash())})`,/permission denied/);
  denied(ids.student,`SELECT sgtca.confirmar_upload_documento(${lit(randomUUID())})`,/permission denied/);
 });
 let prepared;
 await check('private receiving and inspection create no official version; explicit clean preview',()=>{
  prepared=reserve();assert.equal(prepared.estado,'recebendo');
  denied(ids.student,preview(prepared.id),/TENTATIVA_BLOQUEADA/);
  const dto=receive(prepared);assert.equal(dto.estado,'quarentena');assert.equal(dto.versao_controle,2);
  assert.equal(dto.chave_original,undefined);assert.equal(dto.sha256_original,undefined);
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(prepared.id)}`),'0');
  assert.equal(receive(prepared).versao_controle,2);
  assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_tentativa=${lit(prepared.id)}`),'1');
  const c=claim();assert.equal(c.id_tentativa,prepared.id);assert.equal(c.id_versao,null);
  for(const [sha,ev] of [[hash(),{estrutura_pdf:true,antimalware:'limpo'}],[prepared.sha256_original,{estrutura_pdf:false,antimalware:'limpo'}],[prepared.sha256_original,{estrutura_pdf:true}]]) {
   const r=raw(worker(finish(c,sha,ev)));assert.notEqual(r.code,0);assert.match(r.err,/RESULTADO_INSPECAO_INVALIDO/);
  }
  query(worker(finish(c,prepared.sha256_original)));assert.equal(list().itens.find(x=>x.id===prepared.id).estado,'pronta_previa');
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(prepared.id)}`),'0');
  assert.equal(JSON.parse(value(ids.student,`SELECT row_to_json(t) FROM sgtca.autorizar_previa_tentativa(${lit(ids.project)},${lit(prepared.id)}) t`)).sha256_original,prepared.sha256_original);
 });
 await check('professor, banca and stranger cannot list or preview preparations',()=>{
  for(const actorId of [ids.teacher,ids.stranger,ids.next])for(const sql of [listSql(),preview(prepared.id),action(prepared.id,'confirmar',3)])denied(actorId,sql,/TENTATIVA_ACESSO_NEGADO/);
  denied(ids.student,preview(randomUUID()),/TENTATIVA_NAO_ENCONTRADA/);
  denied(ids.student,`SELECT sgtca.modelo_tentativas_documento(${lit(ids.project)},NULL,${lit(randomUUID())},20)`,/TENTATIVA_INVALIDA/);
  denied(ids.student,`SELECT sgtca.reservar_tentativa_documento(${lit(ids.project)},NULL,'x.pdf','application/pdf',32,${lit(hash())})`,/TENTATIVA_INVALIDA/);
 });
 let confirmationSql,confirmed;
 await check('promotion once preserves evidence provenance, replay, no second task',()=>{
  confirmationSql=action(prepared.id,'confirmar',3);confirmed=JSON.parse(value(ids.student,confirmationSql));
  assert.equal(confirmed.tentativa.estado,'confirmada');assert.equal(confirmed.tentativa.versao_confirmada.numero_versao,2);
  assert.equal(JSON.parse(value(ids.student,confirmationSql)).replay,true);
  assert.equal(query(`SELECT estado||'|'||inspecao_estado||'|'||id_tentativa_origem FROM public.versoes_projeto WHERE id=${lit(prepared.id)}`),`pronto|aprovado|${prepared.id}`);
  assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_tentativa=${lit(prepared.id)} OR id_versao=${lit(prepared.id)}`),'1');
  denied(ids.student,confirmationSql.replace(',3)',',4)'),/TENTATIVA_REQUISICAO_CONFLITANTE/);
  denied(ids.student,action(prepared.id,'descartar',4),/TENTATIVA_BLOQUEADA/);
 });
 await check('mandatory audit failure rolls back promotion, attempt and ledger',()=>{
  const p=ready();const before=stateCounts();
  query(`CREATE FUNCTION public.reject_preparation_audit_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao='documento.preparacao_confirmar' THEN RAISE EXCEPTION 'AUDITORIA_FIXTURE_FALHA';END IF;RETURN NEW;END $$;
   CREATE TRIGGER reject_preparation_audit_fixture BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.reject_preparation_audit_fixture()`);
  try{denied(ids.student,action(p.id,'confirmar',3),/AUDITORIA_FIXTURE_FALHA/);assert.deepEqual(stateCounts(),before);}
  finally{query('DROP TRIGGER reject_preparation_audit_fixture ON sgtca.eventos_auditoria;DROP FUNCTION public.reject_preparation_audit_fixture()');}
  discard(p.id,3);
 });
 await check('replay and fresh operations revalidate inactive, expired grant and campaign block',()=>{
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.student)}`);
  try{denied(ids.student,confirmationSql,/ATOR|PERFIL/);}finally{query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.student)}`);}
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(ids.student)}`);
  try{denied(ids.student,confirmationSql,/TENTATIVA_ACESSO_NEGADO/);}finally{query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(ids.student)}`);}
  const b=randomUUID();query(`INSERT INTO sgtca.bloqueios_permissoes(id,id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(b)},${lit(ids.student)},'projeto.proprio.acessar','campanha',${lit(ids.campaign)},'Bloqueio sintético 045')`);
  try{denied(ids.student,confirmationSql,/TENTATIVA_ACESSO_NEGADO/);}finally{query(`DELETE FROM sgtca.bloqueios_permissoes WHERE id=${lit(b)}`);}
 });
 await check('permission expiring while waiting is revalidated',async()=>{
  const held=launchHeld(`SELECT pg_advisory_xact_lock(746239010101::bigint)`,'preparation_hold_global');await held.ready();
  try{
   query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()+interval '2 seconds' WHERE id_usuario=${lit(ids.student)}`);
   const pending=launch(actor(ids.student,confirmationSql),'preparation_expiring');
   await new Promise(r=>setTimeout(r,2300));held.finish(true);assert.equal((await held.done).code,0);
   const r=await pending;assert.notEqual(r.code,0);assert.match(r.err,/TENTATIVA_ACESSO_NEGADO/);
  }finally{held.finish(false);query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(ids.student)}`);}
 });
 await check('two confirmations and confirmation/discard races have one winner',async()=>{
  for(const other of ['confirmar','descartar']) {
   const p=ready();const before=Number(query('SELECT count(*) FROM public.versoes_projeto'));
   const rs=await Promise.all([launch(actor(ids.student,action(p.id,'confirmar',3)),'preparation_race_a'),launch(actor(ids.student,action(p.id,other,3)),'preparation_race_b')]);
   assert.equal(rs.filter(r=>r.code===0).length,1,JSON.stringify(rs));assert.match(rs.find(r=>r.code!==0).err,/TENTATIVA_CONFLITO|TENTATIVA_BLOQUEADA/);
   const state=query(`SELECT estado FROM sgtca.tentativas_documento WHERE id=${lit(p.id)}`);
   assert.equal(Number(query('SELECT count(*) FROM public.versoes_projeto')),before+(state==='confirmada'?1:0));
  }
 });
 await check('discard during inspection cancels lease; late finish denied and barrier keeps previous lease',async()=>{
  const p=reserve();receive(p);const c=claim();
  const held=launchHeld(`SELECT pg_advisory_xact_lock(746239010101::bigint)`,'discard_finish_hold');await held.ready();
  const d=launch(actor(ids.student,action(p.id,'descartar',2)),'discard_first');
  await new Promise(r=>setTimeout(r,100));const f=launch(worker(finish(c,p.sha256_original)),'finish_second');
  held.finish(true);await held.done;const rs=await Promise.all([d,f]);
  assert.equal(rs[0].code,0,rs[0].err);assert.notEqual(rs[1].code,0);assert.match(rs[1].err,/POSSE_INSPECAO_INVALIDA/);
  assert.equal(query(`SELECT estado||'|'||(posse IS NULL)::text FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(c.id_tarefa)}`),'cancelada|true');
  assert.equal(query(`SELECT limpeza_nao_antes>=greatest(receber_ate,${lit(c.posse_ate)}::timestamptz,descartada_em)+interval '5 minutes' FROM sgtca.tentativas_documento WHERE id=${lit(p.id)}`),'t');
 });
 await check('confirmed cannot be cleaned; concurrent claim cannot race promotion',async()=>{
  const p=ready();const rs=await Promise.all([launch(actor(ids.student,action(p.id,'confirmar',3)),'confirm_cleanup_a'),launch(maintenance('SELECT * FROM sgtca.reivindicar_limpeza_tentativa()'),'confirm_cleanup_b')]);
  assert.ok(rs.every(r=>r.code===0),JSON.stringify(rs));assert.equal(query(`SELECT estado FROM sgtca.tentativas_documento WHERE id=${lit(p.id)}`),'confirmada');
  assert.equal(query(`SELECT limpeza_posse IS NULL FROM sgtca.tentativas_documento WHERE id=${lit(p.id)}`),'t');
 });
 await check('expired receiving and preview denied; capacity excludes expired records',()=>{
  const ps=[reserve(),reserve(),reserve()];denied(ids.student,reserveSql(randomUUID(),hash()),/TENTATIVA_LIMITE/);
  for(const p of ps)discard(p.id,1);
  // Synthetic past-dated INSERT fixtures respect immutable identity triggers.
  const expired=fixture('recebendo',"clock_timestamp()-interval '1 hour'","clock_timestamp()-interval '1 hour'");
  denied(ids.student,`SELECT sgtca.concluir_recebimento_tentativa(${lit(ids.project)},${lit(expired.id)},${lit(expired.request)})`,/TENTATIVA_EXPIRADA/);
  denied(ids.student,preview(expired.id),/TENTATIVA_EXPIRADA/);
  const fresh=reserve();discard(fresh.id,1);
 });
 await check('cleanup barrier, false absence, stale owner, periodic reconciliation and exact key',()=>{
  assert.equal(query(maintenance('SELECT count(*) FROM sgtca.reivindicar_limpeza_tentativa()')),'0');
  const p=fixture('expirada',"clock_timestamp()-interval '2 hours'","clock_timestamp()-interval '1 hour'");
  let c=JSON.parse(query(maintenance('SELECT row_to_json(t) FROM sgtca.reivindicar_limpeza_tentativa() t')));
  assert.equal(c.id_tentativa,p.id);assert.equal(c.chave_original,ids.project+'/'+p.id+'/original.pdf');
  const no=raw(maintenance(`SELECT sgtca.concluir_limpeza_tentativa(${lit(p.id)},${lit(c.posse)},false)`));assert.notEqual(no.code,0);assert.match(no.err,/LIMPEZA_EVIDENCIA_INVALIDA/);
  query(`UPDATE sgtca.tentativas_documento SET limpeza_posse_ate=clock_timestamp()-interval '1 second' WHERE id=${lit(p.id)}`);
  const stale=c;c=JSON.parse(query(maintenance('SELECT row_to_json(t) FROM sgtca.reivindicar_limpeza_tentativa() t')));assert.notEqual(c.posse,stale.posse);
  const r=raw(maintenance(`SELECT sgtca.concluir_limpeza_tentativa(${lit(p.id)},${lit(stale.posse)},true)`));assert.notEqual(r.code,0);assert.match(r.err,/LIMPEZA_POSSE_INVALIDA/);
  query(maintenance(`SELECT sgtca.concluir_limpeza_tentativa(${lit(p.id)},${lit(c.posse)},true)`));
  assert.equal(query(`SELECT limpeza_proxima_em>clock_timestamp()+interval '59 minutes' FROM sgtca.tentativas_documento WHERE id=${lit(p.id)}`),'t');
  assert.equal(query(maintenance('SELECT count(*) FROM sgtca.reivindicar_limpeza_tentativa()')),'0');
  // Represents a late Storage object: eligibility repeats, no key is recycled.
  query(`UPDATE sgtca.tentativas_documento SET limpeza_proxima_em=clock_timestamp()-interval '1 second',limpeza_tentativas=3 WHERE id=${lit(p.id)}`);
  c=JSON.parse(query(maintenance('SELECT row_to_json(t) FROM sgtca.reivindicar_limpeza_tentativa() t')));assert.equal(c.chave_original,stale.chave_original);
  query(maintenance(`SELECT sgtca.concluir_limpeza_tentativa(${lit(p.id)},${lit(c.posse)},true)`));
  assert.equal(query(`SELECT estado='expirada' AND limpeza_proxima_em>clock_timestamp()+interval '23 hours' FROM sgtca.tentativas_documento WHERE id=${lit(p.id)}`),'t');
 });
 await check('immutable owner identity and append-only replay/results',()=>{
  for(const sql of [`UPDATE sgtca.tentativas_documento SET sha256_original=${lit(hash())} WHERE id=${lit(prepared.id)}`,
    'DELETE FROM sgtca.tentativas_documento','TRUNCATE sgtca.tentativas_documento','UPDATE sgtca.operacoes_tentativa_documento SET resultado=resultado',
    'DELETE FROM sgtca.operacoes_tentativa_documento','TRUNCATE sgtca.operacoes_tentativa_documento','DELETE FROM sgtca.resultados_inspecao_documento']) {
   const immutableSnapshot=()=>['public.versoes_projeto','sgtca.tentativas_documento','sgtca.operacoes_tentativa_documento','sgtca.resultados_inspecao_documento'].map(table=>query(`SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]') FROM ${table} x`));
   const before=immutableSnapshot();const r=raw('SET ROLE sgtca_owner;'+sql);if(r.code===0){
    // FORCE RLS without UPDATE/DELETE policies can hide every row from the owner.
    assert.match(sql,/^(UPDATE|DELETE FROM) /,sql);
    assert.deepEqual(immutableSnapshot(),before,sql);
   }else {
    // PostgreSQL may reject TRUNCATE on the preserved FK before the append-only trigger runs.
    assert.match(r.err,/IMUTAVEL|AUDITORIA|permission denied|ERROR: 0A000 foreign key constraint/);
    assert.deepEqual(immutableSnapshot(),before,sql);
   }
  }
 });
 await check('operational failures are explicit and never inspection rejection',()=>{
  for(const mode of ['lease','transient']) {
   const p=reserve();receive(p);let c=claim();
   for(let i=1;i<=3;i++) {
    assert.equal(c.id_tentativa,p.id);
    if(mode==='lease') query(`UPDATE sgtca.tarefas_inspecao_documento SET posse_ate=clock_timestamp()-interval '1 second' WHERE id=${lit(c.id_tarefa)}`);
    else query(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'falha_transitoria',NULL,'ScannerLocal','1','{"motivo":"timeout"}')`));
    if(i<3) {
     query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id=${lit(c.id_tarefa)}`);
     c=claim();
    } else if(mode==='lease') assert.equal(query(worker('SELECT count(*) FROM sgtca.reivindicar_inspecao_documento_v2()')),'0');
   }
   const dto=list().itens.find(x=>x.id===p.id);assert.equal(dto.estado,'falha_processamento');
   assert.equal(dto.acoes.visualizar_previa,false);assert.equal(dto.acoes.confirmar,false);assert.equal(dto.acoes.descartar,true);
   assert.equal(query(`SELECT count(*) FROM sgtca.resultados_inspecao_documento WHERE id_tentativa=${lit(p.id)} AND resultado='rejeitado'`),'0');
   denied(ids.student,preview(p.id),/TENTATIVA_BLOQUEADA/);denied(ids.student,action(p.id,'confirmar',dto.versao_controle),/TENTATIVA_BLOQUEADA/);
   discard(p.id,dto.versao_controle);
  }
 });
 await check('forged ready state cannot promote without bound clean evidence',()=>{
  const p=fixture('pronta_previa',"clock_timestamp()+interval '30 minutes'","clock_timestamp()+interval '24 hours'");
  denied(ids.student,action(p.id,'confirmar',1),/TENTATIVA_BLOQUEADA/);denied(ids.student,preview(p.id),/TENTATIVA_BLOQUEADA/);discard(p.id,1);
 });
 await check('expired provisional replay is denied',async()=>{
  query("UPDATE sgtca.configuracao_preparacao_documento SET disponibilidade=interval '1 second'");
  const p=reserve();const sql=action(p.id,'descartar',1);value(ids.student,sql);
  query("UPDATE sgtca.configuracao_preparacao_documento SET disponibilidade=interval '24 hours'");
  await new Promise(r=>setTimeout(r,1100));denied(ids.student,sql,/TENTATIVA_EXPIRADA/);
 });
 if(process.env.SGTCATEST_PREPARATION_HTTP==='1') {
  const integrated=await require('./document-preparation-http-runtime.cjs')({query,database,ids,lit});
  fs.writeFileSync(path.join(root,'.local-test-output','document-preparation-http-runtime.json'),JSON.stringify(integrated,null,2));
  report.checks.push('integrated HTTP + PostgreSQL + Docker scanner preparation journey');
 }
 await check('last official slot serialized, attempts do not occupy official numbers',async()=>{
  const total=Number(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(ids.project)}`));
  for(let i=total+1;i<=9;i++){const id=randomUUID();query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por) VALUES(${lit(id)},${lit(ids.project)},${i},'slot.pdf','application/pdf',32,${lit(hash())},${lit(ids.project+'/'+id+'/original.pdf')},'quarentena',${lit(ids.student)})`);}
  // Pending legacy records intentionally consume official slots; finish them so the singleton worker can inspect new attempts.
  query(`UPDATE sgtca.tarefas_inspecao_documento SET estado='falhou' WHERE estado='pendente' AND id_versao IS NOT NULL`);
  const a=ready(),b=ready();const rs=await Promise.all([launch(actor(ids.student,action(a.id,'confirmar',3)),'last_slot_a'),launch(actor(ids.student,action(b.id,'confirmar',3)),'last_slot_b')]);
  assert.equal(rs.filter(r=>r.code===0).length,1,JSON.stringify(rs));assert.match(rs.find(r=>r.code!==0).err,/TENTATIVA_LIMITE/);
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(ids.project)}`),'10');
 });
 report.ok=true;
}
function hash(){return createHash('sha256').update(randomBytes(32)).digest('hex');}
function snapshot(){return ['public.versoes_projeto','sgtca.resultados_inspecao_documento','sgtca.tarefas_inspecao_documento'].map(t=>query(`SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id),'[]') FROM ${t} x`).replaceAll(', "id_tentativa_origem": null','').replaceAll(', "id_tentativa": null','').replace(/, "(chave_pdf|sha256_pdf|tamanho_pdf|paginas_pdf|id_conversao_aprovada)": null/g,''));}
function stateCounts(){return ['public.versoes_projeto','sgtca.tentativas_documento','sgtca.operacoes_tentativa_documento','sgtca.eventos_auditoria'].map(t=>query('SELECT count(*) FROM '+t));}
function reserveSql(request,sha){return `SELECT row_to_json(t) FROM sgtca.reservar_tentativa_documento(${lit(ids.project)},${lit(request)},'synthetic.pdf','application/pdf',32,${lit(sha)}) t`;}
function reserve(){return JSON.parse(value(ids.student,reserveSql(randomUUID(),hash())));}
function receive(p){return JSON.parse(value(ids.student,`SELECT sgtca.concluir_recebimento_tentativa(${lit(ids.project)},${lit(p.id)},${lit(p.requisicao_upload)})`));}
function listSql(){return `SELECT sgtca.modelo_tentativas_documento(${lit(ids.project)})`;}
function list(){return JSON.parse(value(ids.student,listSql()));}
function preview(id){return `SELECT * FROM sgtca.autorizar_previa_tentativa(${lit(ids.project)},${lit(id)})`;}
function action(id,act,revision,request=randomUUID()){return `SELECT sgtca.${act==='confirmar'?'confirmar':'descartar'}_tentativa_documento(${lit(ids.project)},${lit(id)},${lit(request)},${revision})`;}
function discard(id,revision){return JSON.parse(value(ids.student,action(id,'descartar',revision)));}
function worker(sql){return 'BEGIN;SET LOCAL ROLE sgtca_document_worker;'+sql+';COMMIT;';}
function maintenance(sql){return 'BEGIN;SET LOCAL ROLE sgtca_upload_maintenance;'+sql+';COMMIT;';}
function claim(){return JSON.parse(query(worker('SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v2() t')));}
function finish(c,sha,ev={estrutura_pdf:true,antimalware:'limpo'}){return `SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(sha)},'ScannerLocal','1',${lit(JSON.stringify(ev))})`;}
function ready(){const p=reserve();receive(p);const c=claim();assert.equal(c.id_tentativa,p.id);query(worker(finish(c,p.sha256_original)));return p;}
function fixture(state,receiveUntil,expireUntil){const id=randomUUID(),request=randomUUID();query(`INSERT INTO sgtca.tentativas_documento(id,id_projeto,id_aluno,requisicao_upload,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,receber_ate,expira_em,limpeza_nao_antes) VALUES(${lit(id)},${lit(ids.project)},${lit(ids.student)},${lit(request)},'past.pdf','application/pdf',32,${lit(hash())},${lit(ids.project+'/'+id+'/original.pdf')},${lit(state)},${receiveUntil},${expireUntil},clock_timestamp()-interval '30 minutes')`);return {id,request};}
main().catch(e=>{report.ok=false;report.error=e.message;process.exitCode=1;console.error(e.message);}).finally(()=>{
 report.harnessHashes=Object.fromEntries(['document-preparations-local.cjs','document-preparation-http-runtime.cjs'].map(file=>[file,createHash('sha256').update(fs.readFileSync(path.join(__dirname,file))).digest('hex')]));
 report.completedAt=new Date().toISOString();
 fs.writeFileSync(path.join(root,'.local-postgres','document-preparations-evidence.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({database,ok:report.ok,checks:report.checks.length}));
});
