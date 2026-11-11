'use strict';
// Sintético e isolado: PostgreSQL local (127.0.0.1:55432), banco novo por execução; sem dotenv nem serviço remoto.
// Cobre a migração 048 (início coordenado da produção) aplicada depois de todas as anteriores.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch, launchHeld} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-production-start', checks: [], migrations: [], limitations: [
 'Fixtures sintéticas; sem Auth/Storage remotos nem deploy.',
 'Inscrição posterior ao lote é simulada reabrindo a campanha como superusuário (fixture) e inscrevendo pela RPC real; nenhuma RPC pública reabre campanha encerrada.',
 'Inscrição confirmada sem projeto é fabricada como superusuário com session_replication_role=replica (os gatilhos 041 impedem esse estado em operação normal).'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const sleep = ms => new Promise(r => setTimeout(r, ms));
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(id)},true);SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const value = (id, sql) => query(rt(id, sql)).split(/\r?\n/).at(-1);
const json = (id, sql) => JSON.parse(value(id, sql));
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava falha: ' + sql.slice(0, 120)); assert.match(r.err, marker, r.err);}
const deniedAs = (id, sql, marker) => denied(rt(id, sql), marker);
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const count = (table, where = 'true') => Number(query(`SELECT count(*) FROM ${table} WHERE ${where}`));
const status = p => query(`SELECT status::text FROM public.projetos_tca WHERE id=${lit(p)}`);
const preview = (id, camp) => `SELECT sgtca.previa_inicio_producao_campanha(${lit(camp)})`;
const lote = (camp, req, n) => `SELECT sgtca.iniciar_producao_campanha(${lit(camp)},${lit(req)},${n === null ? 'NULL' : n})`;
const excecao = (p, a, req, j) => `SELECT sgtca.iniciar_producao_projeto_excecao(${lit(p)},${lit(a)},${lit(req)},${lit(j)})`;
const JUST = 'Inscrição tardia autorizada pela coordenação';
const ids = {};
const people = [];
function person(role, grant, ativo = true) {
 const id = randomUUID(); people.push(id);
 query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},'Pessoa sintética K01',${lit(id + '@example.test')},${lit(role)},true);` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(grant)},'Concessão sintética K01');` : '') +
  (ativo ? '' : `UPDATE public.usuarios SET ativo=false WHERE id=${lit(id)};`));
 return id;
}
function context(tag, students, teacher, stage) {
 const cycle = randomUUID(), klass = randomUUID(), campaign = randomUUID(), offer = randomUUID(), code = (tag + '-' + cycle.slice(0, 8)).toUpperCase();
 query(`INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(code)},'Ciclo K01','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'K01','Turma K01');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES(${lit(campaign)},${lit(cycle)},${lit(code)},'Campanha K01','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES(${lit(offer)},${lit(campaign)},${lit(stage)},${lit(teacher)},'Professor K01',30,0);
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campaign)},${lit(klass)})`);
 for (const s of students) query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(klass)},clock_timestamp()-interval '1 day')`);
 return {cycle, klass, campaign, offer};
}
const close = c => query(`UPDATE sgtca.campanhas_academicas SET estado='encerrada' WHERE id=${lit(c.campaign)}`);
const reopen = c => query(`UPDATE sgtca.campanhas_academicas SET estado='aberta',abre_em=clock_timestamp()-interval '2 days',encerra_em=clock_timestamp()+interval '1 day' WHERE id=${lit(c.campaign)}`);
function enroll(student, c) {
 const r = query(rt(student, `SELECT sgtca.inscrever_em_campanha(${lit(c.campaign)},${lit(c.offer)},${lit(randomUUID())})`)).split(/\r?\n/).filter(x => x.startsWith('{')).at(-1);
 return JSON.parse(r).id_projeto;
}

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f) && (!process.env.SGTCATEST_LAST_MIGRATION || f.slice(0, 12) <= process.env.SGTCATEST_LAST_MIGRATION)).sort();
 assert.ok(migrations.includes('202611020048_coordinated_production_start.sql'));
 for (const file of migrations) {
  report.stage = file;
  const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 // Fixtures (superusuário local sintético).
 ids.teacher = person('professor', 'professor_orientador');
 ids.coord = person('professor', 'coordenacao'); ids.coord2 = person('professor', 'coordenacao');
 ids.noperm = person('professor', 'professor_orientador');
 ids.inactive = person('professor', 'coordenacao', false);
 ids.blocked = person('professor', 'coordenacao');
 ids.expired = person('professor', null);
 ids.batchOnly = person('professor', null); ids.exceptionOnly = person('professor', null);
 ids.scopedB = person('professor', null);
 query(`INSERT INTO sgtca.funcoes_institucionais(codigo,nome,descricao) VALUES('k01_lote','K01 lote','Somente lote sintético K01'),('k01_excecao','K01 exceção','Somente exceção sintética K01');
  INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('k01_lote','projeto.producao.liberar'),('k01_excecao','projeto.producao.liberar_excecao');
  INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(ids.batchOnly)},'k01_lote','Concessão sintética K01'),(${lit(ids.exceptionOnly)},'k01_excecao','Concessão sintética K01');
  INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao,inicio_em,fim_em) VALUES(${lit(ids.expired)},'coordenacao','Concessão expirada K01',clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day');
  INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,motivo) VALUES(${lit(ids.blocked)},'projeto.producao.liberar','Bloqueio sintético K01'),(${lit(ids.blocked)},'projeto.producao.liberar_excecao','Bloqueio sintético K01')`);
 const students = Array.from({length: 14}, () => person('aluno', 'aluno'));
 const [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12] = students;
 const unit = randomUUID(), stage = randomUUID();
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(('K01-' + unit.slice(0, 8)).toUpperCase())},'Unidade K01');INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'K01','Etapa K01')`);
 const A = context('KA', [s1, s2, s3, s5, s6, s9, s10, s12], ids.teacher, stage), B = context('KB', [s4], ids.teacher, stage),
  C = context('KC', [s7, s8], ids.teacher, stage), D = context('KD', [s11], ids.teacher, stage);
 query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(ids.scopedB)},'coordenacao','campanha',${lit(B.campaign)},'Concessão com escopo K01')`);

 const p = {};
 p.s1 = enroll(s1, A); p.s2 = enroll(s2, A); p.s3 = enroll(s3, A); p.s4 = enroll(s4, B); p.s7 = enroll(s7, C); p.s8 = enroll(s8, C); p.s11 = enroll(s11, D);
 query(rt(s1, `SELECT * FROM sgtca.alterar_tema_projeto_contextual(${lit(p.s1)},'Tema do projeto um K01')`));
 query(`UPDATE public.projetos_tca SET status='ajustes_requeridos' WHERE id=${lit(p.s3)}`);
 const s3Before = query(`SELECT atualizado_em FROM public.projetos_tca WHERE id=${lit(p.s3)}`);

 await check('048: permissões semeadas, grants efetivos por papel, dono, RLS forçada e ACL sem PUBLIC', () => {
  assert.equal(query("SELECT count(*) FROM sgtca.funcoes_permissoes WHERE funcao_codigo='coordenacao' AND permissao_codigo IN ('projeto.producao.liberar','projeto.producao.liberar_excecao')"), '2');
  assert.equal(query("SELECT count(*) FROM sgtca.funcoes_permissoes WHERE permissao_codigo IN ('projeto.producao.liberar','projeto.producao.liberar_excecao') AND funcao_codigo<>'coordenacao' AND funcao_codigo NOT LIKE 'k01_%'"), '0');
  const publicFns = ['sgtca.previa_inicio_producao_campanha(uuid)', 'sgtca.iniciar_producao_campanha(uuid,uuid,integer)', 'sgtca.iniciar_producao_projeto_excecao(uuid,uuid,uuid,text)'];
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance', 'sgtca_owner']) {
   for (const fn of publicFns) assert.equal(query(`SELECT has_function_privilege(${lit(role)},'${fn}','EXECUTE')`), role === 'sgtca_api' || role === 'sgtca_owner' ? 't' : 'f', role + ' ' + fn);
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._contagens_producao_048(uuid)','EXECUTE')`), role === 'sgtca_owner' ? 't' : 'f', role + ' helper');
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._exigir_campanha_encerrada_048()','EXECUTE')`), role === 'sgtca_owner' ? 't' : 'f', role + ' trigger fn');
   for (const table of ['liberacoes_producao_campanha', 'liberacoes_producao_excecao']) {
    const expected = role === 'sgtca_owner' ? 't' : 'f';
    assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.${table}',(CASE WHEN pg_catalog.current_setting('server_version_num')::int>=170000 THEN 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN' ELSE 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER' END))`), expected, role + ' ' + table);
   }
  }
  assert.equal(query("SELECT count(*) FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid IN ('sgtca.previa_inicio_producao_campanha(uuid)'::regprocedure,'sgtca.iniciar_producao_campanha(uuid,uuid,integer)'::regprocedure,'sgtca.iniciar_producao_projeto_excecao(uuid,uuid,uuid,text)'::regprocedure,'sgtca._contagens_producao_048(uuid)'::regprocedure) AND a.grantee=0"), '0');
  assert.equal(query("SELECT count(*) FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE c.oid IN ('sgtca.liberacoes_producao_campanha'::regclass,'sgtca.liberacoes_producao_excecao'::regclass) AND a.grantee=0"), '0');
  assert.equal(query("SELECT bool_and(relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner)='sgtca_owner') FROM pg_class WHERE oid IN ('sgtca.liberacoes_producao_campanha'::regclass,'sgtca.liberacoes_producao_excecao'::regclass)"), 't');
  assert.equal(query("SELECT bool_and(prosecdef AND pg_get_userbyid(proowner)='sgtca_owner' AND proconfig::text LIKE '%search_path=pg_catalog, pg_temp%') FROM pg_proc WHERE proname IN ('previa_inicio_producao_campanha','iniciar_producao_campanha','iniciar_producao_projeto_excecao','_contagens_producao_048') AND pronamespace='sgtca'::regnamespace"), 't');
 });

 await check('negativas: sem ator, ator inativo/ausente do cadastro, sem permissão, bloqueada, expirada, escopo de outra campanha', () => {
  const sqls = [preview(null, A.campaign), lote(A.campaign, randomUUID(), 2), excecao(randomUUID(), s1, randomUUID(), JUST)];
  for (const sql of sqls) {
   denied(`BEGIN;SET LOCAL ROLE sgtca_api;${sql};COMMIT`, /SGTCA_ATOR_AUSENTE/);
   denied(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id','nao-e-uuid',true);${sql};COMMIT`, /SGTCA_ATOR_INVALIDO/);
   denied(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(randomUUID())},true);${sql};COMMIT`, /SGTCA_ATOR_NAO_AUTORIZADO|PRODUCAO_PARAMETROS_INVALIDOS/);
  }
  for (const who of [ids.inactive]) for (const sql of [preview(who, A.campaign), lote(A.campaign, randomUUID(), 2), excecao(p.s1, s1, randomUUID(), JUST)]) deniedAs(who, sql, /SGTCA_ATOR_NAO_AUTORIZADO/);
  for (const who of [ids.noperm, ids.blocked, ids.expired, s1, ids.exceptionOnly, ids.scopedB]) {
   deniedAs(who, lote(A.campaign, randomUUID(), 2), /SGTCA_ACESSO_NEGADO/);
   if (who !== ids.exceptionOnly) deniedAs(who, preview(who, A.campaign), /SGTCA_ACESSO_NEGADO/);
  }
  for (const who of [ids.noperm, ids.blocked, ids.expired, s1, ids.batchOnly, ids.scopedB]) deniedAs(who, excecao(p.s1, s1, randomUUID(), JUST), /SGTCA_ACESSO_NEGADO/);
  // Quem não tem permissão não sonda a existência de campanha/projeto.
  deniedAs(ids.noperm, preview(ids.noperm, randomUUID()), /SGTCA_ACESSO_NEGADO/);
  deniedAs(ids.noperm, excecao(randomUUID(), s1, randomUUID(), JUST), /SGTCA_ACESSO_NEGADO/);
  deniedAs(ids.coord, preview(ids.coord, randomUUID()), /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  deniedAs(ids.coord, lote(randomUUID(), randomUUID(), 0), /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  deniedAs(ids.coord, excecao(randomUUID(), s1, randomUUID(), JUST), /SGTCA_PROJETO_NAO_ENCONTRADO/);
  // Permissão com escopo de campanha B funciona somente em B e não em A.
  assert.equal(json(ids.scopedB, preview(ids.scopedB, B.campaign)).id_campanha, B.campaign);
  deniedAs(ids.scopedB, preview(ids.scopedB, A.campaign), /SGTCA_ACESSO_NEGADO/);
  // NULLs.
  deniedAs(ids.coord, `SELECT sgtca.previa_inicio_producao_campanha(NULL)`, /PRODUCAO_PARAMETROS_INVALIDOS/);
  deniedAs(ids.coord, `SELECT sgtca.iniciar_producao_campanha(NULL,${lit(randomUUID())},1)`, /PRODUCAO_PARAMETROS_INVALIDOS/);
  deniedAs(ids.coord, `SELECT sgtca.iniciar_producao_campanha(${lit(A.campaign)},NULL,1)`, /PRODUCAO_PARAMETROS_INVALIDOS/);
  deniedAs(ids.coord, lote(A.campaign, randomUUID(), null), /PRODUCAO_PARAMETROS_INVALIDOS/);
  deniedAs(ids.coord, lote(A.campaign, randomUUID(), -1), /PRODUCAO_PARAMETROS_INVALIDOS/);
  deniedAs(ids.coord, `SELECT sgtca.iniciar_producao_projeto_excecao(NULL,${lit(s1)},${lit(randomUUID())},${lit(JUST)})`, /PRODUCAO_PARAMETROS_INVALIDOS/);
  deniedAs(ids.coord, `SELECT sgtca.iniciar_producao_projeto_excecao(${lit(p.s1)},NULL,${lit(randomUUID())},${lit(JUST)})`, /PRODUCAO_PARAMETROS_INVALIDOS/);
  deniedAs(ids.coord, `SELECT sgtca.iniciar_producao_projeto_excecao(${lit(p.s1)},${lit(s1)},NULL,${lit(JUST)})`, /PRODUCAO_PARAMETROS_INVALIDOS/);
  deniedAs(ids.coord, `SELECT sgtca.iniciar_producao_projeto_excecao(${lit(p.s1)},${lit(s1)},${lit(randomUUID())},NULL)`, /PRODUCAO_PARAMETROS_INVALIDOS/);
  // Outros papéis de banco não executam nem leem as tabelas.
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   denied(`BEGIN;SET LOCAL ROLE ${role};${lote(A.campaign, randomUUID(), 2)};COMMIT`, /permission denied/);
   denied(`BEGIN;SET LOCAL ROLE ${role};SELECT * FROM sgtca.liberacoes_producao_campanha;COMMIT`, /permission denied/);
  }
  assert.equal(count('sgtca.liberacoes_producao_campanha'), 0);
 });

 await check('campanha aberta: prévia informa estado e bloqueio; início negado sem alterar nada', () => {
  const pv = json(ids.coord, preview(ids.coord, A.campaign));
  assert.equal(pv.estado, 'aberta'); assert.equal(pv.pode_iniciar, false); assert.equal(pv.lote, null);
  deniedAs(ids.coord, lote(A.campaign, randomUUID(), pv.contagens.elegiveis), /PRODUCAO_CAMPANHA_NAO_ENCERRADA/);
  assert.equal(status(p.s1), 'inscrito');
  query(`UPDATE sgtca.campanhas_academicas SET estado='cancelada' WHERE id=${lit(D.campaign)}`);
  deniedAs(ids.coord, lote(D.campaign, randomUUID(), 1), /PRODUCAO_CAMPANHA_NAO_ENCERRADA/);
  query(`UPDATE sgtca.campanhas_academicas SET estado='aberta' WHERE id=${lit(D.campaign)}`);
  assert.equal(count('sgtca.liberacoes_producao_campanha'), 0);
 });

 close(A); close(B); close(C); close(D);

 await check('prévia: contagens corretas, sem dados pessoais e sem efeitos', () => {
  const eventsBefore = count('sgtca.eventos_auditoria');
  const raw1 = value(ids.coord, preview(ids.coord, A.campaign)), pv = JSON.parse(raw1);
  assert.deepEqual(Object.keys(pv).sort(), ['agora_servidor', 'contagens', 'estado', 'id_campanha', 'lote', 'pode_iniciar']);
  assert.equal(pv.estado, 'encerrada'); assert.equal(pv.pode_iniciar, true);
  assert.deepEqual(pv.contagens, {elegiveis: 2, sem_tema: 1, em_outros_estados: 1, orientador_inativo: 0, aluno_inativo: 0, inscricoes_sem_projeto: 0});
  for (const id of [...people, p.s1, p.s2]) assert.ok(!raw1.includes(id), 'prévia não deve conter identificadores de pessoas/projetos');
  assert.ok(!/Tema do projeto|example\.test|Pessoa sintética/.test(raw1));
  assert.equal(count('sgtca.eventos_auditoria'), eventsBefore); assert.equal(status(p.s1), 'inscrito');
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.teacher)}`);
  assert.equal(json(ids.coord, preview(ids.coord, A.campaign)).contagens.orientador_inativo, 2);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.teacher)}`);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(s2)}`);
  assert.equal(json(ids.coord, preview(ids.coord, A.campaign)).contagens.aluno_inativo, 1);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(s2)}`);
 });

 await check('contagem divergente e inconsistência bloqueiam sem mudar nada', () => {
  for (const n of [0, 1, 3]) deniedAs(ids.coord, lote(A.campaign, randomUUID(), n), /PRODUCAO_CONTAGEM_DIVERGENTE/);
  assert.equal(status(p.s1), 'inscrito'); assert.equal(status(p.s2), 'inscrito'); assert.equal(count('sgtca.liberacoes_producao_campanha'), 0);
  assert.equal(count('sgtca.eventos_auditoria', "acao='projeto.producao_lote_liberada'"), 0);
  // Aluno/orientador inativo em projeto elegível bloqueia o lote e a prévia.
  for (const [who, key] of [[ids.teacher, 'orientador_inativo'], [s2, 'aluno_inativo']]) {
   query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(who)}`);
   try {
    const pv = json(ids.coord, preview(ids.coord, A.campaign));
    assert.equal(pv.pode_iniciar, false); assert.ok(pv.contagens[key] > 0);
    deniedAs(ids.coord, lote(A.campaign, randomUUID(), 2), /PRODUCAO_INCONSISTENCIA/);
   } finally {query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(who)}`);}
  }
  assert.equal(status(p.s1), 'inscrito'); assert.equal(count('sgtca.liberacoes_producao_campanha'), 0);
  const ghost = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_ciclo,id_etapa,id_professor) VALUES(${lit(ghost)},${lit(A.campaign)},${lit(A.offer)},${lit(s5)},${lit(randomUUID())},${lit(A.cycle)},${lit(stage)},${lit(ids.teacher)})`);
  try {
   const pv = json(ids.coord, preview(ids.coord, A.campaign));
   assert.equal(pv.contagens.inscricoes_sem_projeto, 1); assert.equal(pv.pode_iniciar, false);
   deniedAs(ids.coord, lote(A.campaign, randomUUID(), 2), /PRODUCAO_INCONSISTENCIA/);
  } finally {query(`SET session_replication_role=replica;DELETE FROM sgtca.inscricoes_campanhas WHERE id=${lit(ghost)}`);}
  assert.equal(status(p.s1), 'inscrito'); assert.equal(count('sgtca.liberacoes_producao_campanha'), 0);
  assert.equal(json(ids.coord, preview(ids.coord, A.campaign)).contagens.inscricoes_sem_projeto, 0);
 });

 await check('P1: lote sobre campanha gravada aberta com janela vencida grava encerrada e impede reabertura por configurar_campanha', () => {
  const F = context('KF', [s12], ids.teacher, stage), sf = enroll(s12, F);
  query(`UPDATE sgtca.campanhas_academicas SET abre_em=clock_timestamp()-interval '2 days',encerra_em=clock_timestamp()-interval '1 hour' WHERE id=${lit(F.campaign)}`);
  assert.equal(query(`SELECT estado FROM sgtca.campanhas_academicas WHERE id=${lit(F.campaign)}`), 'aberta');
  assert.equal(json(ids.coord, preview(ids.coord, F.campaign)).estado, 'encerrada');
  // Defesa: sem o estado final gravado nenhum lote pode ser inserido, nem por superusuário.
  denied(`INSERT INTO sgtca.liberacoes_producao_campanha(id_campanha,confirmada_por,requisicao,quantidade,quantidade_esperada,projetos) VALUES(${lit(F.campaign)},${lit(ids.coord)},${lit(randomUUID())},0,0,ARRAY[]::uuid[])`, /PRODUCAO_CAMPANHA_NAO_ENCERRADA/);
  assert.equal(json(ids.coord, lote(F.campaign, randomUUID(), 1)).quantidade, 1);
  assert.equal(query(`SELECT estado FROM sgtca.campanhas_academicas WHERE id=${lit(F.campaign)}`), 'encerrada');
  assert.equal(status(sf), 'em_producao');
  const reopen = (state) => `SELECT sgtca.configurar_campanha(${lit(F.campaign)},${lit(state)},clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 day','Tentativa de reabrir após o lote')`;
  deniedAs(ids.coord, reopen('aberta'), /SGTCA_ESTADO_FINAL/);
  deniedAs(ids.coord, reopen('agendada'), /SGTCA_ESTADO_FINAL/);
  assert.equal(query(`SELECT estado FROM sgtca.campanhas_academicas WHERE id=${lit(F.campaign)}`), 'encerrada');
 });

 let first;
 await check('lote muda somente inscritos da campanha (com e sem tema); outros estados e outras campanhas intactos; auditoria mínima', () => {
  const reqA = randomUUID(); ids.reqA = reqA;
  first = json(ids.coord, lote(A.campaign, reqA, 2));
  assert.equal(first.replay, false); assert.equal(first.quantidade, 2); assert.equal(first.id_campanha, A.campaign);
  assert.equal(status(p.s1), 'em_producao'); assert.equal(status(p.s2), 'em_producao');
  assert.equal(query(`SELECT tema_proposto IS NULL FROM public.projetos_tca WHERE id=${lit(p.s2)}`), 't');
  assert.equal(status(p.s3), 'ajustes_requeridos');
  assert.equal(query(`SELECT atualizado_em FROM public.projetos_tca WHERE id=${lit(p.s3)}`), s3Before);
  for (const k of ['s4', 's7', 's8', 's11']) assert.equal(status(p[k]), 'inscrito');
  const row = JSON.parse(query(`SELECT row_to_json(l) FROM sgtca.liberacoes_producao_campanha l WHERE id_campanha=${lit(A.campaign)}`));
  assert.equal(row.quantidade, 2); assert.equal(row.quantidade_esperada, 2); assert.equal(row.confirmada_por, ids.coord); assert.equal(row.requisicao, reqA);
  assert.deepEqual(row.projetos.slice().sort(), [p.s1, p.s2].sort());
  const ev = JSON.parse(query(`SELECT row_to_json(e) FROM sgtca.eventos_auditoria e WHERE acao='projeto.producao_lote_liberada' AND id_recurso=${lit(A.campaign)}`));
  assert.equal(ev.id_ator, ids.coord); assert.equal(ev.recurso, 'campanha'); assert.equal(ev.id_recurso, A.campaign);
  assert.deepEqual(Object.keys(ev.metadados).sort(), ['id_campanha', 'quantidade']);
  const pv = json(ids.coord, preview(ids.coord, A.campaign));
  assert.equal(pv.pode_iniciar, false); assert.equal(pv.lote.quantidade, 2); assert.equal(pv.contagens.elegiveis, 0);
 });

 await check('replay idempotente; outra requisição, outro ator ou outra contagem não reutilizam o lote', () => {
  const again = json(ids.coord, lote(A.campaign, ids.reqA, 2));
  assert.equal(again.replay, true); assert.equal(again.confirmada_em, first.confirmada_em); assert.equal(again.quantidade, 2);
  assert.equal(count('sgtca.eventos_auditoria', `acao='projeto.producao_lote_liberada' AND id_recurso=${lit(A.campaign)}`), 1);
  deniedAs(ids.coord, lote(A.campaign, randomUUID(), 2), /PRODUCAO_JA_LIBERADA/);
  deniedAs(ids.coord2, lote(A.campaign, ids.reqA, 2), /PRODUCAO_JA_LIBERADA/);
  deniedAs(ids.coord, lote(A.campaign, ids.reqA, 5), /PRODUCAO_REQUISICAO_REUTILIZADA/);
  deniedAs(ids.coord, lote(B.campaign, ids.reqA, 1), /PRODUCAO_REQUISICAO_REUTILIZADA/);
  deniedAs(ids.noperm, lote(A.campaign, ids.reqA, 2), /SGTCA_ACESSO_NEGADO/);
  assert.equal(count('sgtca.liberacoes_producao_campanha', `id_campanha=${lit(A.campaign)}`), 1); assert.equal(status(p.s4), 'inscrito');
 });

 await check('depois do lote, enviar_banca_com_versao deixa de falhar por estado do projeto', () => {
  deniedAs(ids.teacher, `SELECT * FROM sgtca.enviar_banca_com_versao(${lit(p.s4)},${lit(randomUUID())})`, /BANCA_NAO_AUTORIZADA/);
  deniedAs(ids.teacher, `SELECT * FROM sgtca.enviar_banca_com_versao(${lit(p.s1)},${lit(randomUUID())})`, /BANCA_NAO_PREPARADA/);
 });

 await check('falha de auditoria desfaz status e registro do lote', () => {
  query("CREATE FUNCTION public.k01_falhar_evento() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao='projeto.producao_lote_liberada' THEN RAISE EXCEPTION 'K01_FALHA_AUDITORIA'; END IF; RETURN NEW; END $$;CREATE TRIGGER k01_falhar_evento BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.k01_falhar_evento()");
  try {deniedAs(ids.coord, lote(D.campaign, randomUUID(), 1), /K01_FALHA_AUDITORIA/);}
  finally {query('DROP TRIGGER k01_falhar_evento ON sgtca.eventos_auditoria;DROP FUNCTION public.k01_falhar_evento()');}
  assert.equal(status(p.s11), 'inscrito'); assert.equal(count('sgtca.liberacoes_producao_campanha', `id_campanha=${lit(D.campaign)}`), 0);
  assert.equal(json(ids.coord, lote(D.campaign, randomUUID(), 1)).replay, false);
  assert.equal(status(p.s11), 'em_producao');
 });

 await check('corrida: dois lotes concorrentes da mesma campanha produzem um vencedor', async () => {
  const reqHeld = randomUUID(), reqSecond = randomUUID();
  const held = launchHeld(`SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(ids.coord)},true);${lote(C.campaign, reqHeld, 2)}`, 'producao_held');
  await held.ready();
  const second = launch(rt(ids.coord2, lote(C.campaign, reqSecond, 2)), 'producao_segundo');
  const early = await Promise.race([second.then(() => 'terminou'), sleep(700).then(() => 'bloqueado')]);
  assert.equal(early, 'bloqueado');
  held.finish(true);
  const [h, s] = await Promise.all([held.done, second]);
  assert.equal(h.code, 0, h.err); assert.notEqual(s.code, 0); assert.match(s.err, /PRODUCAO_JA_LIBERADA/);
  assert.equal(count('sgtca.liberacoes_producao_campanha', `id_campanha=${lit(C.campaign)}`), 1);
  assert.equal(count('sgtca.eventos_auditoria', `acao='projeto.producao_lote_liberada' AND id_recurso=${lit(C.campaign)}`), 1);
  assert.equal(status(p.s7), 'em_producao'); assert.equal(status(p.s8), 'em_producao');
  // Sem barreira: duas tentativas simultâneas em campanha ainda sem lote (B) também geram um único lote.
  const rs = await Promise.all([launch(rt(ids.coord, lote(B.campaign, randomUUID(), 1)), 'producao_race_a'), launch(rt(ids.coord2, lote(B.campaign, randomUUID(), 1)), 'producao_race_b')]);
  assert.equal(rs.filter(r => r.code === 0).length, 1, JSON.stringify(rs));
  assert.match(rs.find(r => r.code !== 0).err, /PRODUCAO_JA_LIBERADA/);
  assert.equal(count('sgtca.liberacoes_producao_campanha', `id_campanha=${lit(B.campaign)}`), 1);
 });

 // Inscrições posteriores ao lote de A (campanha reaberta somente como fixture).
 reopen(A); p.s6 = enroll(s6, A); p.s9 = enroll(s9, A); p.s10 = enroll(s10, A); p.s12 = enroll(s12, A); close(A);
 const loteA = JSON.parse(query(`SELECT row_to_json(l) FROM sgtca.liberacoes_producao_campanha l WHERE id_campanha=${lit(A.campaign)}`));
 assert.ok(query(`SELECT i.confirmada_em > ${lit(loteA.confirmada_em)}::timestamptz FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id WHERE p.id=${lit(p.s6)}`) === 't');

 await check('exceção: validações (permissão cruzada, aluno divergente, justificativa, projeto do lote, estado, sem lote, pessoas inativas)', () => {
  const ok = (proj, aluno, req = randomUUID(), j = JUST) => excecao(proj, aluno, req, j);
  deniedAs(ids.batchOnly, ok(p.s6, s6), /SGTCA_ACESSO_NEGADO/);
  deniedAs(ids.exceptionOnly, lote(A.campaign, randomUUID(), 0), /SGTCA_ACESSO_NEGADO/);
  deniedAs(ids.coord, ok(p.s6, s1), /PRODUCAO_ALUNO_DIVERGENTE/);
  deniedAs(ids.coord, ok(p.s6, randomUUID()), /PRODUCAO_ALUNO_DIVERGENTE/);
  for (const j of ['curta', '   curta   ', 'x'.repeat(9), 'y'.repeat(501), '          ']) deniedAs(ids.coord, ok(p.s6, s6, randomUUID(), j), /PRODUCAO_JUSTIFICATIVA_INVALIDA/);
  deniedAs(ids.coord, ok(p.s1, s1), /PRODUCAO_EXCECAO_INVALIDA/);
  deniedAs(ids.coord, ok(p.s2, s2), /PRODUCAO_EXCECAO_INVALIDA/);
  deniedAs(ids.coord, ok(p.s3, s3), /PRODUCAO_EXCECAO_INVALIDA/);
  query(`UPDATE public.projetos_tca SET status='ajustes_requeridos' WHERE id=${lit(p.s10)}`);
  try {deniedAs(ids.coord, ok(p.s10, s10), /PRODUCAO_PROJETO_ESTADO_INVALIDO/);}
  finally {query(`UPDATE public.projetos_tca SET status='inscrito' WHERE id=${lit(p.s10)}`);}
  deniedAs(ids.coord, ok(p.s11, s11), /PRODUCAO_EXCECAO_INVALIDA/);
  // (b) campanha reaberta (fixture): exceção exige campanha encerrada.
  reopen(A); deniedAs(ids.coord, ok(p.s6, s6), /PRODUCAO_CAMPANHA_NAO_ENCERRADA/); close(A);
  // (a) inscrição não posterior ao lote não pode usar a exceção, mesmo ausente do array do lote.
  const savedAt = query(`SELECT confirmada_em FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca q ON q.id_inscricao_campanha=i.id WHERE q.id=${lit(p.s6)}`);
  query(`SET session_replication_role=replica;UPDATE sgtca.inscricoes_campanhas SET confirmada_em=${lit(loteA.confirmada_em)}::timestamptz-interval '1 hour' WHERE id=(SELECT id_inscricao_campanha FROM public.projetos_tca WHERE id=${lit(p.s6)})`);
  try {deniedAs(ids.coord, ok(p.s6, s6), /PRODUCAO_EXCECAO_INVALIDA/);}
  finally {query(`SET session_replication_role=replica;UPDATE sgtca.inscricoes_campanhas SET confirmada_em=${lit(savedAt)}::timestamptz WHERE id=(SELECT id_inscricao_campanha FROM public.projetos_tca WHERE id=${lit(p.s6)})`);}
  const noLote = enrollNoLote();
  deniedAs(ids.coord, ok(noLote.project, noLote.student), /PRODUCAO_LOTE_AUSENTE/);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(s6)}`);
  deniedAs(ids.coord, ok(p.s6, s6), /PRODUCAO_PESSOA_INATIVA/);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(s6)}`);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.teacher)}`);
  deniedAs(ids.coord, ok(p.s6, s6), /PRODUCAO_PESSOA_INATIVA/);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.teacher)}`);
  assert.equal(status(p.s6), 'inscrito'); assert.equal(count('sgtca.liberacoes_producao_excecao'), 0);
 });

 function enrollNoLote() {
  // Campanha extra com lote ausente: projeto inscrito sem lote da campanha.
  const student = person('aluno', 'aluno'), E = context('KE', [student], ids.teacher, stage);
  const project = enroll(student, E); close(E); return {student, project};
 }

 let granted;
 await check('exceção posterior ao lote: libera uma vez, auditoria sem justificativa/nomes, replay idempotente', () => {
  const req = randomUUID();
  granted = json(ids.coord, excecao(p.s6, s6, req, '  ' + JUST + '  '));
  assert.equal(granted.replay, false); assert.equal(granted.id_projeto, p.s6); assert.equal(granted.id_campanha, A.campaign);
  assert.equal(status(p.s6), 'em_producao');
  const row = JSON.parse(query(`SELECT row_to_json(x) FROM sgtca.liberacoes_producao_excecao x WHERE id_projeto=${lit(p.s6)}`));
  assert.equal(row.justificativa, JUST); assert.equal(row.id_aluno, s6); assert.equal(row.confirmada_por, ids.coord); assert.equal(row.requisicao, req);
  const ev = JSON.parse(query(`SELECT row_to_json(e) FROM sgtca.eventos_auditoria e WHERE acao='projeto.producao_excecao_liberada' AND id_recurso=${lit(p.s6)}`));
  assert.equal(ev.recurso, 'projeto'); assert.equal(ev.id_ator, ids.coord); assert.deepEqual(Object.keys(ev.metadados), ['id_campanha']);
  assert.ok(!JSON.stringify(ev).includes('coordenação'));
  const again = json(ids.coord, excecao(p.s6, s6, req, JUST));
  assert.equal(again.replay, true); assert.equal(again.confirmada_em, granted.confirmada_em);
  assert.equal(count('sgtca.eventos_auditoria', "acao='projeto.producao_excecao_liberada'"), 1);
  deniedAs(ids.coord, excecao(p.s6, s6, randomUUID(), JUST), /PRODUCAO_JA_LIBERADA/);
  deniedAs(ids.coord2, excecao(p.s6, s6, req, JUST), /PRODUCAO_JA_LIBERADA/);
  deniedAs(ids.coord, excecao(p.s6, s6, req, JUST + ' alterada'), /PRODUCAO_REQUISICAO_REUTILIZADA/);
  deniedAs(ids.coord, excecao(p.s9, s9, req, JUST), /PRODUCAO_REQUISICAO_REUTILIZADA/);
  assert.equal(status(p.s9), 'inscrito'); assert.equal(count('sgtca.liberacoes_producao_excecao'), 1);
  // O lote já registrado não é afetado e continua sem novos projetos.
  assert.equal(count('sgtca.liberacoes_producao_campanha', `id_campanha=${lit(A.campaign)} AND quantidade=2`), 1);
 });

 await check('exceção: falha de auditoria desfaz; corrida de duas confirmações tem um vencedor', async () => {
  query("CREATE FUNCTION public.k01_falhar_evento() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao='projeto.producao_excecao_liberada' THEN RAISE EXCEPTION 'K01_FALHA_AUDITORIA'; END IF; RETURN NEW; END $$;CREATE TRIGGER k01_falhar_evento BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.k01_falhar_evento()");
  try {deniedAs(ids.coord, excecao(p.s9, s9, randomUUID(), JUST), /K01_FALHA_AUDITORIA/);}
  finally {query('DROP TRIGGER k01_falhar_evento ON sgtca.eventos_auditoria;DROP FUNCTION public.k01_falhar_evento()');}
  assert.equal(status(p.s9), 'inscrito'); assert.equal(count('sgtca.liberacoes_producao_excecao', `id_projeto=${lit(p.s9)}`), 0);
  const rs = await Promise.all([launch(rt(ids.coord, excecao(p.s9, s9, randomUUID(), JUST)), 'excecao_race_a'), launch(rt(ids.coord2, excecao(p.s9, s9, randomUUID(), JUST)), 'excecao_race_b')]);
  assert.equal(rs.filter(r => r.code === 0).length, 1, JSON.stringify(rs));
  assert.match(rs.find(r => r.code !== 0).err, /PRODUCAO_JA_LIBERADA/);
  assert.equal(count('sgtca.liberacoes_producao_excecao', `id_projeto=${lit(p.s9)}`), 1); assert.equal(status(p.s9), 'em_producao');
  assert.equal(status(p.s10), 'inscrito'); assert.equal(status(p.s12), 'inscrito');
 });

 await check('append-only e acesso direto: UPDATE/DELETE/TRUNCATE negados para superusuário, dono e runtime', () => {
  for (const table of ['liberacoes_producao_campanha', 'liberacoes_producao_excecao']) {
   const before = query(`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]') FROM sgtca.${table} t`);
   const col = table.endsWith('campanha') ? 'quantidade=quantidade+1' : "justificativa='Justificativa alterada indevidamente'";
   denied(`UPDATE sgtca.${table} SET ${col}`, /SGTCA_AUDITORIA_APPEND_ONLY/);
   denied(`DELETE FROM sgtca.${table}`, /SGTCA_AUDITORIA_APPEND_ONLY/);
   denied(`TRUNCATE sgtca.${table}`, /SGTCA_AUDITORIA_APPEND_ONLY/);
   for (const role of ['sgtca_api', 'service_role', 'authenticated', 'anon']) {
    denied(`BEGIN;SET LOCAL ROLE ${role};UPDATE sgtca.${table} SET ${col};COMMIT`, /permission denied/);
    denied(`BEGIN;SET LOCAL ROLE ${role};DELETE FROM sgtca.${table};COMMIT`, /permission denied/);
    denied(`BEGIN;SET LOCAL ROLE ${role};SELECT * FROM sgtca.${table};COMMIT`, /permission denied/);
    denied(`BEGIN;SET LOCAL ROLE ${role};INSERT INTO sgtca.${table} DEFAULT VALUES;COMMIT`, /permission denied/);
   }
   // O dono só tem políticas de SELECT/INSERT: UPDATE/DELETE direto não alcançam nenhuma linha.
   assert.equal(query(`BEGIN;SET LOCAL ROLE sgtca_owner;WITH u AS (UPDATE sgtca.${table} SET ${col} RETURNING 1) SELECT count(*) FROM u;COMMIT`).split(/\r?\n/).at(-1), '0');
   assert.equal(query(`BEGIN;SET LOCAL ROLE sgtca_owner;WITH d AS (DELETE FROM sgtca.${table} RETURNING 1) SELECT count(*) FROM d;COMMIT`).split(/\r?\n/).at(-1), '0');
   assert.equal(query(`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]') FROM sgtca.${table} t`), before);
  }
  // Restrições de integridade das próprias linhas.
  denied(`INSERT INTO sgtca.liberacoes_producao_excecao(id_projeto,id_aluno,confirmada_por,requisicao,justificativa) VALUES(${lit(p.s10)},${lit(s10)},${lit(ids.coord)},${lit(randomUUID())},'curta')`, /check constraint/);
  denied(`INSERT INTO sgtca.liberacoes_producao_campanha(id_campanha,confirmada_por,requisicao,quantidade,quantidade_esperada,projetos) VALUES(${lit(A.campaign)},${lit(ids.coord)},${lit(randomUUID())},0,0,ARRAY[]::uuid[])`, /duplicate key unique constraint/);
 });
 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = String(e.message).slice(0, 2000); process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'production-start-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
