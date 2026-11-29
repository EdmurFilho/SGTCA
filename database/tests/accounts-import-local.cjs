'use strict';
// Ensaio SQL sintético e isolado da migração 092 (F3-B: importação de contas por planilha — ensaio sem gravar e registro na auditoria).
// Aplica baseline + todas as migrações num banco temporário (sgtca_test_<16 hex>) de um PostgreSQL LOCAL descartável.
// Porta: SGTCA_LOCAL_PG_PORT (só 554xx; padrão 55432). Usuário sgtca_local por confiança local, via psql.
// Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const port = process.env.SGTCA_LOCAL_PG_PORT || '55432';
if (!/^554\d\d$/.test(port)) throw new Error('SGTCA_LOCAL_PG_PORT precisa ser uma porta 554xx');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const report = {database, port, scope: 'synthetic-local-postgresql-accounts-import', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (sgtca.actor_id gerado aqui). Leitura do arquivo, rota HTTP e tela ficam nos testes Node.'
]};
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
const psqlArgs = db => ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', 'sgtca_local', '-d', db];
function raw(sql, db = database) {
 if (db !== 'postgres' && db !== database) throw new Error('BANCO_NEGADO');
 const r = spawnSync('psql', psqlArgs(db), {input: sql, encoding: 'utf8', env, maxBuffer: 32 * 1024 * 1024, timeout: 120000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; ${actor === null ? '' : `SELECT set_config('sgtca.actor_id',${lit(actor)},true);`} SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const call = (actor, sql) => JSON.parse(last(query(api(actor, sql))));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const count = sql => Number(query(sql));
function person(nome, tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(tipo)});` +
  (funcao ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética F3-B');` : ''));
 return id;
}

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611210092_accounts_import_check.sql'));
 for (const file of migrations) {
  report.stage = file; let source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
  if (source.includes('CREATE TABLE sgtca.configuracao_seguranca')) source += '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;';
  query(source);
 }
 delete report.stage;


 const arr = list => `ARRAY[${list.map(lit).join(',')}]::text[]`;
 const ensaio = (actor, emails, turmas = []) => call(actor, `SELECT sgtca.ensaiar_importacao_contas_092(${arr(emails)},${arr(turmas)})`);
 const registrar = (actor, args) => `SELECT sgtca.registrar_importacao_contas_092(${args})`;
 const secretaria = person('Secretaria Sintética', 'admin', 'secretaria');
 const gestor = person('Gestor Sintético', 'admin', 'gestor_permissoes'); query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(gestor)},'secretaria','Atribuição sintética F3-B')`);
 const secCoord = person('Secretaria e Coordenação', 'admin', 'secretaria'); query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(secCoord)},'coordenacao','Atribuição sintética F3-B')`);
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const professor = person('Professor Sintético', 'professor', 'professor_orientador');
 const aluno = person('Aluno Sintético', 'aluno', 'aluno');
 const semFuncao = person('Sem Função', 'aluno', null);
 const existente = randomUUID();
 // Desde a 115 a API só cria conta por registrar_conta_115; aluno exige turma permanente ativa (117).
 const turmaPerm = randomUUID();
 {
  const un = randomUUID(), et = randomUUID();
  query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(un)},'UPM','Unidade permanente');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(et)},${lit(un)},'EPM','Etapa permanente');
INSERT INTO sgtca.turmas_permanentes(id,id_etapa,serie_codigo) VALUES(${lit(turmaPerm)},${lit(et)},'9');`);
 }
 query(api(secretaria, `SELECT sgtca.registrar_conta_115(${lit(existente)},'Já Cadastrada','ja.cadastrada@escola.example','aluno','cadastro',${lit(turmaPerm)})`));

 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), old = randomUUID(), next = randomUUID();
 const tA = randomUUID(), tB = randomUUID(), tVelha = randomUUID(), tInativa = randomUUID(), tDup1 = randomUUID(), tDup2 = randomUUID(), tProx = randomUUID();
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},'F3B','Unidade F3-B');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},'CIC3B','Ciclo vigente',current_date - 30,current_date + 300),
   (${lit(old)},'CICVELHO','Ciclo encerrado',current_date - 700,current_date - 1),(${lit(next)},'CICPROX','Próximo ciclo',current_date + 301,current_date + 600);
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome,ativa) VALUES
   (${lit(tA)},${lit(cycle)},${lit(stage)},'T3A','3º A',true),(${lit(tB)},${lit(cycle)},${lit(stage)},'T3B','3º B',true),
   (${lit(tVelha)},${lit(old)},${lit(stage)},'T9V','Turma Velha',true),(${lit(tInativa)},${lit(cycle)},${lit(stage)},'T9I','Turma Inativa',false),
   (${lit(tDup1)},${lit(cycle)},${lit(stage)},'TD1','Mesmo Nome',true),(${lit(tDup2)},${lit(next)},${lit(stage)},'TD2','Mesmo Nome',true),
   (${lit(tProx)},${lit(next)},${lit(stage)},'T3A','3º A',true);`);

 await check('permissão: só quem gerencia cadastros (a mesma de quem lista contas); grants só para a API, dono sgtca_owner', () => {
  for (const who of [aluno, professor, coord, semFuncao, null]) {
   denied(api(who, `SELECT sgtca.ensaiar_importacao_contas_092(ARRAY['ja.cadastrada@escola.example']::text[],ARRAY[]::text[])`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA|SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO/);
   denied(api(who, registrar(who, `${lit('a'.repeat(64))},'csv',1,1,0,0`)), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA|SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO/);
  }
  for (const fn of ['sgtca.ensaiar_importacao_contas_092(text[],text[])', 'sgtca.registrar_importacao_contas_092(text,text,integer,integer,integer,integer)']) {
   assert.equal(query(`SELECT has_function_privilege('sgtca_api','${fn}','EXECUTE')::text||has_function_privilege('anon','${fn}','EXECUTE')::text||has_function_privilege('authenticated','${fn}','EXECUTE')::text||has_function_privilege('service_role','${fn}','EXECUTE')::text||has_function_privilege('public','${fn}','EXECUTE')::text`), 'truefalsefalsefalsefalse');
   assert.equal(query(`SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='${fn}'::regprocedure`), 'sgtca_owner');
  }
 });

 await check('ensaio: não grava nada; devolve só quais e-mails estão em uso (sem nome, tipo, situação nem id)', () => {
  const antes = query(`SELECT (SELECT count(*) FROM sgtca.eventos_auditoria)||'/'||(SELECT count(*) FROM public.usuarios)||'/'||(SELECT count(*) FROM sgtca.contas_acesso)||'/'||(SELECT count(*) FROM sgtca.vinculos_alunos_turmas)||'/'||(SELECT count(*) FROM sgtca.atribuicoes_funcoes)`);
  const r = ensaio(secretaria, ['JA.cadastrada@escola.example ', 'nova@escola.example', 'ja.cadastrada@escola.example']);
  assert.deepEqual(r.emails_em_uso, ['ja.cadastrada@escola.example']);
  assert.deepEqual(Object.keys(r).sort(), ['emails_em_uso', 'pode_criar_equipe', 'turmas']);
  assert.ok(!JSON.stringify(r).includes(existente) && !JSON.stringify(r).includes('Já Cadastrada'));
  assert.equal(r.pode_criar_equipe, false); assert.equal(ensaio(gestor, []).pode_criar_equipe, true);
  assert.equal(query(`SELECT (SELECT count(*) FROM sgtca.eventos_auditoria)||'/'||(SELECT count(*) FROM public.usuarios)||'/'||(SELECT count(*) FROM sgtca.contas_acesso)||'/'||(SELECT count(*) FROM sgtca.vinculos_alunos_turmas)||'/'||(SELECT count(*) FROM sgtca.atribuicoes_funcoes)`), antes, 'nada gravado');
  assert.deepEqual(ensaio(secretaria, []), {pode_criar_equipe: false, emails_em_uso: [], turmas: []});
 });

 await check('ensaio: turma vigente por código (ou nome), ambígua, encerrada, inativa e se quem importa pode vincular', () => {
  const t = list => Object.fromEntries(list.map(x => [x.chave, x]));
  const sec = t(ensaio(secretaria, [], ['T3B', '3º b', 'T9V', 'T9I', 'Mesmo Nome', 'TD2', 'T3A', 'XYZ']).turmas);
  assert.equal(sec.T3B.encontradas, 1); assert.equal(sec.T3B.id, tB); assert.equal(sec.T3B.rotulo, '3º B (T3B)'); assert.equal(sec.T3B.pode_vincular, false, 'secretaria sem campanhas.gerenciar');
  assert.equal(sec['3º b'].id, tB, 'pelo nome, sem diferenciar maiúsculas');
  assert.equal(sec.T9V.encontradas, 0, 'ciclo encerrado'); assert.equal(sec.T9I.encontradas, 0, 'turma inativa');
  assert.equal(sec['Mesmo Nome'].encontradas, 2); assert.equal(sec['Mesmo Nome'].id, null, 'ambígua: sem id');
  assert.equal(sec.TD2.encontradas, 1, 'o código desfaz a ambiguidade');
  assert.equal(sec.T3A.encontradas, 2, 'mesmo código em dois ciclos não encerrados'); assert.equal(sec.XYZ.encontradas, 0);
  const ambos = t(ensaio(secCoord, [], ['t3b']).turmas);
  assert.equal(ambos.t3b.id, tB); assert.equal(ambos.t3b.pode_vincular, true, 'com coordenação, pode vincular');
  denied(api(secretaria, `SELECT sgtca.ensaiar_importacao_contas_092(ARRAY[NULL]::text[],ARRAY[]::text[])`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.ensaiar_importacao_contas_092(ARRAY[]::text[],ARRAY['']::text[])`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.ensaiar_importacao_contas_092(NULL,ARRAY[]::text[])`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.ensaiar_importacao_contas_092(array_fill('a@b.cc'::text,ARRAY[5001]),ARRAY[]::text[])`), /CONTA_ENTRADA_INVALIDA/);
 });

 await check('importação pelo caminho de sempre: conta criada (origem importacao) já com a matrícula permanente; RPCs antigas fechadas', () => {
  const id = randomUUID();
  query(api(secCoord, `SELECT sgtca.preparar_criacao_conta_115('nova@escola.example','aluno',${lit(turmaPerm)})`));
  query(api(secCoord, `SELECT sgtca.registrar_conta_115(${lit(id)},'Nova Aluna','nova@escola.example','aluno','importacao',${lit(turmaPerm)})`));
  assert.equal(count(`SELECT count(*) FROM sgtca.matriculas_permanentes WHERE id_aluno=${lit(id)} AND id_turma=${lit(turmaPerm)} AND fim_em IS NULL`), 1);
  assert.equal(query(`SELECT origem FROM sgtca.contas_acesso WHERE id_usuario=${lit(id)}`), 'importacao');
  const outro = randomUUID();
  query(api(secretaria, `SELECT sgtca.registrar_conta_115(${lit(outro)},'Outra Aluna','outra@escola.example','aluno','importacao',${lit(turmaPerm)})`));
  assert.equal(count(`SELECT count(*) FROM sgtca.matriculas_permanentes WHERE id_aluno=${lit(outro)} AND fim_em IS NULL`), 1);
  // sem turma, o aluno não é criado; as RPCs de antes da 115 e a de vínculo anual não ficam abertas à API
  denied(api(secretaria, `SELECT sgtca.registrar_conta_115(${lit(randomUUID())},'Sem Turma','sem.turma@escola.example','aluno','importacao',NULL)`), /CONTA_TURMA_OBRIGATORIA/);
  for (const f of ['sgtca.registrar_conta(uuid,text,text,text,text)', 'sgtca.preparar_criacao_conta(text,text)', 'sgtca.vincular_aluno_turma(uuid,uuid,timestamptz)', 'sgtca.criar_turma_academica(uuid,uuid,text,text)'])
   assert.equal(query(`SELECT has_function_privilege('sgtca_api',${lit(f)},'EXECUTE')`), 'f', f);
  assert.deepEqual(ensaio(secretaria, ['nova@escola.example']).emails_em_uso, ['nova@escola.example'], 'depois de criada, a conferência acusa');
 });

 await check('registro na auditoria: um evento por parte, só hash e contagens; entradas incoerentes recusadas', () => {
  const hash = createHash('sha256').update('planilha sintética').digest('hex');
  const ev = last(query(api(secretaria, registrar(secretaria, `${lit(hash)},'xlsx',25,23,2,20`))));
  const row = JSON.parse(query(`SELECT jsonb_build_object('acao',acao,'recurso',recurso,'id_recurso',id_recurso,'id_ator',id_ator,'metadados',metadados,'request_id',request_id IS NOT NULL) FROM sgtca.eventos_auditoria WHERE id=${lit(ev)}`));
  assert.equal(row.acao, 'conta.importacao_lote'); assert.equal(row.recurso, 'importacao_contas'); assert.equal(row.id_recurso, null); assert.equal(row.id_ator, secretaria);
  assert.deepEqual(row.metadados, {hash, formato: 'xlsx', linhas: 25, criadas: 23, recusadas: 2, vinculadas: 20}); assert.equal(row.request_id, true);
  for (const bad of [`'curto','csv',1,1,0,0`, `${lit(hash)},'ods',1,1,0,0`, `${lit(hash)},'csv',0,0,0,0`, `${lit(hash)},'csv',2,1,0,0`, `${lit(hash)},'csv',1,1,0,2`, `${lit(hash)},'csv',5001,5001,0,0`, `${lit(hash)},'csv',1,-1,2,0`])
   denied(api(secretaria, registrar(secretaria, bad)), /CONTA_ENTRADA_INVALIDA/);
 });
}

main().then(() => {
 console.log(JSON.stringify({ok: true, checks: report.checks.length}));
}).catch(error => {
 console.error('FAIL', error.message); process.exitCode = 1;
}).finally(() => {
 try {raw('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE);', 'postgres');} catch {/* descartável */}
});
