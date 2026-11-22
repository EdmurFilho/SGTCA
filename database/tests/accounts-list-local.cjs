'use strict';
// Ensaio SQL sintético e isolado da migração 091 (F3-A: tela de Contas, lista paginada com filtros e gaveta com histórico).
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
const report = {database, port, scope: 'synthetic-local-postgresql-accounts-list', checks: [], migrations: [], limitations: [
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
const lista = (actor, busca = '', tipo = null, sit = null, pagina = 1, limite = 20) =>
 call(actor, `SELECT sgtca.listar_contas_091(${lit(busca)},${lit(tipo)},${lit(sit)},${pagina},${limite})`);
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
 assert.ok(migrations.includes('202611210091_accounts_list.sql'));
 for (const file of migrations) {
  report.stage = file; let source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
  if (source.includes('CREATE TABLE sgtca.configuracao_seguranca')) source += '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;';
  query(source);
 }
 delete report.stage;

 const secretaria = person('Secretaria Sintética', 'admin', 'secretaria');
 const gestor = person('Gestor Sintético', 'admin', 'gestor_permissoes'); query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(gestor)},'secretaria','Atribuição sintética F3-A')`);
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const professor = person('Professor Sintético', 'professor', 'professor_orientador');
 const aluno = person('Aluno Sintético', 'aluno', 'aluno');
 const semFuncao = person('Sem Função', 'aluno', null);

 // 120 alunos criados pelo caminho real (registrar_conta), mais professores e um avaliador.
 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), turmaA = randomUUID();
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},'F3A','Unidade F3-A');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},'CIC3A','Ciclo 2026','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(turmaA)},${lit(cycle)},${lit(stage)},'T3A','3º A');`);
 const ids = {};
 const criar = (nome, email, tipo, quem = secretaria) => {
  const id = randomUUID();
  query(api(quem, `SELECT sgtca.registrar_conta(${lit(id)},${lit(nome)},${lit(email)},${lit(tipo)},'cadastro')`));
  ids[nome] = id; return id;
 };
 for (let i = 1; i <= 120; i++) criar('Estudante ' + String(i).padStart(3, '0'), `estudante${i}@escola.example`, 'aluno');
 criar('Zuleica 100%_Teste', 'zuleica@escola.example', 'professor');
 criar('Avaliadora Externa', 'avaliadora@escola.example', 'avaliador');
 criar('Equipe Nova', 'equipe.nova@escola.example', 'admin', gestor);
 const nomeado = ids['Estudante 001'];
 query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(nomeado)},${lit(turmaA)},clock_timestamp()-interval '2 days')`);

 await check('permissão: só quem gerencia cadastros; sem sessão, aluno, professor, coordenação e sem função são recusados; grants só para a API', () => {
  for (const who of [aluno, professor, coord, semFuncao, null]) {
   denied(api(who, `SELECT sgtca.listar_contas_091('',NULL,NULL,1,20)`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA|SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO/);
   denied(api(who, `SELECT sgtca.detalhe_conta_091(${lit(nomeado)})`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA|SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO/);
  }
  for (const fn of ['sgtca.listar_contas_091(text,text,text,integer,integer)', 'sgtca.detalhe_conta_091(uuid)']) {
   assert.equal(query(`SELECT has_function_privilege('sgtca_api','${fn}','EXECUTE')::text||has_function_privilege('anon','${fn}','EXECUTE')::text||has_function_privilege('authenticated','${fn}','EXECUTE')::text||has_function_privilege('service_role','${fn}','EXECUTE')::text||has_function_privilege('public','${fn}','EXECUTE')::text`), 'truefalsefalsefalsefalse');
   assert.equal(query(`SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='${fn}'::regprocedure`), 'sgtca_owner');
  }
 });

 await check('lista: uma chamada traz a página, o total e as contagens; ordem por nome; páginas não se repetem', () => {
  const p1 = lista(secretaria, '', null, null, 1, 50), p2 = lista(secretaria, '', null, null, 2, 50), p3 = lista(secretaria, '', null, null, 3, 50);
  const total = count('SELECT count(*) FROM public.usuarios');
  assert.equal(p1.total, total); assert.equal(p1.contas.length, 50); assert.equal(p2.contas.length, 50);
  assert.equal(p3.contas.length, total - 100);
  const todos = [...p1.contas, ...p2.contas, ...p3.contas].map(c => c.id);
  assert.equal(new Set(todos).size, total, 'sem repetição entre páginas');
  assert.equal(p1.resumo.contas, total); assert.equal(p1.resumo.pendentes, 123, 'as 123 criadas por registrar_conta estão com senha temporária');
  assert.equal(p1.contagens.tipo.todas, total); assert.equal(p1.contagens.tipo.aluno, 122); // 120 criados + aluno + sem função
  assert.equal(p1.contagens.tipo.professor, 3); assert.equal(p1.contagens.tipo.avaliador, 1);
  assert.equal(p1.contagens.tipo.admin, count(`SELECT count(*) FROM public.usuarios WHERE funcao::text='admin'`));
  assert.equal(p1.pode_criar_equipe, false); assert.equal(lista(gestor).pode_criar_equipe, true);
  const nomes = p1.contas.map(c => c.nome); assert.deepEqual(nomes, [...nomes].sort((a, b) => a.localeCompare(b, 'pt', {sensitivity: 'base'})));
  const c1 = lista(secretaria, 'Estudante 001').contas[0]; assert.equal(c1.turma, '3º A');
  assert.equal(lista(secretaria, 'Estudante 002').contas[0].turma, null);
  assert.ok(!('senha' in c1) && !JSON.stringify(c1).includes('senha_temporaria'));
 });

 await check('filtros: tipo, situação e busca (com % e _ literais); contagens respeitam o outro filtro', () => {
  assert.equal(lista(secretaria, '', 'professor').total, 3);
  assert.equal(lista(secretaria, '', 'avaliador').contas[0].nome, 'Avaliadora Externa');
  assert.equal(lista(secretaria, '', 'admin').total, count(`SELECT count(*) FROM public.usuarios WHERE funcao::text='admin'`));
  assert.equal(lista(secretaria, 'estudante1').total, 32, 'estudante1, 10-19 e 100-120 (1 + 10 + 21)');
  assert.equal(lista(secretaria, 'ESTUDANTE5@escola').total, 1);
  assert.equal(lista(secretaria, '100%_').total, 1, '% e _ valem como texto');
  assert.equal(lista(secretaria, '%').total, 1);
  assert.equal(lista(secretaria, 'zzz inexistente').total, 0); assert.deepEqual(lista(secretaria, 'zzz inexistente').contas, []);
  // desativar uma conta muda situação e contagens
  const alvo = ids['Estudante 002'];
  query(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(alvo)},false,'Aluno transferido de escola')`));
  const des = lista(secretaria, '', null, 'desativada'); assert.equal(des.total, 1); assert.equal(des.contas[0].id, alvo); assert.equal(des.contas[0].ativo, false);
  const ativas = lista(secretaria, '', null, 'ativa'); assert.equal(ativas.total, count('SELECT count(*) FROM public.usuarios') - 1);
  const pend = lista(secretaria, '', null, 'pendente'); assert.equal(pend.total, count(`SELECT count(*) FROM public.usuarios u JOIN sgtca.contas_acesso c ON c.id_usuario=u.id WHERE u.ativo AND c.troca_senha_pendente`));
  assert.equal(lista(secretaria, '', 'aluno', 'desativada').total, 1); assert.equal(lista(secretaria, '', 'professor', 'desativada').total, 0);
  const cruz = lista(secretaria, '', null, 'desativada'); assert.equal(cruz.contagens.tipo.aluno, 1); assert.equal(cruz.contagens.tipo.professor, 0); assert.equal(cruz.contagens.tipo.todas, 1);
  const cruz2 = lista(secretaria, '', 'professor'); assert.equal(cruz2.contagens.situacao.todas, 3); assert.equal(cruz2.contagens.situacao.desativada, 0);
  assert.equal(lista(secretaria, '', null, null, 1, 20).contagens.situacao.desativada, 1, 'contagem por situação sem filtro de tipo');
 });

 await check('regras de conta intactas: gerenciavel e privilegiada como na 066; gestor enxerga mais que a secretaria', () => {
  const equipe = lista(secretaria, 'Equipe Nova').contas[0]; assert.equal(equipe.privilegiada, true); assert.equal(equipe.gerenciavel, false);
  assert.equal(lista(gestor, 'Equipe Nova').contas[0].gerenciavel, true);
  const propria = lista(secretaria, 'Secretaria Sintética').contas[0]; assert.equal(propria.gerenciavel, false);
  assert.equal(lista(secretaria, 'Estudante 003').contas[0].gerenciavel, true);
  // a lista antiga (cursor) segue igual
  const antiga = call(secretaria, `SELECT sgtca.listar_contas('Estudante 003',20,NULL)`); assert.equal(antiga.contas.length, 1);
 });

 await check('entradas inválidas são recusadas', () => {
  for (const args of [['', 'coordenacao', null, 1, 20], ['', null, 'inativa', 1, 20], ['', null, null, 0, 20], ['', null, null, 1, 0], ['', null, null, 1, 51], ['', null, null, 100001, 20], ['x'.repeat(121), null, null, 1, 20], ['a\u0001b', null, null, 1, 20]])
   denied(api(secretaria, `SELECT sgtca.listar_contas_091(${lit(args[0])},${lit(args[1])},${lit(args[2])},${args[3]},${args[4]})`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.listar_contas_091(NULL,NULL,NULL,1,20)`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.detalhe_conta_091(NULL)`), /CONTA_ENTRADA_INVALIDA/);
  denied(api(secretaria, `SELECT sgtca.detalhe_conta_091(${lit(randomUUID())})`), /CONTA_NAO_ENCONTRADA/);
  assert.equal(lista(secretaria, '', null, null, 99999, 20).contas.length, 0, 'página além do fim devolve vazio');
 });

 await check('gaveta: histórico em ordem, com autor, justificativa e função; sem e-mail; leitura não grava auditoria', () => {
  const alvo = ids['Estudante 002'], antes = count('SELECT count(*) FROM sgtca.eventos_auditoria');
  query(api(secretaria, `SELECT sgtca.marcar_redefinicao_acesso(${lit(ids['Estudante 003'])})`));
  query(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(alvo)},true,'Aluno voltou à escola')`));
  query(api(secretaria, `SELECT sgtca.alterar_situacao_conta(${lit(alvo)},false,'Matrícula trancada no semestre')`));
  const d0 = count('SELECT count(*) FROM sgtca.eventos_auditoria');
  const d = detalhe(secretaria, alvo);
  assert.equal(count('SELECT count(*) FROM sgtca.eventos_auditoria'), d0, 'detalhe não grava evento');
  assert.equal(d.id, alvo); assert.equal(d.ativo, false); assert.equal(d.origem, 'cadastro'); assert.equal(d.gerenciavel, true);
  assert.deepEqual(d.historico.map(h => h.acao), ['conta.desativada', 'conta.reativada', 'conta.desativada', 'conta.criada']);
  assert.equal(d.historico[0].ator, 'Secretaria Sintética'); assert.equal(d.historico[0].motivo, 'Matrícula trancada no semestre');
  assert.equal(d.historico[3].tipo, 'aluno'); assert.equal(d.historico[3].origem, 'cadastro'); assert.equal(d.historico[3].motivo, null);
  assert.ok(!JSON.stringify(d).includes('@escola.example') || JSON.stringify(d).split('@escola.example').length === 2, 'só o e-mail da própria conta, uma vez');
  assert.ok(antes < d0);
  const d3 = detalhe(secretaria, ids['Estudante 003']); assert.ok(d3.historico.some(h => h.acao === 'conta.acesso_redefinido'));
  assert.ok(d3.historico.every(h => h.senha_obrigatoria === false));
  // função concedida e revogada aparecem com o nome da função
  const prof = ids['Zuleica 100%_Teste'];
  const gid = last(query(api(gestor, `SELECT sgtca.conceder_funcao(${lit(prof)},'coordenacao','global',NULL,clock_timestamp(),NULL,'Orientadora do ciclo de 2026')`)));
  query(api(gestor, `SELECT sgtca.revogar_funcao(${lit(gid)},'Encerrou a orientação do ciclo')`));
  const dp = detalhe(secretaria, prof);
  assert.deepEqual(dp.historico.map(h => h.acao).slice(0, 2), ['funcao.revogada', 'funcao.concedida']);
  assert.ok(dp.historico[0].funcao && dp.historico[0].funcao.length > 2);
  assert.equal(dp.historico[0].motivo, null, 'a justificativa da função não sai por aqui');
  // conta de gestão: a secretaria enxerga (como na lista), mas não gerencia
  const g = detalhe(secretaria, ids['Equipe Nova']); assert.equal(g.privilegiada, true); assert.equal(g.gerenciavel, false);
 });

}

main().then(() => {
 console.log(JSON.stringify({ok: true, checks: report.checks.length}));
}).catch(error => {
 console.error('FAIL', error.message); process.exitCode = 1;
}).finally(() => {
 try {raw('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE);', 'postgres');} catch {/* descartável */}
});
