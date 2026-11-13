'use strict';
// Harness SQL sintético isolado para a migração 070 (C1: MFA obrigatória para a equipe). Aplica baseline + todas as migrações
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
const report = {database, scope: 'synthetic-local-postgresql-mfa', checks: [], migrations: [], limitations: [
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
let gestor, secretaria, coord, aluno, professor, tecnico, auditor, semFuncao, coordGestor;
function person(tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},'Pessoa sintética',${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}
const register = (who, id, email, tipo = 'aluno', nome = 'Aluno Sintético', origem = 'cadastro') =>
 api(who, `SELECT sgtca.registrar_conta(${lit(id)},${lit(nome)},${lit(email)},${lit(tipo)},${lit(origem)})`);

const withAal = (actor, sql, aal) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal',${lit(aal)},true); ${sql}; COMMIT;`;
async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611130070_mfa_enforcement.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 // O cliente de teste desliga a MFA ao aplicar a 070 (ensaios antigos); aqui ela volta a valer.
 assert.equal(query('SELECT mfa_obrigatorio_equipe::text FROM sgtca.configuracao_seguranca'), 'false');
 query('UPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=true');
 gestor = person('admin', 'gestor_permissoes'); secretaria = person('admin', 'secretaria'); coord = person('professor', 'coordenacao');
 aluno = person('aluno', 'aluno'); professor = person('professor', 'professor_orientador');
 tecnico = person('admin', 'administrador_tecnico'); auditor = person('admin', 'auditoria'); semFuncao = person('admin');
 coordGestor = person('admin', 'coordenacao');
 query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(coordGestor)},'gestor_permissoes','Atribuição sintética para teste')`);

 await check('070: conta de equipe só opera com sessão aal2; demais contas não são afetadas', () => {
  // 072: coordenação e secretaria ficam dispensadas; as demais contas de equipe continuam obrigadas.
  for (const who of [gestor, tecnico, auditor, semFuncao, coordGestor]) {
   denied(withAal(who, 'SELECT sgtca.exigir_ator()', 'aal1'), /SGTCA_MFA_OBRIGATORIO/);
   denied(withAal(who, 'SELECT sgtca.exigir_ator()', ''), /SGTCA_MFA_OBRIGATORIO/);
   assert.equal(last(query(withAal(who, 'SELECT sgtca.exigir_ator()', 'aal2'))), who);
  }
  for (const who of [aluno, professor, secretaria, coord]) assert.equal(last(query(withAal(who, 'SELECT sgtca.exigir_ator()', 'aal1'))), who);
  const st = j(query(withAal(tecnico, 'SELECT sgtca.estado_conta()', 'aal1')));
  assert.deepEqual([st.mfa_obrigatorio, st.mfa_pendente], [true, true]);
  for (const who of [secretaria, coord]) {
   const free = j(query(withAal(who, 'SELECT sgtca.estado_conta()', 'aal1')));
   assert.deepEqual([free.mfa_obrigatorio, free.mfa_pendente], [false, false], '072: dispensada');
  }
  const ok = j(query(withAal(tecnico, 'SELECT sgtca.estado_conta()', 'aal2')));
  assert.equal(ok.mfa_pendente, false);
  assert.equal(j(query(withAal(aluno, 'SELECT sgtca.estado_conta()', 'aal1'))).mfa_obrigatorio, false);
  query(withAal(tecnico, 'SELECT sgtca.conferir_sessao()', 'aal1')); // perfil da sessão continua acessível para redirecionar
  // conta comum que CADASTROU a verificação também passa a precisar dela
  const withMfa = (actor, sql, aal) => withAal(actor, sql, aal).replace("SELECT set_config('sgtca.auth_aal'", "SELECT set_config('sgtca.auth_mfa','1',true); SELECT set_config('sgtca.auth_aal'");
  denied(withMfa(aluno, 'SELECT sgtca.exigir_ator()', 'aal1'), /SGTCA_MFA_OBRIGATORIO/);
  denied(withMfa(secretaria, 'SELECT sgtca.exigir_ator()', 'aal1'), /SGTCA_MFA_OBRIGATORIO/, '072: quem cadastrou continua precisando');
  assert.equal(last(query(withMfa(aluno, 'SELECT sgtca.exigir_ator()', 'aal2'))), aluno);
  // troca VOLUNTÁRIA de senha de conta de equipe exige aal2 (quem só tem a senha não tranca o dono)
  denied(withAal(tecnico, `SELECT sgtca.concluir_troca_senha(0)`, 'aal1'), /SGTCA_MFA_OBRIGATORIO/);
  assert.equal(j(query(withAal(tecnico, `SELECT sgtca.concluir_troca_senha(0)`, 'aal2'))).troca_senha_pendente, false);
  // revogada a função extra, a conta que acumulava volta a ser dispensada (só coordenação)
  query(`UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(), revogada_por=${lit(gestor)}, motivo_revogacao='Revogação sintética' WHERE id_usuario=${lit(coordGestor)} AND funcao_codigo='gestor_permissoes'`);
  assert.equal(last(query(withAal(coordGestor, 'SELECT sgtca.exigir_ator()', 'aal1'))), coordGestor);
 });

 await check('070: troca de senha pendente vem antes da MFA; chave de emergência só como superusuário', () => {
  query(`INSERT INTO sgtca.contas_acesso(id_usuario,troca_senha_pendente,origem) VALUES(${lit(secretaria)},true,'inicializacao')`);
  denied(withAal(secretaria, 'SELECT sgtca.exigir_ator()', 'aal1'), /SGTCA_TROCA_SENHA_PENDENTE/);
  assert.equal(j(query(withAal(secretaria, 'SELECT sgtca.concluir_troca_senha(0)', 'aal1'))).troca_senha_pendente, false, 'troca obrigatória sem MFA');
  query(`UPDATE sgtca.contas_acesso SET troca_senha_pendente=true, sessoes_validas_desde=NULL WHERE id_usuario=${lit(secretaria)}`);
  assert.equal(j(query(withAal(secretaria, 'SELECT sgtca.estado_conta()', 'aal1'))).troca_senha_pendente, true);
  query(`UPDATE sgtca.contas_acesso SET troca_senha_pendente=false WHERE id_usuario=${lit(secretaria)}`);
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; UPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false; COMMIT;`, /permission denied/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT * FROM sgtca.configuracao_seguranca; COMMIT;`, /permission denied/);
  query('UPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false');
  assert.equal(last(query(withAal(tecnico, 'SELECT sgtca.exigir_ator()', 'aal1'))), tecnico, 'emergência desliga');
  query('UPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=true');
 });

 await check('070: redefinir a verificação: só o gestor para contas de equipe, nunca a própria; revoga sessões e audita', () => {
  denied(withAal(secretaria, `SELECT sgtca.registrar_redefinicao_mfa(${lit(coord)})`, 'aal2'), /CONTA_PRIVILEGIADA/);
  denied(withAal(gestor, `SELECT sgtca.registrar_redefinicao_mfa(${lit(gestor)})`, 'aal2'), /CONTA_PROPRIA/);
  denied(withAal(gestor, `SELECT sgtca.registrar_redefinicao_mfa(${lit(coord)})`, 'aal1'), /SGTCA_MFA_OBRIGATORIO/);
  assert.equal(j(query(withAal(gestor, `SELECT sgtca.registrar_redefinicao_mfa(${lit(coord)})`, 'aal2'))).mfa_redefinida, true);
  denied(apiOld(coord, 'SELECT sgtca.conferir_sessao()'), /SGTCA_SESSAO_REVOGADA/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.mfa_redefinida' AND id_recurso=${lit(coord)}`), '1');
  assert.equal(j(query(withAal(secretaria, `SELECT sgtca.registrar_redefinicao_mfa(${lit(professor)})`, 'aal2'))).mfa_redefinida, true, 'secretaria redefine conta comum');
  denied(withAal(coord, `SELECT sgtca.registrar_redefinicao_mfa(${lit(professor)})`, 'aal2'), /SGTCA_ACESSO_NEGADO/);
  denied(withAal(secretaria, 'SELECT sgtca._mfa_pendente_070(gen_random_uuid())', 'aal2'), /permission denied/);
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'mfa-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
