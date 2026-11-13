'use strict';
// Harness SQL sintético isolado para a migração 068 (B2: consulta da auditoria). Aplica baseline + todas as migrações
// em banco temporário local. Sem Auth real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-audit-query', checks: [], migrations: [], limitations: [
 'Dados sintéticos; o Supabase Auth é simulado (o id da conta é gerado aqui). A ordem Auth↔banco é coberta nos testes da API.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker);}
// Sessão "recente" por padrão (autenticada agora); apiOld = sessão anterior a uma revogação; apiNone = sem o dado.
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const apiWith = (actor, sql, authTime) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); SELECT set_config('sgtca.auth_time',${authTime},true); ${sql}; COMMIT;`;
const api = (actor, sql) => apiWith(actor, sql, FRESH);
const apiOld = (actor, sql) => apiWith(actor, sql, `'1000'`);
const apiNone = (actor, sql) => apiWith(actor, sql, `''`);
const CONCLUIR = `SELECT sgtca.concluir_troca_senha((sgtca.estado_conta()->>'geracao')::bigint)`;
const last = s => s.split(/\r?\n/).at(-1);
const j = s => JSON.parse(last(s));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
let gestor, auditor, secretaria, coord, aluno, auditorTurma;
function person(tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},'Pessoa sintética',${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}
const register = (who, id, email, tipo = 'aluno', nome = 'Aluno Sintético', origem = 'cadastro') =>
 api(who, `SELECT sgtca.registrar_conta(${lit(id)},${lit(nome)},${lit(email)},${lit(tipo)},${lit(origem)})`);

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611130068_audit_query.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 gestor = person('admin', 'gestor_permissoes'); auditor = person('admin', 'auditoria');
 secretaria = person('admin', 'secretaria'); coord = person('admin', 'coordenacao'); aluno = person('aluno', 'aluno');
 auditorTurma = person('admin', null);
 const turma = randomUUID();
 denied(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(auditorTurma)},'auditoria','ciclo',${lit(turma)},'Concessão sintética com escopo')`, /SGTCA_AUDITORIA_SO_EQUIPE_GLOBAL/);
 // eventos sintéticos
 const base = Date.now();
 const ev = (ator, acao, recurso, minutos, req, meta = '{}') => query(`INSERT INTO sgtca.eventos_auditoria(ator_tipo,id_ator,ator_referencia,acao,recurso,id_recurso,request_id,metadados,ocorrido_em)
  VALUES('usuario',${lit(ator)},${lit(ator)},${lit(acao)},${lit(recurso)},gen_random_uuid(),${lit(req)},${lit(meta)}::jsonb,${lit(new Date(base - minutos * 60000).toISOString())})`);
 for (let i = 0; i < 7; i++) ev(coord, 'prazo.prorrogado', 'prazo_campanha', 10 + i, 'req-' + i);
 ev(secretaria, 'conta.criada', 'usuario', 5, 'req-conta', '{"motivo":"Laudo médico do aluno","tipo":"aluno"}');
 ev(coord, 'projeto_x.teste', 'projeto', 6, 'req-x');           // '_' na ação não é curinga
 ev(coord, 'campanha.criada', 'campanha', 60 * 24 * 40, 'req-antigo');
 const de = new Date(base - 30 * 86400000).toISOString(), ate = new Date(base + 60000).toISOString();
 const q = (who, {acao = null, recurso = null, email = null, req = null, limite = 50, cursor = null, exp = false, de: d = de, ate: a = ate} = {}) =>
  `SELECT sgtca.consultar_auditoria(${lit(d)},${lit(a)},${lit(acao)},${lit(recurso)},NULL,${lit(email)},${lit(req)},${limite},${cursor ? lit(cursor.em) : 'NULL'},${cursor ? lit(cursor.id) : 'NULL'},${exp})`;

 await check('068: só quem tem auditoria.consultar em escopo global consulta; quem audita é conta privilegiada', () => {
  for (const who of [secretaria, coord, aluno, auditorTurma, gestor]) denied(api(who, q(who)), /SGTCA_ACESSO_NEGADO/);
  assert.ok(j(query(api(auditor, q(auditor)))).eventos.length >= 9);
  denied(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(aluno)},'auditoria','Concessão indevida a aluno')`, /SGTCA_AUDITORIA_SO_EQUIPE_GLOBAL/);
  assert.equal(query(`SELECT sgtca._conta_privilegiada_066(${lit(auditor)})::text`), 'true');
  assert.equal(last(query(api(auditor, 'SELECT sgtca.pode_consultar_auditoria()'))), 't');
  assert.equal(last(query(api(auditorTurma, 'SELECT sgtca.pode_consultar_auditoria()'))), 'f');
  denied(api(secretaria, `SELECT sgtca.marcar_redefinicao_acesso(${lit(auditor)})`), /CONTA_PRIVILEGIADA/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT count(*) FROM sgtca.eventos_auditoria; COMMIT;`, /permission denied/);
 });

 await check('068: filtros (período, prefixo literal, recurso, ator por e-mail, requisição) e paginação por cursor sem perder linhas', () => {
  const pr = j(query(api(auditor, q(auditor, {acao: 'prazo.'})))).eventos;
  assert.equal(pr.length, 7); assert.ok(pr.every(e => e.acao === 'prazo.prorrogado' && e.ator_email === coord + '@example.test'));
  assert.equal(j(query(api(auditor, q(auditor, {acao: 'projeto_'})))).eventos.length, 1, '_ é literal');
  assert.equal(j(query(api(auditor, q(auditor, {acao: 'projetox'})))).eventos.length, 0);
  const conta = j(query(api(auditor, q(auditor, {recurso: 'usuario'})))).eventos;
  assert.equal(conta.length, 1); assert.deepEqual(conta[0].metadados, {tipo: 'aluno', motivo_registrado: true}, 'justificativa em texto livre não sai');
  assert.equal(j(query(api(auditor, q(auditor, {email: ' ' + (secretaria + '@EXAMPLE.test').toUpperCase() + ' '})))).eventos.filter(e => e.acao === 'conta.criada').length, 1);
  assert.equal(j(query(api(auditor, q(auditor, {email: 'ninguem@example.test'})))).eventos.length, 0);
  assert.equal(j(query(api(auditor, q(auditor, {req: 'req-3'})))).eventos.length, 1);
  assert.ok(!j(query(api(auditor, q(auditor)))).eventos.some(e => e.request_id === 'req-antigo'), 'fora do período');
  const seen = []; let cursor = null;
  do { const page = j(query(api(auditor, q(auditor, {acao: 'prazo.', limite: 3, cursor})))); seen.push(...page.eventos.map(e => e.id)); cursor = page.proximo_cursor; } while (cursor);
  assert.equal(seen.length, 7); assert.equal(new Set(seen).size, 7);
 });

 await check('068: entradas inválidas recusadas; consulta e exportação ficam auditadas sem os resultados', () => {
  for (const bad of [{de: ate, ate: de}, {de: new Date(base - 400 * 86400000).toISOString()}, {limite: 101}, {limite: 0}, {acao: 'prazo%'}, {acao: "x' OR 1=1"},
   {recurso: 'Usuario'}, {cursor: {em: de, id: randomUUID()}, exp: true}])
   denied(api(auditor, q(auditor, bad)), /AUDITORIA_FILTRO_INVALIDO/);
  assert.equal(j(query(api(auditor, q(auditor, {limite: 1000, exp: true})))).eventos.length >= 9, true);
  const count = a => Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao=${lit(a)} AND id_ator=${lit(auditor)}`));
  const [c0, p0] = [count('auditoria.consultada'), count('auditoria.paginada')];
  const page = j(query(api(auditor, q(auditor, {acao: 'prazo.', limite: 3}))));
  query(api(auditor, q(auditor, {acao: 'prazo.', limite: 3, cursor: page.proximo_cursor})));
  assert.deepEqual([count('auditoria.consultada'), count('auditoria.paginada')], [c0 + 1, p0 + 1], 'toda chamada é registrada');
  denied(api(auditor, q(auditor, {cursor: {em: new Date(base + 120000).toISOString(), id: 'ffffffff-ffff-4fff-bfff-ffffffffffff'}})), /AUDITORIA_FILTRO_INVALIDO/, 'cursor forjado além do período');
  query(api(auditor, q(auditor, {email: secretaria + '@example.test'})));
  assert.equal(query(`SELECT metadados->>'id_ator_investigado' FROM sgtca.eventos_auditoria WHERE acao='auditoria.consultada' AND id_ator=${lit(auditor)} ORDER BY ocorrido_em DESC LIMIT 1`), secretaria);
  const meta = JSON.parse(query(`SELECT metadados FROM sgtca.eventos_auditoria WHERE acao='auditoria.exportada' AND id_ator=${lit(auditor)}`));
  assert.ok(meta.linhas >= 9 && !('eventos' in meta));
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'audit-query-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
