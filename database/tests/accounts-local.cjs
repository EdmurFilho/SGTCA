'use strict';
// Harness SQL sintético isolado para a migração 066 (A1–A3: contas pela secretaria, troca obrigatória de senha,
// concessão/revogação pela tela). Aplica baseline + todas as migrações em banco temporário local. Sem Auth real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-accounts', checks: [], migrations: [], limitations: [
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
let gestor, gestor2, secretaria, coord, professor, aluno, semFuncao;
function person(tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},'Pessoa sintética',${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}
// Desde a 115, a API só chama registrar_conta_115 / preparar_criacao_conta_115; aluno exige turma permanente ativa (117).
let turma;
const turmaDe = tipo => tipo === 'aluno' ? lit(turma) : 'NULL';
const register = (who, id, email, tipo = 'aluno', nome = 'Aluno Sintético', origem = 'cadastro') =>
 api(who, `SELECT sgtca.registrar_conta_115(${lit(id)},${lit(nome)},${lit(email)},${lit(tipo)},${lit(origem)},${turmaDe(tipo)})`);

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611120066_account_management.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 {
  const un = randomUUID(), et = randomUUID(); turma = randomUUID();
  query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(un)},'UCT','Unidade de contas');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(et)},${lit(un)},'ECT','Etapa de contas');
INSERT INTO sgtca.turmas_permanentes(id,id_etapa,serie_codigo) VALUES(${lit(turma)},${lit(et)},'9');`);
 }
 gestor = person('admin', 'gestor_permissoes'); query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(gestor)},'secretaria','Atribuição sintética para teste')`); gestor2 = person('admin', 'gestor_permissoes');
 secretaria = person('admin', 'secretaria'); coord = person('admin', 'coordenacao');
 professor = person('professor', 'professor_orientador'); aluno = person('aluno', 'aluno'); semFuncao = person('aluno', null);

 await check('criar conta: só secretaria (permissão global); e-mail normalizado e único; tipo admin só com gestor', () => {
  for (const who of [coord, professor, aluno]) denied(api(who, `SELECT sgtca.preparar_criacao_conta_115('novo@example.test','aluno',${lit(turma)})`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  assert.equal(j(query(api(secretaria, `SELECT sgtca.preparar_criacao_conta_115('  Novo.Aluno@Example.TEST ','aluno',${lit(turma)})`))).email, 'novo.aluno@example.test');
  for (const bad of [['x', 'aluno'], ['a@b', 'aluno'], ['ok@example.test', 'coordenacao'], ['ok@example.test', null]])
   denied(api(secretaria, `SELECT sgtca.preparar_criacao_conta_115(${lit(bad[0])},${lit(bad[1])},NULL)`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.preparar_criacao_conta_115('equipe@example.test','admin',NULL)`), /CONTA_PRIVILEGIADA/);
  const id = randomUUID();
  const c = j(query(register(secretaria, id, 'Novo.Aluno@Example.test')));
  assert.equal(c.email, 'novo.aluno@example.test'); assert.equal(c.troca_senha_pendente, true); assert.equal(c.tipo, 'aluno');
  denied(api(secretaria, `SELECT sgtca.preparar_criacao_conta_115('novo.aluno@EXAMPLE.test','aluno',${lit(turma)})`), /CONTA_EMAIL_EM_USO/);
  denied(register(secretaria, randomUUID(), 'NOVO.aluno@example.test'), /CONTA_EMAIL_EM_USO/);
  denied(register(secretaria, id, 'outro@example.test'), /CONTA_JA_REGISTRADA/);
  denied(register(secretaria, randomUUID(), 'x@example.test', 'aluno', 'A'), /CONTA_ENTRADA_INVALIDA/);
  denied(register(secretaria, randomUUID(), 'y@example.test', 'aluno', 'Nome', 'redefinicao'), /CONTA_ENTRADA_INVALIDA/);
  assert.equal(j(query(register(gestor, randomUUID(), 'equipe@example.test', 'admin', 'Equipe Sintética'))).tipo, 'admin');
  denied(register(gestor2, randomUUID(), 'g2@example.test'), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/); // gestor sem secretaria não cadastra
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.criada' AND id_recurso=${lit(id)} AND metadados->>'origem'='cadastro' AND NOT metadados::text LIKE '%example.test%'`), '1');
  report.created = id;
 });

 await check('troca obrigatória: bloqueia toda operação acadêmica até concluir; estado e conclusão funcionam', () => {
  const id = report.created;
  denied(api(id, 'SELECT sgtca.exigir_ator()'), /SGTCA_TROCA_SENHA_PENDENTE/);
  denied(api(id, 'SELECT sgtca.contexto_sessao()'), /SGTCA_TROCA_SENHA_PENDENTE/);
  denied(api(id, `SELECT sgtca.listar_contas('',10,NULL)`), /SGTCA_TROCA_SENHA_PENDENTE/);
  assert.equal(j(query(api(id, 'SELECT sgtca.estado_conta()'))).troca_senha_pendente, true);
  assert.equal(query(`SELECT string_agg(funcao_codigo, ',') FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(id)} AND revogada_em IS NULL`), 'aluno',
   'conta nova recebe a função acadêmica do tipo');
  assert.equal(j(query(api(id, CONCLUIR))).troca_senha_pendente, false);
  assert.equal(last(query(api(id, 'SELECT sgtca.exigir_ator()'))), id);
  assert.equal(j(query(api(aluno, 'SELECT sgtca.estado_conta()'))).troca_senha_pendente, false, 'conta antiga sem registro: sem pendência');
  query(api(aluno, CONCLUIR));
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.senha_alterada' AND id_ator IN (${lit(id)},${lit(aluno)})`), '2');
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(semFuncao)}`);
  denied(api(semFuncao, 'SELECT sgtca.estado_conta()'), /SGTCA_ATOR_NAO_AUTORIZADO/);
  denied(api(semFuncao, CONCLUIR), /SGTCA_ATOR_NAO_AUTORIZADO/);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(semFuncao)}`);
 });

 await check('listar: paginação por cursor, busca escapada, privilegiadas não gerenciáveis pela secretaria', () => {
  const page = j(query(api(secretaria, `SELECT sgtca.listar_contas('',3,NULL)`)));
  assert.equal(page.contas.length, 3); assert.ok(page.proximo_cursor); assert.equal(page.pode_criar_equipe, false);
  const next = j(query(api(secretaria, `SELECT sgtca.listar_contas('',50,${lit(page.proximo_cursor)})`)));
  assert.ok(next.contas.every(c => c.id > page.proximo_cursor));
  const all = [...page.contas, ...next.contas];
  assert.equal(all.find(c => c.id === coord).gerenciavel, false);
  assert.equal(all.find(c => c.id === coord).privilegiada, true);
  assert.equal(all.find(c => c.id === aluno).gerenciavel, true);
  assert.equal(all.find(c => c.id === secretaria).gerenciavel, false, 'a própria conta nunca é gerenciável');
  assert.equal(j(query(api(secretaria, `SELECT sgtca.listar_contas('novo.aluno',10,NULL)`))).contas.length, 1);
  assert.equal(j(query(api(secretaria, `SELECT sgtca.listar_contas('%',10,NULL)`))).contas.length, 0, '% é literal');
  denied(api(secretaria, `SELECT sgtca.listar_contas('',51,NULL)`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(coord, `SELECT sgtca.listar_contas('',10,NULL)`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  assert.equal(j(query(api(gestor, `SELECT sgtca.listar_contas('',50,NULL)`))).pode_criar_equipe, true);
 });

 await check('alterar: nome/e-mail, desativar/reativar com motivo, sem a própria conta, privilegiada só com gestor', () => {
  const u = j(query(api(secretaria, `SELECT sgtca.atualizar_conta(${lit(aluno)},'  Aluno   Renomeado ','aluno.renomeado@example.test')`)));
  assert.equal(u.nome, 'Aluno Renomeado'); assert.equal(u.email, 'aluno.renomeado@example.test');
  denied(api(secretaria, `SELECT sgtca.atualizar_conta(${lit(aluno)},'Aluno','novo.aluno@example.test')`), /CONTA_EMAIL_EM_USO/);
  for (const acao of ['desativar', 'redefinir']) {
   denied(api(secretaria, `SELECT sgtca.preparar_alteracao_conta(${lit(secretaria)},${lit(acao)})`), /CONTA_PROPRIA|CONTA_PRIVILEGIADA/);
   denied(api(gestor, `SELECT sgtca.preparar_alteracao_conta(${lit(gestor)},${lit(acao)})`), /CONTA_PROPRIA/);
  }
  denied(api(gestor, `SELECT sgtca.marcar_redefinicao_acesso(${lit(gestor)})`), /CONTA_PROPRIA/);
  denied(api(gestor, `SELECT sgtca.alterar_situacao_conta(${lit(gestor)},false,'Motivo sintético válido')`), /CONTA_PROPRIA/);
  denied(api(secretaria, `SELECT sgtca.preparar_alteracao_conta(${lit(coord)},'atualizar')`), /CONTA_PRIVILEGIADA/);
  denied(api(secretaria, `SELECT sgtca.marcar_redefinicao_acesso(${lit(coord)})`), /CONTA_PRIVILEGIADA/);
  denied(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(coord)},false,'Motivo sintético válido')`), /CONTA_PRIVILEGIADA/);
  denied(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(secretaria)},false,'Motivo sintético válido')`), /CONTA_PRIVILEGIADA|CONTA_PROPRIA/);
  denied(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(aluno)},false,'curto')`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.preparar_alteracao_conta(${lit(randomUUID())},'atualizar')`), /CONTA_NAO_ENCONTRADA/);
  assert.equal(j(query(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(aluno)},false,'Saiu da escola (sintético)')`))).ativo, false);
  denied(api(aluno, 'SELECT sgtca.exigir_ator()'), /SGTCA_ATOR_NAO_AUTORIZADO/);
  denied(api(secretaria, `SELECT sgtca.marcar_redefinicao_acesso(${lit(aluno)})`), /CONTA_INATIVA/);
  assert.equal(j(query(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(aluno)},true,'Retorno à escola (sintético)')`))).ativo, true);
  // gestor pode alterar conta privilegiada (coordenação)
  assert.equal(j(query(api(gestor, `SELECT sgtca.preparar_alteracao_conta(${lit(coord)},'redefinir')`))).privilegiada, true);
  assert.equal(query(`SELECT string_agg(acao,',' ORDER BY ocorrido_em) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(aluno)} AND acao LIKE 'conta.%'`),
   'conta.senha_alterada,conta.atualizada,conta.desativada,conta.reativada');
 });

 await check('redefinir acesso: volta a exigir troca; auditado; sem exceção para conta já pendente', () => {
  assert.equal(j(query(api(secretaria, `SELECT sgtca.marcar_redefinicao_acesso(${lit(professor)})`))).troca_senha_pendente, true);
  denied(api(professor, 'SELECT sgtca.exigir_ator()'), /SGTCA_TROCA_SENHA_PENDENTE/);
  query(api(secretaria, `SELECT sgtca.marcar_redefinicao_acesso(${lit(professor)})`));
  query(api(professor, CONCLUIR));
  assert.equal(last(query(api(professor, 'SELECT sgtca.exigir_ator()'))), professor);
  assert.equal(query(`SELECT origem FROM sgtca.contas_acesso WHERE id_usuario=${lit(professor)}`), 'redefinicao');
  denied(`TRUNCATE sgtca.contas_acesso`, /SGTCA_CONTAS_TRUNCATE_PROIBIDO/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT * FROM sgtca.contas_acesso; COMMIT;`, /permission denied/);
 });

 await check('concessão pela tela: modelo só para gestor; revogação protege o último gestor', () => {
  denied(api(secretaria, 'SELECT sgtca.modelo_concessao_funcoes()'), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  const m = j(query(api(gestor, 'SELECT sgtca.modelo_concessao_funcoes()')));
  assert.ok(m.funcoes.some(f => f.codigo === 'coordenacao')); assert.ok(Array.isArray(m.escopos.turma));
  const g = query(api(gestor, `SELECT sgtca.conceder_funcao(${lit(professor)},'avaliador','global',NULL,clock_timestamp(),NULL,'Concessão sintética pela tela')`));
  assert.match(last(g), /^[0-9a-f-]{36}$/);
  query(api(gestor, `SELECT sgtca.revogar_funcao_painel(${lit(last(g))},'Revogação sintética pela tela')`));
  const a1 = query(`SELECT id FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(gestor)} AND funcao_codigo='gestor_permissoes'`);
  const a2 = query(`SELECT id FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(gestor2)} AND funcao_codigo='gestor_permissoes'`);
  query(api(gestor, `SELECT sgtca.revogar_funcao_painel(${lit(a2)},'Revogação sintética do segundo gestor')`));
  denied(api(gestor, `SELECT sgtca.revogar_funcao_painel(${lit(a1)},'Revogação sintética do último gestor')`), /SGTCA_ULTIMO_GESTOR/);
  denied(api(secretaria, `SELECT sgtca.revogar_funcao_painel(${lit(a1)},'Revogação sintética indevida')`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
 });

 await check('revisão 066: função inicial por tipo, sessões revogadas, geração na troca, e-mail antes do Auth, último gestor em qualquer caminho', () => {
  const prof = randomUUID(), equipe = randomUUID();
  query(register(secretaria, prof, 'prof.novo@example.test', 'professor', 'Professor Sintético'));
  assert.equal(query(`SELECT string_agg(funcao_codigo, ',') FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(prof)}`), 'professor_orientador');
  query(register(gestor, equipe, 'equipe2@example.test', 'admin', 'Equipe Sintética Dois'));
  assert.equal(query(`SELECT count(*) FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(equipe)}`), '0', 'admin não recebe função automática');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='funcao.concedida' AND metadados->>'id_usuario'=${lit(prof)} AND metadados->>'origem'='criacao_conta'`), '1');
  // sessão anterior à redefinição: recusada em todos os caminhos (inclusive perfil e troca pendente); sem o dado também
  query(api(prof, CONCLUIR));
  query(api(secretaria, `SELECT sgtca.marcar_redefinicao_acesso(${lit(prof)})`));
  for (const fn of ['sgtca.exigir_ator()', 'sgtca.estado_conta()', 'sgtca.conferir_sessao()']) {
   denied(apiOld(prof, `SELECT ${fn}`), /SGTCA_SESSAO_REVOGADA/);
   denied(apiNone(prof, `SELECT ${fn}`), /SGTCA_SESSAO_REVOGADA/);
  }
  query(api(prof, 'SELECT sgtca.conferir_sessao()'));
  denied(api(prof, 'SELECT sgtca.exigir_ator()'), /SGTCA_TROCA_SENHA_PENDENTE/);
  query(apiNone(coord, 'SELECT sgtca.conferir_sessao()')); // conta sem revogação registrada: sem exigência
  // redefinição no meio da troca: a conclusão com a geração antiga não encerra a pendência
  const g = j(query(api(prof, 'SELECT sgtca.estado_conta()'))).geracao;
  query(api(secretaria, `SELECT sgtca.marcar_redefinicao_acesso(${lit(prof)})`));
  denied(api(prof, `SELECT sgtca.concluir_troca_senha(${g})`), /CONTA_REDEFINIDA_DURANTE_TROCA/);
  assert.equal(j(query(api(prof, 'SELECT sgtca.estado_conta()'))).troca_senha_pendente, true);
  assert.equal(j(query(api(prof, 'SELECT sgtca.estado_conta()'))).geracao, g + 1);
  query(api(prof, CONCLUIR));
  denied(apiOld(prof, 'SELECT sgtca.exigir_ator()'), /SGTCA_SESSAO_REVOGADA/); // troca concluída também revoga
  assert.equal(last(query(api(prof, 'SELECT sgtca.exigir_ator()'))), prof);
  // desativação revoga a sessão: ao reativar, a sessão antiga não volta
  query(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(prof)},false,'Afastamento sintético')`));
  query(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(prof)},true,'Retorno sintético ok')`));
  denied(apiOld(prof, 'SELECT sgtca.exigir_ator()'), /SGTCA_SESSAO_REVOGADA/);
  // e-mail conferido no preparo (antes de mexer no Auth)
  denied(api(secretaria, `SELECT sgtca.preparar_alteracao_conta(${lit(prof)},'atualizar','novo.aluno@example.test')`), /CONTA_EMAIL_EM_USO/);
  denied(api(secretaria, `SELECT sgtca.preparar_alteracao_conta(${lit(prof)},'atualizar','sem-arroba')`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.preparar_alteracao_conta(${lit(prof)},'atualizar')`), /CONTA_ENTRADA_INVALIDA/);
  assert.equal(j(query(api(secretaria, `SELECT sgtca.preparar_alteracao_conta(${lit(prof)},'atualizar','PROF.NOVO@example.test')`))).id, prof);
  // último gestor: também pela função legada revogar_funcao
  const a1 = query(`SELECT id FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(gestor)} AND funcao_codigo='gestor_permissoes' AND revogada_em IS NULL`);
  denied(api(gestor, `SELECT sgtca.revogar_funcao(${lit(a1)},'Revogação sintética pela função legada')`), /SGTCA_ULTIMO_GESTOR/);
 });

 await check('grants: runtime só executa as funções públicas da 066; internas negadas', () => {
  for (const f of ['sgtca._exigir_gestao_contas_066(NULL,NULL)', 'sgtca._conta_privilegiada_066(NULL)', `sgtca._conta_json_066(NULL,NULL,false)`,
   `sgtca._cadastro_inserir_usuario_066(gen_random_uuid(),'X Y','z@example.test','aluno')`, `sgtca._cadastro_situacao_usuario_066(gen_random_uuid(),false)`,
   'sgtca._exigir_sessao_valida_066(NULL)', `sgtca._funcao_inicial_conta_066(gen_random_uuid(),'aluno',NULL)`])
   denied(api(secretaria, `SELECT ${f}`), /permission denied/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; UPDATE public.usuarios SET nome='Invasor' WHERE id=${lit(aluno)}; COMMIT;`, /permission denied|row-level security/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_owner; INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(gen_random_uuid(),'X Y','w@example.test','aluno'); COMMIT;`, /permission denied|row-level security/);
  assert.equal(query(`SELECT rolcanlogin::text FROM pg_roles WHERE rolname='sgtca_cadastro'`), 'false');
  assert.equal(query(`SELECT count(*) FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace AND p.proname IN ('registrar_conta','listar_contas','estado_conta','concluir_troca_senha','marcar_redefinicao_acesso') AND pg_get_userbyid(p.proowner)='sgtca_owner' AND p.prosecdef AND array_to_string(p.proconfig,',') LIKE '%search_path=pg_catalog%'`), '5');
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'accounts-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
