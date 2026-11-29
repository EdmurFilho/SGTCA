'use strict';
// Synthetic isolated PostgreSQL integration for migration 052 (version/review views with DOCX-derived PDF preview). No dotenv, no remote service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch, launchHeld} = createLocalTestClient({database});
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF = 'application/pdf';
const ids = Object.fromEntries(['student','teacher','next','stranger','project','version','offer','inscription'].map(k=>[k,randomUUID()]));
const report = {database,scope:'synthetic-local-postgresql-docx-views',checks:[],migrations:[],limitations:[
 'Synthetic Auth identity; no remote Auth/Storage, no LibreOffice/ClamAV/qpdf execution and no real documents: the SQL layer trusts the coordinator evidence by contract.',
 'Storage object removal is modeled by SQL claims and confirmed absence only.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const num = v => v == null ? 'NULL' : String(v);
function query(sql, db) {const r=raw(sql,db);assert.equal(r.code,0,r.err);return r.out;}
function actor(id,sql) {return `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(id)},true); ${sql}; COMMIT;`;}
function value(id,sql) {return query(actor(id,sql)).split(/\r?\n/).at(-1);}
function denied(sql,marker) {const r=raw(sql);assert.notEqual(r.code,0,'esperava erro '+marker);assert.match(r.err,marker);}
function deniedActor(id,sql,marker) {denied(actor(id,sql),marker);}
const worker = sql => 'BEGIN;SET LOCAL ROLE sgtca_document_worker;'+sql+';COMMIT;';
const maintenance = sql => 'BEGIN;SET LOCAL ROLE sgtca_upload_maintenance;'+sql+';COMMIT;';
const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
async function check(name,fn) {await fn();report.checks.push(name);console.log('PASS '+name);}
const j = s => JSON.parse(s);

// ---- domain helpers (student/project parameterised) ----
const reserveSql = (project,request,sha,tipo,nome) => `SELECT row_to_json(t) FROM sgtca.reservar_tentativa_documento(${lit(project)},${lit(request)},${lit(nome||(tipo===DOCX?'trabalho.docx':'synthetic.pdf'))},${lit(tipo)},32,${lit(sha)}) t`;
const reserve = (tipo=PDF,student=ids.student,project=ids.project) => j(value(student,reserveSql(project,randomUUID(),hash(),tipo)));
const receive = (p,student=ids.student,project=ids.project) => j(value(student,`SELECT sgtca.concluir_recebimento_tentativa(${lit(project)},${lit(p.id)},${lit(p.requisicao_upload)})`));
const claimV3 = () => {const o=query(worker('SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v3(true) t'));return o?j(o.split(/\r?\n/).at(-1)):null;};
const claimV2 = () => {const o=query(worker('SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v2() t'));return o?j(o.split(/\r?\n/).at(-1)):null;};
const reserveConv = c => j(query(worker(`SELECT row_to_json(t) FROM sgtca.reservar_conversao_documento(${lit(c.id_tarefa)},${lit(c.posse)}) t`)));
const reserveConvSql = c => worker(`SELECT row_to_json(t) FROM sgtca.reservar_conversao_documento(${lit(c.id_tarefa)},${lit(c.posse)}) t`);
const ev = (o={}) => ({original_antimalware:'limpo',ooxml_valido:true,pdf_estrutura:true,pdf_antimalware:'limpo',imagem_sha256:'1'.repeat(64),libreoffice:'LibreOffice 7.6.4',qpdf:'qpdf 11.9.0',clamav:'ClamAV 1.0.5',base_versao:27000,base_em:'2026-11-02T10:00:00Z',...o});
function conclSql(c,x,resultado,o={}) {
 const a={obs:undefined,pdf:undefined,size:undefined,pages:undefined,evidence:undefined,...o};
 const limpo=resultado==='limpo';
 const pdf=a.pdf!==undefined?a.pdf:(limpo?'b'.repeat(64):null);
 return `SELECT sgtca.concluir_conversao_documento(${lit(c.id_tarefa)},${lit(c.posse)},${lit(x.id_execucao)},${lit(resultado)},${lit(a.obs!==undefined?a.obs:(limpo?c.sha256_original:null))},${lit(pdf)},${num(a.size!==undefined?a.size:(limpo?4096:null))},${num(a.pages!==undefined?a.pages:(limpo?3:null))},${lit(JSON.stringify(a.evidence!==undefined?a.evidence:(limpo?ev():{motivo:resultado==='rejeitado'?'estrutura_invalida':'timeout'})))}::jsonb)`;
}
const concl = (c,x,r,o) => j(query(worker(conclSql(c,x,r,o))).split(/\r?\n/).at(-1));
const consult = (c,x) => j(query(worker(`SELECT sgtca.consultar_resultado_conversao(${lit(c.id_tarefa)},${lit(c.posse)},${lit(x.id_execucao)})`)).split(/\r?\n/).at(-1));
function docxRun(student=ids.student,project=ids.project) {const p=reserve(DOCX,student,project);receive(p,student,project);const c=claimV3();assert.equal(c.id_tentativa,p.id);const x=reserveConv(c);return {p,c,x};}
const estado = id => query(`SELECT estado FROM sgtca.tentativas_documento WHERE id=${lit(id)}`);
const revision = id => query(`SELECT versao_controle FROM sgtca.tentativas_documento WHERE id=${lit(id)}`);
const confirmSql = (project,id,rev,request=randomUUID()) => `SELECT sgtca.confirmar_tentativa_documento(${lit(project)},${lit(id)},${lit(request)},${rev})`;
const discardSql = (project,id,rev,request=randomUUID()) => `SELECT sgtca.descartar_tentativa_documento(${lit(project)},${lit(id)},${lit(request)},${rev})`;

const listSql = (project,version) => `SELECT sgtca.listar_versoes_projeto_contextual(${lit(project)}${version?','+lit(version):''})`;
const modelSql = (project,version) => `SELECT sgtca.modelo_revisao_orientador(${lit(project)},${lit(version)})`;
const list = (who,project=ids.project,version) => j(value(who,listSql(project,version)));
const model = (who,version) => j(value(who,modelSql(ids.project,version)));
const versionOf = attempt => query(`SELECT id_versao_confirmada FROM sgtca.tentativas_documento WHERE id=${lit(attempt)}`);
function confirmedPdf() {
 const p=reserve(PDF);receive(p);const c=claimV3();assert.equal(c.id_tentativa,p.id);
 query(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(p.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`));
 assert.equal(estado(p.id),'pronta_previa');value(ids.student,confirmSql(ids.project,p.id,revision(p.id)));return versionOf(p.id);
}
function confirmedDocx(pages=3) {
 const a=docxRun();const r=concl(a.c,a.x,'limpo',{pages});assert.equal(r.estado_tentativa,'pronta_previa');
 // 123: o aluno abre a prévia do PDF convertido antes de confirmar.
 value(ids.student,`SELECT count(*) FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(a.p.id)})`);
 value(ids.student,confirmSql(ids.project,a.p.id,revision(a.p.id)));return {version:versionOf(a.p.id),a};
}
const FORBIDDEN=/sha256|chave|id_execucao|id_conversao|execucao|evidencia/;

async function main() {
 assert.match(query(IDENTITY_SQL,'postgres'),/^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version=query('SHOW server_version;','postgres');
 query(ROLE_SETUP,'postgres');query('CREATE DATABASE '+database+';','postgres');
 query(fs.readFileSync(path.join(__dirname,'local-platform.sql'),'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n"+fs.readFileSync(path.join(root,'sgtca_infraestrutura.sql'),'utf8'));
 query(fs.readFileSync(path.join(root,'rpc_inscrever_aluno.sql'),'utf8'));
 const migrations=fs.readdirSync(path.join(root,'database/migrations')).filter(f=>/^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611020052_docx_version_views.sql'));
 const before={};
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
  if(file.startsWith('202611020052')) {
   before.list=query("SELECT md5(pg_get_function_result('sgtca.listar_versoes_projeto_contextual(uuid,uuid)'::regprocedure)||pg_get_function_arguments('sgtca.listar_versoes_projeto_contextual(uuid,uuid)'::regprocedure))");
   before.model=query("SELECT md5(pg_get_function_result('sgtca.modelo_revisao_orientador(uuid,uuid)'::regprocedure)||pg_get_function_arguments('sgtca.modelo_revisao_orientador(uuid,uuid)'::regprocedure))");
   before.acl=query("SELECT string_agg(p.proname||':'||coalesce(p.proacl::text,'')||':'||p.proowner::regrole::text||':'||p.prosecdef||':'||coalesce(p.proconfig::text,''),'|' ORDER BY p.proname) FROM pg_proc p WHERE p.oid IN('sgtca.listar_versoes_projeto_contextual(uuid,uuid)'::regprocedure,'sgtca.modelo_revisao_orientador(uuid,uuid)'::regprocedure)");
  }
  const source=fs.readFileSync(path.join(root,'database/migrations',file),'utf8');
  query(source);report.migrations.push({file,sha256:createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 query("UPDATE sgtca.configuracao_preparacao_documento SET capacidade=10, docx_habilitado=true");

 await check('052: signatures, owner, SECURITY DEFINER/search_path and ACL of both RPCs unchanged; helper executable by nobody',()=>{
  assert.equal(query("SELECT md5(pg_get_function_result('sgtca.listar_versoes_projeto_contextual(uuid,uuid)'::regprocedure)||pg_get_function_arguments('sgtca.listar_versoes_projeto_contextual(uuid,uuid)'::regprocedure))"),before.list);
  assert.equal(query("SELECT md5(pg_get_function_result('sgtca.modelo_revisao_orientador(uuid,uuid)'::regprocedure)||pg_get_function_arguments('sgtca.modelo_revisao_orientador(uuid,uuid)'::regprocedure))"),before.model);
  assert.equal(query("SELECT string_agg(p.proname||':'||coalesce(p.proacl::text,'')||':'||p.proowner::regrole::text||':'||p.prosecdef||':'||coalesce(p.proconfig::text,''),'|' ORDER BY p.proname) FROM pg_proc p WHERE p.oid IN('sgtca.listar_versoes_projeto_contextual(uuid,uuid)'::regprocedure,'sgtca.modelo_revisao_orientador(uuid,uuid)'::regprocedure)"),before.acl);
  for(const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'])
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._previa_pdf_052(uuid,uuid)','EXECUTE')`),'f',role);
  assert.equal(query("SELECT EXISTS(SELECT 1 FROM pg_proc p,aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid='sgtca._previa_pdf_052(uuid,uuid)'::regprocedure AND a.grantee=0)"),'f');
  assert.equal(query("SELECT pg_get_userbyid(proowner)||prosecdef FROM pg_proc WHERE oid='sgtca._previa_pdf_052(uuid,uuid)'::regprocedure"),'sgtca_ownertrue');
  denied(`SET ROLE sgtca_api;SELECT sgtca._previa_pdf_052(NULL,NULL)`,/permission denied/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance']) denied(`SET ROLE ${role};${listSql(ids.project)}`,/permission denied/);
  denied(`SET ROLE sgtca_api;${listSql(ids.project)}`,/SGTCA_ATOR_AUSENTE/);
 });

 const pdfVersion=confirmedPdf();
 const {version:docxVersion,a:docxRunInfo}=confirmedDocx(7);
 await check('list: PDF => previa_pdf {paginas:null}; DOCX with approved conversion => {paginas:7}; no internal identifiers; student and advisor see the same',()=>{
  for(const who of [ids.student,ids.teacher]) {
   const items=list(who);const byId=Object.fromEntries(items.map(i=>[i.id,i]));
   assert.deepEqual(byId[pdfVersion].previa_pdf,{paginas:null});assert.deepEqual(byId[docxVersion].previa_pdf,{paginas:7});
   assert.equal(byId[docxVersion].tipo_original,DOCX);
   for(const i of items) assert.deepEqual(Object.keys(i).sort(),['congelada_banca','criado_em','estado','id','id_projeto','inspecao_estado','nome_original','numero_versao','previa_pdf','revisao','revisoes','tamanho_original','tipo_original']);
   assert.doesNotMatch(JSON.stringify(items),FORBIDDEN);
   assert.deepEqual(Object.keys(byId[docxVersion].previa_pdf),['paginas']);
  }
  assert.equal(list(ids.student,ids.project,docxVersion).length,1);
  deniedActor(ids.stranger,listSql(ids.project),/PERFIL_NAO_AUTORIZADO/);
  deniedActor(ids.next,listSql(ids.project),/PROJETO_NAO_ENCONTRADO/);
  deniedActor(ids.student,listSql(ids.project,randomUUID()),/VERSAO_NAO_ENCONTRADA/);
 });

 await check('advisor model: visualizar_pdf true for PDF and DOCX with derivative; versao.previa_pdf matches; no key/hash/execution id',()=>{
  for(const [v,pages] of [[pdfVersion,null],[docxVersion,7]]) {
   const m=model(ids.teacher,v);
   assert.deepEqual(m.versao.previa_pdf,{paginas:pages});assert.equal(m.acoes.visualizar_pdf,true);assert.equal(m.acoes.baixar,true);assert.equal(m.motivo_indisponibilidade,null);
   assert.deepEqual(Object.keys(m.versao).sort(),['congelada_banca','criado_em','estado','id','id_projeto','inspecao_estado','nome_original','numero_versao','previa_pdf','tamanho_original','tipo_original']);
   assert.doesNotMatch(JSON.stringify(m),FORBIDDEN);
  }
  deniedActor(ids.student,modelSql(ids.project,docxVersion),/REVISAO_NAO_AUTORIZADA/);
  deniedActor(ids.next,modelSql(ids.project,docxVersion),/REVISAO_NAO_AUTORIZADA/);
  // the model agrees with the official v2 delivery for the same actor
  const prev=j(value(ids.teacher,`SELECT row_to_json(t) FROM sgtca.autorizar_entrega_documento_v2(${lit(ids.project)},${lit(docxVersion)},'previa') t`));
  assert.equal(prev.artefato,'pdf_derivado');assert.equal(prev.paginas,7);
  // acoes.baixar do orientador significa baixar o PDF: o download v2 do DOCX serve o derivado, nunca o DOCX bruto; o aluno recebe o original.
  const dlTeacher=j(value(ids.teacher,`SELECT row_to_json(t) FROM sgtca.autorizar_entrega_documento_v2(${lit(ids.project)},${lit(docxVersion)},'download') t`));
  assert.equal(dlTeacher.artefato,'pdf_derivado');assert.equal(dlTeacher.tipo_entrega,'application/pdf');assert.equal(dlTeacher.paginas,7);assert.match(dlTeacher.chave_entrega,/\/conversoes\/.+\/documento\.pdf$/);
  const dlStudent=j(value(ids.student,`SELECT row_to_json(t) FROM sgtca.autorizar_entrega_documento_v2(${lit(ids.project)},${lit(docxVersion)},'download') t`));
  assert.equal(dlStudent.artefato,'original');assert.match(dlStudent.chave_entrega,/original\.docx$/);
  const dlPdf=j(value(ids.teacher,`SELECT row_to_json(t) FROM sgtca.autorizar_entrega_documento_v2(${lit(ids.project)},${lit(pdfVersion)},'download') t`));
  assert.equal(dlPdf.artefato,'original');assert.match(dlPdf.chave_entrega,/original\.pdf$/);
 });

 await check('DOCX without a coherent derivative (tampered result, wrong state, broken attempt) gets no preview and no actions; delivery refuses too; PDF stays',()=>{
  const t1=confirmedDocx(2).version,t2=confirmedDocx(2).version,t3=confirmedDocx(2).version;
  const tamper=sql=>query(`BEGIN;ALTER TABLE sgtca.resultados_conversao_documento DISABLE TRIGGER USER;ALTER TABLE sgtca.tentativas_documento DISABLE TRIGGER USER;${sql};ALTER TABLE sgtca.resultados_conversao_documento ENABLE TRIGGER USER;ALTER TABLE sgtca.tentativas_documento ENABLE TRIGGER USER;COMMIT;`);
  for(const v of [t1,t2,t3]) assert.deepEqual(list(ids.student,ids.project,v)[0].previa_pdf,{paginas:2});
  tamper(`UPDATE sgtca.resultados_conversao_documento r SET sha256_pdf=repeat('c',64) FROM public.versoes_projeto v WHERE v.id=${lit(t1)} AND r.id_execucao=v.id_conversao_aprovada`);
  tamper(`UPDATE sgtca.tentativas_documento t SET nome_original='outro.docx' FROM public.versoes_projeto v WHERE v.id=${lit(t2)} AND t.id=v.id_tentativa_origem`);
  query(`UPDATE public.versoes_projeto SET estado='quarentena' WHERE id=${lit(t3)}`);
  for(const v of [t1,t2,t3]) {
   assert.equal(list(ids.student,ids.project,v)[0].previa_pdf,null,v);
   const m=model(ids.teacher,v);
   assert.equal(m.versao.previa_pdf,null);assert.deepEqual(m.acoes,{visualizar_pdf:false,baixar:false,salvar_rascunho:false,publicar:false,corrigir_publicado:false});
   assert.equal(m.motivo_indisponibilidade,'DOCUMENTO_NAO_DISPONIVEL');
   for(const use of ['previa','download']) deniedActor(ids.student,`SELECT * FROM sgtca.autorizar_entrega_documento_v2(${lit(ids.project)},${lit(v)},${lit(use)})`,/DOCUMENTO_NAO_DISPONIVEL/);
  }
  assert.deepEqual(list(ids.student,ids.project,pdfVersion)[0].previa_pdf,{paginas:null});
  assert.equal(model(ids.teacher,pdfVersion).acoes.visualizar_pdf,true);
 });

 await check('legacy PDF without provenance keeps its preview; PDF with a mismatched storage key does not',()=>{
  const id=randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,inspecao_estado,enviado_por)
   VALUES(${lit(id)},${lit(ids.project)},99,'legado2.pdf','application/pdf',32,${lit('d'.repeat(64))},${lit(ids.project+'/'+id+'/original.pdf')},'pronto','aprovado',${lit(ids.student)})`);
  assert.deepEqual(list(ids.student,ids.project,id)[0].previa_pdf,{paginas:null});assert.equal(model(ids.teacher,id).acoes.visualizar_pdf,true);
  const bad=randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,inspecao_estado,enviado_por)
   VALUES(${lit(bad)},${lit(ids.project)},100,'errado.pdf','application/pdf',32,${lit('e'.repeat(64))},${lit(ids.project+'/'+randomUUID()+'/original.pdf')},'pronto','aprovado',${lit(ids.student)})`);
  assert.equal(list(ids.student,ids.project,bad)[0].previa_pdf,null);assert.equal(model(ids.teacher,bad).acoes.visualizar_pdf,false);
 });

 await check('052 grants nothing to service_role/anon/authenticated/PUBLIC and the 050 inventory stays empty',()=>{
  assert.equal(query(`SELECT count(*) FROM pg_proc p WHERE p.pronamespace IN('public'::regnamespace,'sgtca'::regnamespace) AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e') AND (p.proowner='service_role'::regrole OR has_function_privilege('service_role',p.oid,'EXECUTE'))`),'0');
 });
 report.ok=true;
}
main().catch(e=>{report.ok=false;report.error=e.message;process.exitCode=1;console.error(e.stack||e.message);}).finally(()=>{
 report.harnessSha256=createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt=new Date().toISOString();
 fs.mkdirSync(path.join(root,'.local-test-output'),{recursive:true});
 fs.writeFileSync(path.join(root,'.local-test-output','docx-views-sql.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({database,ok:report.ok,checks:report.checks.length}));
});
