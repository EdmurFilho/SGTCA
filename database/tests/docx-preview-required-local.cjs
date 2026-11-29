'use strict';
// Ensaio da migração 123 (R6-F): a confirmação de DOCX exige a prévia do PDF convertido vista pelo próprio aluno
// depois de a conversão ficar pronta. PostgreSQL sintético e isolado; sem dotenv nem serviço remoto.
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
const report = {database,scope:'synthetic-local-postgresql-docx-preview-required-123',checks:[],migrations:[],limitations:[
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
const md5 = sig => query(`SELECT md5(prosrc) FROM pg_proc WHERE oid='${sig}'::regprocedure`);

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
 assert.ok(migrations.includes('202611280123_docx_preview_required.sql'));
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
  if(file.startsWith('202611280123')) {
   report.previewV2Before=md5('sgtca.autorizar_previa_tentativa_v2(uuid,uuid)');report.conferidaBefore=md5('sgtca.confirmar_tentativa_conferida(uuid,uuid,uuid,integer,uuid[])');
   report.acaoBefore=query("SELECT prosrc FROM pg_proc WHERE oid='sgtca._acao_tentativa_045(uuid,uuid,uuid,integer,text)'::regprocedure");
  }
  const source=fs.readFileSync(path.join(root,'database/migrations',file),'utf8');
  query(source);report.migrations.push({file,sha256:createHash('sha256').update(source).digest('hex')});
 }
 query("UPDATE sgtca.configuracao_preparacao_documento SET capacidade=10, docx_habilitado=true");
 const NAO_VISTA=/TENTATIVA_PREVIA_NAO_VISTA/;
 const preview = (id,student=ids.student) => j(value(student,`SELECT row_to_json(t) FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(id)}) t`));
 const conferidaSql = (id,rev,request=randomUUID(),items='NULL::uuid[]') => `SELECT sgtca.confirmar_tentativa_conferida(${lit(ids.project)},${lit(id)},${lit(request)},${rev},${items})`;
 const versions = () => query('SELECT count(*) FROM public.versoes_projeto');
 const ops = () => query('SELECT count(*) FROM sgtca.operacoes_tentativa_documento');
 const confirmEvents = id => query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.preparacao_confirmar' AND id_recurso=${lit(id)}`);
 // Evento gravado à mão (como superusuário): só para simular prévias que a 051 não deixaria registrar.
 const forgeEvent = (id,{actor=ids.student,acao='documento.preparacao_previa_v2',artefato='pdf_derivado',when='clock_timestamp()'}={}) =>
  query(`INSERT INTO sgtca.eventos_auditoria(ator_tipo,id_ator,ator_referencia,acao,recurso,id_recurso,metadados,ocorrido_em)
   VALUES('usuario',${lit(actor)},${lit(actor)},${lit(acao)},'tentativa_documento',${lit(id)},jsonb_build_object('id_projeto',${lit(ids.project)},'artefato',${lit(artefato)},'schema',2),${when})`);
 function pdfReady() {
  const p=reserve(PDF);receive(p);const c=claimV3();assert.equal(c.id_tentativa,p.id);
  query(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(p.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`));
  assert.equal(estado(p.id),'pronta_previa');return p;
 }

 await check('123 aplicada: só _acao_tentativa_045 muda (uma conferência a mais); prévia v2 e confirmação com lista intactas; dono e permissões',()=>{
  assert.equal(md5('sgtca.autorizar_previa_tentativa_v2(uuid,uuid)'),report.previewV2Before);
  assert.equal(md5('sgtca.confirmar_tentativa_conferida(uuid,uuid,uuid,integer,uuid[])'),report.conferidaBefore);
  const after=query("SELECT prosrc FROM pg_proc WHERE oid='sgtca._acao_tentativa_045(uuid,uuid,uuid,integer,text)'::regprocedure");
  assert.match(after,/TENTATIVA_PREVIA_NAO_VISTA/);assert.doesNotMatch(report.acaoBefore,/TENTATIVA_PREVIA_NAO_VISTA/);
  // Tirando o bloco novo, o corpo é o da 051.
  const strip=s=>s.replace(/\n[ ]*-- 123:[\s\S]*?TENTATIVA_PREVIA_NAO_VISTA'; END IF;/,'');
  assert.equal(strip(after),report.acaoBefore);
  assert.equal(query("SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='sgtca._acao_tentativa_045(uuid,uuid,uuid,integer,text)'::regprocedure"),'sgtca_owner');
  assert.equal(query("SELECT has_function_privilege('sgtca_api','sgtca._acao_tentativa_045(uuid,uuid,uuid,integer,text)','EXECUTE')"),'f');
  assert.equal(query("SELECT has_function_privilege('sgtca_api','sgtca.confirmar_tentativa_conferida(uuid,uuid,uuid,integer,uuid[])','EXECUTE')"),'t');
  assert.equal(query("SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='sgtca' AND p.proname='_acao_tentativa_045'"),'1');
 });

 await check('DOCX sem prévia é recusado (confirmação antiga e com lista); nada muda: estado, versões, operações, auditoria',()=>{
  const a=approvedDocx();const v=versions(),o=ops();
  deniedActor(ids.student,confirmSql(ids.project,a.p.id,revision(a.p.id)),NAO_VISTA);
  deniedActor(ids.student,conferidaSql(a.p.id,revision(a.p.id),randomUUID(),"'{}'::uuid[]"),NAO_VISTA);
  assert.equal(estado(a.p.id),'pronta_previa');assert.equal(versions(),v);assert.equal(ops(),o);assert.equal(confirmEvents(a.p.id),'0');
  discard(a.p.id);assert.equal(estado(a.p.id),'descartada','descartar não exige prévia');
 });

 await check('DOCX com prévia registrada antes de a conversão ficar pronta é recusado; a 051 nem deixa abrir a prévia em quarentena',()=>{
  const a=docxRun();
  deniedActor(ids.student,`SELECT * FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(a.p.id)})`,/TENTATIVA_BLOQUEADA/);
  forgeEvent(a.p.id);                                  // "prévia" antes da aprovação
  assert.equal(concl(a.c,a.x,'limpo').estado_tentativa,'pronta_previa');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria ev JOIN sgtca.execucoes_conversao_documento e ON e.id=${lit(a.x.id_execucao)} WHERE ev.id_recurso=${lit(a.p.id)} AND ev.acao='documento.preparacao_previa_v2' AND ev.ocorrido_em<e.aprovada_em`),'1');
  deniedActor(ids.student,confirmSql(ids.project,a.p.id,revision(a.p.id)),NAO_VISTA);
  report.earlyAttempt=a;
 });

 await check('prévia de outra pessoa, de outra tentativa, v1 ou do original não contam',()=>{
  const a=report.earlyAttempt;const other=approvedDocx();
  forgeEvent(a.p.id,{actor:ids.teacher});
  forgeEvent(a.p.id,{acao:'documento.preparacao_previa'});
  forgeEvent(a.p.id,{artefato:'original'});
  preview(other.p.id);                                 // prévia legítima, mas da outra tentativa
  deniedActor(ids.student,confirmSql(ids.project,a.p.id,revision(a.p.id)),NAO_VISTA);
  discard(other.p.id);
 });

 await check('DOCX com prévia depois de pronta é aceito: versão guarda DOCX e PDF derivado; auditoria da confirmação',()=>{
  const a=report.earlyAttempt;const request=randomUUID(),rev=revision(a.p.id);
  // O mesmo pedido recusado antes pode ser repetido depois da prévia: a recusa não gravou operação.
  deniedActor(ids.student,confirmSql(ids.project,a.p.id,rev,request),NAO_VISTA);
  const pv=preview(a.p.id);assert.equal(pv.artefato,'pdf_derivado');assert.equal(pv.id_execucao,a.x.id_execucao);
  const v=Number(versions());
  const done=j(value(ids.student,confirmSql(ids.project,a.p.id,rev,request)));
  assert.equal(done.replay,false);assert.equal(done.tentativa.estado,'confirmada');
  assert.equal(Number(versions()),v+1);
  assert.equal(query(`SELECT tipo_original||'|'||(chave_pdf IS NOT NULL)||'|'||(id_conversao_aprovada=${lit(a.x.id_execucao)})::text FROM public.versoes_projeto WHERE id=${lit(a.p.id)}`),`${DOCX}|true|true`);
  assert.equal(confirmEvents(a.p.id),'1');
  report.accepted={a,request,rev,done};
 });

 await check('repetir o mesmo pedido é idempotente: replay, mesma versão, nada novo (antiga e com lista)',()=>{
  const {a,request,rev,done}=report.accepted;const v=versions(),o=ops();
  const again=j(value(ids.student,confirmSql(ids.project,a.p.id,rev,request)));
  assert.equal(again.replay,true);assert.deepEqual(again.tentativa.versao_confirmada,done.tentativa.versao_confirmada);
  const again2=j(value(ids.student,conferidaSql(a.p.id,rev,request)));assert.equal(again2.replay,true);
  assert.equal(versions(),v);assert.equal(ops(),o);assert.equal(confirmEvents(a.p.id),'1');
  deniedActor(ids.student,confirmSql(ids.project,a.p.id,rev),/TENTATIVA_BLOQUEADA|TENTATIVA_CONFLITO/);
 });

 await check('PDF não muda: confirma sem prévia, pela antiga e pela com lista; replay idempotente',()=>{
  const p=pdfReady();const request=randomUUID(),rev=revision(p.id);
  const done=j(value(ids.student,confirmSql(ids.project,p.id,rev,request)));assert.equal(done.tentativa.estado,'confirmada');
  assert.equal(j(value(ids.student,confirmSql(ids.project,p.id,rev,request))).replay,true);
  const q=pdfReady();assert.equal(j(value(ids.student,conferidaSql(q.id,revision(q.id),randomUUID(),"'{}'::uuid[]"))).tentativa.estado,'confirmada');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso IN (${lit(p.id)},${lit(q.id)}) AND acao LIKE 'documento.preparacao_previa%'`),'0');
 });

 await check('ordem das recusas preservada: DOCX desligado, 24 h e conflito de revisão vêm antes da prévia',()=>{
  const a=approvedDocx();
  query('UPDATE sgtca.configuracao_preparacao_documento SET docx_habilitado=false');
  try {deniedActor(ids.student,confirmSql(ids.project,a.p.id,revision(a.p.id)),/TENTATIVA_DOCX_DESABILITADO/);}
  finally {query('UPDATE sgtca.configuracao_preparacao_documento SET docx_habilitado=true');}
  deniedActor(ids.student,confirmSql(ids.project,a.p.id,Number(revision(a.p.id))+1),/TENTATIVA_CONFLITO/);
  preview(a.p.id);
  expire(a.p.id);
  deniedActor(ids.student,confirmSql(ids.project,a.p.id,revision(a.p.id)),/TENTATIVA_EXPIRADA/);
  const b=approvedDocx();expire(b.p.id);
  deniedActor(ids.student,confirmSql(ids.project,b.p.id,revision(b.p.id)),/TENTATIVA_EXPIRADA/);
 });

 await check('outro aluno e orientador continuam barrados antes de qualquer conferência da prévia',()=>{
  const a=approvedDocx();preview(a.p.id);
  for(const who of [ids.teacher,ids.next,ids.stranger])deniedActor(who,confirmSql(ids.project,a.p.id,revision(a.p.id)),/TENTATIVA_ACESSO_NEGADO|SGTCA_ATOR_NAO_AUTORIZADO|PERFIL_NAO_AUTORIZADO/);
  assert.equal(j(value(ids.student,confirmSql(ids.project,a.p.id,revision(a.p.id)))).tentativa.estado,'confirmada');
 });

 await check('lista de conferência (075) segue valendo para o DOCX com prévia vista',()=>{
  const camp=query(`SELECT sgtca._campanha_projeto_075(${lit(ids.project)})`);
  report.checklistCampaign=camp||null;
  if(!camp){
   // Projeto do ensaio sem campanha vinculada: a 075 trata como lista vazia. A cobertura com itens fica no ensaio da 075.
   const a=approvedDocx();preview(a.p.id);
   assert.equal(j(value(ids.student,conferidaSql(a.p.id,revision(a.p.id),randomUUID(),"'{}'::uuid[]"))).tentativa.estado,'confirmada');
   assert.equal(query(`SELECT count(*) FROM sgtca.conferencias_versao WHERE id_versao=${lit(a.p.id)}`),'0');
   return;
  }
  const item=randomUUID();
  query(`INSERT INTO sgtca.itens_conferencia_campanha(id,id_campanha,ordem,texto,criado_por) VALUES(${lit(item)},${lit(camp)},1,'Formatação conferida',${lit(ids.teacher)})`);
  const a=approvedDocx();preview(a.p.id);
  deniedActor(ids.student,conferidaSql(a.p.id,revision(a.p.id),randomUUID(),"'{}'::uuid[]"),/CONFERENCIA_INCOMPLETA/);
  const b=approvedDocx();
  deniedActor(ids.student,conferidaSql(b.p.id,revision(b.p.id),randomUUID(),`ARRAY[${lit(item)}]::uuid[]`),NAO_VISTA);
  assert.equal(j(value(ids.student,conferidaSql(a.p.id,revision(a.p.id),randomUUID(),`ARRAY[${lit(item)}]::uuid[]`))).tentativa.estado,'confirmada');
  assert.equal(query(`SELECT count(*) FROM sgtca.conferencias_versao WHERE id_versao=${lit(a.p.id)}`),'1');
  discard(b.p.id);
 });
 report.ok=true;
}
main().catch(e=>{report.ok=false;report.error=e.message;process.exitCode=1;console.error(e.stack||e.message);}).finally(()=>{
 report.harnessSha256=createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt=new Date().toISOString();
 fs.mkdirSync(path.join(root,'.local-test-output'),{recursive:true});
 fs.writeFileSync(path.join(root,'.local-test-output','docx-preview-required-sql.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({database,ok:report.ok,checks:report.checks.length}));
});
