'use strict';
// Ensaio SQL sintético e isolado da migração 122 (R6-B: leitores de turma na matrícula permanente e RPCs antigas fechadas).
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
const report = {database, port, scope: 'synthetic-local-postgresql-class-readers-122', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (sgtca.actor_id gerado aqui). A rota HTTP e a tela ficam nos testes Node.'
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
const detalhe = (actor, id) => call(actor, `SELECT sgtca.detalhe_conta_091(${lit(id)})`);
function person(nome, tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(tipo)});` +
  (funcao ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética F3-A');` : ''));
 return id;
}

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611280122_class_readers_and_old_rpcs.sql'));
 for (const file of migrations) {
  report.stage = file; let source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
  if (source.includes('CREATE TABLE sgtca.configuracao_seguranca')) source += '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;';
  query(source);
 }
 delete report.stage;

 // Cenário fictício: 9º ano permanente com espelho no ciclo vigente; uma aluna só com matrícula permanente, outra sem turma.
 const secretaria = person('Secretaria Sintética', 'admin', 'secretaria');
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const profA = person('Orientadora Alfa', 'professor', 'professor_orientador'), profB = person('Orientador Beta', 'professor', 'professor_orientador');
 const semTurma = person('Aluna Sem Turma Sintética', 'aluno', 'aluno');
 const ids = Object.fromEntries(['un', 'et', 'tp', 'ciclo', 'anual', 'camp', 'oA', 'oB', 'aluna'].map(k => [k, randomUUID()]));
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(ids.un)},'U122','Unidade 122');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(ids.et)},${lit(ids.un)},'E122','Etapa 122');
INSERT INTO sgtca.turmas_permanentes(id,id_etapa,serie_codigo) VALUES(${lit(ids.tp)},${lit(ids.et)},'9');
INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(ids.ciclo)},'C122','Ciclo 122',current_date-30,current_date+300);
INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome,serie_codigo,id_turma_permanente)
 VALUES(${lit(ids.anual)},${lit(ids.ciclo)},${lit(ids.et)},'SERIE-9','9º ano','9',${lit(ids.tp)});
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(ids.camp)},${lit(ids.ciclo)},'TCA122','TCA 122','aberta',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 day');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.camp)},${lit(ids.anual)});
INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
 (${lit(ids.oA)},${lit(ids.camp)},${lit(ids.et)},${lit(profA)},'Orientadora Alfa',5,0),(${lit(ids.oB)},${lit(ids.camp)},${lit(ids.et)},${lit(profB)},'Orientador Beta',5,0);`);
 query(api(secretaria, `SELECT sgtca.registrar_conta_115(${lit(ids.aluna)},'Aluna Matriculada Sintética','aluna.matriculada@escola.example','aluno','cadastro',${lit(ids.tp)})`));
 assert.equal(count(`SELECT count(*) FROM sgtca.vinculos_alunos_turmas WHERE id_aluno=${lit(ids.aluna)}`), 0, 'só matrícula permanente, nenhum vínculo anual');
 query(`UPDATE sgtca.contas_acesso SET troca_senha_pendente=false WHERE id_usuario=${lit(ids.aluna)}`);   // a aluna já trocou a senha temporária

 await check('122: buscar_alunos_ciclo mostra a turma da matrícula permanente; sem matrícula continua "Sem turma neste ciclo"', () => {
  const r = call(coord, `SELECT sgtca.buscar_alunos_ciclo(${lit(ids.ciclo)},'sintética')`);
  const por = Object.fromEntries(r.itens.map(i => [i.id, i.detalhe]));
  assert.match(por[ids.aluna], /^9º ano · /, JSON.stringify(por));
  assert.match(por[semTurma], /^Sem turma neste ciclo · /, JSON.stringify(por));
  denied(api(secretaria, `SELECT sgtca.buscar_alunos_ciclo(${lit(ids.ciclo)},'sintética')`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
 });

 await check('122: consultar_catalogo_academico lista a matrícula permanente em vinculos_alunos, com as mesmas chaves', () => {
  const r = call(coord, `SELECT sgtca.consultar_catalogo_academico(${lit(ids.ciclo)})`);
  assert.deepEqual(Object.keys(r).sort(), ['acoes', 'ciclo', 'turmas', 'unidades', 'vinculos_alunos']);
  const v = r.vinculos_alunos.filter(x => x.id_aluno === ids.aluna);
  assert.equal(v.length, 1); assert.equal(v[0].id_turma, ids.anual);
  assert.deepEqual(Object.keys(v[0]).sort(), ['fim_em', 'id', 'id_aluno', 'id_turma', 'inicio_em']);
  assert.equal(r.vinculos_alunos.filter(x => x.id_aluno === semTurma).length, 0);
  denied(api(secretaria, `SELECT sgtca.consultar_catalogo_academico(${lit(ids.ciclo)})`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
 });

 await check('122: reatribuir_inscricao_campanha segue funcionando e agora prende a matrícula permanente até o COMMIT', () => {
  call(ids.aluna, `SELECT sgtca.inscrever_em_campanha(${lit(ids.camp)},${lit(ids.oA)},${lit(randomUUID())})`);
  const idInsc = query(`SELECT id FROM sgtca.inscricoes_campanhas WHERE id_aluno=${lit(ids.aluna)}`);
  assert.equal(query(`SELECT id_oferta FROM sgtca.inscricoes_campanhas WHERE id=${lit(idInsc)}`), ids.oA);
  // Na mesma transação, depois da reatribuição, a tabela da matrícula traz RowShareLock: só FOR SHARE/UPDATE o toma.
  const locks = last(query(api(coord, `SELECT sgtca.reatribuir_inscricao_campanha(${lit(idInsc)},${lit(ids.oB)},'Troca sintética de orientador')`).replace(/COMMIT;$/,
   `RESET ROLE; SELECT count(*) FROM pg_locks l JOIN pg_class c ON c.oid=l.relation WHERE l.pid=pg_backend_pid() AND c.relname='matriculas_permanentes' AND l.mode='RowShareLock'; COMMIT;`)));
  assert.equal(locks, '1', 'a matrícula permanente do aluno fica presa pela reatribuição');
  assert.equal(query(`SELECT id_oferta FROM sgtca.inscricoes_campanhas WHERE id=${lit(idInsc)}`), ids.oB);
 });

 await check('122: criar_turma_academica e vincular_aluno_turma não são mais executáveis pela API, nem por nenhum outro papel', () => {
  for (const r of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
   for (const f of ['sgtca.criar_turma_academica(uuid,uuid,text,text)', 'sgtca.vincular_aluno_turma(uuid,uuid,timestamptz)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(r)},${lit(f)},'EXECUTE')`), 'f', r + ' ' + f);
  denied(api(coord, `SELECT sgtca.vincular_aluno_turma(${lit(semTurma)},${lit(ids.anual)})`), /permission denied/);
  denied(api(coord, `SELECT sgtca.criar_turma_academica(${lit(ids.ciclo)},${lit(ids.et)},'X','Turma X')`), /permission denied/);
 });
}

main().then(() => {
 console.log(JSON.stringify({ok: true, checks: report.checks.length}));
}).catch(error => {
 console.error('FAIL', error.message); process.exitCode = 1;
}).finally(() => {
 try {raw('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE);', 'postgres');} catch {/* descartável */}
});
