'use strict';
// Ensaio SQL sintético e isolado da migração 109 (F4-R2: correções da revisão da fase 4), parte M-1: a fila de texto
// das versões não varre mais versoes_projeto inteira. (I-1 está no ensaio da 086, project-list-local.cjs; M-3 no da
// 103, board-minutes-local.cjs: os dois já têm o cenário de campanha, inscrição e banca.)
// PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço remoto, sem dados reais.
// Conexão por psql: F4R2_PG_HOST (padrão 127.0.0.1), F4R2_PG_PORT (padrão 55419, só 554xx), F4R2_PG_USER (padrão sgtca_local).
// O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F4R2_PG_HOST || '127.0.0.1', port = process.env.F4R2_PG_PORT || '55419', user = process.env.F4R2_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const MIGRATION = '202611220109_review_fixes_phase4.sql';
const report = {database, checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function raw(sql, db = database) {
 const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
 const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db],
  {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 600000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const worker = sql => `BEGIN; SET LOCAL ROLE sgtca_document_worker; ${sql}; COMMIT;`;
const last = out => out.split(/\r?\n/).at(-1);
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro em: ' + sql); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const sha = s => createHash('sha256').update(s).digest('hex');
const claim = () => {
 const out = query(worker(`SELECT row_to_json(r) FROM sgtca.reivindicar_extracao_texto_versao() r`));
 return out ? JSON.parse(last(out)) : null;
};
const conclude = c => query(worker(`SELECT sgtca.concluir_extracao_texto_versao(${lit(c.id_versao)},${lit(c.posse)},'sem_texto',${lit(c.sha256_original)},1,NULL,NULL)`));
const takeAll = () => { const out = []; for (let c = claim(); c; c = claim()) { out.push(c.id_versao); conclude(c); } return out; };
const varredura = () => JSON.parse(query(`SELECT row_to_json(w) FROM sgtca.textos_versao_varredura w`));
const seqScans = () => Number(query(`SELECT seq_scan FROM pg_stat_user_tables WHERE relid='public.versoes_projeto'::regclass`));

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes(MIGRATION));
  for (const file of migrations) query(fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8'));
  report.migrations = migrations.length;

  // Fixture mínima, direto nas tabelas (modo réplica: sem gatilhos de quarentena; outros ensaios cobrem os fluxos).
  const student = randomUUID(), teacher = randomUUID(), project = randomUUID();
  query(`SET session_replication_role=replica;
   INSERT INTO public.usuarios(id,nome,email,funcao) VALUES (${lit(student)},'Aluno sintético',${lit(student + '@example.test')},'aluno'),
    (${lit(teacher)},'Orientador sintético',${lit(teacher + '@example.test')},'professor');
   INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES (${lit(project)},${lit(student)},${lit(teacher)},'Projeto sintético','em_producao');`);
  let n = 0;
  const version = (ago, {estado = 'pronto', inspecao = 'aprovado', tipo = 'application/pdf'} = {}) => {
   const id = randomUUID(); n++;
   const ext = tipo === 'application/pdf' ? 'pdf' : 'docx';
   query(`SET session_replication_role=replica;
    INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,inspecao_estado,enviado_por,criado_em)
    VALUES(${lit(id)},${lit(project)},${n},'sintetico.${ext}',${lit(tipo)},32,${lit(sha(id))},${lit(`${project}/${id}/original.${ext}`)},${lit(estado)},${lit(inspecao)},${lit(student)},clock_timestamp()-${lit(ago)}::interval)`);
   return id;
  };

  await check('109: índice parcial das versões aptas; estado da varredura fechado para os papéis; fila só do worker', () => {
   const def = query(`SELECT pg_get_indexdef('public.versoes_projeto_texto_apta_109'::regclass)`);
   assert.match(def, /\(criado_em, id\) WHERE .*estado = 'pronto'.*inspecao_estado = 'aprovado'.*tipo_original = 'application\/pdf'.*chave_pdf IS NULL/);
   for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.textos_versao_varredura','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')`), 'f', role);
   assert.equal(query(`SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='sgtca.textos_versao_varredura'::regclass`), 't');
   const f = 'sgtca.reivindicar_extracao_texto_versao()';
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`),
    'sgtca_owner|true|search_path=pg_catalog, pg_temp');
   for (const role of ['public', 'anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), 'f', role);
   assert.equal(query(`SELECT has_function_privilege('sgtca_document_worker',${lit(f)},'EXECUTE')`), 't');
   denied(`BEGIN; SET LOCAL ROLE sgtca_document_worker; SELECT * FROM sgtca.textos_versao_varredura; COMMIT;`, /permission denied/);
   assert.deepEqual(varredura(), {id: 1, cursor_criado_em: null, cursor_id: null, completa_em: null});
  });

  const v = {};
  await check('ordem: primeiro as recentes (2 dias), depois as antigas da mais nova para a mais antiga; inaptas nunca entram; varredura completa', () => {
   v.r1 = version('1 hour'); v.r2 = version('30 minutes');
   v.o1 = version('10 days'); v.o2 = version('20 days'); v.o3 = version('30 days');
   v.q = version('5 minutes', {estado: 'pronto', inspecao: 'pendente'});
   v.rej = version('3 days', {estado: 'rejeitado', inspecao: 'rejeitado'});
   v.docx = version('4 days', {tipo: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
   const c1 = claim();
   assert.equal(c1.id_versao, v.r2, 'a mais recente primeiro');
   assert.equal(claim(), null, 'uma por vez');
   conclude(c1);
   const resto = takeAll();
   assert.deepEqual(resto, [v.r1, v.o1, v.o2, v.o3]);
   const w = varredura();
   assert.equal(w.cursor_criado_em, null); assert.ok(w.completa_em, 'varredura marcada como completa');
   assert.equal(query(`SELECT count(*) FROM sgtca.textos_versao WHERE id_versao IN (${lit(v.q)},${lit(v.rej)},${lit(v.docx)})`), '0');
  });

  await check('depois da varredura completa: versão nova entra logo; antiga aprovada depois só na próxima varredura (1 h)', () => {
   const tardia = version('40 days', {inspecao: 'pendente'});
   query(`UPDATE public.versoes_projeto SET inspecao_estado='aprovado' WHERE id=${lit(tardia)}`);
   assert.equal(claim(), null, 'varredura completa há menos de 1 h: não procura antigas');
   const nova = version('1 minute');
   const c = claim(); assert.equal(c.id_versao, nova, 'versão nova não espera a varredura'); conclude(c);
   query(`UPDATE sgtca.textos_versao_varredura SET completa_em=clock_timestamp()-interval '61 minutes'`);
   const d = claim(); assert.equal(d.id_versao, tardia, 'a varredura recomeça do topo e acha a antiga'); conclude(d);
   assert.equal(claim(), null);
   assert.ok(varredura().completa_em);
  });

  await check('cursor: varredura interrompida continua de onde parou, sem voltar às já vistas', () => {
   const a = version('50 days'), b = version('60 days'), c = version('70 days');
   query(`UPDATE sgtca.textos_versao_varredura SET completa_em=clock_timestamp()-interval '2 hours'`);
   const x = claim(); assert.equal(x.id_versao, a); conclude(x);
   const w = varredura(); assert.equal(w.cursor_id, a);
   // Uma versão recente aparece no meio da varredura: vem antes, e o cursor não se mexe.
   const nova = version('2 minutes');
   const y = claim(); assert.equal(y.id_versao, nova); conclude(y);
   assert.equal(varredura().cursor_id, a);
   assert.deepEqual(takeAll(), [b, c]);
   assert.equal(varredura().cursor_id, null);
  });

  await check('custo: com 20 mil versões e a varredura completa, a fila ociosa não lê versoes_projeto inteira (nenhuma varredura sequencial)', () => {
   query(`SET session_replication_role=replica;
    INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,inspecao_estado,enviado_por,criado_em)
    SELECT g.id,${lit(project)},1000+g.i,'sintetico.pdf','application/pdf',32,encode(sha256(convert_to(g.id::text,'UTF8')),'hex'),
     ${lit(project + '/')}||g.id::text||'/original.pdf',
     CASE WHEN g.i % 10 = 0 THEN 'pronto' ELSE 'rejeitado' END, CASE WHEN g.i % 10 = 0 THEN 'aprovado' ELSE 'rejeitado' END,
     ${lit(student)}, clock_timestamp()-make_interval(days => 3 + g.i % 900)
    FROM (SELECT i, gen_random_uuid() AS id FROM generate_series(1,20000) i) g;
    INSERT INTO sgtca.textos_versao(id_versao,sha256_origem,situacao,concluida_em,paginas)
    SELECT p.id,p.sha256_original,'sem_texto',clock_timestamp(),1 FROM public.versoes_projeto p
     WHERE p.estado='pronto' AND p.inspecao_estado='aprovado' AND NOT EXISTS (SELECT 1 FROM sgtca.textos_versao x WHERE x.id_versao=p.id);
    ANALYZE public.versoes_projeto; ANALYZE sgtca.textos_versao;`);
   query(`UPDATE sgtca.textos_versao_varredura SET completa_em=clock_timestamp()-interval '2 hours', cursor_criado_em=NULL, cursor_id=NULL`);
   // Uma varredura completa (do topo ao fim, ~2 mil aptas já com texto) e depois 5 ciclos ociosos.
   const antes = seqScans();
   let t0 = Date.now();
   assert.equal(claim(), null);
   const completa = Date.now() - t0;
   assert.ok(varredura().completa_em);
   t0 = Date.now();
   for (let i = 0; i < 5; i++) assert.equal(claim(), null);
   const ocioso = (Date.now() - t0) / 5;
   // As estatísticas de cada sessão psql são gravadas quando ela termina; a leitura abaixo é de outra sessão.
   query('SELECT pg_stat_clear_snapshot()');
   const depois = seqScans();
   assert.equal(depois - antes, 0, `varreduras sequenciais em versoes_projeto: ${depois - antes}`);
   report.custo = {versoes: Number(query('SELECT count(*) FROM public.versoes_projeto')), varreduraCompletaMs: completa, cicloOciosoMs: Math.round(ocioso)};
  });

  await check('reaplicar a 109 recusa (migração única) e não muda nada', () => {
   const before = query(`SELECT md5(string_agg(t::text, ',' ORDER BY id_versao)) FROM sgtca.textos_versao t`);
   const r = raw(fs.readFileSync(path.join(root, 'database/migrations', MIGRATION), 'utf8'));
   assert.notEqual(r.code, 0); assert.match(r.err, /BASELINE_AUSENTE/);
   assert.equal(query(`SELECT md5(string_agg(t::text, ',' ORDER BY id_versao)) FROM sgtca.textos_versao t`), before);
  });
 } finally {
  const r = raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
  report.dropped = r.code === 0;
 }
 console.log(JSON.stringify({database: report.database, version: report.version, checks: report.checks.length, custo: report.custo, dropped: report.dropped}));
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
