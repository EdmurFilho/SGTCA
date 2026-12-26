'use strict';
// Ensaio da migração 124 (UI-MENSAGENS-2): lista de conversas da página de Mensagens.
// PostgreSQL sintético e isolado; sem dotenv nem serviço remoto. Confere que a lista segue a MESMA regra do canal:
// um projeto aparece na lista do ator se e somente se modelo_canal_mensagens (que passa por _exigir_canal) abre o canal.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const people = ['s1','s2','s3','s4','s5','profA','profB','coord','evaluator'];
const ids = Object.fromEntries([...people,'p1','p2','p3','p4','p5','offerA','offerB'].map(k=>[k,randomUUID()]));
const report = {database,scope:'synthetic-local-postgresql-message-channel-list-124',checks:[],migrations:[],limitations:[
 'Synthetic Auth identity; no remote Auth. The list is compared with modelo_canal_mensagens/_exigir_canal on the same database.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r=raw(sql,db);assert.equal(r.code,0,r.err);return r.out;}
function actor(id,sql) {return `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(id)},true); ${sql}; COMMIT;`;}
function value(id,sql) {return query(actor(id,sql)).split(/\r?\n/).at(-1);}
function denied(sql,marker) {const r=raw(sql);assert.notEqual(r.code,0,'esperava erro '+marker);assert.match(r.err,marker);}
async function check(name,fn) {await fn();report.checks.push(name);console.log('PASS '+name);}
const j = s => JSON.parse(s);
const listSql = (limit=50,em=null,id=null,project=null) => `SELECT sgtca.listar_canais_mensagens(${limit},${lit(em)}::timestamptz,${lit(id)}::uuid,${lit(project)}::uuid)`;
const list = (who,...args) => j(value(ids[who]??who,listSql(...args)));
const listIds = (who,...args) => list(who,...args).canais.map(c=>c.projeto.id).sort();
function opens(who,project) {const r=raw(actor(ids[who]??who,`SELECT sgtca.modelo_canal_mensagens(${lit(project)})`));return r.code===0;}
const send = (who,project,text) => j(value(ids[who],`SELECT sgtca.enviar_mensagem_canal(${lit(project)},NULL,${lit(randomUUID())},${lit(text)})`));
const projects = ['p1','p2','p3','p4','p5'];
// Equivalência: para cada pessoa e cada projeto, aparece na lista ⇔ o canal abre.
function assertSameRule(who) {
 const visible=new Set(listIds(who));
 for(const p of projects) assert.equal(visible.has(ids[p]),opens(who,ids[p]),`${who} × ${p}: lista e canal discordam`);
 return visible;
}
const counts = () => query('SELECT (SELECT count(*) FROM sgtca.recibos_mensagens_canal)||\'|\'||(SELECT count(*) FROM sgtca.recibos_mensagens_canal WHERE lida_em IS NOT NULL)||\'|\'||(SELECT count(*) FROM sgtca.watermarks_canal)||\'|\'||(SELECT count(*) FROM sgtca.eventos_auditoria)');

async function main() {
 report.identity=query(IDENTITY_SQL,'postgres');
 assert.match(report.identity,/^sgtca_local\|127\.0\.0\.1(?:\/32)?\|\d+$/);
 report.version=query('SHOW server_version;','postgres');
 assert.match(report.version,/^1[67]\./);
 query(ROLE_SETUP,'postgres');query('CREATE DATABASE '+database+';','postgres');
 query(fs.readFileSync(path.join(__dirname,'local-platform.sql'),'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n"+fs.readFileSync(path.join(root,'sgtca_infraestrutura.sql'),'utf8'));
 query(fs.readFileSync(path.join(root,'rpc_inscrever_aluno.sql'),'utf8'));
 const migrations=fs.readdirSync(path.join(root,'database/migrations')).filter(f=>/^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611300124_message_channel_list.sql'));
 for(const file of migrations) {
  report.stage=file;
  if(file.startsWith('202610060038')) {
   const users=[['s1','Aluna Um','aluno'],['s2','Aluno Dois','aluno'],['s3','Aluna Três','aluno'],['s4','Aluno Quatro','aluno'],['s5','Aluna Cinco','aluno'],
    ['profA','Orientadora A','professor'],['profB','Orientador B','professor'],['coord','Coordenação sintética','admin'],['evaluator','Avaliador sintético','avaliador']];
   query('INSERT INTO public.usuarios(id,nome,email,funcao) VALUES '+users.map(([k,n,f])=>`(${lit(ids[k])},${lit(n)},${lit(ids[k]+'@example.test')},${lit(f)})`).join(',')+';');
   // p1, p2, p4, p5: orientadora A; p3: orientador B. Temas sintéticos (p5 com tema longo).
   const rows=[['p1','s1','profA','Hortas escolares e merenda sustentável'],['p2','s2','profA','Leitura literária nos anos finais'],
    ['p3','s3','profB','Robótica com sucata na escola pública'],['p4','s4','profA','Jogos matemáticos e frações'],
    ['p5','s5','profA','Um tema bem longo para conferir o corte com reticências na barra do topo da conversa aberta']];
   query('INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES '+rows.map(([p,s,t,tema])=>`(${lit(ids[p])},${lit(ids[s])},${lit(ids[t])},${lit(tema)},'em_producao')`).join(',')+';');
   const grants=[['s1','aluno'],['s2','aluno'],['s3','aluno'],['s4','aluno'],['s5','aluno'],['profA','professor_orientador'],['profB','professor_orientador'],['coord','coordenacao']];
   query('INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES '+grants.map(([k,f])=>`(${lit(ids[k])},${lit(f)},'global','Fixture sintética local 124')`).join(',')+';');
   const campaign=query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
   const stage=query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
   query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
    (${lit(ids.offerA)},${lit(campaign)},${lit(stage)},${lit(ids.profA)},'Orientadora A',10,4),
    (${lit(ids.offerB)},${lit(campaign)},${lit(stage)},${lit(ids.profB)},'Orientador B',10,1);`);
   query('INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado) VALUES '+rows.map(([p,s,t])=>
    `(${lit(randomUUID())},${lit(campaign)},${lit(t==='profA'?ids.offerA:ids.offerB)},${lit(ids[s])},${lit(randomUUID())},${lit(ids[p])})`).join(',')+';');
  }
  if(file.startsWith('202611300124')) report.beforeModel=query("SELECT md5(prosrc) FROM pg_proc WHERE oid='sgtca.modelo_canal_mensagens(uuid)'::regprocedure")+'|'+query("SELECT md5(prosrc) FROM pg_proc WHERE oid='sgtca._exigir_canal(uuid)'::regprocedure");
  const source=fs.readFileSync(path.join(root,'database/migrations',file),'utf8');
  query(source);report.migrations.push({file,sha256:createHash('sha256').update(source).digest('hex')});
 }

 await check('124 aplicada: só uma função nova, dona sgtca_owner, SECURITY DEFINER, search_path fixo, EXECUTE só para sgtca_api; canal intacto',()=>{
  assert.equal(query("SELECT md5(prosrc) FROM pg_proc WHERE oid='sgtca.modelo_canal_mensagens(uuid)'::regprocedure")+'|'+query("SELECT md5(prosrc) FROM pg_proc WHERE oid='sgtca._exigir_canal(uuid)'::regprocedure"),report.beforeModel);
  const sig="'sgtca.listar_canais_mensagens(integer,timestamptz,uuid,uuid)'::regprocedure";
  assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${sig}`),'sgtca_owner|true|search_path=pg_catalog, pg_temp');
  for(const role of ['sgtca_api'])assert.equal(query(`SELECT has_function_privilege('${role}',${sig},'EXECUTE')`),'t');
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'])assert.equal(query(`SELECT has_function_privilege('${role}',${sig},'EXECUTE')`),'f',role);
  denied(`BEGIN; SET LOCAL ROLE authenticated; ${listSql()}; COMMIT;`,/permission denied/);
 });

 await check('sem mensagens: cada pessoa vê exatamente os canais que consegue abrir; tema, nome da outra pessoa e estado',()=>{
  assert.deepEqual([...assertSameRule('profA')].sort(),[ids.p1,ids.p2,ids.p4,ids.p5].sort());
  assert.deepEqual([...assertSameRule('profB')],[ids.p3]);
  for(const [s,p] of [['s1','p1'],['s2','p2'],['s3','p3'],['s4','p4'],['s5','p5']])assert.deepEqual([...assertSameRule(s)],[ids[p]]);
  const item=list('profA').canais.find(c=>c.projeto.id===ids.p1);
  assert.deepEqual(item,{projeto:{id:ids.p1,tema:'Hortas escolares e merenda sustentável',estado:'em_producao'},contraparte:{nome:'Aluna Um'},ultima_mensagem:null,nao_lidas:0,estado_canal:'aberto'});
  assert.deepEqual(list('s3').canais[0].contraparte,{nome:'Orientador B'});
 });

 await check('negativos: professor não vê canal de outro professor; aluno não vê canal de outro aluno; filtro por projeto alheio volta vazio',()=>{
  assert.ok(!listIds('profA').includes(ids.p3));assert.ok(!listIds('profB').some(id=>[ids.p1,ids.p2,ids.p4,ids.p5].includes(id)));
  for(const s of ['s1','s2','s3','s4','s5'])assert.equal(listIds(s).length,1);
  assert.deepEqual(list('profA',50,null,null,ids.p3).canais,[]);assert.deepEqual(list('s1',50,null,null,ids.p2).canais,[]);
  assert.deepEqual(listIds('profA',50,null,null,ids.p2),[ids.p2]);
 });

 await check('coordenação e avaliador veem só o que já viam (nenhum canal: o canal também os recusa)',()=>{
  for(const who of ['coord','evaluator']){assertSameRule(who);assert.deepEqual(list(who),{canais:[],proximo_cursor:null});}
  for(const p of projects){assert.equal(opens('coord',ids[p]),false);}
 });

 await check('última mensagem (trecho curto, hora, autoria), não lidas iguais às do histórico e lista sem efeito na leitura',()=>{
  send('s1',ids.p1,'Primeira mensagem da aluna');
  const long='Segunda   mensagem\ncom quebra de linha e um texto comprido o bastante para passar de oitenta caracteres no total';
  const last=send('s1',ids.p1,long);
  send('profA',ids.p2,'Mensagem da orientadora para o aluno dois');
  const before=counts();
  const a=list('profA');const c1=a.canais.find(c=>c.projeto.id===ids.p1),c2=a.canais.find(c=>c.projeto.id===ids.p2);
  assert.equal(c1.nao_lidas,2);assert.equal(c1.ultima_mensagem.minha,false);
  assert.equal(c1.ultima_mensagem.trecho,long.replace(/\s+/g,' ').slice(0,80));assert.equal(c1.ultima_mensagem.trecho.length,80);
  assert.equal(Date.parse(c1.ultima_mensagem.em),Date.parse(last.criado_em));
  assert.equal(c2.nao_lidas,0);assert.equal(c2.ultima_mensagem.minha,true);
  assert.equal(list('s2').canais[0].nao_lidas,1);
  // Ordem: mais recente primeiro (p2, depois p1), sem mensagem no fim (p4, p5 por id).
  assert.deepEqual(a.canais.map(c=>c.projeto.id).slice(0,2),[ids.p2,ids.p1]);
  assert.deepEqual(a.canais.slice(2).map(c=>c.projeto.id),[ids.p4,ids.p5].sort());
  assert.equal(counts(),before,'a lista não grava recibo, leitura, marca d\'água nem auditoria');
  // Mesma contagem que o histórico devolve (e o histórico, sim, grava o recibo).
  const page=j(value(ids.profA,`SELECT sgtca.listar_mensagens_canal(${lit(ids.p1)},30)`));
  assert.equal(page.nao_lidas,c1.nao_lidas);
  assert.equal(list('profA').canais.find(c=>c.projeto.id===ids.p1).nao_lidas,2,'recibo sem leitura ainda conta como não lida');
  value(ids.profA,`SELECT sgtca.confirmar_leitura_canal(${lit(ids.p1)},ARRAY[${page.mensagens.map(m=>lit(m.id)+'::uuid').join(',')}])`);
  assert.equal(list('profA').canais.find(c=>c.projeto.id===ids.p1).nao_lidas,0);
 });

 await check('paginação por cursor: limite 1 percorre tudo sem repetir, na mesma ordem; entradas inválidas recusadas',()=>{
  const all=list('profA').canais.map(c=>c.projeto.id);const seen=[];let cursor=null;let guard=0;
  do{const page=list('profA',1,cursor?.em??null,cursor?.id??null);assert.ok(page.canais.length<=1);seen.push(...page.canais.map(c=>c.projeto.id));cursor=page.proximo_cursor;}while(cursor&&++guard<10);
  assert.deepEqual(seen,all);
  const two=list('profA',2);assert.equal(two.canais.length,2);assert.ok(two.proximo_cursor);
  const exact=list('profA',4);assert.equal(exact.canais.length,4);assert.equal(exact.proximo_cursor,null);
  for(const limit of [0,51,'NULL'])denied(actor(ids.profA,`SELECT sgtca.listar_canais_mensagens(${limit})`),/CANAL_LIMITE_INVALIDO/);
  denied(actor(ids.profA,listSql(10,'2026-11-30T00:00:00Z',null)),/CANAL_CURSOR_INVALIDO/);
  denied(actor(ids.profA,listSql(10,null,ids.p1)),/CANAL_CURSOR_INVALIDO/);
  denied(actor(ids.profA,listSql(10,'2026-11-30T00:00:00Z',ids.p1,ids.p2)),/CANAL_CURSOR_INVALIDO/);
  denied(actor('',listSql()),/SGTCA_ATOR/);
 });

 await check('canal bloqueado não aparece, conforme a regra existente: bloqueio de permissão, atribuição encerrada, conta inativa',()=>{
  // Bloqueio da permissão do aluno no projeto: some da lista do aluno e o canal recusa; a orientadora continua vendo.
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(ids.s4)},'projeto.proprio.acessar','projeto',${lit(ids.p4)},'Bloqueio sintético 124');`);
  assert.deepEqual(listIds('s4'),[]);assertSameRule('s4');assert.ok(listIds('profA').includes(ids.p4));
  // Bloqueio da permissão da orientadora em um projeto: só aquele some para ela.
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(ids.profA)},'projeto.orientado.acessar','projeto',${lit(ids.p5)},'Bloqueio sintético 124');`);
  assert.ok(!listIds('profA').includes(ids.p5));assertSameRule('profA');assert.deepEqual(listIds('s5'),[ids.p5]);
  // Atribuição encerrada: o aluno deixa de ver o próprio canal.
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(ids.s3)};`);
  assert.deepEqual(listIds('s3'),[]);assertSameRule('s3');
  // Conta inativa: a chamada é recusada como no canal; a orientadora segue vendo o canal, sem o nome da conta inativa.
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.s2)};`);
  denied(actor(ids.s2,listSql()),/SGTCA_ATOR/);
  const c2=list('profA').canais.find(c=>c.projeto.id===ids.p2);assert.equal(c2.contraparte.nome,null);assertSameRule('profA');
  // Orientadora inativa: a chamada dela é recusada; o aluno vê o canal sem o nome dela.
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.profA)};`);
  denied(actor(ids.profA,listSql()),/SGTCA_ATOR/);assert.equal(list('s1').canais[0].contraparte.nome,null);assertSameRule('s1');
  query(`UPDATE public.usuarios SET ativo=true WHERE id IN (${lit(ids.profA)},${lit(ids.s2)});`);
  for(const who of people.filter(p=>p!=='s2'&&p!=='profA'))assertSameRule(who);
  assertSameRule('s2');assertSameRule('profA');
 });
 report.ok=true;
}
main().catch(e=>{report.ok=false;report.error=e.message;process.exitCode=1;console.error(e.stack||e.message);}).finally(()=>{
 report.harnessSha256=createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt=new Date().toISOString();
 fs.mkdirSync(path.join(root,'.local-test-output'),{recursive:true});
 fs.writeFileSync(path.join(root,'.local-test-output','message-channel-list-sql.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({database,ok:report.ok,checks:report.checks.length}));
});
