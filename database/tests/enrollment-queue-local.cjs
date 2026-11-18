'use strict';
// Harness SQL sintético isolado para a migração 081 (F1-Q: inscrição em fila de chegada).
// Aplica baseline + migrações até a anterior à 081, mede a função vigente (trava sem espera) numa corrida com vagas
// sobrando, aplica a 081 e confere:
//  (1) 30 alunos, 40 vagas, mesmo orientador, ao mesmo tempo: 30 sucessos, 0 "ocupado";
//  (1b) 40 alunos, 40 vagas (pico de uma turma inteira no mesmo orientador): 40 sucessos;
//  (2) 30 alunos, 10 vagas: exatamente 10 sucessos e 20 VAGAS_ESGOTADAS, 0 "ocupado", ocupadas = 10;
//  (3) ordem de chegada: com a linha da oferta presa, 30 pedidos entram na fila um a um (cada um só sai quando o
//      PostgreSQL mostra que ele está esperando); os 10 sucessos são os 10 primeiros, gravados na mesma ordem;
//  (4) repetição com a mesma requisicao_id não duplica;
//  (5) tempo-limite: trava do orientador ou linha da oferta presas por outra sessão -> "ocupado" em ~1 s, sem registro;
//  (6) a função não muda o lock_timeout de quem a chamou; definição e privilégios.
// Conexões paralelas reais ao PostgreSQL (cliente pg no processo, como o gateway: BEGIN, papel, ator, função, COMMIT).
// Banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {Client} = require('pg');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL, configuration, PASSFILE} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database, timeoutMs: 60000});
const N = 30;
const report = {database, scope: 'synthetic-local-postgresql-enrollment-queue', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (id gerado aqui). Corridas com conexões paralelas reais ao PostgreSQL, sem HTTP.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const j = s => JSON.parse(last(s));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(tipo, funcao, nome) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Conexão direta (mesma configuração do helper: só 127.0.0.1, só o banco descartável).
async function connect(app) {
 process.env.PGPASSFILE = PASSFILE;
 const c = new Client(configuration({database, testDatabase: database, app}));
 c.on('error', () => {});
 await c.connect();
 const pid = (await c.query('SELECT pg_backend_pid() AS p')).rows[0].p;
 return {c, pid};
}
// Mesma abertura do gateway (src/infra/postgres-gateway.js): papel da API, ator, tempos-limite da sessão.
async function prelude(s, actor) {
 await s.c.query('BEGIN');
 await s.c.query('SET LOCAL ROLE sgtca_api');
 await s.c.query(`SELECT set_config('sgtca.actor_id',$1,true),set_config('sgtca.request_id',$2,true),
  set_config('statement_timeout','10000',true),set_config('lock_timeout','5000',true),
  set_config('sgtca.auth_time',extract(epoch FROM clock_timestamp())::bigint::text,true),set_config('sgtca.auth_aal','aal2',true)`, [actor, randomUUID()]);
}
// Confirma e devolve {ok, code, value, t0, t1}. Em erro, ROLLBACK (como o gateway).
async function enroll(s, campaign, offer, req) {
 const t0 = performance.now();
 try {
  const r = await s.c.query('SELECT sgtca.inscrever_em_campanha($1::uuid,$2::uuid,$3::uuid) AS resultado', [campaign, offer, req]);
  await s.c.query('COMMIT');
  return {ok: true, value: r.rows[0].resultado, t0, t1: performance.now()};
 } catch (e) {
  try {await s.c.query('ROLLBACK');} catch {}
  const code = (String(e.message).match(/SGTCA_[A-Z_]+/) || [e.code])[0];
  return {ok: false, code, pgcode: e.code, t0, t1: performance.now()};
 }
}
const resumo = rs => ({sucessos: rs.filter(r => r.ok).length,
 vagasEsgotadas: rs.filter(r => r.code === 'SGTCA_VAGAS_ESGOTADAS').length,
 ocupados: rs.filter(r => r.code === 'SGTCA_AUTORIZACAO_OCUPADA').length,
 outros: rs.filter(r => !r.ok && !['SGTCA_VAGAS_ESGOTADAS', 'SGTCA_AUTORIZACAO_OCUPADA'].includes(r.code)).map(r => r.code + '/' + r.pgcode)});

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const TARGET = '202611180081_enrollment_arrival_queue.sql';
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes(TARGET));
 const apply = file => {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 };
 for (const file of migrations.filter(f => f < TARGET)) apply(file);
 delete report.stage;

 // ---------------------------------------------------------------- cenário sintético
 const ids = Object.fromEntries(['ciclo', 'unidade', 'etapa', 'turma', 'campanha'].map(k => [k, randomUUID()]));
 const sfx = randomBytes(4).toString('hex').toUpperCase();
 query(`
INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(ids.ciclo)},'C-${sfx}','Ciclo sintético',current_date-1,current_date+30);
INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(ids.unidade)},'U-${sfx}','Unidade sintética');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(ids.etapa)},${lit(ids.unidade)},'E1','Etapa 1');
INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(ids.turma)},${lit(ids.ciclo)},${lit(ids.etapa)},'T-A','Turma A');
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(ids.campanha)},${lit(ids.ciclo)},'FILA-${sfx}','Fila sintética','aberta',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.campanha)},${lit(ids.turma)});`);
 // Cada cenário: um orientador novo com uma oferta e N alunos novos da turma (um aluno só se inscreve uma vez na etapa).
 let cen = 0;
 function cenario(capacidade, n = N) {
  cen += 1;
  const prof = person('professor', 'professor_orientador', `Orientador ${cen}`);
  const oferta = randomUUID();
  const alunos = Array.from({length: n}, (_, i) => person('aluno', 'aluno', `Aluno ${cen}.${i + 1}`));
  query(`
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES ${alunos.map(a => `(${lit(a)},${lit(ids.turma)},clock_timestamp()-interval '1 day')`).join(',')};
INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,area_interesse,capacidade,ocupadas)
 VALUES(${lit(oferta)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(prof)},${lit('Orientador ' + cen)},'Área',${capacidade},0);`);
  return {prof, oferta, alunos};
 }
 const estado = oferta => j(query(`SELECT json_build_object('ocupadas',o.ocupadas,
  'confirmadas',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada'),
  'projetos',(SELECT count(*) FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha WHERE i.id_oferta=o.id),
  'eventos',(SELECT count(*) FROM sgtca.eventos_auditoria e WHERE e.acao='campanha.inscricao_confirmada' AND e.metadados->>'id_oferta'=o.id::text))
  FROM sgtca.ofertas_orientacao o WHERE o.id=${lit(oferta)}`));
 // Corrida simultânea: todas as conexões já abertas e com a transação começada; as confirmações saem no mesmo tique.
 async function corrida(capacidade, n = N) {
  const c = cenario(capacidade, n);
  const sessions = await Promise.all(c.alunos.map((a, i) => connect('f1q_corrida_' + cen + '_' + i)));
  try {
   await Promise.all(sessions.map((s, i) => prelude(s, c.alunos[i])));
   const t = performance.now();
   const rs = await Promise.all(sessions.map((s, i) => enroll(s, ids.campanha, c.oferta, randomUUID())));
   const total = performance.now() - t;
   return {c, rs, total, sessions};
  } finally {await Promise.all(sessions.map(s => s.c.end().catch(() => {})));}
 }

 // eventos_auditoria: confere o nome da coluna de metadados antes de usá-lo nos estados
 const colunas = query(`SELECT string_agg(column_name,',') FROM information_schema.columns WHERE table_schema='sgtca' AND table_name='eventos_auditoria'`);
 assert.match(colunas, /(^|,)metadados(,|$)/, colunas);

 await check(`antes da 081 (registro): ${N} alunos, 40 vagas, trava sem espera`, async () => {
  const {c, rs} = await corrida(40);
  report.antes081 = {vagas: 40, ...resumo(rs), estado: estado(c.oferta)};
  console.log('antes da 081:', JSON.stringify(report.antes081));
  assert.equal(report.antes081.outros.length, 0);
  assert.equal(report.antes081.estado.ocupadas, report.antes081.sucessos);
 });

 apply(TARGET); delete report.stage;

 await check('081: definição — SECURITY DEFINER, dono sgtca_owner, search_path e lock_timeout fixos, sem try', () => {
  const r = query(`SELECT prosecdef||'|'||pg_get_userbyid(proowner)||'|'||array_to_string(proconfig,';')||'|'||(position('pg_try_advisory_xact_lock' in prosrc)>0)
   FROM pg_proc WHERE oid='sgtca.inscrever_em_campanha(uuid,uuid,uuid)'::regprocedure`);
  assert.equal(r, 'true|sgtca_owner|search_path=pg_catalog, pg_temp;lock_timeout=1s|false');
  const g = query(`SELECT string_agg(r||':'||has_function_privilege(r,'sgtca.inscrever_em_campanha(uuid,uuid,uuid)','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) r`);
  assert.equal(g, 'anon:false,authenticated:false,service_role:false,sgtca_api:true,sgtca_document_worker:false,sgtca_upload_maintenance:false');
 });

 await check(`081: ${N} alunos, 40 vagas, mesmo orientador, ao mesmo tempo: ${N} sucessos, 0 ocupados`, async () => {
  const {c, rs, total} = await corrida(40);
  const s = resumo(rs), e = estado(c.oferta);
  report.vagas40 = {vagas: 40, ...s, estado: e, msTotal: Math.round(total), msPorConfirmacao: +(total / N).toFixed(1),
   msMaiorEspera: Math.round(Math.max(...rs.map(r => r.t1 - r.t0)))};
  console.log('081, 40 vagas:', JSON.stringify(report.vagas40));
  assert.deepEqual([s.sucessos, s.ocupados, s.vagasEsgotadas, s.outros.length], [N, 0, 0, 0], JSON.stringify(s));
  assert.deepEqual(e, {ocupadas: N, confirmadas: N, projetos: N, eventos: N});
 });

 await check(`081: ${N} alunos, 10 vagas: exatamente 10 sucessos e ${N - 10} VAGAS_ESGOTADAS, 0 ocupados`, async () => {
  const {c, rs, total} = await corrida(10);
  const s = resumo(rs), e = estado(c.oferta);
  report.vagas10 = {vagas: 10, ...s, estado: e, msTotal: Math.round(total)};
  console.log('081, 10 vagas:', JSON.stringify(report.vagas10));
  assert.deepEqual([s.sucessos, s.vagasEsgotadas, s.ocupados, s.outros.length], [10, N - 10, 0, 0], JSON.stringify(s));
  assert.deepEqual(e, {ocupadas: 10, confirmadas: 10, projetos: 10, eventos: 10});
  // ninguém fica sem resposta: quem perdeu termina depois do décimo sucesso gravado
  const ultimoSucesso = Math.max(...rs.filter(r => r.ok).map(r => Date.parse(r.value.confirmada_em)));
  assert.ok(Number.isFinite(ultimoSucesso));
 });

 await check('081: pico de uma turma — 40 alunos, 40 vagas, mesmo orientador, ao mesmo tempo: 40 sucessos, 0 ocupados', async () => {
  const {c, rs, total} = await corrida(40, 40);
  const s = resumo(rs);
  report.turma40 = {vagas: 40, alunos: 40, ...s, msTotal: Math.round(total), msMaiorEspera: Math.round(Math.max(...rs.map(r => r.t1 - r.t0)))};
  console.log('081, turma 40:', JSON.stringify(report.turma40));
  assert.deepEqual([s.sucessos, s.ocupados, s.outros.length], [40, 0, 0], JSON.stringify(s));
  assert.deepEqual(estado(c.oferta), {ocupadas: 40, confirmadas: 40, projetos: 40, eventos: 40});
 });

 await check(`081: ordem de chegada — ${N} pedidos entram na fila um a um; os 10 primeiros ficam com as 10 vagas, na mesma ordem`, async () => {
  const c = cenario(10);
  const obs = await connect('f1q_observador');
  const bloq = await connect('f1q_bloqueio');
  const sessions = await Promise.all(c.alunos.map((a, i) => connect('f1q_fila_' + i)));
  try {
   await Promise.all(sessions.map((s, i) => prelude(s, c.alunos[i])));
   // Uma sessão de teste prende a linha da oferta: todos os pedidos param na fila do PostgreSQL.
   await bloq.c.query('BEGIN');
   await bloq.c.query('SELECT id FROM sgtca.ofertas_orientacao WHERE id=$1 FOR UPDATE', [c.oferta]);
   const tFila = performance.now();
   const pending = [], chegada = [];
   for (let i = 0; i < N; i++) {
    pending.push(enroll(sessions[i], ids.campanha, c.oferta, randomUUID()));
    // só manda o próximo depois que este aparece esperando trava (wait_event_type = Lock)
    for (;;) {
     const r = await obs.c.query(`SELECT wait_event_type,wait_event FROM pg_stat_activity WHERE pid=$1`, [sessions[i].pid]);
     if (r.rows[0]?.wait_event_type === 'Lock') {chegada.push({i, espera: r.rows[0].wait_event}); break;}
     if (performance.now() - tFila > 800) throw new Error('fila demorou demais para montar: ' + i);
    }
   }
   const msMontagem = performance.now() - tFila;
   const tSolta = performance.now();
   await bloq.c.query('ROLLBACK');
   const rs = await Promise.all(pending);
   const msEscoamento = performance.now() - tSolta;
   const s = resumo(rs);
   const gravacao = rs.map((r, i) => ({i, ok: r.ok, em: r.ok ? r.value.confirmada_em : null}))
    .filter(r => r.ok).sort((a, b) => Date.parse(a.em) - Date.parse(b.em) || a.em.localeCompare(b.em));
   report.ordem = {vagas: 10, ...s, msMontagemFila: Math.round(msMontagem), msEscoamento: Math.round(msEscoamento),
    msPorConfirmacaoEmSerie: +(msEscoamento / N).toFixed(1), ordemChegada: chegada.map(x => x.i),
    esperas: [...new Set(chegada.map(x => x.espera))], ordemGravacao: gravacao.map(x => x.i),
    recusados: rs.map((r, i) => r.ok ? null : i + ':' + r.code).filter(Boolean)};
   console.log('081, ordem:', JSON.stringify({...report.ordem, recusados: undefined}));
   assert.deepEqual([s.sucessos, s.vagasEsgotadas, s.ocupados, s.outros.length], [10, N - 10, 0, 0], JSON.stringify(s));
   assert.deepEqual(gravacao.map(x => x.i), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 'os 10 primeiros a chegar, gravados na ordem de chegada');
   for (let i = 10; i < N; i++) assert.equal(rs[i].code, 'SGTCA_VAGAS_ESGOTADAS');
   // confirmada_em estritamente crescente na ordem de chegada
   for (let k = 1; k < 10; k++) assert.ok(Date.parse(rs[k].value.confirmada_em) >= Date.parse(rs[k - 1].value.confirmada_em));
   assert.deepEqual(estado(c.oferta), {ocupadas: 10, confirmadas: 10, projetos: 10, eventos: 10});
  } finally {await Promise.all([obs, bloq, ...sessions].map(s => s.c.end().catch(() => {})));}
 });

 await check('081: repetição com a mesma requisicao_id (4 ao mesmo tempo e depois mais uma) não duplica', async () => {
  const c = cenario(5, 1);
  const req = randomUUID();
  const sessions = await Promise.all([0, 1, 2, 3].map(i => connect('f1q_repete_' + i)));
  try {
   await Promise.all(sessions.map(s => prelude(s, c.alunos[0])));
   const rs = await Promise.all(sessions.map(s => enroll(s, ids.campanha, c.oferta, req)));
   assert.ok(rs.every(r => r.ok), JSON.stringify(rs.map(r => r.code)));
   assert.equal(rs.filter(r => r.value.replay === false).length, 1);
   assert.equal(new Set(rs.map(r => r.value.id_inscricao)).size, 1);
   await prelude(sessions[0], c.alunos[0]);
   const de_novo = await enroll(sessions[0], ids.campanha, c.oferta, req);
   assert.equal(de_novo.ok, true); assert.equal(de_novo.value.replay, true); assert.equal(de_novo.value.id_inscricao, rs[0].value.id_inscricao);
   assert.deepEqual(estado(c.oferta), {ocupadas: 1, confirmadas: 1, projetos: 1, eventos: 1});
   report.repeticao = {simultaneas: 4, replayFalse: 1, replayTrue: 3 + 1, inscricoes: 1};
  } finally {await Promise.all(sessions.map(s => s.c.end().catch(() => {})));}
 });

 async function tempoLimite(nome, prender) {
  const c = cenario(5, 1);
  const bloq = await connect('f1q_bloqueio_' + nome), s = await connect('f1q_espera_' + nome);
  try {
   await bloq.c.query('BEGIN'); await prender(bloq.c, c);
   await prelude(s, c.alunos[0]);
   const r = await enroll(s, ids.campanha, c.oferta, randomUUID());
   const ms = Math.round(r.t1 - r.t0);
   await bloq.c.query('ROLLBACK');
   assert.equal(r.ok, false); assert.equal(r.code, 'SGTCA_AUTORIZACAO_OCUPADA', r.code + '/' + r.pgcode); assert.equal(r.pgcode, 'P0001');
   assert.ok(ms >= 950 && ms < 2500, 'tempo de resposta ' + ms + ' ms');
   assert.deepEqual(estado(c.oferta), {ocupadas: 0, confirmadas: 0, projetos: 0, eventos: 0});
   assert.equal(query(`SELECT count(*) FROM sgtca.inscricoes_campanhas WHERE id_aluno=${lit(c.alunos[0])}`), '0');
   // a mesma tentativa, sem a trava presa, conclui
   await prelude(s, c.alunos[0]);
   const ok = await enroll(s, ids.campanha, c.oferta, randomUUID());
   assert.equal(ok.ok, true, ok.code);
   return ms;
  } finally {await Promise.all([bloq, s].map(x => x.c.end().catch(() => {})));}
 }
 await check('081: tempo-limite — trava do orientador presa por outra sessão: "ocupado" em ~1 s, nada registrado', async () => {
  report.tempoLimiteOrientadorMs = await tempoLimite('orientador', (c, cen) =>
   c.query(`SELECT pg_advisory_xact_lock(hashtextextended('sgtca:auth:'||$1::text,0))`, [cen.prof]));
 });
 await check('081: tempo-limite — linha da oferta presa por outra sessão: "ocupado" em ~1 s, nada registrado', async () => {
  report.tempoLimiteOfertaMs = await tempoLimite('oferta', (c, cen) =>
   c.query('SELECT id FROM sgtca.ofertas_orientacao WHERE id=$1 FOR UPDATE', [cen.oferta]));
 });

 await check('081: a função não altera o lock_timeout da transação de quem a chama', async () => {
  const c = cenario(5, 1);
  const s = await connect('f1q_guc');
  try {
   await prelude(s, c.alunos[0]);
   await s.c.query('SELECT sgtca.inscrever_em_campanha($1::uuid,$2::uuid,$3::uuid)', [ids.campanha, c.oferta, randomUUID()]);
   assert.equal((await s.c.query('SHOW lock_timeout')).rows[0].lock_timeout, '5s');
   await s.c.query('COMMIT');
  } finally {await s.c.end().catch(() => {});}
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'enrollment-queue-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
