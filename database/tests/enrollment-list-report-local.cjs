'use strict';
// Harness SQL sintético isolado para a migração 073 (F1-D: planilha de inscrições, uma linha por inscrição).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-enrollment-list-report', checks: [], migrations: [], limitations: [
 'Dados sintéticos; sem Auth/Storage remotos. Horários de confirmação são ajustados como fixture (session_replication_role=replica).'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(id)},true);SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const value = (id, sql) => query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1);
const json = (id, sql) => JSON.parse(value(id, sql));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(role, grant, nome) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome || 'Pessoa ' + id.slice(0, 6))},${lit(id + '@example.test')},${lit(role)});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(grant)},'Concessão sintética F1-D');` : ''));
 return id;
}
const FN = 'sgtca.relatorio_inscricoes_lista_campanha';
const lista = (who, campaign) => json(who, `SELECT ${FN}(${lit(campaign)})`);
const events = campaign => Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='relatorio.inscricoes_consultado'
  AND recurso='campanha' AND id_recurso=${lit(campaign)} AND metadados='{"relatorio":"lista"}'::jsonb`));

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611160073_enrollment_list_report.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 const coord = person('professor', 'coordenacao', 'Coordenação Fictícia');
 const coordSemIntervir = person('professor', 'coordenacao', 'Coordenação Sem Intervir');
 const coordBloqueada = person('professor', 'coordenacao', 'Coordenação Bloqueada');
 const coordInativa = person('professor', 'coordenacao', 'Coordenação Inativa');
 const A = person('professor', 'professor_orientador'), B = person('professor', 'professor_orientador');
 const sec = person('admin', 'secretaria');
 const nomes = ['Ana Júlia Conceição', 'Bruno Ávila', 'Caio Müller', 'Débora Simões', 'Érica Gonçalves', 'Fábio Ítalo'];
 const students = nomes.map(n => person('aluno', 'aluno', n));
 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), klass = randomUUID();
 const campaign = randomUUID(), empty = randomUUID(), big = randomUUID();
 const offerA = randomUUID(), offerB = randomUUID(), offerBig = randomUUID();
 const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F1D'))},'Unidade F1-D');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1 · Projeto');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(code('F1D'))},'Ciclo F1-D','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'T1','3º A · Informática');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
   (${lit(campaign)},${lit(cycle)},${lit(code('F1D'))},'Campanha F1-D','aberta',clock_timestamp()-interval '30 days',clock_timestamp()+interval '1 day'),
   (${lit(empty)},${lit(cycle)},${lit(code('VAZIA'))},'Campanha vazia','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day'),
   (${lit(big)},${lit(cycle)},${lit(code('LOTE'))},'Campanha lote','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
   (${lit(offerA)},${lit(campaign)},${lit(stage)},${lit(A)},'Profa. Ângela Ribeiro',10,0),(${lit(offerB)},${lit(campaign)},${lit(stage)},${lit(B)},'Prof. Bento Araújo',10,0),
   (${lit(offerBig)},${lit(big)},${lit(stage)},${lit(A)},'Profa. Ângela Ribeiro',2000,0);
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campaign)},${lit(klass)}),(${lit(empty)},${lit(klass)}),(${lit(big)},${lit(klass)})`);
 // Vínculo começa antes dos horários de confirmação usados abaixo (turma vigente no momento da confirmação).
 for (const s of students) query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(klass)},'2026-10-01 00:00:00-03')`);
 const e = students.map(s => json(s, `SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(offerA)},${lit(randomUUID())})`).id_inscricao);
 // Horários fixos (fixture): e1/e2 no mesmo segundo com frações diferentes; e3/e4 no MESMO instante (empate exato);
 // e5 às 23:30 de Brasília (02:30 UTC do dia seguinte).
 const at = ['2026-11-10 08:00:00.000-03', '2026-11-10 08:00:01.250-03', '2026-11-10 08:00:01.750-03',
  '2026-11-10 09:15:30.123456-03', '2026-11-10 09:15:30.123456-03', '2026-11-12 23:30:00-03'];
 query('SET session_replication_role=replica;' + e.map((id, i) => `UPDATE sgtca.inscricoes_campanhas SET confirmada_em=${lit(at[i])} WHERE id=${lit(id)};`).join(''));
 const cancel = (enrollment, why) => query(rt(coord, `SELECT sgtca.cancelar_inscricao_campanha(${lit(enrollment)},${lit(why)})`));
 const reenroll = (enrollment, mode, offer) => query(rt(coord,
  `SELECT sgtca.reinscrever_inscricao_campanha(${lit(enrollment)},${lit(mode)},${offer ? lit(offer) : 'NULL'},'Reinscrição sintética pela coordenação')`));

 await check('073: função SECURITY DEFINER do dono, search_path fixo, só sgtca_api executa', () => {
  assert.equal(query(`SELECT prosecdef AND pg_get_userbyid(proowner)='sgtca_owner' AND proconfig::text LIKE '%search_path=pg_catalog, pg_temp%'
   FROM pg_proc WHERE oid='${FN}(uuid)'::regprocedure`), 't');
  for (const role of ['PUBLIC', 'anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   if (role === 'PUBLIC') { assert.equal(query(`SELECT count(*) FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid='${FN}(uuid)'::regprocedure)) WHERE grantee=0`), '0'); continue; }
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'${FN}(uuid)','EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role);
  }
 });

 await check('073: permissão igual à dos relatórios da 065 — aluno, orientador, secretaria, bloqueada, inativa e sem ator são negados', () => {
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(coordBloqueada)},'campanhas.gerenciar','campanha',${lit(campaign)},'Bloqueio sintético F1-D')`);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(coordInativa)}`);
  const before = events(campaign);
  for (const who of [students[0], A, sec, coordBloqueada])
   denied(rt(who, `SELECT ${FN}(${lit(campaign)})`), /SGTCA_ACESSO_NEGADO/);
  denied(rt(coordInativa, `SELECT ${FN}(${lit(campaign)})`), /SGTCA_ATOR|SGTCA_ACESSO_NEGADO/);
  denied(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT ${FN}(${lit(campaign)});COMMIT;`, /SGTCA_ATOR/);
  denied(rt(coord, `SELECT ${FN}(${lit(randomUUID())})`), /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  denied(rt(coord, `SELECT ${FN}(NULL)`), /SGTCA_CAMPANHA_INVALIDA/);
  for (const role of ['authenticated', 'anon']) denied(`BEGIN;SET LOCAL ROLE ${role};SELECT ${FN}(${lit(campaign)});COMMIT;`, /permission denied/);
  // a mesma pessoa continua barrada no relatório de vagas (paridade com a 065)
  denied(rt(coordBloqueada, `SELECT sgtca.relatorio_inscricoes_campanha(${lit(campaign)})`), /SGTCA_ACESSO_NEGADO/);
  assert.equal(events(campaign), before, 'consulta negada não deixa evento');
 });

 let first;
 await check('073: ordem de chegada pela confirmação; frações de segundo contam; empate exato desempata pelo id, sempre igual', () => {
  first = lista(coord, campaign);
  const expected = query(`SELECT string_agg(id::text,',' ORDER BY confirmada_em,id) FROM sgtca.inscricoes_campanhas WHERE id_campanha=${lit(campaign)}`).split(',');
  assert.equal(first.inscricoes.length, 6);
  assert.deepEqual(first.inscricoes.map(r => r.ordem), [1, 2, 3, 4, 5, 6]);
  const byName = Object.fromEntries(first.inscricoes.map(r => [r.aluno, r]));
  assert.deepEqual(first.inscricoes.map(r => students[nomes.indexOf(r.aluno)]).map(s => e[students.indexOf(s)]), expected);
  assert.ok(byName[nomes[1]].ordem < byName[nomes[2]].ordem, 'mesmo segundo: a fração decide');
  assert.equal(byName[nomes[1]].confirmada_em_local, '10/11/2026 08:00:01');
  assert.equal(byName[nomes[2]].confirmada_em_local, '10/11/2026 08:00:01');
  const [x3, x4] = [e[3], e[4]].sort();
  assert.ok(byName[nomes[e.indexOf(x3)]].ordem < byName[nomes[e.indexOf(x4)]].ordem, 'empate exato: menor id primeiro');
  for (let i = 0; i < 3; i++) assert.deepEqual(lista(coord, campaign).inscricoes.map(r => r.aluno), first.inscricoes.map(r => r.aluno), 'determinístico');
  const r0 = byName[nomes[0]];
  assert.deepEqual([r0.turma, r0.orientador, r0.etapa, r0.estado, r0.cancelada_em, r0.motivo_cancelamento, r0.motivo_restrito, r0.substitui_ordem, r0.reativada_em_local],
   ['3º A · Informática', 'Profa. Ângela Ribeiro', 'Etapa 1 · Projeto', 'confirmada', null, null, false, null, null]);
  assert.deepEqual(first.resumo, {total: 6, confirmadas: 6, canceladas: 0});
  assert.equal(first.truncado, false); assert.equal(first.teto, 1000); assert.equal(first.fuso, 'America/Sao_Paulo');
  assert.match(first.gerado_em_local, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/);
 });

 await check('073: fuso — confirmação às 23:30 de Brasília continua no mesmo dia (instante UTC preservado)', () => {
  const r = first.inscricoes.find(x => x.aluno === nomes[5]);
  assert.equal(r.confirmada_em_local, '12/11/2026 23:30:00');
  assert.equal(new Date(r.confirmada_em).toISOString(), '2026-11-13T02:30:00.000Z');
  // independe do TimeZone da sessão
  const out = query(`SET TimeZone='Asia/Tokyo';` + rt(coord, `SELECT ${FN}(${lit(campaign)})`)).split(/\r?\n/).filter(Boolean).at(-1);
  assert.equal(JSON.parse(out).inscricoes.find(x => x.aluno === nomes[5]).confirmada_em_local, '12/11/2026 23:30:00');
 });

 await check('073: cancelada mantém a posição, com data e motivo; reinscrição nova aponta a cancelada; reativação marcada', () => {
  cancel(e[1], '=SOMA(A1:A9) desistência registrada');
  reenroll(e[1], 'projeto_novo', offerB);
  cancel(e[3], '+ trocou de turma no meio do semestre');
  reenroll(e[3], 'mesmo_projeto');
  cancel(e[4], '@aluno pediu cancelamento; "aspas" e acentuação');
  cancel(e[2], '-1 vaga: transferência de escola');
  const d = lista(coord, campaign);
  assert.deepEqual(d.resumo, {total: 7, confirmadas: 4, canceladas: 3});
  assert.deepEqual(d.inscricoes.map(r => r.ordem), [1, 2, 3, 4, 5, 6, 7]);
  const old = d.inscricoes.find(r => r.ordem === 2), novo = d.inscricoes.at(-1);
  assert.equal(old.aluno, nomes[1]); assert.equal(old.estado, 'cancelada');
  assert.equal(old.motivo_cancelamento, '=SOMA(A1:A9) desistência registrada'); assert.equal(old.motivo_restrito, false);
  assert.match(old.cancelada_em_local, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/); assert.ok(old.cancelada_em);
  assert.deepEqual([novo.aluno, novo.estado, novo.orientador, novo.substitui_ordem, novo.ordem], [nomes[1], 'confirmada', 'Prof. Bento Araújo', 2, 7]);
  const react = d.inscricoes.find(r => r.aluno === nomes[3]);
  assert.deepEqual([react.estado, react.motivo_cancelamento, react.cancelada_em], ['confirmada', null, null]);
  assert.match(react.reativada_em_local, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/);
  assert.equal(react.ordem, first.inscricoes.find(r => r.aluno === nomes[3]).ordem, 'reativação mantém a posição original');
  assert.equal(d.inscricoes.find(r => r.aluno === nomes[4]).motivo_cancelamento, '@aluno pediu cancelamento; "aspas" e acentuação');
  assert.equal(d.inscricoes.find(r => r.aluno === nomes[2]).motivo_cancelamento, '-1 vaga: transferência de escola');
  // nenhum dado de identidade além de nome e turma
  const text = JSON.stringify(d);
  assert.doesNotMatch(text, /@example\.test|"email"|"id_aluno"|"id_professor"|"cancelada_por"|"requisicao_id"/);
  for (const s of students) assert.ok(!text.includes(s), 'sem id de aluno');
 });

 await check('073: quem gerencia sem "campanhas.intervir" vê a lista, mas não o motivo (motivo_restrito)', () => {
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(coordSemIntervir)},'campanhas.intervir','campanha',${lit(campaign)},'Bloqueio sintético F1-D')`);
  const d = lista(coordSemIntervir, campaign);
  assert.equal(d.inscricoes.length, 7);
  for (const r of d.inscricoes) {
   assert.equal(r.motivo_cancelamento, null);
   assert.equal(r.motivo_restrito, r.estado === 'cancelada');
  }
  assert.ok(d.inscricoes.find(r => r.estado === 'cancelada').cancelada_em_local, 'data do cancelamento continua visível');
 });

 await check('073: campanha sem inscrições devolve lista vazia, zeros e evento de auditoria', () => {
  const before = events(empty);
  const d = lista(coord, empty);
  assert.deepEqual([d.inscricoes, d.resumo, d.truncado], [[], {total: 0, confirmadas: 0, canceladas: 0}, false]);
  assert.equal(events(empty), before + 1);
 });

 await check('073: teto de 1000 linhas, total e "truncado"; a ordem continua global', () => {
  query(`SET session_replication_role=replica;
   CREATE TEMP TABLE lote AS SELECT gen_random_uuid() AS id,n FROM generate_series(1,1001) n;
   INSERT INTO public.usuarios(id,nome,email,funcao) SELECT id,'Aluno lote '||lpad(n::text,4,'0'),id::text||'@example.test','aluno' FROM lote;
   INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,estado,requisicao_id,confirmada_em,id_ciclo,id_etapa,id_professor)
    SELECT ${lit(big)},${lit(offerBig)},id,'confirmada',gen_random_uuid(),timestamptz '2026-11-01 10:00:00-03'+n*interval '1 second',${lit(cycle)},${lit(stage)},${lit(A)} FROM lote;`);
  const d = lista(coord, big);
  assert.equal(d.inscricoes.length, 1000); assert.equal(d.resumo.total, 1001); assert.equal(d.truncado, true);
  assert.equal(d.inscricoes[0].aluno, 'Aluno lote 0001'); assert.equal(d.inscricoes.at(-1).ordem, 1000);
  assert.equal(d.inscricoes.at(-1).aluno, 'Aluno lote 1000'); assert.equal(d.inscricoes[0].turma, null, 'sem vínculo: turma vazia');
 });

 await check('073: auditoria — mesmo evento da 065, ator e request do token, sem dados das linhas', () => {
  const rows = query(`SELECT id_ator||'|'||recurso||'|'||metadados::text||'|'||(request_id IS NOT NULL) FROM sgtca.eventos_auditoria
   WHERE acao='relatorio.inscricoes_consultado' AND id_recurso=${lit(campaign)} ORDER BY ocorrido_em`).split(/\r?\n/).filter(Boolean);
  assert.ok(rows.length >= 7);
  for (const r of rows) assert.ok(r === `${coord}|campanha|{"relatorio": "lista"}|true` || r === `${coordSemIntervir}|campanha|{"relatorio": "lista"}|true`, r);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='relatorio.inscricoes_consultado' AND metadados::text ~ '(SOMA|desist|Ana|Ângela)'`), '0');
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'enrollment-list-report-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
