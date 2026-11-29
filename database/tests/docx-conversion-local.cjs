'use strict';
// Synthetic isolated PostgreSQL integration for migration 051 (DOCX conversion SQL layer). No dotenv, no remote service.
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
const report = {database,scope:'synthetic-local-postgresql-docx-conversion-sql',checks:[],migrations:[],limitations:[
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
function discard(id,student=ids.student,project=ids.project) {return j(value(student,discardSql(project,id,revision(id))));}
function approvedDocx(student=ids.student,project=ids.project,o={}) {const a=docxRun(student,project);const r=concl(a.c,a.x,'limpo',o);assert.equal(r.estado_tentativa,'pronta_previa');return a;}
// 123: a confirmação do DOCX exige que o próprio aluno tenha aberto a prévia v2 do PDF convertido depois de pronto.
const seePreview = (id,student=ids.student,project=ids.project) => value(student,`SELECT count(*) FROM sgtca.autorizar_previa_tentativa_v2(${lit(project)},${lit(id)})`);
function confirmDocx(a,student=ids.student,project=ids.project) {seePreview(a.p.id,student,project);return j(value(student,confirmSql(project,a.p.id,revision(a.p.id))));}
const delivery = (v2,project,version,use) => `SELECT row_to_json(t) FROM sgtca.autorizar_entrega_documento_v2(${lit(project)},${lit(version)},${lit(use)}) t`;
const fields = ['schema','id_projeto','id_versao','id_tentativa','id_execucao','artefato','nome_entrega','tipo_entrega','tamanho_entrega','chave_entrega','sha256_entrega','paginas'];
function expire(id) {query(`BEGIN;ALTER TABLE sgtca.tentativas_documento DISABLE TRIGGER identidade_tentativa;UPDATE sgtca.tentativas_documento SET expira_em=clock_timestamp()-interval '1 second' WHERE id=${lit(id)};ALTER TABLE sgtca.tentativas_documento ENABLE TRIGGER identidade_tentativa;COMMIT;`);}
function freeLease() {query(`UPDATE sgtca.tarefas_inspecao_documento SET posse_ate=clock_timestamp()-interval '1 second' WHERE estado='em_execucao'`);}
function snapshot(tables) {return tables.map(t=>query(`SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]') FROM ${t} x`));}

async function main() {
 assert.match(query(IDENTITY_SQL,'postgres'),/^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version=query('SHOW server_version;','postgres');
 query(ROLE_SETUP,'postgres');query('CREATE DATABASE '+database+';','postgres');
 query(fs.readFileSync(path.join(__dirname,'local-platform.sql'),'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n"+fs.readFileSync(path.join(root,'sgtca_infraestrutura.sql'),'utf8'));
 query(fs.readFileSync(path.join(root,'rpc_inscrever_aluno.sql'),'utf8'));
 const migrations=fs.readdirSync(path.join(root,'database/migrations')).filter(f=>/^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611020051_docx_conversion_integration.sql'));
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
   const claim=j(query('SET ROLE sgtca_document_worker;SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento() t;'));
   query(`SET ROLE sgtca_document_worker;SELECT sgtca.concluir_inspecao_documento(${lit(claim.id_tarefa)},${lit(claim.posse)},'limpo',${lit('a'.repeat(64))},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}');`);
  }
  if(file.startsWith('202611020051')) {
   report.legacyBefore051=snapshot(['public.versoes_projeto','sgtca.resultados_inspecao_documento','sgtca.tarefas_inspecao_documento']).map(s=>s.replace(/, "(chave_pdf|id_tentativa_origem|id_tentativa)": null/g,''));
   report.v2SignatureBefore=query("SELECT pg_get_function_result('sgtca.reivindicar_inspecao_documento_v2()'::regprocedure)");
   query(`UPDATE public.versoes_projeto SET chave_pdf='legado/fabricado.pdf' WHERE id=${lit(ids.version)}`);
   report.legacyId=ids.version;
   report.v2BodyBefore=query("SELECT md5(prosrc) FROM pg_proc WHERE oid='sgtca.reivindicar_inspecao_documento_v2()'::regprocedure");
  }
  const source=fs.readFileSync(path.join(root,'database/migrations',file),'utf8');
  query(source);report.migrations.push({file,sha256:createHash('sha256').update(source).digest('hex')});
  if(file.startsWith('202611020051')){
   assert.equal(query(`SELECT chave_pdf IS NULL FROM public.versoes_projeto WHERE id=${lit(report.legacyId)}`),'t');
   assert.equal(query(`SELECT chave_pdf_legada FROM sgtca.versoes_pdf_legado WHERE id_versao=${lit(report.legacyId)}`),'legado/fabricado.pdf');
   assert.equal(query("SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='versao.pdf_legado_classificada'"),'1');
   assert.throws(()=>query(`UPDATE sgtca.versoes_pdf_legado SET chave_pdf_legada='x'`));
   report.legacyChavePdf='classified-preserved-audited';
  }
 }
 query("UPDATE sgtca.configuracao_preparacao_documento SET capacidade=10");

 await check('051 applied; legacy rows, v2 claim signature and PDF defaults preserved; DOCX flag defaults to off',()=>{
  const after=snapshot(['public.versoes_projeto','sgtca.resultados_inspecao_documento','sgtca.tarefas_inspecao_documento']).map(s=>s.replace(/, "(chave_pdf|sha256_pdf|tamanho_pdf|paginas_pdf|id_conversao_aprovada|id_tentativa_origem|id_tentativa)": null/g,''));
  assert.deepEqual(after,report.legacyBefore051.map(s=>s));
  assert.equal(query("SELECT pg_get_function_result('sgtca.reivindicar_inspecao_documento_v2()'::regprocedure)"),report.v2SignatureBefore);
  assert.notEqual(query("SELECT md5(prosrc) FROM pg_proc WHERE oid='sgtca.reivindicar_inspecao_documento_v2()'::regprocedure"),report.v2BodyBefore,'v2 passa a pular DOCX');
  assert.equal(query('SELECT docx_habilitado FROM sgtca.configuracao_preparacao_documento'),'f');
 });

 await check('flag off refuses DOCX and the PDF path is unchanged',()=>{
  const before=query('SELECT count(*) FROM sgtca.tentativas_documento');
  deniedActor(ids.student,reserveSql(ids.project,randomUUID(),hash(),DOCX),/TENTATIVA_DOCX_DESABILITADO/);
  assert.equal(query('SELECT count(*) FROM sgtca.tentativas_documento'),before);
  deniedActor(ids.student,reserveSql(ids.project,randomUUID(),hash(),'application/msword'),/TENTATIVA_INVALIDA/);
  const p=reserve(PDF);assert.equal(p.tipo_original,PDF);assert.equal(p.chave_original,`${ids.project}/${p.id}/original.pdf`);assert.equal(p.id_conversao_aprovada,null);
  const dto=receive(p);assert.equal(dto.estado,'quarentena');assert.equal(dto.previa,null);assert.equal(dto.tipo_original,PDF);
  // PDF finish through the unchanged PDF RPC path, claimed with the v3 claim (120s lease).
  const c=claimV3();assert.equal(c.id_tentativa,p.id);assert.equal(c.tipo_original,PDF);assert.equal(Number(c.tamanho_original),32);
  assert.equal(query(`SELECT extract(epoch FROM posse_ate-atualizada_em)::int FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(c.id_tarefa)}`),'120');
  query(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(p.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`));
  assert.equal(estado(p.id),'pronta_previa');
  const dto2=j(value(ids.student,`SELECT sgtca.modelo_tentativas_documento(${lit(ids.project)})`)).itens.find(x=>x.id===p.id);
  assert.deepEqual(dto2.previa,{tipo:PDF,paginas:null});assert.equal(dto2.acoes.visualizar_previa,true);
  report.pdfDirect=p;
 });

 query("UPDATE sgtca.configuracao_preparacao_documento SET docx_habilitado=true");
 await check('flag on accepts DOCX with original.docx key; replay idempotent; MIME/key mismatch and edits are refused by the database',()=>{
  const request=randomUUID(),sha=hash();
  const p=j(value(ids.student,reserveSql(ids.project,request,sha,DOCX)));
  assert.equal(p.tipo_original,DOCX);assert.equal(p.chave_original,`${ids.project}/${p.id}/original.docx`);assert.equal(p.id_conversao_aprovada,null);
  assert.equal(j(value(ids.student,reserveSql(ids.project,request,sha,DOCX))).id,p.id);
  deniedActor(ids.student,reserveSql(ids.project,request,sha,PDF),/TENTATIVA_REQUISICAO_CONFLITANTE/);
  const ins=(tipo,key)=>`INSERT INTO sgtca.tentativas_documento(id,id_projeto,id_aluno,requisicao_upload,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,receber_ate,expira_em,limpeza_nao_antes) VALUES(${lit(randomUUID())},${lit(ids.project)},${lit(ids.student)},${lit(randomUUID())},'x',${lit(tipo)},32,${lit(hash())},${lit(key)},'recebendo',clock_timestamp()+interval '1 hour',clock_timestamp()+interval '2 hours',clock_timestamp())`;
  const idv=randomUUID();
  denied(ins(DOCX,`${ids.project}/${idv}/original.pdf`),/check constraint/);
  denied(ins(PDF,`${ids.project}/${idv}/original.docx`),/check constraint/);
  denied(ins('application/msword',`${ids.project}/${idv}/original.doc`),/check constraint/);
  denied(`UPDATE sgtca.tentativas_documento SET tipo_original=${lit(PDF)} WHERE id=${lit(p.id)}`,/TENTATIVA_IMUTAVEL|check constraint/);
  denied(`UPDATE sgtca.tentativas_documento SET id_conversao_aprovada=${lit(randomUUID())} WHERE id=${lit(p.id)}`,/foreign key|TENTATIVA_IMUTAVEL/);
  discard(p.id);
 });

 await check('claim v3: DOCX lease 300s/type/size/deadline; PDF 120s; v2 signature unchanged; roles',()=>{
  const p=reserve(DOCX);receive(p);
  // worker without a usable converter: DOCX is not claimed, no attempt is spent, however many cycles run
  for(let i=0;i<4;i++){assert.equal(query(worker('SELECT count(*) FROM sgtca.reivindicar_inspecao_documento_v3(false)')),'0');}
  assert.equal(query(`SELECT estado||'|'||tentativas FROM sgtca.tarefas_inspecao_documento WHERE id_tentativa=${lit(p.id)}`),'pendente|0');
  assert.equal(estado(p.id),'quarentena');
  denied(worker('SELECT * FROM sgtca.reivindicar_inspecao_documento_v3(NULL)'),/CLAIM_PARAMETRO_INVALIDO/);
  const c=claimV3();assert.equal(c.id_tentativa,p.id);assert.equal(c.tipo_original,DOCX);assert.equal(Number(c.tamanho_original),32);assert.equal(c.chave_original,p.chave_original);
  assert.deepEqual(Object.keys(c).sort(),['chave_original','id_tarefa','id_tentativa','id_versao','posse','posse_ate','prazo_execucao','sha256_original','tamanho_original','tentativa','tipo_original']);
  assert.equal(query(`SELECT extract(epoch FROM posse_ate-atualizada_em)::int||'|'||extract(epoch FROM ${lit(c.prazo_execucao)}::timestamptz-atualizada_em)::int FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(c.id_tarefa)}`),'300|240');
  assert.equal(claimV3(),null);
  freeLease();
  denied(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(p.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`),/POSSE_INSPECAO_INVALIDA/);
  query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id=${lit(c.id_tarefa)}`);
  discard(p.id);
 });


 await check('P1: claim v2 never takes DOCX and does not block the PDF queue; a short (v2-style) posse cannot reserve a conversion; write window enforced',()=>{
  const d=reserve(DOCX);receive(d);const p=reserve(PDF);receive(p);
  const c=claimV2();assert.equal(c.id_tentativa,p.id);assert.equal(c.tipo_original,PDF);
  query(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(p.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`));
  assert.equal(claimV2(),null);
  assert.equal(query(`SELECT estado||'|'||tentativas FROM sgtca.tarefas_inspecao_documento WHERE id_tentativa=${lit(d.id)}`),'pendente|0');
  discard(p.id);
  const c3=claimV3();assert.equal(c3.id_tentativa,d.id);
  query(`UPDATE sgtca.tarefas_inspecao_documento SET posse_ate=atualizada_em+interval '120 seconds' WHERE id=${lit(c3.id_tarefa)}`);
  denied(reserveConvSql(c3),/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(query(`SELECT count(*) FROM sgtca.execucoes_conversao_documento WHERE id_tarefa=${lit(c3.id_tarefa)}`),'0');
  discard(d.id);
  // write window: posse still valid but execution.escrever_ate elapsed
  const a=docxRun();
  query(`BEGIN;ALTER TABLE sgtca.execucoes_conversao_documento DISABLE TRIGGER execucao_conversao_imutavel;UPDATE sgtca.execucoes_conversao_documento SET escrever_ate=clock_timestamp()-interval '1 second' WHERE id=${lit(a.x.id_execucao)};ALTER TABLE sgtca.execucoes_conversao_documento ENABLE TRIGGER execucao_conversao_imutavel;COMMIT;`);
  assert.equal(query(`SELECT posse_ate>clock_timestamp() FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(a.c.id_tarefa)}`),'t');
  denied(worker(conclSql(a.c,a.x,'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  denied(reserveConvSql(a.c),/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(consult(a.c,a.x).situacao,'invalidada');assert.equal(estado(a.p.id),'quarentena');
  discard(a.p.id);
 });

 await check('reservation: replay returns the same execution without extending the lease; new posse creates a new execution; old finish denied',()=>{
  const p=reserve(DOCX);receive(p);const c=claimV3();assert.equal(c.id_tentativa,p.id);
  const x=reserveConv(c);
  assert.deepEqual(Object.keys(x).sort(),['chave_original','chave_pdf','escrever_ate','id_execucao','id_projeto','id_tentativa','sha256_original','tamanho_original']);
  assert.equal(x.id_tentativa,p.id);assert.equal(x.id_projeto,ids.project);assert.equal(x.chave_original,p.chave_original);assert.equal(x.sha256_original,p.sha256_original);
  assert.equal(x.chave_pdf,`${ids.project}/${p.id}/conversoes/${x.id_execucao}/documento.pdf`);
  assert.equal(new Date(x.escrever_ate).getTime(),new Date(c.posse_ate).getTime());
  const again=reserveConv(c);assert.deepEqual(again,x);
  assert.equal(query(`SELECT count(*) FROM sgtca.execucoes_conversao_documento WHERE id_tarefa=${lit(c.id_tarefa)}`),'1');
  assert.equal(query(`SELECT posse_ate=${lit(c.posse_ate)}::timestamptz FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(c.id_tarefa)}`),'t');
  // lease expires: task goes back to pending, next claim has a new posse, new reservation = new execution, old one abandoned.
  freeLease();
  const c2=claimV3();assert.equal(c2.id_tarefa,c.id_tarefa);assert.notEqual(c2.posse,c.posse);assert.equal(c2.tentativa,2);
  assert.equal(query(`SELECT estado FROM sgtca.execucoes_conversao_documento WHERE id=${lit(x.id_execucao)}`),'abandonada');
  denied(reserveConvSql(c),/POSSE_CONVERSAO_INVALIDA/);
  const x2=reserveConv(c2);assert.notEqual(x2.id_execucao,x.id_execucao);assert.notEqual(x2.chave_pdf,x.chave_pdf);
  // old posse x old execution cannot finish; new one cannot be finished with the old posse/execution pair
  denied(worker(conclSql(c,x,'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  denied(worker(conclSql(c2,x,'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(consult(c,x).situacao,'invalidada');assert.equal(consult(c2,x2).situacao,'pendente');
  assert.equal(estado(p.id),'quarentena');
  report.raceFixture={old:x,fresh:x2,c2};
  // finish with the new posse works; the old posse remains useless afterwards
  const r=concl(c2,x2,'limpo');assert.equal(r.resultado,'limpo');
  denied(worker(conclSql(c,x,'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(query(`SELECT estado FROM sgtca.execucoes_conversao_documento WHERE id=${lit(x2.id_execucao)}`),'aprovada');
  discard(p.id);
 });

 await check('concurrent old-posse finish x new-posse claim: only the current posse can conclude',async()=>{
  const p=reserve(DOCX);receive(p);const c=claimV3();const x=reserveConv(c);
  freeLease();
  query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id=${lit(c.id_tarefa)}`);
  const held=launchHeld(`SELECT pg_advisory_xact_lock(746239010101::bigint)`,'docx_race_hold');await held.ready();
  const oldFinish=launch(worker(conclSql(c,x,'limpo')),'docx_old_finish');
  await new Promise(r=>setTimeout(r,150));
  const newClaim=launch(worker('SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v3(true) t'),'docx_new_claim');
  held.finish(true);await held.done;
  const [a,b]=await Promise.all([oldFinish,newClaim]);
  assert.equal(b.code,0,b.err);
  assert.notEqual(a.code,0);assert.match(a.err,/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(estado(p.id),'quarentena');
  const c2=j(b.out.split(/\r?\n/).at(-1));assert.equal(c2.id_tentativa,p.id);assert.notEqual(c2.posse,c.posse);
  discard(p.id);
 });

 await check('concluir: invalid evidence/arguments are refused without side effects',()=>{
  const a=docxRun();
  const before=snapshot(['sgtca.tentativas_documento','sgtca.tarefas_inspecao_documento','sgtca.execucoes_conversao_documento','sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento']);
  const bad=[
   ['chave extra',{evidence:ev({extra:1})}],
   ['chave ausente',{evidence:(()=>{const e=ev();delete e.qpdf;return e;})()}],
   ['NULL em chave',{evidence:ev({clamav:null})}],
   ['original_antimalware errado',{evidence:ev({original_antimalware:'infectado'})}],
   ['ooxml_valido false',{evidence:ev({ooxml_valido:false})}],
   ['pdf_estrutura string',{evidence:ev({pdf_estrutura:'true'})}],
   ['pdf_antimalware errado',{evidence:ev({pdf_antimalware:'erro'})}],
   ['imagem curta',{evidence:ev({imagem_sha256:'abc'})}],
   ['imagem maiuscula',{evidence:ev({imagem_sha256:'A'.repeat(64)})}],
   ['versao vazia',{evidence:ev({libreoffice:''})}],
   ['versao longa',{evidence:ev({qpdf:'x'.repeat(81)})}],
   ['versao com controle',{evidence:ev({clamav:'a\tb'})}],
   ['base_versao zero',{evidence:ev({base_versao:0})}],
   ['base_versao string',{evidence:ev({base_versao:'12'})}],
   ['base_versao fracionario',{evidence:ev({base_versao:1.5})}],
   ['base_em sem Z',{evidence:ev({base_em:'2026-11-02T10:00:00+00:00'})}],
   ['base_em invalida',{evidence:ev({base_em:'2026-13-45T10:00:00Z'})}],
   ['evidencia grande',{evidence:ev({libreoffice:'x'.repeat(2100)})}],
   ['hash original trocado',{obs:hash()}],
   ['hash original ausente',{obs:null}],
   ['hash pdf ausente',{pdf:null}],
   ['hash pdf invalido',{pdf:'B'.repeat(64)}],
   ['tamanho zero',{size:0}],
   ['tamanho acima do limite',{size:15728641}],
   ['tamanho ausente',{size:null}],
   ['paginas zero',{pages:0}],
   ['paginas acima do limite',{pages:301}],
   ['paginas ausente',{pages:null}],
   ['evidencia nao objeto',{evidence:[1]}],
  ];
  for(const [name,o] of bad) denied(worker(conclSql(a.c,a.x,'limpo',o)),/CONVERSAO_RESULTADO_INVALIDO/);
  const failBad=[
   ['motivo fora da allowlist (rejeitado)',['rejeitado',{evidence:{motivo:'timeout'}}]],
   ['motivo fora da allowlist (transitoria)',['falha_transitoria',{evidence:{motivo:'malware'}}]],
   ['motivo inexistente',['rejeitado',{evidence:{motivo:'qualquer'}}]],
   ['chave extra na falha',['rejeitado',{evidence:{motivo:'malware',x:1}}]],
   ['falha sem motivo',['rejeitado',{evidence:{}}]],
   ['falha com hash pdf',['rejeitado',{pdf:'b'.repeat(64)}]],
   ['falha com tamanho',['falha_transitoria',{size:10}]],
   ['falha com paginas',['falha_transitoria',{pages:1}]],
   ['falha com evidencia completa',['rejeitado',{evidence:ev()}]],
   ['hash_divergente sem hash observado',['rejeitado',{evidence:{motivo:'hash_divergente'}}]],
   ['hash_divergente com hash igual',['rejeitado',{obs:a.c.sha256_original,evidence:{motivo:'hash_divergente'}}]],
  ];
  for(const [name,[r,o]] of failBad) denied(worker(conclSql(a.c,a.x,r,o)),/CONVERSAO_RESULTADO_INVALIDO/);
  denied(worker(conclSql(a.c,a.x,'aprovado')),/CONVERSAO_RESULTADO_INVALIDO/);
  denied(worker(`SELECT sgtca.concluir_conversao_documento(NULL,${lit(a.c.posse)},${lit(a.x.id_execucao)},'limpo',NULL,NULL,NULL,NULL,'{}')`),/CONVERSAO_RESULTADO_INVALIDO/);
  assert.deepEqual(snapshot(['sgtca.tentativas_documento','sgtca.tarefas_inspecao_documento','sgtca.execucoes_conversao_documento','sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento']),before);
  assert.equal(estado(a.p.id),'quarentena');
  report.invalidCases=bad.length+failBad.length+2;
  // wrong identities
  denied(worker(conclSql({...a.c,posse:randomUUID()},a.x,'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  denied(worker(conclSql({...a.c,id_tarefa:randomUUID()},a.x,'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  denied(worker(conclSql(a.c,{id_execucao:randomUUID()},'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  discard(a.p.id);
 });

 await check('concluir limpo: atomic success, exact return, replay idempotent, different payload conflicts, consult after commit',()=>{
  const a=docxRun();
  const r=concl(a.c,a.x,'limpo');
  assert.deepEqual(Object.keys(r).sort(),['estado_tentativa','id_execucao','id_tentativa','replay','resultado']);
  assert.deepEqual(r,{id_execucao:a.x.id_execucao,id_tentativa:a.p.id,resultado:'limpo',replay:false,estado_tentativa:'pronta_previa'});
  assert.equal(query(`SELECT t.estado||'|'||e.estado||'|'||(p.id_conversao_aprovada=e.id)::text||'|'||r.tamanho_pdf||'|'||r.paginas_pdf||'|'||r.sha256_pdf FROM sgtca.tentativas_documento p JOIN sgtca.execucoes_conversao_documento e ON e.id_tentativa=p.id JOIN sgtca.tarefas_inspecao_documento t ON t.id=e.id_tarefa JOIN sgtca.resultados_conversao_documento r ON r.id_execucao=e.id WHERE p.id=${lit(a.p.id)}`),`concluida|aprovada|true|4096|3|${'b'.repeat(64)}`);
  assert.equal(query(`SELECT estado FROM sgtca.tentativas_documento WHERE id=${lit(a.p.id)}`),'pronta_previa');
  assert.equal(query(`SELECT count(*) FROM sgtca.conclusoes_conversao_documento WHERE id_execucao=${lit(a.x.id_execucao)}`),'1');
  const countsBefore=snapshot(['sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento','sgtca.eventos_auditoria']);
  const again=concl(a.c,a.x,'limpo');assert.deepEqual(again,{...r,replay:true});
  assert.deepEqual(snapshot(['sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento','sgtca.eventos_auditoria']),countsBefore);
  for(const o of [{pdf:'c'.repeat(64)},{size:5000},{pages:4},{evidence:ev({qpdf:'qpdf 12.0'})}]) denied(worker(conclSql(a.c,a.x,'limpo',o)),/CONVERSAO_REQUISICAO_CONFLITANTE/);
  denied(worker(conclSql(a.c,a.x,'rejeitado')),/CONVERSAO_REQUISICAO_CONFLITANTE/);
  const q=consult(a.c,a.x);
  assert.deepEqual(q,{id_execucao:a.x.id_execucao,id_tentativa:a.p.id,situacao:'concluida',resultado:'limpo',estado_tentativa:'pronta_previa'});
  assert.deepEqual(Object.keys(q).sort(),['estado_tentativa','id_execucao','id_tentativa','resultado','situacao']);
  assert.equal(JSON.stringify(q).includes(a.x.chave_pdf),false);
  // later discard: replay/consult report current state and never reopen availability
  discard(a.p.id);
  assert.equal(concl(a.c,a.x,'limpo').estado_tentativa,'descartada');assert.equal(consult(a.c,a.x).estado_tentativa,'descartada');
  assert.equal(consult(a.c,a.x).situacao,'concluida');
  denied(worker(`SELECT * FROM sgtca.consultar_resultado_conversao(${lit(a.c.id_tarefa)},${lit(randomUUID())},${lit(a.x.id_execucao)})`),/POSSE_CONVERSAO_INVALIDA/);
  denied(worker(`SELECT * FROM sgtca.consultar_resultado_conversao(NULL,NULL,NULL)`),/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(consult(a.c,a.x).resultado,'limpo');
 });

 await check('concluir rejected / transient: rejection is terminal; transient retries then falha_processamento; ledger keeps history',()=>{
  const a=docxRun();
  const r=concl(a.c,a.x,'rejeitado',{evidence:{motivo:'conteudo_ativo'}});
  assert.deepEqual(r,{id_execucao:a.x.id_execucao,id_tentativa:a.p.id,resultado:'rejeitado',replay:false,estado_tentativa:'rejeitada'});
  assert.equal(query(`SELECT e.estado||'|'||t.estado||'|'||(SELECT count(*) FROM sgtca.resultados_conversao_documento WHERE id_execucao=e.id) FROM sgtca.execucoes_conversao_documento e JOIN sgtca.tarefas_inspecao_documento t ON t.id=e.id_tarefa WHERE e.id=${lit(a.x.id_execucao)}`),'abandonada|concluida|0');
  assert.equal(concl(a.c,a.x,'rejeitado',{evidence:{motivo:'conteudo_ativo'}}).replay,true);
  assert.equal(query(`SELECT motivo FROM sgtca.conclusoes_conversao_documento WHERE id_execucao=${lit(a.x.id_execucao)}`),'conteudo_ativo');
  assert.equal(consult(a.c,a.x).resultado,'rejeitado');
  deniedActor(ids.student,`SELECT * FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(a.p.id)})`,/TENTATIVA_BLOQUEADA/);
  discard(a.p.id);
  // hash divergence is a documented rejection
  const h=docxRun();
  assert.equal(concl(h.c,h.x,'rejeitado',{obs:hash(),evidence:{motivo:'hash_divergente'}}).estado_tentativa,'rejeitada');discard(h.p.id);
  // transient: 3 executions, each with a distinct posse and execution; third marks falha_processamento
  const p=reserve(DOCX);receive(p);let first;
  for(let i=1;i<=3;i++){
   const c=claimV3();assert.equal(c.id_tentativa,p.id);assert.equal(c.tentativa,i);const x=reserveConv(c);if(i===1)first=x;
   const t=concl(c,x,'falha_transitoria',{evidence:{motivo:i===1?'conversor_indisponivel':'timeout'}});
   assert.equal(t.resultado,'falha_transitoria');assert.equal(t.estado_tentativa,i<3?'quarentena':'falha_processamento');
   assert.equal(query(`SELECT estado FROM sgtca.execucoes_conversao_documento WHERE id=${lit(x.id_execucao)}`),'abandonada');
   assert.equal(query(`SELECT estado FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(c.id_tarefa)}`),i<3?'pendente':'falhou');
   if(i<3)query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id=${lit(c.id_tarefa)}`);
  }
  assert.equal(query(`SELECT count(*) FROM sgtca.execucoes_conversao_documento WHERE id_tentativa=${lit(p.id)}`),'3');
  assert.equal(query(`SELECT count(*) FROM sgtca.conclusoes_conversao_documento WHERE id_tentativa=${lit(p.id)}`),'3');
  assert.equal(query(`SELECT count(*) FROM sgtca.resultados_inspecao_documento WHERE id_tentativa=${lit(p.id)}`),'0');
  assert.equal(claimV3(),null);
  const dto=j(value(ids.student,`SELECT sgtca.modelo_tentativas_documento(${lit(ids.project)})`)).itens.find(x=>x.id===p.id);
  assert.equal(dto.estado,'falha_processamento');assert.equal(dto.acoes.visualizar_previa,false);assert.equal(dto.previa,null);
  discard(p.id);
  assert.ok(first);
 });

 await check('PDF concluir_inspecao_documento cannot approve (or reject) a DOCX attempt and does not touch it',()=>{
  const a=docxRun();
  const before=snapshot(['sgtca.tentativas_documento','sgtca.tarefas_inspecao_documento','sgtca.resultados_inspecao_documento']);
  for(const [res,sha,e] of [['limpo',a.p.sha256_original,'{"estrutura_pdf":true,"antimalware":"limpo"}'],['rejeitado',a.p.sha256_original,'{"motivo":"malware"}'],['falha_transitoria','NULL','{"motivo":"timeout"}']])
   denied(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(a.c.id_tarefa)},${lit(a.c.posse)},${lit(res)},${sha==='NULL'?'NULL':lit(sha)},'ScannerLocal','1',${lit(e)})`),/POSSE_INSPECAO_INVALIDA/);
  assert.deepEqual(snapshot(['sgtca.tentativas_documento','sgtca.tarefas_inspecao_documento','sgtca.resultados_inspecao_documento']),before);
  assert.equal(estado(a.p.id),'quarentena');
  discard(a.p.id);
  // and DOCX conclusion RPC rejects a PDF task
  const p=reserve(PDF);receive(p);const c=claimV3();assert.equal(c.id_tentativa,p.id);
  denied(reserveConvSql(c),/POSSE_CONVERSAO_INVALIDA/);
  query(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(p.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`));
  discard(p.id);
 });

 await check('discard/expiry during conversion invalidates the posse; late finish denied; consult reports invalidada; barrier bumped',async()=>{
  const a=docxRun();
  discard(a.p.id);
  denied(worker(conclSql(a.c,a.x,'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(consult(a.c,a.x).situacao,'invalidada');assert.equal(consult(a.c,a.x).estado_tentativa,'descartada');
  assert.equal(query(`SELECT e.estado||'|'||(e.limpeza_nao_antes>=clock_timestamp()+interval '4 minutes')::text||'|'||(e.limpeza_nao_antes>=e.escrever_ate+interval '5 minutes')::text FROM sgtca.execucoes_conversao_documento e WHERE e.id=${lit(a.x.id_execucao)}`),'abandonada|true|true');
  denied(reserveConvSql(a.c),/POSSE_CONVERSAO_INVALIDA/);
  // race: discard x late finish serialize on the global mutex; finish loses
  const b=docxRun();
  const held=launchHeld(`SELECT pg_advisory_xact_lock(746239010101::bigint)`,'docx_discard_hold');await held.ready();
  const d=launch(actor(ids.student,discardSql(ids.project,b.p.id,revision(b.p.id))),'docx_discard_first');
  await new Promise(r=>setTimeout(r,150));const f=launch(worker(conclSql(b.c,b.x,'limpo')),'docx_finish_second');
  held.finish(true);await held.done;const rs=await Promise.all([d,f]);
  assert.equal(rs[0].code,0,rs[0].err);assert.notEqual(rs[1].code,0);assert.match(rs[1].err,/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(estado(b.p.id),'descartada');
  assert.equal(query(`SELECT count(*) FROM sgtca.resultados_conversao_documento WHERE id_tentativa=${lit(b.p.id)}`),'0');
  // expired attempt (time) also refuses the finish
  const e=docxRun();expire(e.p.id);
  denied(worker(conclSql(e.c,e.x,'limpo')),/POSSE_CONVERSAO_INVALIDA/);
  assert.equal(consult(e.c,e.x).situacao,'invalidada');
  assert.equal(query(`SELECT count(*) FROM sgtca.resultados_conversao_documento WHERE id_tentativa=${lit(e.p.id)}`),'0');
  freeLease();assert.equal(claimV3(),null);assert.equal(estado(e.p.id),'expirada');
  assert.equal(query(`SELECT estado FROM sgtca.execucoes_conversao_documento WHERE id=${lit(e.x.id_execucao)}`),'abandonada');
 });

 await check('confirmation of DOCX: official version keeps the original and gains a coherent derivative; replay; PDF direct stays NULL',()=>{
  const a=approvedDocx();
  // pre-confirmation: previa v2 for the student only
  const prev=j(value(ids.student,`SELECT row_to_json(t) FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(a.p.id)}) t`));
  assert.deepEqual(Object.keys(prev),fields);
  assert.deepEqual({...prev},{schema:2,id_projeto:ids.project,id_versao:null,id_tentativa:a.p.id,id_execucao:a.x.id_execucao,artefato:'pdf_derivado',nome_entrega:'trabalho.pdf',tipo_entrega:PDF,tamanho_entrega:4096,chave_entrega:a.x.chave_pdf,sha256_entrega:'b'.repeat(64),paginas:3});
  for(const who of [ids.teacher,ids.next,ids.stranger]) deniedActor(who,`SELECT * FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(a.p.id)})`,/TENTATIVA_ACESSO_NEGADO/);
  deniedActor(ids.student,`SELECT * FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(randomUUID())})`,/TENTATIVA_NAO_ENCONTRADA/);
  deniedActor(ids.student,`SELECT * FROM sgtca.autorizar_previa_tentativa_v2(NULL,NULL)`,/TENTATIVA_ACESSO_NEGADO/);
  denied(`SET ROLE sgtca_api;SELECT * FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(a.p.id)})`,/SGTCA_ATOR_AUSENTE/);
  // v1 preview is PDF only
  deniedActor(ids.student,`SELECT * FROM sgtca.autorizar_previa_tentativa(${lit(ids.project)},${lit(a.p.id)})`,/TENTATIVA_BLOQUEADA/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.preparacao_previa_v2' AND id_recurso=${lit(a.p.id)} AND metadados::text NOT LIKE '%${a.x.chave_pdf}%' AND metadados->>'artefato'='pdf_derivado'`),'1');
  const dtoNow=j(value(ids.student,`SELECT sgtca.modelo_tentativas_documento(${lit(ids.project)})`)).itens.find(x=>x.id===a.p.id);
  assert.deepEqual(dtoNow.previa,{tipo:PDF,paginas:3});assert.equal(dtoNow.acoes.visualizar_previa,true);assert.equal(JSON.stringify(dtoNow).includes('chave'),false);assert.equal(JSON.stringify(dtoNow).includes('b'.repeat(64)),false);
  // PDF direct preview v2 uses the original
  const direct=report.pdfDirect;
  const dprev=j(value(ids.student,`SELECT row_to_json(t) FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(direct.id)}) t`));
  assert.deepEqual({...dprev,nome_entrega:undefined},{schema:2,id_projeto:ids.project,id_versao:null,id_tentativa:direct.id,id_execucao:null,artefato:'original',nome_entrega:undefined,tipo_entrega:PDF,tamanho_entrega:32,chave_entrega:direct.chave_original,sha256_entrega:direct.sha256_original,paginas:null});
  // confirm
  const request=randomUUID(),rev=revision(a.p.id);
  const done=j(value(ids.student,confirmSql(ids.project,a.p.id,rev,request)));
  assert.equal(done.tentativa.estado,'confirmada');assert.equal(done.replay,false);assert.equal(done.tentativa.previa,null);
  assert.equal(j(value(ids.student,confirmSql(ids.project,a.p.id,rev,request))).replay,true);
  const v=j(query(`SELECT to_jsonb(v) FROM public.versoes_projeto v WHERE v.id=${lit(a.p.id)}`));
  assert.equal(v.tipo_original,DOCX);assert.equal(v.chave_original,a.p.chave_original);assert.equal(v.sha256_original,a.p.sha256_original);assert.equal(v.nome_original,'trabalho.docx');assert.equal(v.tamanho_original,32);
  assert.equal(v.chave_pdf,a.x.chave_pdf);assert.equal(v.sha256_pdf,'b'.repeat(64));assert.equal(v.tamanho_pdf,4096);assert.equal(v.paginas_pdf,3);assert.equal(v.id_conversao_aprovada,a.x.id_execucao);
  assert.equal(v.estado,'pronto');assert.equal(v.inspecao_estado,'aprovado');assert.equal(v.id_tentativa_origem,a.p.id);
  assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_versao=${lit(a.p.id)}`),'0');
  // version-level protections
  denied(`UPDATE public.versoes_projeto SET sha256_pdf=${lit(hash())} WHERE id=${lit(a.p.id)}`,/VERSAO_CONVERSAO_IMUTAVEL/);
  denied(`UPDATE public.versoes_projeto SET chave_pdf=NULL WHERE id=${lit(a.p.id)}`,/VERSAO_CONVERSAO_IMUTAVEL|check constraint/);
  denied(`UPDATE sgtca.tentativas_documento SET id_conversao_aprovada=NULL WHERE id=${lit(a.p.id)}`,/TENTATIVA_IMUTAVEL|check constraint/);
  denied(`UPDATE sgtca.tentativas_documento SET id_conversao_aprovada=${lit(randomUUID())} WHERE id=${lit(a.p.id)}`,/TENTATIVA_IMUTAVEL|foreign key/);
  denied(`UPDATE sgtca.execucoes_conversao_documento SET estado='abandonada',abandonada_em=clock_timestamp() WHERE id=${lit(a.x.id_execucao)}`,/CONVERSAO_IMUTAVEL/);
  // set must be NULL or complete
  denied(`UPDATE public.versoes_projeto SET paginas_pdf=NULL WHERE id=${lit(a.p.id)}`,/VERSAO_CONVERSAO_IMUTAVEL|check constraint/);
  denied(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por,sha256_pdf) VALUES(${lit(randomUUID())},${lit(ids.project)},9,'x',${lit(PDF)},1,${lit(hash())},'chave-qualquer-x','quarentena',${lit(ids.student)},${lit(hash())})`,/check constraint|TENTATIVA_BLOQUEADA/);
  // DOCX without approved conversion cannot be promoted: forge a ready DOCX attempt (constraint) and a direct insert
  denied(`INSERT INTO sgtca.tentativas_documento(id,id_projeto,id_aluno,requisicao_upload,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,receber_ate,expira_em,limpeza_nao_antes) VALUES(${lit(randomUUID())},${lit(ids.project)},${lit(ids.student)},${lit(randomUUID())},'x',${lit(DOCX)},32,${lit(hash())},'k','pronta_previa',clock_timestamp(),clock_timestamp()+interval '1 hour',clock_timestamp())`,/check constraint/);
  report.confirmedDocx={version:a.p.id,execution:a.x.id_execucao,attempt:a.p.id};
 });

 await check('official delivery: student download=original DOCX, advisor download and previa=pdf_derivado; PDF/legacy unchanged; tampering blocked; audit',()=>{
  const {version}=report.confirmedDocx;
  const v=j(query(`SELECT to_jsonb(v) FROM public.versoes_projeto v WHERE v.id=${lit(version)}`));
  const derivedRow={schema:2,id_projeto:ids.project,id_versao:version,id_tentativa:version,id_execucao:v.id_conversao_aprovada,artefato:'pdf_derivado',nome_entrega:'trabalho.pdf',tipo_entrega:PDF,tamanho_entrega:4096,chave_entrega:v.chave_pdf,sha256_entrega:'b'.repeat(64),paginas:3};
  // Aluno: unico perfil que recebe o DOCX bruto (download). Orientador: SEMPRE o PDF derivado, inclusive no download.
  const dlStudent=j(value(ids.student,delivery(2,ids.project,version,'download')));
  assert.deepEqual(Object.keys(dlStudent),fields);
  assert.deepEqual(dlStudent,{schema:2,id_projeto:ids.project,id_versao:version,id_tentativa:version,id_execucao:v.id_conversao_aprovada,artefato:'original',nome_entrega:'trabalho.docx',tipo_entrega:DOCX,tamanho_entrega:32,chave_entrega:v.chave_original,sha256_entrega:v.sha256_original,paginas:null});
  for(const who of [ids.student,ids.teacher]) assert.deepEqual(j(value(who,delivery(2,ids.project,version,'previa'))),derivedRow);
  const dlTeacher=j(value(ids.teacher,delivery(2,ids.project,version,'download')));
  assert.deepEqual(Object.keys(dlTeacher),fields);
  assert.deepEqual(dlTeacher,derivedRow,'orientador pedindo download de DOCX recebe o PDF derivado');
  assert.equal(JSON.stringify(dlTeacher).includes('original.docx'),false);assert.notEqual(dlTeacher.tipo_entrega,DOCX);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.entrega_v2_autorizada' AND id_recurso=${lit(version)} AND metadados->>'artefato'='pdf_derivado' AND metadados->>'uso'='download'`),'1');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.entrega_v2_autorizada' AND id_recurso=${lit(version)} AND metadados->>'artefato'='original' AND metadados->>'uso'='download'`),'1');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.entrega_v2_autorizada' AND id_recurso=${lit(version)} AND metadados->>'artefato'='original' AND metadados->>'uso'='previa'`),'0');
  // inactive / third party / invalid inputs
  deniedActor(ids.stranger,delivery(2,ids.project,version,'previa'),/ENTREGA_NAO_AUTORIZADA/);deniedActor(ids.next,delivery(2,ids.project,version,'previa'),/ENTREGA_NAO_AUTORIZADA/);
  deniedActor(ids.stranger,delivery(2,ids.project,version,'download'),/ENTREGA_NAO_AUTORIZADA/);
  for(const use of [null,'preview','DOWNLOAD'])deniedActor(ids.student,delivery(2,ids.project,version,use),/ENTREGA_ENTRADA_INVALIDA/);
  deniedActor(ids.student,delivery(2,ids.project,randomUUID(),'previa'),/ENTREGA_NAO_AUTORIZADA|DOCUMENTO_NAO_DISPONIVEL/);
  // legacy and direct-PDF versions keep exact behavior
  const legacy=j(value(ids.student,delivery(2,ids.project,ids.version,'previa')));
  assert.deepEqual(legacy,{schema:2,id_projeto:ids.project,id_versao:ids.version,id_tentativa:null,id_execucao:null,artefato:'original',nome_entrega:'legacy.pdf',tipo_entrega:PDF,tamanho_entrega:32,chave_entrega:`${ids.project}/${ids.version}/original.pdf`,sha256_entrega:'a'.repeat(64),paginas:null});
  // tampering inside rolled back transactions
  const mutate=(sql,call)=>`BEGIN;${sql};SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(ids.student)},true);${call};ROLLBACK;`;
  const call=(use)=>delivery(2,ids.project,version,use);
  denied(mutate(`ALTER TABLE public.versoes_projeto DISABLE TRIGGER trg_versao_conversao_imutavel;UPDATE public.versoes_projeto SET sha256_pdf=${lit(hash())} WHERE id=${lit(version)}`,call('previa')),/DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`ALTER TABLE public.versoes_projeto DISABLE TRIGGER trg_versao_conversao_imutavel;UPDATE public.versoes_projeto SET tamanho_pdf=7 WHERE id=${lit(version)}`,call('previa')),/DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`ALTER TABLE public.versoes_projeto DISABLE TRIGGER trg_versao_conversao_imutavel;UPDATE public.versoes_projeto SET paginas_pdf=2 WHERE id=${lit(version)}`,call('previa')),/DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`ALTER TABLE public.versoes_projeto DISABLE TRIGGER trg_versao_conversao_imutavel;UPDATE public.versoes_projeto SET sha256_original=${lit(hash())} WHERE id=${lit(version)}`,call('download')),/DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`ALTER TABLE sgtca.tentativas_documento DISABLE TRIGGER identidade_tentativa;UPDATE sgtca.tentativas_documento SET id_conversao_aprovada=NULL WHERE id=${lit(version)}`,call('previa')),/check constraint|DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`ALTER TABLE sgtca.execucoes_conversao_documento DISABLE TRIGGER execucao_conversao_imutavel;UPDATE sgtca.execucoes_conversao_documento SET estado='abandonada',aprovada_em=NULL,abandonada_em=clock_timestamp() WHERE id=${lit(report.confirmedDocx.execution)}`,call('previa')),/DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`ALTER TABLE public.versoes_projeto DISABLE TRIGGER trg_versao_conversao_imutavel;UPDATE public.versoes_projeto SET tipo_original=${lit(PDF)},chave_original=${lit(ids.project+'/'+version+'/original.pdf')} WHERE id=${lit(version)}`,call('download')),/check constraint|DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`UPDATE public.versoes_projeto SET estado='quarentena' WHERE id=${lit(version)}`,call('previa')),/DOCUMENTO_NAO_DISPONIVEL/);
  // a DOCX version without conversion (legacy-like) stays blocked, also for previa
  denied(mutate(`UPDATE public.versoes_projeto SET tipo_original=${lit(DOCX)},chave_original=${lit(ids.project+'/'+ids.version+'/original.docx')} WHERE id=${lit(ids.version)}`,delivery(2,ids.project,ids.version,'download')),/DOCUMENTO_NAO_DISPONIVEL/);
  denied(mutate(`UPDATE public.versoes_projeto SET tipo_original=${lit(DOCX)},chave_original=${lit(ids.project+'/'+ids.version+'/original.docx')} WHERE id=${lit(ids.version)}`,delivery(2,ids.project,ids.version,'previa')),/DOCUMENTO_NAO_DISPONIVEL/);
 });

 await check('P2-1: docx_habilitado=false freezes DOCX in progress (receive, claim v3, reserve/conclude, confirm) but allows discard, replay, consult and official delivery',()=>{
  const on=()=>query('UPDATE sgtca.configuracao_preparacao_documento SET docx_habilitado=true'),off=()=>query('UPDATE sgtca.configuracao_preparacao_documento SET docx_habilitado=false');
  try{
   const a=docxRun();off();
   const snap=snapshot(['sgtca.tentativas_documento','sgtca.tarefas_inspecao_documento','sgtca.execucoes_conversao_documento','sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento']);
   denied(worker(conclSql(a.c,a.x,'limpo')),/CONVERSAO_DESABILITADA/);
   denied(worker(conclSql(a.c,a.x,'rejeitado')),/CONVERSAO_DESABILITADA/);
   denied(reserveConvSql(a.c),/CONVERSAO_DESABILITADA/);
   assert.deepEqual(snapshot(['sgtca.tentativas_documento','sgtca.tarefas_inspecao_documento','sgtca.execucoes_conversao_documento','sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento']),snap);
   assert.equal(consult(a.c,a.x).situacao,'pendente');
   freeLease();assert.equal(claimV3(),null);
   assert.equal(estado(a.p.id),'quarentena');
   assert.equal(query(`SELECT estado FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(a.c.id_tarefa)}`),'pendente');
   // PDF queue keeps working while DOCX is frozen
   const pp=reserve(PDF);receive(pp);const cp=claimV3();assert.equal(cp.id_tentativa,pp.id);
   query(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(cp.id_tarefa)},${lit(cp.posse)},'limpo',${lit(pp.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`));discard(pp.id);
   // resume when re-enabled: same attempt, evidence kept
   on();const c2=claimV3();assert.equal(c2.id_tentativa,a.p.id);const x2=reserveConv(c2);
   assert.equal(concl(c2,x2,'limpo').estado_tentativa,'pronta_previa');
   off();
   // approved but unconfirmed: confirm refused, DTO hides confirm, replay idempotent, discard allowed
   deniedActor(ids.student,confirmSql(ids.project,a.p.id,revision(a.p.id)),/TENTATIVA_DOCX_DESABILITADO/);
   const dto=j(value(ids.student,`SELECT sgtca.modelo_tentativas_documento(${lit(ids.project)})`)).itens.find(x=>x.id===a.p.id);
   assert.equal(dto.acoes.confirmar,false);assert.equal(dto.acoes.descartar,true);
   assert.equal(concl(c2,x2,'limpo').replay,true);assert.equal(consult(c2,x2).resultado,'limpo');
   assert.equal(discard(a.p.id).tentativa.estado,'descartada');
   // receiving frozen; new reservation refused
   on();const r=reserve(DOCX);off();
   deniedActor(ids.student,`SELECT sgtca.concluir_recebimento_tentativa(${lit(ids.project)},${lit(r.id)},${lit(r.requisicao_upload)})`,/TENTATIVA_DOCX_DESABILITADO/);
   assert.equal(estado(r.id),'recebendo');
   deniedActor(ids.student,reserveSql(ids.project,randomUUID(),hash(),DOCX),/TENTATIVA_DOCX_DESABILITADO/);
   discard(r.id);
   // already-official DOCX stays deliverable
   const {version}=report.confirmedDocx;
   assert.equal(j(value(ids.student,delivery(2,ids.project,version,'download'))).artefato,'original');
   assert.equal(j(value(ids.teacher,delivery(2,ids.project,version,'previa'))).artefato,'pdf_derivado');
   report.freezeVerified=true;
  } finally {on();}
 });

 await check('P2-2: v1 official/board delivery refuse DOCX (download and previa); only v2 serves it',()=>{
  const {version}=report.confirmedDocx;
  for(const use of ['download','previa'])deniedActor(ids.student,`SELECT * FROM sgtca.autorizar_entrega_documento(${lit(ids.project)},${lit(version)},${lit(use)})`,/DOCUMENTO_NAO_DISPONIVEL/);
  deniedActor(ids.teacher,`SELECT * FROM sgtca.autorizar_entrega_documento(${lit(ids.project)},${lit(version)},'download')`,/DOCUMENTO_NAO_DISPONIVEL/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao IN ('documento.download_autorizado','documento.previa_autorizada') AND id_recurso=${lit(version)}`),'0');
  // v1 still serves PDF
  assert.equal(j(value(ids.student,`SELECT row_to_json(t) FROM sgtca.autorizar_entrega_documento(${lit(ids.project)},${lit(ids.version)},'download') t`)).tipo_original,PDF);
 });

 await check('P2-3: 051 official gate is equivalent to the 040 policy over the actor/project/context matrix',()=>{
  const outcome=sql=>{const r=raw(sql);return r.code===0?'OK':((r.err.match(/ERROR: \w+ (\w+)/)||[])[1]||r.err);};
  const proj=ids.project,ver=ids.version;
  const run=(label,mutation,actorId,p=proj,v=ver)=>{
   const pre=(role)=>`BEGIN;${mutation};SET LOCAL ROLE ${role};SELECT set_config('sgtca.actor_id',${lit(actorId)},true);`;
   const a=outcome(pre('sgtca_api')+`SELECT * FROM sgtca.autorizar_entrega_documento(${lit(p)},${lit(v)},'download');ROLLBACK;`);
   const b=outcome(pre('sgtca_owner')+`SELECT sgtca._gate_entrega_documento_051(${lit(p)},${lit(v)});ROLLBACK;`);
   assert.equal(b,a,label);return a;
  };
  const seen=new Set();
  const block=(who,perm)=>`INSERT INTO sgtca.bloqueios_permissoes(id,id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(randomUUID())},${lit(who)},${lit(perm)},'campanha',${lit(ids.campaign)},'Bloqueio sintetico paridade')`;
  const cases=[
   ['aluno',"SELECT 1",ids.student],['orientador',"SELECT 1",ids.teacher],['outro professor',"SELECT 1",ids.next],['terceiro',"SELECT 1",ids.stranger],
   ['aluno inativo',`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.student)}`,ids.student],
   ['orientador inativo',`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.teacher)}`,ids.teacher],
   ['aluno contexto expirado',`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()-interval '1 second' WHERE id_usuario=${lit(ids.student)}`,ids.student],
   ['orientador contexto expirado',`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()-interval '1 second' WHERE id_usuario=${lit(ids.teacher)}`,ids.teacher],
   ['aluno bloqueado',block(ids.student,'projeto.proprio.acessar'),ids.student],['orientador bloqueado',block(ids.teacher,'projeto.orientado.acessar'),ids.teacher],
   ['projeto trocado (orientador de outro)',"SELECT 1",ids.next],
   ['versao nao pronta',`UPDATE public.versoes_projeto SET estado='quarentena' WHERE id=${lit(ver)}`,ids.student],
   ['inspecao pendente',`UPDATE public.versoes_projeto SET inspecao_estado='pendente' WHERE id=${lit(ver)}`,ids.teacher],
  ];
  for(const [label,m,who] of cases)seen.add(run(label,m,who));
  seen.add(run('projeto inexistente',"SELECT 1",ids.student,randomUUID(),ver));seen.add(run('versao inexistente',"SELECT 1",ids.student,proj,randomUUID()));
  assert.ok(seen.has('OK')&&seen.has('ENTREGA_NAO_AUTORIZADA')&&seen.has('DOCUMENTO_NAO_DISPONIVEL'),[...seen].join());
  report.parityOfficialOutcomes=[...seen];
 });

 await check('mandatory v2 audit failure for the DOCX derivative rolls back (temporary trigger, as in the 047 harness)',()=>{
  const {version}=report.confirmedDocx;
  query("CREATE FUNCTION public.docx_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.acao LIKE '%entrega_v2_autorizada' OR NEW.acao='documento.preparacao_previa_v2' OR NEW.acao='documento.conversao_concluida' THEN RAISE EXCEPTION 'DOCX_AUDIT_FAIL';END IF;RETURN NEW;END$$;CREATE TRIGGER docx_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.docx_audit_fail()");
  try{
   const before=query('SELECT count(*) FROM sgtca.eventos_auditoria');
   deniedActor(ids.student,delivery(2,ids.project,version,'previa'),/DOCX_AUDIT_FAIL/);
   deniedActor(ids.student,delivery(2,ids.project,version,'download'),/DOCX_AUDIT_FAIL/);
   assert.equal(query('SELECT count(*) FROM sgtca.eventos_auditoria'),before);
   const a=docxRun();
   const snap=snapshot(['sgtca.tentativas_documento','sgtca.tarefas_inspecao_documento','sgtca.execucoes_conversao_documento','sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento']);
   denied(worker(conclSql(a.c,a.x,'limpo')),/DOCX_AUDIT_FAIL/);
   assert.deepEqual(snapshot(['sgtca.tentativas_documento','sgtca.tarefas_inspecao_documento','sgtca.execucoes_conversao_documento','sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento']),snap);
   assert.equal(estado(a.p.id),'quarentena');
   query('DROP TRIGGER docx_audit_fail ON sgtca.eventos_auditoria');
   discard(a.p.id);
   query("CREATE TRIGGER docx_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.docx_audit_fail()");
   // preview v2 audit failure
   query('DROP TRIGGER docx_audit_fail ON sgtca.eventos_auditoria');
   const b=approvedDocx();
   query("CREATE TRIGGER docx_audit_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.docx_audit_fail()");
   deniedActor(ids.student,`SELECT * FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(b.p.id)})`,/DOCX_AUDIT_FAIL/);
   query('DROP TRIGGER docx_audit_fail ON sgtca.eventos_auditoria');
   discard(b.p.id);
  } finally {raw('DROP TRIGGER IF EXISTS docx_audit_fail ON sgtca.eventos_auditoria;DROP FUNCTION IF EXISTS public.docx_audit_fail()');}
 });

 await check('board reading: download and previa=pdf_derivado (never the raw DOCX) for assigned members; unassigned/student/coordinator denied; unfrozen version invalid',()=>{
  const boardStudent=randomUUID(),boardTeacher=randomUUID(),unit=randomUUID(),stage=randomUUID(),cycle=randomUUID(),klass=randomUUID(),campaign=randomUUID(),offer=randomUUID(),tag=randomUUID().slice(0,8).toUpperCase();
  for(const [id,name,role,grant]of [[boardStudent,'Aluno sintético banca051','aluno','aluno'],[boardTeacher,'Orientador sintético banca051','professor','professor_orientador']])query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo)VALUES(${lit(id)},${lit(name)},${lit(id+'@example.test')},${lit(role)},true);INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao)VALUES(${lit(id)},${lit(grant)},'Homologação sintética DOCX051')`);
  query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome)VALUES(${lit(unit)},${lit('B051-'+tag)},'Unidade banca051');INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome)VALUES(${lit(stage)},${lit(unit)},'B051','Etapa banca051');
   INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em)VALUES(${lit(cycle)},${lit('B051-'+tag)},'Ciclo banca051','2026-01-01','2027-12-31');INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome)VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'B051','Turma banca051');
   INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)VALUES(${lit(campaign)},${lit(cycle)},${lit('B051-'+tag)},'Campanha banca051','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
   INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)VALUES(${lit(offer)},${lit(campaign)},${lit(stage)},${lit(boardTeacher)},'Orientador sintético banca051',2,0);
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma)VALUES(${lit(campaign)},${lit(klass)});INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em)VALUES(${lit(boardStudent)},${lit(klass)},clock_timestamp()-interval '1 day')`);
  const enrolled=j(query(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(boardStudent)},true);SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(offer)},${lit(randomUUID())});COMMIT;`).split(/\r?\n/).filter(x=>x.startsWith('{')).at(-1));
  const boardProject=enrolled.id_projeto;assert.match(boardProject,/^[0-9a-f-]{36}$/);
  query(`UPDATE public.projetos_tca SET status='em_producao' WHERE id=${lit(boardProject)} AND status='inscrito'`);
  // an earlier DOCX version (must stay unavailable once a later version is frozen) and the frozen latest DOCX
  const earlier=approvedDocx(boardStudent,boardProject);confirmDocx(earlier,boardStudent,boardProject);
  const latest=approvedDocx(boardStudent,boardProject);const done=confirmDocx(latest,boardStudent,boardProject);assert.equal(done.tentativa.versao_confirmada.numero_versao,2);
  const coordinator=randomUUID(),specialist=randomUUID(),third=randomUUID();
  for(const [id,role,grant]of [[coordinator,'admin','coordenacao'],[specialist,'avaliador','avaliador'],[third,'avaliador','avaliador']])query(`INSERT INTO public.usuarios(id,nome,email,funcao)VALUES(${lit(id)},'Pessoa sintética',${lit(id+'@example.test')},${lit(role)});INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao)VALUES(${lit(id)},${lit(grant)},'Homologação sintética DOCX051')`);
  query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING");
  value(coordinator,`SELECT id FROM sgtca.preparar_banca_projeto(${lit(boardProject)},${lit(specialist)},${lit(third)})`);
  const board=query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(boardProject)}`);
  value(boardTeacher,`SELECT id FROM sgtca.enviar_banca_com_versao(${lit(boardProject)},${lit(latest.p.id)})`);
  value(coordinator,`SELECT id FROM sgtca.configurar_liberacao_banca(${lit(board)},true,false,NULL,NULL,'Leitura sintética autorizada051')`);
  const bd=(use,v=latest.p.id)=>`SELECT row_to_json(t) FROM sgtca.autorizar_entrega_banca_v2(${lit(board)},${lit(v)},${lit(use)}) t`;
  const lv=j(query(`SELECT to_jsonb(v) FROM public.versoes_projeto v WHERE v.id=${lit(latest.p.id)}`));
  for(const id of [boardTeacher,specialist,third]) {
   const derivedBoard={schema:2,id_projeto:boardProject,id_versao:latest.p.id,id_tentativa:latest.p.id,id_execucao:latest.x.id_execucao,artefato:'pdf_derivado',nome_entrega:'trabalho.pdf',tipo_entrega:PDF,tamanho_entrega:4096,chave_entrega:lv.chave_pdf,sha256_entrega:'b'.repeat(64),paginas:3};
   // A banca nunca recebe o DOCX bruto: download e previa entregam o mesmo PDF derivado inspecionado.
   const dl=j(value(id,bd('download')));assert.deepEqual(Object.keys(dl),fields);
   assert.deepEqual(dl,derivedBoard);assert.equal(JSON.stringify(dl).includes('original.docx'),false);
   assert.deepEqual(j(value(id,bd('previa'))),derivedBoard);
  }
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='banca.documento.entrega_v2_autorizada' AND metadados->>'artefato'='pdf_derivado' AND metadados->>'uso'='download'`),'3');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='banca.documento.entrega_v2_autorizada' AND metadados->>'artefato'='original'`),'0');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='banca.documento.entrega_v2_autorizada' AND metadados->>'artefato'='pdf_derivado' AND metadados->>'uso'='previa'`),'3');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='banca.documento.previa_autorizada'`),'0');
  deniedActor(specialist,`SELECT * FROM sgtca.autorizar_entrega_banca(${lit(board)},${lit(latest.p.id)},'download')`,/BANCA_VERSAO_INVALIDA/);
  const outcome=sql=>{const r=raw(sql);return r.code===0?'OK':((r.err.match(/ERROR: \w+ (\w+)/)||[])[1]||r.err);};
  const asPdf=v=>`ALTER TABLE public.versoes_projeto DISABLE TRIGGER trg_versao_conversao_imutavel;UPDATE public.versoes_projeto SET tipo_original=${lit(PDF)},chave_original=${lit(boardProject+'/'+v+'/original.pdf')},chave_pdf=NULL,sha256_pdf=NULL,tamanho_pdf=NULL,paginas_pdf=NULL,id_conversao_aprovada=NULL WHERE id=${lit(v)}`;
  const parity=phase=>{const seen=new Set();
   for(const who of [boardTeacher,specialist,third,boardStudent,coordinator,ids.stranger])for(const v of [latest.p.id,earlier.p.id]){
    const pre=role=>`BEGIN;${asPdf(v)};SET LOCAL ROLE ${role};SELECT set_config('sgtca.actor_id',${lit(who)},true);`;
    const a=outcome(pre('sgtca_api')+`SELECT * FROM sgtca.autorizar_entrega_banca(${lit(board)},${lit(v)},'download');ROLLBACK;`);
    const b=outcome(pre('sgtca_owner')+`SELECT sgtca._gate_entrega_banca_051(${lit(board)},${lit(v)});ROLLBACK;`);
    assert.equal(b,a,phase+' '+who+' '+v);seen.add(a);}
   return [...seen];};
  report.parityBoardReleased=parity('liberada');
  assert.ok(report.parityBoardReleased.includes('OK')&&report.parityBoardReleased.includes('BANCA_VERSAO_INVALIDA'));
  deniedActor(boardStudent,bd('previa'),/BANCA_NAO_AUTORIZADA/);deniedActor(coordinator,bd('previa'),/BANCA_NAO_AUTORIZADA/);
  deniedActor(specialist,bd('previa',earlier.p.id),/BANCA_VERSAO_INVALIDA/);
  for(const use of [null,'preview'])deniedActor(specialist,bd(use),/BANCA_ENTREGA_ENTRADA_INVALIDA/);
  value(coordinator,`SELECT id FROM sgtca.configurar_liberacao_banca(${lit(board)},false,false,NULL,NULL,'Revogação sintética leitura051')`);
  deniedActor(specialist,bd('previa'),/BANCA_LEITURA_NAO_LIBERADA/);deniedActor(specialist,bd('download'),/BANCA_LEITURA_NAO_LIBERADA/);
  report.parityBoardNotReleased=parity('nao liberada');
  assert.ok(report.parityBoardNotReleased.includes('BANCA_LEITURA_NAO_LIBERADA'));
  // the official student/advisor deliveries on this project still work
  assert.equal(j(value(boardStudent,delivery(2,boardProject,latest.p.id,'previa'))).artefato,'pdf_derivado');
  assert.equal(j(value(boardStudent,delivery(2,boardProject,latest.p.id,'download'))).artefato,'original','so o aluno recebe o DOCX bruto');
  assert.equal(j(value(boardTeacher,delivery(2,boardProject,latest.p.id,'download'))).artefato,'pdf_derivado','orientador recebe o PDF derivado no download');
  report.boardFixture={board,boardProject,version:latest.p.id};
 });

 await check('cleanup of the derivative: abandoned execution cleaned after proven absence; barrier, stale owner, reconciliation; selected/confirmed never',()=>{
  // isolate: push every existing execution out of the way, then create the controlled ones
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_proxima_em=clock_timestamp()+interval '30 days' WHERE true`);
  const confirmedExec=report.confirmedDocx.execution;
  const a=docxRun();freeLease();
  query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id=${lit(a.c.id_tarefa)}`);
  const c2=claimV3();const x2=reserveConv(c2);
  assert.equal(query(`SELECT estado FROM sgtca.execucoes_conversao_documento WHERE id=${lit(a.x.id_execucao)}`),'abandonada');
  assert.equal(concl(c2,x2,'limpo').resultado,'limpo');
  const claimSql='SELECT row_to_json(t) FROM sgtca.reivindicar_limpeza_conversao() t';
  const claimClean=()=>{const o=query(maintenance(claimSql));return o?j(o.split(/\r?\n/).at(-1)):null;};
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_proxima_em=NULL WHERE id IN (${lit(a.x.id_execucao)},${lit(x2.id_execucao)})`);
  // barrier: escrever_ate + 5 min not elapsed
  assert.equal(claimClean(),null);
  assert.equal(query(`SELECT limpeza_nao_antes>=escrever_ate+interval '5 minutes' FROM sgtca.execucoes_conversao_documento WHERE id=${lit(a.x.id_execucao)}`),'t');
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second' WHERE id IN (${lit(a.x.id_execucao)},${lit(x2.id_execucao)})`);
  // the selected execution of a live attempt (pronta_previa) is never claimed; the abandoned one is
  let c=claimClean();assert.deepEqual(Object.keys(c).sort(),['chave_pdf','id_execucao','posse','posse_ate']);
  assert.equal(c.id_execucao,a.x.id_execucao);assert.equal(c.chave_pdf,a.x.chave_pdf);
  assert.equal(claimClean(),null);
  denied(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(a.x.id_execucao)},${lit(c.posse)},false)`),/LIMPEZA_EVIDENCIA_INVALIDA/);
  denied(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(a.x.id_execucao)},${lit(c.posse)},NULL)`),/LIMPEZA_EVIDENCIA_INVALIDA/);
  denied(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(a.x.id_execucao)},${lit(randomUUID())},true)`),/LIMPEZA_POSSE_INVALIDA/);
  denied(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(x2.id_execucao)},${lit(c.posse)},true)`),/LIMPEZA_POSSE_INVALIDA/);
  denied(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(confirmedExec)},${lit(c.posse)},true)`),/LIMPEZA_POSSE_INVALIDA/);
  // stale owner: the first posse expires, a new claim yields a new posse and the old attestation is denied
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_posse_ate=clock_timestamp()-interval '1 second' WHERE id=${lit(a.x.id_execucao)}`);
  const stale=c;c=claimClean();assert.equal(c.id_execucao,a.x.id_execucao);assert.notEqual(c.posse,stale.posse);
  denied(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(a.x.id_execucao)},${lit(stale.posse)},true)`),/LIMPEZA_POSSE_INVALIDA/);
  query(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(a.x.id_execucao)},${lit(c.posse)},true)`));
  assert.equal(query(`SELECT limpeza_proxima_em>clock_timestamp()+interval '59 minutes' AND limpeza_posse IS NULL AND limpeza_ultima_em IS NOT NULL FROM sgtca.execucoes_conversao_documento WHERE id=${lit(a.x.id_execucao)}`),'t');
  assert.equal(claimClean(),null);
  // periodic reconciliation (late object): eligibility repeats; absence attested 3 times is terminal
  assert.equal(query(`SELECT limpeza_confirmacoes||'|'||(limpeza_concluida_em IS NULL) FROM sgtca.execucoes_conversao_documento WHERE id=${lit(a.x.id_execucao)}`),'1|true');
  for(const expected of ['2|true','3|false']){
   query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_proxima_em=clock_timestamp()-interval '1 second' WHERE id=${lit(a.x.id_execucao)}`);
   c=claimClean();assert.equal(c.chave_pdf,a.x.chave_pdf);
   query(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(a.x.id_execucao)},${lit(c.posse)},true)`));
   assert.equal(query(`SELECT limpeza_confirmacoes||'|'||(limpeza_concluida_em IS NULL) FROM sgtca.execucoes_conversao_documento WHERE id=${lit(a.x.id_execucao)}`),expected);
  }
  assert.equal(query(`SELECT limpeza_proxima_em IS NULL AND limpeza_posse IS NULL FROM sgtca.execucoes_conversao_documento WHERE id=${lit(a.x.id_execucao)}`),'t');
  // terminal: leaves the queue for good and cannot be reopened
  assert.equal(claimClean(),null);
  denied(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_concluida_em=NULL,limpeza_confirmacoes=2 WHERE id=${lit(a.x.id_execucao)}`,/CONVERSAO_IMUTAVEL|check constraint/);
  denied(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(a.x.id_execucao)},${lit(c.posse)},true)`),/LIMPEZA_POSSE_INVALIDA/);
  // the selected derivative of the still-live attempt is protected; once the attempt is discarded it is cleaned (after barrier)
  assert.equal(query(`SELECT estado FROM sgtca.tentativas_documento WHERE id=${lit(a.p.id)}`),'pronta_previa');
  discard(a.p.id);
  assert.equal(claimClean(),null,'barreira de descarte');
  assert.equal(query(`SELECT limpeza_nao_antes>=clock_timestamp()+interval '4 minutes' FROM sgtca.execucoes_conversao_documento WHERE id=${lit(x2.id_execucao)}`),'t');
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second' WHERE id=${lit(x2.id_execucao)}`);
  c=claimClean();assert.equal(c.id_execucao,x2.id_execucao);query(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(x2.id_execucao)},${lit(c.posse)},true)`));
  // confirmed attempt: selected derivative never claimed (even with barrier/schedule open); unselected sibling is
  const b=docxRun();freeLease();
  query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id=${lit(b.c.id_tarefa)}`);
  const cb2=claimV3();const xb2=reserveConv(cb2);concl(cb2,xb2,'limpo');
  seePreview(b.p.id);value(ids.student,confirmSql(ids.project,b.p.id,revision(b.p.id)));
  assert.equal(estado(b.p.id),'confirmada');
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second',limpeza_proxima_em=NULL WHERE id IN (${lit(confirmedExec)},${lit(xb2.id_execucao)},${lit(b.x.id_execucao)})`);
  const seen=[];for(let i=0;i<4;i++){const k=claimClean();if(!k)break;seen.push(k.id_execucao);query(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(k.id_execucao)},${lit(k.posse)},true)`));}
  assert.deepEqual(seen,[b.x.id_execucao]);
  assert.equal(query(`SELECT count(*) FROM sgtca.execucoes_conversao_documento WHERE id IN (${lit(confirmedExec)},${lit(xb2.id_execucao)}) AND limpeza_posse IS NOT NULL`),'0');
  // direct attestation of a selected, confirmed execution is refused even with a forged posse
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_posse=${lit(c.posse)},limpeza_posse_ate=clock_timestamp()+interval '1 minute' WHERE id=${lit(xb2.id_execucao)}`);
  denied(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(xb2.id_execucao)},${lit(c.posse)},true)`),/LIMPEZA_POSSE_INVALIDA/);
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_posse=NULL,limpeza_posse_ate=NULL WHERE id=${lit(xb2.id_execucao)}`);
  // expired attempt with approved derivative: claim terminates the attempt and schedules, after the barrier, the cleanup
  const e=docxRun();concl(e.c,e.x,'limpo');expire(e.p.id);
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second',limpeza_proxima_em=NULL WHERE id=${lit(e.x.id_execucao)}`);
  assert.equal(claimClean(),null,'primeira passagem apenas expira a tentativa e empurra a barreira');
  assert.equal(estado(e.p.id),'expirada');
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second' WHERE id=${lit(e.x.id_execucao)}`);
  const ce=claimClean();assert.equal(ce.id_execucao,e.x.id_execucao);
  query(maintenance(`SELECT sgtca.concluir_limpeza_conversao(${lit(e.x.id_execucao)},${lit(ce.posse)},true)`));
  // 045 cleanup of a discarded DOCX original uses the exact original.docx key
  const dd=reserve(DOCX);discard(dd.id);
  query(`UPDATE sgtca.tentativas_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second',limpeza_proxima_em=NULL WHERE id=${lit(dd.id)}`);
  let found=null;for(let i=0;i<60&&!found;i++){const o=query(maintenance('SELECT row_to_json(t) FROM sgtca.reivindicar_limpeza_tentativa() t'));if(!o)break;const k=j(o.split(/\r?\n/).at(-1));query(maintenance(`SELECT sgtca.concluir_limpeza_tentativa(${lit(k.id_tentativa)},${lit(k.posse)},true)`));if(k.id_tentativa===dd.id)found=k;}
  assert.ok(found,'limpeza 045 do original.docx');assert.equal(found.chave_original,`${ids.project}/${dd.id}/original.docx`);
  // P2-5: an incoherent row is skipped and audited; it does not block the others
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_proxima_em=clock_timestamp()+interval '30 days' WHERE true`);
  const g=docxRun();concl(g.c,g.x,'rejeitado');const h=docxRun();concl(h.c,h.x,'rejeitado');
  query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second',limpeza_proxima_em=NULL WHERE id IN (${lit(g.x.id_execucao)},${lit(h.x.id_execucao)})`);
  const V=report.confirmedDocx.version;
  const out=query(`BEGIN;ALTER TABLE public.versoes_projeto DISABLE TRIGGER trg_versao_conversao_imutavel;UPDATE public.versoes_projeto SET id_conversao_aprovada=${lit(g.x.id_execucao)},chave_pdf=${lit(ids.project+'/'+V+'/conversoes/'+g.x.id_execucao+'/documento.pdf')} WHERE id=${lit(V)};SET LOCAL ROLE sgtca_upload_maintenance;SELECT row_to_json(t) FROM sgtca.reivindicar_limpeza_conversao() t;RESET ROLE;SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.conversao_limpeza_ignorada' AND id_recurso=${lit(g.p.id)};ROLLBACK;`).split(/\r?\n/);
  assert.equal(j(out.at(-2)).id_execucao,h.x.id_execucao);assert.equal(out.at(-1),'1');
 });

 await check('immutability: execution identity, append-only results/ledger, no direct runtime access, forced RLS',()=>{
  const x=report.confirmedDocx.execution;
  for(const sql of [`UPDATE sgtca.execucoes_conversao_documento SET chave_pdf='x' WHERE id=${lit(x)}`,`UPDATE sgtca.execucoes_conversao_documento SET escrever_ate=clock_timestamp() WHERE id=${lit(x)}`,
   `UPDATE sgtca.execucoes_conversao_documento SET id_projeto=${lit(randomUUID())} WHERE id=${lit(x)}`,`UPDATE sgtca.execucoes_conversao_documento SET sha256_entrada=${lit(hash())} WHERE id=${lit(x)}`,
   `UPDATE sgtca.execucoes_conversao_documento SET posse_inspecao=${lit(randomUUID())} WHERE id=${lit(x)}`,`UPDATE sgtca.execucoes_conversao_documento SET id_tentativa=${lit(randomUUID())} WHERE id=${lit(x)}`,
   `DELETE FROM sgtca.execucoes_conversao_documento WHERE id=${lit(x)}`,'TRUNCATE sgtca.execucoes_conversao_documento'])
  {const before=snapshot(['sgtca.execucoes_conversao_documento']);const r=raw('SET ROLE sgtca_owner;'+sql);
   if(r.code!==0)assert.match(r.err,/CONVERSAO_IMUTAVEL|permission denied|foreign key constraint|check constraint/);
   else assert.match(sql,/^(UPDATE|DELETE FROM) /,sql); // FORCE RLS without DELETE policy hides every row
   assert.deepEqual(snapshot(['sgtca.execucoes_conversao_documento']),before,sql);}
  for(const sql of ['UPDATE sgtca.resultados_conversao_documento SET paginas_pdf=1','DELETE FROM sgtca.resultados_conversao_documento','TRUNCATE sgtca.resultados_conversao_documento',
   "UPDATE sgtca.conclusoes_conversao_documento SET resultado='limpo'",'DELETE FROM sgtca.conclusoes_conversao_documento','TRUNCATE sgtca.conclusoes_conversao_documento']) {
   const before=snapshot(['sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento']);
   const r=raw('SET ROLE sgtca_owner;'+sql);if(r.code!==0)assert.match(r.err,/IMUTAVEL|AUDITORIA|permission denied|foreign key constraint/);
   assert.deepEqual(snapshot(['sgtca.resultados_conversao_documento','sgtca.conclusoes_conversao_documento']),before,sql);
  }
  denied(`UPDATE sgtca.resultados_conversao_documento SET paginas_pdf=1`,/IMUTAVEL|AUDITORIA/);
  denied(`DELETE FROM sgtca.conclusoes_conversao_documento`,/IMUTAVEL|AUDITORIA/);
  for(const t of ['execucoes_conversao_documento','resultados_conversao_documento','conclusoes_conversao_documento']) {
   assert.equal(query(`SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner)='sgtca_owner' FROM pg_class WHERE oid='sgtca.${t}'::regclass`),'t');
   for(const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.${t}',(CASE WHEN pg_catalog.current_setting('server_version_num')::int>=170000 THEN 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN' ELSE 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER' END)) OR has_any_column_privilege(${lit(role)},'sgtca.${t}','SELECT,INSERT,UPDATE,REFERENCES')`),'f');
   assert.equal(query(`SELECT count(*) FROM pg_policies WHERE schemaname='sgtca' AND tablename=${lit(t)} AND NOT ('sgtca_owner'=ANY(roles::name[]))`),'0');
  }
  // cleanup columns carry the same constraints as 045
  assert.equal(query("SELECT count(*) FROM pg_constraint WHERE conrelid='sgtca.execucoes_conversao_documento'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%limpeza_posse IS NULL%'"),'1');
  assert.equal(query("SELECT count(*) FROM pg_constraint WHERE conrelid='sgtca.execucoes_conversao_documento'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%limpeza_tentativas >= 0%'"),'1');
 });

 await check('grants by real role and NULL: only the indicated role executes each new RPC; helpers closed; service_role/PUBLIC hold nothing from 051',()=>{
  const matrix={
   'reivindicar_inspecao_documento_v3(boolean)':['sgtca_document_worker'],
   'reservar_conversao_documento(uuid,uuid)':['sgtca_document_worker'],
   'concluir_conversao_documento(uuid,uuid,uuid,text,text,text,bigint,integer,jsonb)':['sgtca_document_worker'],
   'consultar_resultado_conversao(uuid,uuid,uuid)':['sgtca_document_worker'],
   'reivindicar_limpeza_conversao()':['sgtca_upload_maintenance'],
   'concluir_limpeza_conversao(uuid,uuid,boolean)':['sgtca_upload_maintenance'],
   'autorizar_previa_tentativa_v2(uuid,uuid)':['sgtca_api'],
   'autorizar_entrega_documento_v2(uuid,uuid,text)':['sgtca_api'],
   'autorizar_entrega_banca_v2(uuid,uuid,text)':['sgtca_api'],
   '_dados_entrega_051(uuid,uuid,text,boolean)':[],'_gate_entrega_documento_051(uuid,uuid)':[],'_gate_entrega_banca_051(uuid,uuid)':[],'_nome_pdf_051(text)':[],
   '_imutavel_execucao_conversao_051()':[],'_imutavel_conversao_versao_051()':[],
  };
  const roles=['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'];
  for(const [fn,allowed] of Object.entries(matrix)) {
   for(const role of roles) assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca.${fn}','EXECUTE')`),allowed.includes(role)?'t':'f',`${role} ${fn}`);
   assert.equal(query(`SELECT EXISTS(SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid='sgtca.${fn}'::regprocedure AND a.grantee=0)`),'f',`PUBLIC ${fn}`);
   assert.equal(query(`SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='sgtca.${fn}'::regprocedure`),'sgtca_owner');
  }
  assert.equal(query(`SELECT count(*) FROM (SELECT c.oid,a.attname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
   WHERE (c.relnamespace='sgtca'::regnamespace AND c.relname IN ('execucoes_conversao_documento','resultados_conversao_documento','conclusoes_conversao_documento'))
   OR (c.oid='public.versoes_projeto'::regclass AND a.attname IN ('chave_pdf','sha256_pdf','tamanho_pdf','paginas_pdf','id_conversao_aprovada'))) x
   CROSS JOIN unnest(ARRAY['public','anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) r
   WHERE has_column_privilege(r,x.oid,x.attname,'SELECT,INSERT,UPDATE,REFERENCES')`),'0');
  // real denial by role (permission denied) and with NULL arguments
  const nullCalls=[['reservar_conversao_documento','NULL,NULL'],['concluir_conversao_documento','NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL'],['consultar_resultado_conversao','NULL,NULL,NULL'],['autorizar_previa_tentativa_v2','NULL,NULL'],['reivindicar_inspecao_documento_v3','NULL'],['reivindicar_limpeza_conversao',''],['concluir_limpeza_conversao','NULL,NULL,NULL']];
  const owners={reservar_conversao_documento:'sgtca_document_worker',concluir_conversao_documento:'sgtca_document_worker',consultar_resultado_conversao:'sgtca_document_worker',reivindicar_inspecao_documento_v3:'sgtca_document_worker',reivindicar_limpeza_conversao:'sgtca_upload_maintenance',concluir_limpeza_conversao:'sgtca_upload_maintenance',autorizar_previa_tentativa_v2:'sgtca_api'};
  for(const [fn,args] of nullCalls) for(const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'].filter(r=>r!==owners[fn]))
   denied(`SET ROLE ${role};SELECT * FROM sgtca.${fn}(${args})`,/permission denied/);
  for(const role of roles) for(const h of ['_dados_entrega_051(NULL,NULL,NULL,NULL)','_gate_entrega_documento_051(NULL,NULL)','_gate_entrega_banca_051(NULL,NULL)'])denied(`SET ROLE ${role};SELECT * FROM sgtca.${h}`,/permission denied/);
  denied(`SET ROLE sgtca_document_worker;SELECT * FROM sgtca.autorizar_previa_tentativa_v2(NULL,NULL)`,/permission denied/);
  // each authorised role with NULL arguments fails closed with the contract marker
  denied(worker('SELECT sgtca.reservar_conversao_documento(NULL,NULL)'),/POSSE_CONVERSAO_INVALIDA/);
  denied(worker('SELECT sgtca.concluir_conversao_documento(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)'),/CONVERSAO_RESULTADO_INVALIDO/);
  denied(maintenance('SELECT sgtca.concluir_limpeza_conversao(NULL,NULL,NULL)'),/LIMPEZA_EVIDENCIA_INVALIDA/);
  // service_role (050 keeps holding): nothing at all in sgtca/public, including objects created by 051
  report.serviceRoleViolations=query(`SELECT count(*) FROM (
   SELECT c.oid FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace,'sgtca'::regnamespace) AND c.relkind IN ('r','p','v','m','f')
     AND (has_table_privilege('service_role',c.oid,(CASE WHEN pg_catalog.current_setting('server_version_num')::int>=170000 THEN 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN' ELSE 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER' END)) OR has_any_column_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
   UNION ALL SELECT p.oid FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace,'sgtca'::regnamespace) AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e')
     AND (p.proowner='service_role'::regrole OR has_function_privilege('service_role',p.oid,'EXECUTE'))) x`);
  assert.equal(report.serviceRoleViolations,'0');
  assert.equal(query("SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid, aclexplode(a.attacl) x WHERE c.relname='versoes_projeto' AND x.grantee IN ('service_role'::regrole,'anon'::regrole,'authenticated'::regrole,0)"),'0');
  for(const col of ['chave_pdf','sha256_pdf','tamanho_pdf','paginas_pdf','id_conversao_aprovada'])
   for(const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_column_privilege(${lit(role)},'public.versoes_projeto',${lit(col)},'SELECT,INSERT,UPDATE')`),'f');
  // the 050 final assertion block, re-run verbatim against the final schema, must pass (no violation)
  const source=fs.readFileSync(path.join(root,'database/migrations/202611020050_service_role_revoke.sql'),'utf8');
  const assertion=source.slice(source.indexOf('-- Asserção final'));
  query(assertion.replace(/\nCOMMIT;\s*$/,'\n'));
  report.assertion050ReRunPassed=true;
 });

 await check('whole-attempt end state: direct PDF, legacy PDF and DOCX coexist with coherent provenance',()=>{
  assert.equal(query("SELECT count(*) FROM public.versoes_projeto WHERE tipo_original='application/pdf' AND num_nonnulls(chave_pdf,sha256_pdf,tamanho_pdf,paginas_pdf,id_conversao_aprovada)<>0"),'0');
  assert.equal(query("SELECT count(*) FROM public.versoes_projeto WHERE tipo_original<>'application/pdf' AND id_tentativa_origem IS NOT NULL AND num_nonnulls(chave_pdf,sha256_pdf,tamanho_pdf,paginas_pdf,id_conversao_aprovada)<>5"),'0');
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto v JOIN sgtca.tentativas_documento t ON t.id=v.id_tentativa_origem JOIN sgtca.execucoes_conversao_documento e ON e.id=v.id_conversao_aprovada JOIN sgtca.resultados_conversao_documento r ON r.id_execucao=e.id WHERE v.chave_pdf=e.chave_pdf AND v.sha256_pdf=r.sha256_pdf AND v.tamanho_pdf=r.tamanho_pdf AND v.paginas_pdf=r.paginas_pdf AND t.id_conversao_aprovada=e.id AND e.estado='aprovada'`),query("SELECT count(*) FROM public.versoes_projeto WHERE id_conversao_aprovada IS NOT NULL"));
 });
 report.ok=true;
}
main().catch(e=>{report.ok=false;report.error=e.message;process.exitCode=1;console.error(e.stack||e.message);}).finally(()=>{
 report.harnessSha256=createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt=new Date().toISOString();
 fs.mkdirSync(path.join(root,'.local-test-output'),{recursive:true});
 fs.writeFileSync(path.join(root,'.local-test-output','docx-conversion-sql.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({database,ok:report.ok,checks:report.checks.length}));
});
