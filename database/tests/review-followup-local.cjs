'use strict';
// Ensaio SQL sintético e isolado da migração 076 (F1-G: marca do aluno por correção e "visto pelo aluno" no parecer).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch} = createLocalTestClient({database});
const ids = Object.fromEntries(['student','teacher','otherStudent','otherTeacher','evaluator','coord','secretary','project','otherProject','version','otherVersion','offer','inscription','otherOffer','otherInscription'].map(k => [k, randomUUID()]));
const report = {database, scope: 'synthetic-local-postgresql-review-followup', checks: [], migrations: [], limitations: [
 'Identidade de Auth sintética (sgtca.actor_id); sem Auth/Storage remotos; projeto legado (sem campanha nova): coordenação só com concessão global.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const actor = (id, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(id)},true); SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); ${sql}; COMMIT;`;
const value = (id, sql) => query(actor(id, sql)).split(/\r?\n/).at(-1);
const json = (id, sql) => JSON.parse(value(id, sql));
function denied(id, sql, marker) {const r = raw(id === null ? `BEGIN; SET LOCAL ROLE sgtca_api; ${sql}; COMMIT;` : actor(id, sql)); assert.notEqual(r.code, 0, 'esperava negação ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const ler = (id, p = ids.project, v = ids.version) => json(id, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(p)},${lit(v)})`);
const marcarSql = (c, estado, p = ids.project, v = ids.version) => `SELECT sgtca.marcar_correcao_aluno(${lit(p)},${lit(v)},${lit(c)},${lit(estado)})`;
const vistoSql = (p = ids.project, v = ids.version) => `SELECT sgtca.registrar_parecer_visto(${lit(p)},${lit(v)})`;
const comentar = (texto, extra = '') => json(ids.teacher, `SELECT sgtca.salvar_comentario_versao(${lit(ids.project)},${lit(ids.version)},NULL,'publicar',${lit(randomUUID())},0,${lit(texto)},'{"pagina":1,"regiao":null,"trecho":"trecho citado"}'::jsonb)${extra}`);
const eventos = (acao) => Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao=${lit(acao)}`));

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611170076_review_followup.sql'));
 for (const file of migrations) {
  report.stage = file;
  if (file.startsWith('202610060038')) {
   // Mesmo arranjo do ensaio da 044: projetos legados com inscrição na campanha legada.
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
    (${lit(ids.student)},'Aluno sintético',${lit(ids.student + '@example.test')},'aluno'),
    (${lit(ids.otherStudent)},'Outro aluno',${lit(ids.otherStudent + '@example.test')},'aluno'),
    (${lit(ids.teacher)},'Orientador sintético',${lit(ids.teacher + '@example.test')},'professor'),
    (${lit(ids.otherTeacher)},'Outro orientador',${lit(ids.otherTeacher + '@example.test')},'professor'),
    (${lit(ids.evaluator)},'Avaliador sintético',${lit(ids.evaluator + '@example.test')},'avaliador'),
    (${lit(ids.coord)},'Coordenação sintética',${lit(ids.coord + '@example.test')},'professor'),
    (${lit(ids.secretary)},'Secretaria sintética',${lit(ids.secretary + '@example.test')},'admin');
    INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
    (${lit(ids.project)},${lit(ids.student)},${lit(ids.teacher)},'Projeto sintético','em_producao'),
    (${lit(ids.otherProject)},${lit(ids.otherStudent)},${lit(ids.otherTeacher)},'Outro projeto','em_producao');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
    (${lit(ids.student)},'aluno','global','Fixture F1-G'),(${lit(ids.otherStudent)},'aluno','global','Fixture F1-G'),
    (${lit(ids.teacher)},'professor_orientador','global','Fixture F1-G'),(${lit(ids.otherTeacher)},'professor_orientador','global','Fixture F1-G'),
    (${lit(ids.evaluator)},'avaliador','global','Fixture F1-G'),(${lit(ids.coord)},'coordenacao','global','Fixture F1-G'),
    (${lit(ids.secretary)},'secretaria','global','Fixture F1-G');`);
   ids.campaign = query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
   ids.stage = query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
   query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
    (${lit(ids.offer)},${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.teacher)},'Orientador sintético',10,1),
    (${lit(ids.otherOffer)},${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.otherTeacher)},'Outro orientador',10,1);
    INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado) VALUES
    (${lit(ids.inscription)},${lit(ids.campaign)},${lit(ids.offer)},${lit(ids.student)},${lit(randomUUID())},${lit(ids.project)}),
    (${lit(ids.otherInscription)},${lit(ids.campaign)},${lit(ids.otherOffer)},${lit(ids.otherStudent)},${lit(randomUUID())},${lit(ids.otherProject)});`);
  }
  const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 for (const [v, p] of [[ids.version, ids.project], [ids.otherVersion, ids.otherProject]]) {
  const owner = p === ids.project ? ids.student : ids.otherStudent;
  query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(v)},${lit(p)},1,'synthetic.pdf','application/pdf',32,${lit('a'.repeat(64))},${lit(p + '/' + v + '/original.pdf')},'quarentena',${lit(owner)});
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(v)};`);
 }

 await check('076: tabelas sem privilégio para o runtime; só as três funções públicas executáveis por sgtca_api', () => {
  for (const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) {
   for (const t of ['sgtca.marcas_correcao_aluno','sgtca.pareceres_vistos_aluno'])
    assert.equal(query(`SELECT has_table_privilege(${lit(role)},${lit(t)},'SELECT,INSERT,UPDATE,DELETE')`), 'f', role + ' ' + t);
   for (const f of ['sgtca.acompanhamento_correcoes_versao(uuid,uuid)','sgtca.marcar_correcao_aluno(uuid,uuid,uuid,text)','sgtca.registrar_parecer_visto(uuid,uuid)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + ' ' + f);
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._papel_acompanhamento_076(uuid)','EXECUTE')`), 'f');
  }
  assert.equal(query(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='sgtca'
   AND p.proname IN ('acompanhamento_correcoes_versao','marcar_correcao_aluno','registrar_parecer_visto','_papel_acompanhamento_076')
   AND p.prosecdef AND array_to_string(p.proconfig,',') LIKE 'search_path=pg_catalog, pg_temp%'`), '4');
 });

 let c1, c2;
 await check('leitura sem correções e sem parecer: aluno, orientador e coordenação; parecer null', () => {
  for (const [who, papel] of [[ids.student,'aluno'],[ids.teacher,'orientador'],[ids.coord,'coordenacao']]) {
   const r = ler(who); assert.equal(r.papel, papel); assert.deepEqual(r.marcas, []); assert.equal(r.parecer, null);
  }
  const visto = json(ids.student, vistoSql()); assert.deepEqual(visto, {parecer: null, registrado_agora: false});
  assert.equal(query('SELECT count(*) FROM sgtca.pareceres_vistos_aluno'), '0');
 });

 await check('negados na leitura: outro aluno, outro orientador, avaliador, secretaria, sem ator, ator inexistente, projeto/versão cruzados e NULL', () => {
  for (const who of [ids.otherStudent, ids.otherTeacher, ids.evaluator, ids.secretary])
   denied(who, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(ids.project)},${lit(ids.version)})`, /ACOMPANHAMENTO_ACESSO_NEGADO/);
  denied(null, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(ids.project)},${lit(ids.version)})`, /ATOR|PERFIL/);
  denied(randomUUID(), `SELECT sgtca.acompanhamento_correcoes_versao(${lit(ids.project)},${lit(ids.version)})`, /ATOR|PERFIL/);
  denied(ids.student, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(ids.project)},${lit(ids.otherVersion)})`, /ACOMPANHAMENTO_ACESSO_NEGADO/);
  denied(ids.student, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(ids.otherProject)},${lit(ids.otherVersion)})`, /ACOMPANHAMENTO_ACESSO_NEGADO/);
  denied(ids.student, `SELECT sgtca.acompanhamento_correcoes_versao(NULL,${lit(ids.version)})`, /ACOMPANHAMENTO_ACESSO_NEGADO/);
  denied(ids.student, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(ids.project)},NULL)`, /ACOMPANHAMENTO_ACESSO_NEGADO/);
  denied(ids.student, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(randomUUID())},${lit(ids.version)})`, /ACOMPANHAMENTO_ACESSO_NEGADO/);
 });

 await check('rascunho do orientador não aparece; publicadas aparecem em ordem de publicação como "a_fazer"', () => {
  json(ids.teacher, `SELECT sgtca.salvar_comentario_versao(${lit(ids.project)},${lit(ids.version)},NULL,'rascunho',${lit(randomUUID())},0,'Rascunho privado','{"pagina":null,"regiao":null,"trecho":null}'::jsonb)`);
  c1 = comentar('Primeira correção sintética').id_comentario; c2 = comentar('Segunda correção sintética').id_comentario;
  const r = ler(ids.student); assert.deepEqual(r.marcas.map(m => [m.id_comentario, m.estado]), [[c1,'a_fazer'],[c2,'a_fazer']]);
 });

 await check('marca: só o aluno dono; idempotente; audita só quando muda; volta para a fazer', () => {
  const before = eventos('correcao.marca_aluno');
  const r = json(ids.student, marcarSql(c1, 'feito')); assert.equal(r.estado, 'feito'); assert.equal(r.id_comentario, c1);
  json(ids.student, marcarSql(c1, 'feito'));
  assert.equal(eventos('correcao.marca_aluno'), before + 1);
  assert.equal(ler(ids.teacher).marcas.find(m => m.id_comentario === c1).estado, 'feito');
  assert.equal(ler(ids.coord).marcas.find(m => m.id_comentario === c1).estado, 'feito');
  json(ids.student, marcarSql(c1, 'a_fazer')); assert.equal(eventos('correcao.marca_aluno'), before + 2);
  json(ids.student, marcarSql(c1, 'feito'));
  const ev = JSON.parse(query(`SELECT metadados FROM sgtca.eventos_auditoria WHERE acao='correcao.marca_aluno' ORDER BY ocorrido_em DESC LIMIT 1`));
  assert.deepEqual(ev, {id_versao: ids.version, estado_anterior: 'a_fazer', estado_novo: 'feito'});
 });

 await check('marca negada: orientador, outro aluno, outro orientador, avaliador, coordenação, sem ator; estado/ids inválidos; versão ou projeto cruzados; rascunho', () => {
  for (const who of [ids.teacher]) denied(who, marcarSql(c2, 'feito'), /COMENTARIO_ACESSO_NEGADO/);
  for (const who of [ids.otherStudent, ids.otherTeacher, ids.evaluator, ids.coord, ids.secretary]) denied(who, marcarSql(c2, 'feito'), /COMENTARIO_ACESSO_NEGADO/);
  denied(null, marcarSql(c2, 'feito'), /ATOR|PERFIL/);
  for (const estado of ['resolvido', '', null]) denied(ids.student, marcarSql(c2, estado), /COMENTARIO_INVALIDO/);
  denied(ids.student, marcarSql(null, 'feito'), /COMENTARIO_INVALIDO/);
  denied(ids.student, marcarSql(randomUUID(), 'feito'), /COMENTARIO_NAO_ENCONTRADO/);
  denied(ids.student, marcarSql(c2, 'feito', ids.project, ids.otherVersion), /COMENTARIO_ACESSO_NEGADO/);
  denied(ids.student, marcarSql(c2, 'feito', ids.otherProject, ids.otherVersion), /COMENTARIO_ACESSO_NEGADO/);
  const draft = query(`SELECT id FROM sgtca.comentarios_orientacao WHERE publicado_em IS NULL LIMIT 1`);
  denied(ids.student, marcarSql(draft, 'feito'), /COMENTARIO_NAO_ENCONTRADO/);
  assert.equal(query(`SELECT count(*) FROM sgtca.marcas_correcao_aluno WHERE id_comentario=${lit(c2)}`), '0');
 });

 await check('respostas: aluno e orientador veem as 3 últimas; coordenação não recebe texto de respostas', () => {
  const ver = Number(query(`SELECT versao_controle FROM sgtca.comentarios_orientacao WHERE id=${lit(c2)}`));
  json(ids.student, `SELECT sgtca.salvar_comentario_versao(${lit(ids.project)},${lit(ids.version)},${lit(c2)},'responder',${lit(randomUUID())},${ver},'Resposta curta do aluno',NULL)`);
  const s = ler(ids.student).marcas.find(m => m.id_comentario === c2);
  assert.equal(s.respostas.length, 1); assert.equal(s.respostas[0].do_aluno, true); assert.equal(s.respostas[0].texto, 'Resposta curta do aluno');
  assert.equal(ler(ids.teacher).marcas.find(m => m.id_comentario === c2).respostas.length, 1);
  assert.ok(ler(ids.coord).marcas.every(m => m.respostas.length === 0));
 });

 await check('coordenação lê com evento de auditoria; aluno e orientador leem sem evento', () => {
  const before = eventos('correcoes.acompanhamento_consultado');
  ler(ids.student); ler(ids.teacher); assert.equal(eventos('correcoes.acompanhamento_consultado'), before);
  ler(ids.coord); assert.equal(eventos('correcoes.acompanhamento_consultado'), before + 1);
 });

 let primeiro;
 await check('visto: parecer publicado; só a primeira abertura do aluno grava (um evento); orientador e coordenação leem', async () => {
  json(ids.teacher, `SELECT row_to_json(r) FROM sgtca.salvar_parecer_orientador_contextual(${lit(ids.project)},${lit(ids.version)},${lit(randomUUID())},${lit(randomUUID())},'Parecer sintético publicado',true,0,NULL) r`);
  assert.deepEqual(ler(ids.teacher).parecer, {numero_revisao: 1, visto_em: null});
  const before = eventos('parecer.visto_pelo_aluno');
  primeiro = json(ids.student, vistoSql()); assert.equal(primeiro.registrado_agora, true); assert.ok(primeiro.parecer.visto_em);
  await new Promise(r => setTimeout(r, 20));
  const segundo = json(ids.student, vistoSql()); assert.equal(segundo.registrado_agora, false); assert.equal(segundo.parecer.visto_em, primeiro.parecer.visto_em);
  assert.equal(eventos('parecer.visto_pelo_aluno'), before + 1);
  assert.equal(ler(ids.teacher).parecer.visto_em, primeiro.parecer.visto_em);
  assert.equal(ler(ids.coord).parecer.visto_em, primeiro.parecer.visto_em);
 });

 await check('visto negado e sem gravação para orientador, coordenação, avaliador, outro aluno, outro orientador e sem ator', () => {
  const count = () => query('SELECT count(*) FROM sgtca.pareceres_vistos_aluno');
  const before = count();
  for (const who of [ids.teacher, ids.coord, ids.evaluator, ids.otherStudent, ids.otherTeacher, ids.secretary]) denied(who, vistoSql(), /COMENTARIO_ACESSO_NEGADO/);
  denied(null, vistoSql(), /ATOR|PERFIL/);
  denied(ids.student, vistoSql(ids.project, ids.otherVersion), /COMENTARIO_ACESSO_NEGADO/);
  assert.equal(count(), before);
 });

 await check('parecer corrigido (nova revisão concluída) ganha carimbo próprio; o anterior é preservado', () => {
  const ctl = Number(query(`SELECT versao_controle FROM public.revisoes_versao WHERE id_versao=${lit(ids.version)} ORDER BY numero_revisao DESC LIMIT 1`));
  json(ids.teacher, `SELECT row_to_json(r) FROM sgtca.salvar_parecer_orientador_contextual(${lit(ids.project)},${lit(ids.version)},${lit(randomUUID())},${lit(randomUUID())},'Parecer sintético corrigido',true,${ctl},'Justificativa sintética da correção') r`);
  const r = ler(ids.teacher).parecer; assert.equal(r.numero_revisao, 2); assert.equal(r.visto_em, null);
  json(ids.student, vistoSql()); assert.ok(ler(ids.teacher).parecer.visto_em);
  assert.equal(query('SELECT count(*) FROM sgtca.pareceres_vistos_aluno'), '2');
 });

 await check('carimbo imutável para o dono das tabelas; runtime sem acesso direto', () => {
  const r = raw('SET ROLE sgtca_owner;UPDATE sgtca.pareceres_vistos_aluno SET visto_em=now()'); assert.notEqual(r.code, 0); assert.match(r.err, /PARECER_VISTO_IMUTAVEL/);
  for (const t of ['marcas_correcao_aluno','pareceres_vistos_aluno']) { const x = raw(`SET ROLE sgtca_api;SELECT * FROM sgtca.${t}`); assert.notEqual(x.code, 0); assert.match(x.err, /permission denied/); }
 });

 await check('falha da auditoria desfaz a marca (atomicidade)', () => {
  const state = () => query(`SELECT estado FROM sgtca.marcas_correcao_aluno WHERE id_comentario=${lit(c1)}`);
  const before = state();
  query(`CREATE FUNCTION public.reject_followup_audit_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao='correcao.marca_aluno' THEN RAISE EXCEPTION 'AUDITORIA_FIXTURE_FALHA';END IF;RETURN NEW;END $$;
   CREATE TRIGGER reject_followup_audit_fixture BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.reject_followup_audit_fixture()`);
  try { denied(ids.student, marcarSql(c1, before === 'feito' ? 'a_fazer' : 'feito'), /AUDITORIA_FIXTURE_FALHA/); assert.equal(state(), before); }
  finally { query('DROP TRIGGER reject_followup_audit_fixture ON sgtca.eventos_auditoria;DROP FUNCTION public.reject_followup_audit_fixture()'); }
 });

 await check('duas aberturas simultâneas gravam um carimbo e um evento', async () => {
  const ctl = Number(query(`SELECT versao_controle FROM public.revisoes_versao WHERE id_versao=${lit(ids.version)} ORDER BY numero_revisao DESC LIMIT 1`));
  json(ids.teacher, `SELECT row_to_json(r) FROM sgtca.salvar_parecer_orientador_contextual(${lit(ids.project)},${lit(ids.version)},${lit(randomUUID())},${lit(randomUUID())},'Parecer sintético terceira revisão',true,${ctl},'Outra justificativa sintética') r`);
  const before = eventos('parecer.visto_pelo_aluno');
  const results = await Promise.all([launch(actor(ids.student, vistoSql()), 'followup_seen_a'), launch(actor(ids.student, vistoSql()), 'followup_seen_b')]);
  assert.ok(results.every(r => r.code === 0), results.map(r => r.err).join('\n'));
  assert.equal(eventos('parecer.visto_pelo_aluno'), before + 1);
 });

 await check('aluno com função expirada ou conta inativa: negado', () => {
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(ids.student)}`);
  try { denied(ids.student, marcarSql(c2, 'feito'), /COMENTARIO_ACESSO_NEGADO/); denied(ids.student, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(ids.project)},${lit(ids.version)})`, /ACOMPANHAMENTO_ACESSO_NEGADO/); }
  finally { query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(ids.student)}`); }
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.student)}`);
  try { denied(ids.student, vistoSql(), /ATOR|PERFIL/); } finally { query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.student)}`); }
 });
 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.message);}).finally(() => {
 fs.mkdirSync(path.join(root, '.local-postgres'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-postgres', 'review-followup-evidence.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, stage: report.stage}));
});
