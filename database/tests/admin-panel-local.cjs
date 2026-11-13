'use strict';
// Harness SQL sintético isolado para a migração 071 (Fase E: painel administrativo). Aplica baseline + todas as migrações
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
const report = {database, scope: 'synthetic-local-postgresql-admin-panel', checks: [], migrations: [], limitations: [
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
let gestor, tecnico, coord, aluno, alvo, gestor2;
function person(tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},'Pessoa sintética',${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}
const register = (who, id, email, tipo = 'aluno', nome = 'Aluno Sintético', origem = 'cadastro') =>
 api(who, `SELECT sgtca.registrar_conta(${lit(id)},${lit(nome)},${lit(email)},${lit(tipo)},${lit(origem)})`);

const withAal = (actor, sql, aal) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal',${lit(aal)},true); ${sql}; COMMIT;`;
const pn = (actor, sql, recente = '') => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); SELECT set_config('sgtca.mfa_recente',${lit(recente)},true); ${sql}; COMMIT;`;
const S1 = 'A'.repeat(43), S2 = 'B'.repeat(43);
const sha = s => createHash('sha256').update(s).digest('hex');
async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611130071_admin_panel.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 gestor = person('admin', 'gestor_permissoes'); tecnico = person('admin', 'administrador_tecnico'); coord = person('admin', 'coordenacao');
 aluno = person('aluno', 'aluno'); alvo = person('professor', 'professor_orientador'); gestor2 = person('admin', 'gestor_permissoes');
 const liberar = (who, code, min = 60) => query(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em) VALUES(${lit(who)},${lit(sha(code))},now()+make_interval(mins=>${min})) RETURNING id`);

 await check('071: só conta de equipe com painel.administrar e liberação do terminal; código errado conta tentativas; um dispositivo por conta', () => {
  for (const who of [coord, aluno]) denied(pn(who, `SELECT sgtca.painel_ativar('ABCD',${lit(S1)})`), /SGTCA_ACESSO_NEGADO/);
  denied(pn(tecnico, `SELECT sgtca.painel_ativar('ABCDEFGHJKLM',${lit(S1)})`), /PAINEL_SEM_LIBERACAO/);
  liberar(tecnico, 'ABCDEFGHJKLM');
  assert.equal(j(query(pn(tecnico, `SELECT sgtca.painel_ativar('XXXX-XXXX-XXXX',${lit(S1)})`))).erro, 'codigo_incorreto');
  denied(pn(tecnico, `SELECT sgtca.painel_estado(${lit(S1)})`), /PAINEL_SEM_LIBERACAO/);
  assert.equal(j(query(pn(tecnico, `SELECT sgtca.painel_ativar('abcd-efgh-jklm',${lit(S1)})`))).ativo, true, 'separadores e minúsculas aceitos');
  assert.equal(j(query(pn(tecnico, `SELECT sgtca.painel_ativar('ABCDEFGHJKLM',${lit(S2)})`))).erro, 'em_uso', 'outro dispositivo recusado');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='painel.outro_dispositivo'`), '1');
  assert.equal(query(`SELECT tentativas FROM sgtca.painel_liberacoes WHERE id_usuario=${lit(tecnico)} AND encerrada_em IS NULL`), '1', 'outro dispositivo não consome tentativa');
  denied(pn(tecnico, `SELECT sgtca.painel_estado(${lit(S2)})`), /PAINEL_SEM_LIBERACAO/);
  assert.ok(j(query(pn(tecnico, `SELECT sgtca.painel_estado(${lit(S1)})`))).expira_em);
  liberar(gestor, 'QWERTYUPASDF');
  for (let i = 0; i < 5; i++) query(pn(gestor, `SELECT sgtca.painel_ativar('ZZZZZZZZZZZZ',${lit(S2)})`));
  denied(pn(gestor, `SELECT sgtca.painel_ativar('QWERTYUPASDF',${lit(S2)})`), /PAINEL_SEM_LIBERACAO/, '5 erros cancelam a liberação');
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em) VALUES(${lit(gestor)},${lit(sha('x'))},now()+interval '1 hour'); COMMIT;`, /permission denied/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; UPDATE sgtca.painel_liberacoes SET risco_ate=now()+interval '1 hour'; COMMIT;`, /permission denied/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT * FROM sgtca.painel_liberacoes; COMMIT;`, /permission denied/);
 });

 await check('071: pedidos de lista fechada; risco exige ativação pelo terminal e verificação recente; sem duplicar pedido', () => {
  assert.equal(j(query(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'backup_agora',NULL,'backup_agora')`))).estado, 'pendente');
  denied(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'backup_agora',NULL,'backup_agora')`), /PAINEL_PEDIDO_EM_ANDAMENTO/);
  denied(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'rm -rf',NULL,'rm -rf')`), /PAINEL_ENTRADA_INVALIDA/);
  denied(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'verificar_backup',NULL,'outra')`), /PAINEL_ENTRADA_INVALIDA/);
  denied(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'reiniciar_api',NULL,'reiniciar_api')`, '1'), /PAINEL_RISCO_INATIVO/);
  query(`UPDATE sgtca.painel_liberacoes SET risco_ate=now()+interval '15 minutes' WHERE id_usuario=${lit(tecnico)} AND encerrada_em IS NULL`);
  denied(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'reiniciar_api',NULL,'reiniciar_api')`), /PAINEL_CONFIRMACAO_MFA/);
  query(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'reiniciar_api',NULL,'reiniciar_api')`, '1'));
  denied(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'aprovar_deploy','xyz','aprovar_deploy')`, '1'), /PAINEL_ENTRADA_INVALIDA/);
  denied(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'aprovar_deploy',NULL,'aprovar_deploy')`, '1'), /PAINEL_ENTRADA_INVALIDA/);
  query(pn(tecnico, `SELECT sgtca.painel_pedir(${lit(S1)},'aprovar_deploy',${lit('a'.repeat(40))},'aprovar_deploy')`, '1'));
  const st = j(query(pn(tecnico, `SELECT sgtca.painel_estado(${lit(S1)})`)));
  assert.equal(st.pedidos.length, 3); assert.ok(st.risco_ate);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='painel.acao_pedida'`), '3');
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; UPDATE sgtca.painel_pedidos SET estado='concluido'; COMMIT;`, /permission denied/);
  // sgtca_owner (funções da API) não é dono das tabelas: não grava estado/resultado nem pedido em nome de outra conta.
  assert.equal(query(`SELECT tableowner FROM pg_tables WHERE schemaname='sgtca' AND tablename LIKE 'painel_%' GROUP BY 1`), 'sgtca_painel');
  const lib = query(`SELECT id FROM sgtca.painel_liberacoes WHERE id_usuario=${lit(tecnico)} AND encerrada_em IS NULL`);
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; INSERT INTO sgtca.painel_pedidos(id_liberacao,id_usuario,acao,estado) VALUES(${lit(lib)},${lit(tecnico)},'reiniciar_worker','executando'); COMMIT;`, /permission denied/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; INSERT INTO sgtca.painel_pedidos(id_liberacao,id_usuario,acao) VALUES(${lit(lib)},${lit(gestor)},'reiniciar_worker'); COMMIT;`, /42501/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; ALTER TABLE sgtca.painel_pedidos DISABLE ROW LEVEL SECURITY; COMMIT;`, /42501/);
  denied(`INSERT INTO sgtca.painel_pedidos(id_liberacao,id_usuario,acao) VALUES(${lit(lib)},${lit(tecnico)},'backup_agora')`, /uq_painel_pedido_em_andamento/, 'um em andamento por ação');
 });

 await check('071: excluir conta (risco) anonimiza, desativa e revoga; nunca a própria, nem o último gestor; encerrar sessões', () => {
  liberar(gestor2, 'GESTORDOISAB'); query(pn(gestor2, `SELECT sgtca.painel_ativar('GESTORDOISAB',${lit(S2)})`));
  denied(pn(gestor2, `SELECT sgtca.painel_excluir_conta(${lit(S2)},${lit(alvo)},'excluir_conta')`, '1'), /PAINEL_RISCO_INATIVO/);
  query(`UPDATE sgtca.painel_liberacoes SET risco_ate=now()+interval '15 minutes' WHERE id_usuario=${lit(gestor2)} AND encerrada_em IS NULL`);
  denied(pn(gestor2, `SELECT sgtca.painel_excluir_conta(${lit(S2)},${lit(gestor2)},'excluir_conta')`, '1'), /CONTA_PROPRIA/);
  denied(pn(gestor2, `SELECT sgtca.painel_excluir_conta(${lit(S2)},${lit(alvo)},'outra')`, '1'), /PAINEL_ENTRADA_INVALIDA/);
  assert.equal(j(query(pn(gestor2, `SELECT sgtca.painel_excluir_conta(${lit(S2)},${lit(alvo)},'excluir_conta')`, '1'))).excluida, true);
  assert.equal(query(`SELECT nome||'|'||email||'|'||ativo FROM public.usuarios WHERE id=${lit(alvo)}`), `Conta excluída|excluida+${alvo.replace(/-/g, '')}@sgtca.invalid|false`);
  assert.equal(query(`SELECT count(*) FROM sgtca.contas_acesso WHERE id_usuario=${lit(alvo)} AND sessoes_validas_desde IS NOT NULL`), '1');
  assert.equal(query(`SELECT count(*) FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(alvo)} AND revogada_em IS NULL`), '0', 'funções revogadas');
  assert.equal(query(`SELECT count(*) FROM sgtca.painel_liberacoes WHERE id_usuario=${lit(gestor)} AND encerrada_em IS NULL`), '0');
  liberar(gestor, 'GESTORUMABCD');
  assert.equal(j(query(pn(gestor2, `SELECT sgtca.painel_excluir_conta(${lit(S2)},${lit(gestor)},'excluir_conta')`, '1'))).excluida, true, 'outro gestor existe');
  assert.equal(query(`SELECT count(*) FROM sgtca.painel_liberacoes WHERE id_usuario=${lit(gestor)} AND encerrada_em IS NULL`), '0', 'liberação da conta excluída encerrada');
  // Último gestor: com o gestor2 temporário (prazo), excluir o único outro gestor sem prazo é recusado pelo gatilho da 066.
  const gestor3 = person('admin', 'gestor_permissoes');
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=now()+interval '30 days' WHERE id_usuario=${lit(gestor2)} AND funcao_codigo='gestor_permissoes'`);
  denied(pn(gestor2, `SELECT sgtca.painel_excluir_conta(${lit(S2)},${lit(gestor3)},'excluir_conta')`, '1'), /SGTCA_ULTIMO_GESTOR/);
  assert.equal(query(`SELECT ativo FROM public.usuarios WHERE id=${lit(gestor3)}`), 't', 'nada mudou');
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(gestor2)} AND funcao_codigo='gestor_permissoes'`);
  // Encerrar sessões: conta comum exige cadastros ou permissões; conta de equipe exige permissoes.gerenciar.
  denied(pn(tecnico, `SELECT sgtca.painel_encerrar_sessoes(${lit(S1)},${lit(coord)})`), /CONTA_PRIVILEGIADA/);
  denied(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em) VALUES(${lit(tecnico)},${lit(sha('X'))},now()+interval '1 hour')`, /uq_painel_liberacao_vigente/, 'uma liberação vigente por conta');
  denied(pn(gestor2, `SELECT sgtca.painel_encerrar_sessoes(${lit(S2)},${lit(gestor2)})`), /CONTA_PROPRIA/);
  assert.equal(j(query(pn(gestor2, `SELECT sgtca.painel_encerrar_sessoes(${lit(S2)},${lit(coord)})`))).sessoes_encerradas, true);
  assert.equal(j(query(pn(gestor2, `SELECT sgtca.painel_encerrar(${lit(S2)})`))).encerrado, true);
  denied(pn(gestor2, `SELECT sgtca.painel_estado(${lit(S2)})`), /PAINEL_SEM_LIBERACAO/); });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'admin-panel-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
