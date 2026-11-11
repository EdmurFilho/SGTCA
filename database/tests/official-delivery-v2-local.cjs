'use strict';
// Retained synthetic preparation fixture only; no remote service or dotenv.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {createLocalTestClient}=require('./local-test-client.cjs');
const root=path.resolve(__dirname,'../..'),preparation=JSON.parse(fs.readFileSync(path.join(root,'.local-test-output/document-preparations-sql.json'),'utf8'));
assert.equal(preparation.scope,'synthetic-local-postgresql-preparations');assert.equal(preparation.ok,true);
const database=preparation.database,{raw,launch,launchHeld}=createLocalTestClient({database});
const report={scope:'synthetic-local-official-pdf-delivery-v2',database,checks:[],limitations:['Auth/Storage are synthetic. No remote database, DOCX conversion, production deployment or real records.']};
const lit=v=>v===null?'NULL':"'"+String(v).replaceAll("'","''")+"'";
function query(sql){const r=raw(sql);assert.equal(r.code,0,r.err);return r.out;}
const actor=(id,sql)=>`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(id)},true);${sql};COMMIT;`;
const result=(id,sql)=>query(actor(id,sql)).split(/\r?\n/).at(-1);
function denied(sql,marker){const r=raw(sql);assert.notEqual(r.code,0);assert.match(r.err,marker);}
function boardPdf(){const bodies=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>','<< /Length 0 >>\nstream\nendstream'];let text='%PDF-1.4\n';const offsets=[];bodies.forEach((body,i)=>{offsets.push(Buffer.byteLength(text));text+=`${i+1} 0 obj\n${body}\nendobj\n`;});const offset=Buffer.byteLength(text);text+='xref\n0 5\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');return Buffer.from(text+`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);}
async function check(name,fn){await fn();report.checks.push(name);console.log('PASS '+name);}
async function main(){
 const migration='202610300047_official_pdf_delivery_v2.sql',source=fs.readFileSync(path.join(root,'database/migrations',migration),'utf8');report.migration={file:migration,sha256:createHash('sha256').update(source).digest('hex')};
 if(query("SELECT to_regprocedure('sgtca.autorizar_entrega_documento_v2(uuid,uuid,text)') IS NULL")==='t'){query(source);report.applied=true;}else report.applied=false;
 const legacy=JSON.parse(preparation.legacyBefore[0])[0],project=legacy.id_projeto,student=legacy.enviado_por,version=legacy.id;
 const teacher=query(`SELECT id_professor FROM public.projetos_tca WHERE id=${lit(project)}`);
 const confirmed=query(`SELECT id FROM public.versoes_projeto WHERE id_projeto=${lit(project)} AND id_tentativa_origem IS NOT NULL ORDER BY numero_versao LIMIT 1`);
 const api=(use='download',p=project,v=version)=>`SELECT row_to_json(t) FROM sgtca.autorizar_entrega_documento_v2(${lit(p)},${lit(v)},${lit(use)}) t`;
 const fields=['schema','id_projeto','id_versao','id_tentativa','id_execucao','artefato','nome_entrega','tipo_entrega','tamanho_entrega','chave_entrega','sha256_entrega','paginas'];
 await check('047 exact PDF schema, legacy hash and preparation provenance; repeated authorization stays read-only',()=>{
  const before=query('SELECT count(*) FROM public.versoes_projeto');
  for(const id of [student,teacher])for(const use of ['download','previa']){
   const dto=JSON.parse(result(id,api(use)));assert.deepEqual(Object.keys(dto),fields);assert.equal(dto.schema,2);assert.equal(dto.id_tentativa,null);assert.equal(dto.id_execucao,null);assert.equal(dto.artefato,'original');assert.equal(dto.sha256_entrega,legacy.sha256_original);
  }
  const dto=JSON.parse(result(student,api('download',project,confirmed)));assert.equal(dto.id_tentativa,confirmed);assert.equal(dto.id_versao,confirmed);assert.equal(query('SELECT count(*) FROM public.versoes_projeto'),before);
 });
 await check('047 runtime grants, helper denial, missing actor, NULLs and third party denial',()=>{
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'])for(const fn of ['autorizar_entrega_documento_v2','autorizar_entrega_banca_v2'])denied(`SET ROLE ${role};SELECT * FROM sgtca.${fn}(NULL,NULL,NULL)`,/permission denied/);
  for(const role of ['sgtca_api','anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'])denied(`SET ROLE ${role};SELECT * FROM sgtca._dados_entrega_pdf_047(${lit(project)},${lit(version)})`,/permission denied/);
  denied('SET ROLE sgtca_api;'+api(),/SGTCA_ATOR_AUSENTE/);
  for(const use of [null,'DOWNLOAD','preview',''])denied(actor(student,api(use)),/ENTREGA_ENTRADA_INVALIDA/);
  for(const [p,v]of [[null,version],[project,null]])denied(actor(student,api('download',p,v)),/ENTREGA_ENTRADA_INVALIDA/);
  const stranger=query(`SELECT id FROM public.usuarios WHERE funcao='avaliador' LIMIT 1`);denied(actor(stranger,api()),/ENTREGA_NAO_AUTORIZADA/);
  denied(actor(student,api('download',randomUUID(),version)),/ENTREGA_NAO_AUTORIZADA/);
  for(const role of ['sgtca_api','sgtca_document_worker','sgtca_upload_maintenance','anon','authenticated'])assert.equal(query(`SELECT has_table_privilege(${lit(role)},'public.versoes_projeto','SELECT,INSERT,UPDATE,DELETE')`),'f');
  assert.equal(query("SELECT has_table_privilege('service_role','public.versoes_projeto','INSERT,UPDATE,DELETE')"),'f');
  // 050 (P6) retira a leitura/REFERENCES/TRIGGER residuais do service_role; a 047 não as concede e o diretório inteiro de migrações é aplicado aqui.
  assert.equal(query("SELECT has_table_privilege('service_role','public.versoes_projeto','SELECT,REFERENCES,TRIGGER')"),'f');
  report.preexistingServiceRoleRead=false;
  report.limitations.push('Legacy service_role SELECT/REFERENCES/TRIGGER on public.versoes_projeto was removed by migration 050 (P6); this harness now requires its absence.');
 });
 await check('047 invalid provenance, DOCX original and null/invalid hash cannot produce metadata',()=>{
  const mutate=(sql,call=api())=>`BEGIN;${sql};SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(student)},true);${call};ROLLBACK;`;
  denied(mutate(`UPDATE public.versoes_projeto SET tipo_original='application/vnd.openxmlformats-officedocument.wordprocessingml.document',chave_original=${lit(project+'/'+version+'/original.docx')} WHERE id=${lit(version)}`),/DOCUMENTO_NAO_DISPONIVEL/);
  // Simulate a historical nullable-hash installation only inside a rolled-back synthetic transaction.
  denied(mutate(`ALTER TABLE public.versoes_projeto ALTER COLUMN sha256_original DROP NOT NULL;UPDATE public.versoes_projeto SET sha256_original=NULL WHERE id=${lit(version)}`),/DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`UPDATE public.versoes_projeto SET id_tentativa_origem=${lit(confirmed)} WHERE id=${lit(version)}`),/duplicate key|DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`UPDATE public.versoes_projeto SET sha256_original=${lit('f'.repeat(64))} WHERE id=${lit(confirmed)}`,api('previa',project,confirmed)),/DOCUMENTO_NAO_DISPONIVEL/);
 });
 await check('047 revoked/inactive/expired contextual permission denies repeated decisions',async()=>{
  const before=query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.entrega_v2_autorizada'`);
  denied(`BEGIN;UPDATE public.usuarios SET ativo=false WHERE id=${lit(student)};SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(student)},true);${api()}`,/SGTCA_ATOR_NAO_AUTORIZADO/);
  const held=launchHeld('SELECT pg_advisory_xact_lock(hashtextextended('+lit(project)+',0))','delivery_v2_hold');await held.ready();
  try{query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()+interval '2 seconds' WHERE id_usuario=${lit(student)} AND revogada_em IS NULL`);const pending=launch(actor(student,api()),'delivery_v2_expiring');await new Promise(resolve=>setTimeout(resolve,2300));held.finish(true);await held.done;const r=await pending;assert.notEqual(r.code,0);assert.match(r.err,/ENTREGA_NAO_AUTORIZADA/);}
  finally{held.finish(false);query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(student)} AND revogada_em IS NULL`);}
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.entrega_v2_autorizada'`),before);
 });
 await check('047 mandatory v2 audit failure rolls back the earlier v1 authorization event',()=>{
  query("CREATE FUNCTION public.delivery_v2_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.acao LIKE '%entrega_v2_autorizada' THEN RAISE EXCEPTION 'DELIVERY_AUDIT_FAIL';END IF;RETURN NEW;END$$;CREATE TRIGGER delivery_v2_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.delivery_v2_audit_fail()");
  const before=query('SELECT count(*) FROM sgtca.eventos_auditoria');try{denied(actor(student,api()),/DELIVERY_AUDIT_FAIL/);assert.equal(query('SELECT count(*) FROM sgtca.eventos_auditoria'),before);}finally{query('DROP TRIGGER delivery_v2_audit_fail ON sgtca.eventos_auditoria;DROP FUNCTION public.delivery_v2_audit_fail()');}
 });
 await check('047 assigned frozen board reading preserves gate without inventing evaluation-window restrictions',async()=>{
  // The retained preparation project ends with ten official versions; the HTTP-scanned PDF is not the
  // latest, and enviar_banca_com_versao correctly freezes only the latest version. Build a fresh,
  // isolated synthetic project whose latest official version is the deterministic PDF used by the HTTP step.
  const boardStudent=randomUUID(),boardTeacher=randomUUID(),unit=randomUUID(),stage=randomUUID(),cycle=randomUUID(),klass=randomUUID(),campaign=randomUUID(),offer=randomUUID(),tag=randomUUID().slice(0,8).toUpperCase();
  for(const [id,name,role,grant]of [[boardStudent,'Aluno sintético banca047','aluno','aluno'],[boardTeacher,'Orientador sintético banca047','professor','professor_orientador']])query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo)VALUES(${lit(id)},${lit(name)},${lit(id+'@example.test')},${lit(role)},true);INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao)VALUES(${lit(id)},${lit(grant)},'Homologação sintética entrega047')`);
  query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome)VALUES(${lit(unit)},${lit('B047-'+tag)},'Unidade banca047');INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome)VALUES(${lit(stage)},${lit(unit)},'B047','Etapa banca047');
   INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em)VALUES(${lit(cycle)},${lit('B047-'+tag)},'Ciclo banca047','2026-01-01','2027-12-31');INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome)VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'B047','Turma banca047');
   INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)VALUES(${lit(campaign)},${lit(cycle)},${lit('B047-'+tag)},'Campanha banca047','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
   INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)VALUES(${lit(offer)},${lit(campaign)},${lit(stage)},${lit(boardTeacher)},'Orientador sintético banca047',2,0);
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma)VALUES(${lit(campaign)},${lit(klass)});INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em)VALUES(${lit(boardStudent)},${lit(klass)},clock_timestamp()-interval '1 day')`);
  const enrolled=JSON.parse(query(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(boardStudent)},true);SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(offer)},${lit(randomUUID())});COMMIT;`).split(/\r?\n/).filter(x=>x.startsWith('{')).at(-1));
  report.limitations.push('Board group uses a fresh synthetic J01 project; its PDF inspection is recorded by the worker RPC with synthetic evidence (no qpdf/ClamAV in this group). Project status inscrito->em_producao is set by a fixture UPDATE because no RPC performs that transition yet.');
  const boardProject=enrolled.id_projeto;assert.match(boardProject,/^[0-9a-f-]{36}$/);
  // Fixture-only transition: no RPC moves inscrito -> em_producao yet (documented product gap); board send requires em_producao.
  query(`UPDATE public.projetos_tca SET status='em_producao' WHERE id=${lit(boardProject)} AND status='inscrito'`);
  const confirmPdf=(bytes,name)=>{const request=randomUUID();
   const attempt=JSON.parse(result(boardStudent,`SELECT row_to_json(t) FROM sgtca.reservar_tentativa_documento(${lit(boardProject)},${lit(request)},${lit(name)},'application/pdf',${bytes.length},${lit(createHash('sha256').update(bytes).digest('hex'))}) t`));
   result(boardStudent,`SELECT sgtca.concluir_recebimento_tentativa(${lit(boardProject)},${lit(attempt.id)},${lit(request)})`);
   const claim=JSON.parse(query('BEGIN;SET LOCAL ROLE sgtca_document_worker;SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v2() t;COMMIT;').split(/\r?\n/).at(-1));assert.equal(claim.id_tentativa,attempt.id);
   query(`BEGIN;SET LOCAL ROLE sgtca_document_worker;SELECT sgtca.concluir_inspecao_documento(${lit(claim.id_tarefa)},${lit(claim.posse)},'limpo',${lit(attempt.sha256_original)},'SyntheticBoardFixture047','0','{"estrutura_pdf":true,"antimalware":"limpo"}');COMMIT;`);
   const revision=query(`SELECT versao_controle FROM sgtca.tentativas_documento WHERE id=${lit(attempt.id)}`);
   result(boardStudent,`SELECT sgtca.confirmar_tentativa_documento(${lit(boardProject)},${lit(attempt.id)},${lit(randomUUID())},${revision})`);return attempt;};
  // An earlier official version of the same project must stay unavailable to the board after freezing the latest.
  const earlier=confirmPdf(Buffer.concat([boardPdf(),Buffer.from('% earlier synthetic version\n')]),'anterior.pdf');
  const attempt=confirmPdf(boardPdf(),'banca.pdf');
  const frozen=query(`SELECT id FROM public.versoes_projeto WHERE id_projeto=${lit(boardProject)} AND id_tentativa_origem=id AND estado='pronto' AND inspecao_estado='aprovado' AND numero_versao=(SELECT max(numero_versao) FROM public.versoes_projeto WHERE id_projeto=${lit(boardProject)})`);
  assert.equal(frozen,attempt.id);
  const coordinator=randomUUID(),specialist=randomUUID(),third=randomUUID();
  for(const [id,role,grant]of [[coordinator,'admin','coordenacao'],[specialist,'avaliador','avaliador'],[third,'avaliador','avaliador']])query(`INSERT INTO public.usuarios(id,nome,email,funcao)VALUES(${lit(id)},'Pessoa sintética',${lit(id+'@example.test')},${lit(role)});INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao)VALUES(${lit(id)},${lit(grant)},'Homologação sintética entrega047')`);
  query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING");
  result(coordinator,`SELECT id FROM sgtca.preparar_banca_projeto(${lit(boardProject)},${lit(specialist)},${lit(third)})`);
  const board=query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(boardProject)}`);
  assert.match(board,/^[0-9a-f-]{36}$/);
  result(boardTeacher,`SELECT id FROM sgtca.enviar_banca_com_versao(${lit(boardProject)},${lit(frozen)})`);
  const student=boardStudent,teacher=boardTeacher,project=boardProject;
  const delivery=(use='previa',v=frozen)=>`SELECT row_to_json(t) FROM sgtca.autorizar_entrega_banca_v2(${lit(board)},${lit(v)},${lit(use)}) t`;
  denied(actor(specialist,delivery()),/BANCA_LEITURA_NAO_LIBERADA/);
  result(coordinator,`SELECT id FROM sgtca.configurar_liberacao_banca(${lit(board)},true,false,NULL,NULL,'Leitura sintética autorizada047')`);
  for(const id of [teacher,specialist,third]){const dto=JSON.parse(result(id,delivery()));assert.deepEqual(Object.keys(dto),fields);assert.equal(dto.id_versao,frozen);}
  denied(actor(student,delivery()),/BANCA_NAO_AUTORIZADA/);denied(actor(coordinator,delivery()),/BANCA_NAO_AUTORIZADA/);denied(actor(specialist,delivery('previa',version)),/BANCA_VERSAO_INVALIDA/);denied(actor(specialist,delivery('previa',earlier.id)),/BANCA_VERSAO_INVALIDA/);
  for(const use of [null,'preview'])denied(actor(specialist,delivery(use)),/BANCA_ENTREGA_ENTRADA_INVALIDA/);
  report.boardFixture={board,student,teacher,member:specialist,coordinator,project,version:frozen};
  report.http=await require('./official-delivery-v2-http.cjs')({query,database,lit,...report.boardFixture});
  result(coordinator,`SELECT id FROM sgtca.configurar_liberacao_banca(${lit(board)},false,false,NULL,NULL,'Revogação sintética leitura047')`);denied(actor(specialist,delivery()),/BANCA_LEITURA_NAO_LIBERADA/);
 });
 report.ok=true;
}
main().catch(error=>{report.ok=false;report.error=error.message;console.error(error.message);process.exitCode=1;}).finally(()=>{report.completedAt=new Date().toISOString();report.harnessSha256=createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');fs.writeFileSync(path.join(root,'.local-test-output/official-delivery-v2-sql.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({ok:report.ok,checks:report.checks.length,database}));});
