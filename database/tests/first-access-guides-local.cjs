'use strict';
// Ensaio SQL sintético e isolado da migração 104 (F4-D: marca de "já viu" do guia de primeiro acesso).
//  - tabela por conta e por guia; marcar é idempotente; só os quatro guias; o dono é sempre o ator;
//  - exportação (cadeia 104 -> 088 -> 080 -> ...) e exclusão da conta pelo painel; reaplicação recusada (baseline);
//  - grants: nenhum papel lê a tabela, as renomeadas não são executáveis pela API, o worker não alcança nada.
// PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço remoto, sem dados reais.
// Conexão por psql: F4D_PG_HOST (padrão 127.0.0.1), F4D_PG_PORT (padrão 55481, só 554xx), F4D_PG_USER (padrão sgtca_local).
// O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F4D_PG_HOST || '127.0.0.1', port = process.env.F4D_PG_PORT || '55481', user = process.env.F4D_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const MIGRATION = '202611220104_first_access_guides.sql';
const report = {database, checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
const psqlArgs = db => ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db];
function raw(sql, db = database) {
 const r = spawnSync('psql', psqlArgs(db), {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 600000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (actor, sql, extra = '') => `BEGIN; SET LOCAL ROLE sgtca_api; ${actor === null ? '' : `SELECT set_config('sgtca.actor_id',${lit(actor)},true);`} SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${extra} ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const j = s => JSON.parse(last(s));
const call = (actor, sql) => j(query(api(actor, sql)));
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit('Pessoa ' + id.slice(0, 6))},${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}
const marcar = (who, guia) => call(who, `SELECT sgtca.marcar_guia_visto(${lit(guia)})`);
const listar = who => call(who, 'SELECT sgtca.listar_guias_vistos()');
const linhas = who => Number(query(`SELECT count(*) FROM sgtca.guias_vistos WHERE id_usuario=${lit(who)}`));

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes(MIGRATION), 'a 104 existe');
  const source = file => fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  for (const file of migrations.filter(f => f < MIGRATION)) {
   query(source(file).includes('CREATE TABLE sgtca.configuracao_seguranca') ? source(file) + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source(file));
  }

  const aluno = person('aluno', 'aluno'), aluno2 = person('aluno', 'aluno'), prof = person('professor', 'professor_orientador');
  const coord = person('admin', 'coordenacao'), secretaria = person('admin', 'secretaria'), gestor = person('admin', 'gestor_permissoes');
  const exportAntes = j(query(api(aluno, 'SELECT sgtca.exportar_meus_dados()')));

  query(source(MIGRATION));

  await check('104: tabela vazia ao nascer; lista vazia para qualquer perfil', () => {
   assert.equal(query('SELECT count(*) FROM sgtca.guias_vistos'), '0');
   for (const who of [aluno, prof, coord, secretaria]) assert.deepEqual(listar(who), {itens: []});
  });

  await check('104: marcar é por conta e por guia; marcar de novo devolve a marca original (idempotente)', () => {
   const a = marcar(aluno, 'aluno');
   assert.equal(a.guia, 'aluno'); assert.equal(a.ja_existia, false); assert.ok(Date.parse(a.visto_em) > 0);
   const b = marcar(aluno, 'aluno');
   assert.equal(b.ja_existia, true); assert.equal(b.visto_em, a.visto_em);
   assert.equal(linhas(aluno), 1);
   assert.deepEqual(listar(aluno).itens.map(i => i.guia), ['aluno']);
   // outra conta não vê nem herda a marca
   assert.deepEqual(listar(aluno2), {itens: []});
   assert.equal(marcar(aluno2, 'aluno').ja_existia, false);
   // a mesma conta com outro guia (mudou de perfil) é outra marca
   assert.equal(marcar(aluno, 'coordenacao').ja_existia, false);
   assert.deepEqual(listar(aluno).itens.map(i => i.guia).sort(), ['aluno', 'coordenacao']);
   for (const [who, guia] of [[prof, 'orientador'], [coord, 'coordenacao'], [secretaria, 'secretaria']]) assert.equal(marcar(who, guia).ja_existia, false);
  });

  await check('104: só os quatro guias; nada na RPC escolhe o dono; sem ator, recusa', () => {
   for (const bad of ["'avaliador'", "''", "'ALUNO'", "'aluno '", 'NULL']) denied(api(aluno, `SELECT sgtca.marcar_guia_visto(${bad})`), /GUIA_INVALIDO/);
   assert.equal(query(`SELECT count(*) FROM pg_proc WHERE proname IN ('marcar_guia_visto','listar_guias_vistos') AND pronargs>1`), '0');
   assert.equal(query(`SELECT pronargs FROM pg_proc WHERE proname='marcar_guia_visto'`), '1');
   denied(api(null, 'SELECT sgtca.listar_guias_vistos()'), /SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO|ATOR/);
   denied(api(null, "SELECT sgtca.marcar_guia_visto('aluno')"), /SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO|ATOR/);
   denied(api(randomUUID(), "SELECT sgtca.marcar_guia_visto('aluno')"), /SGTCA_ATOR/);
   // restrição da tabela, mesmo por quem escreve direto
   denied(`INSERT INTO sgtca.guias_vistos(id_usuario,guia) VALUES(${lit(aluno)},'qualquer')`, /chk_guias_vistos_guia/);
   denied(`INSERT INTO sgtca.guias_vistos(id_usuario,guia) VALUES(${lit(aluno)},'aluno')`, /pk_guias_vistos/);
  });

  await check('104: conta desativada não marca nem lista', () => {
   const p = person('aluno', 'aluno'); marcar(p, 'aluno');
   query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(p)}`);
   denied(api(p, 'SELECT sgtca.listar_guias_vistos()'), /SGTCA_ATOR/);
   denied(api(p, "SELECT sgtca.marcar_guia_visto('aluno')"), /SGTCA_ATOR/);
  });

  await check('104: marcações repetidas (mesma transação) gravam uma só linha', () => {
   const p = person('aluno', 'aluno');
   const sql = `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(p)},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true);`
    + Array.from({length: 4}, () => "SELECT sgtca.marcar_guia_visto('aluno');").join(' ') + ' COMMIT;';
   query(sql);
   assert.equal(linhas(p), 1);
  });

  await check('104: grants — a API executa só as duas RPCs novas e as LGPD; nenhum papel lê a tabela; renomeadas fora do alcance; worker sem nada', () => {
   assert.equal(query(`SELECT has_function_privilege('sgtca_api','sgtca.listar_guias_vistos()','EXECUTE')
    AND has_function_privilege('sgtca_api','sgtca.marcar_guia_visto(text)','EXECUTE')
    AND has_function_privilege('sgtca_api','sgtca.exportar_meus_dados()','EXECUTE')
    AND has_function_privilege('sgtca_api','sgtca.painel_excluir_conta(text,uuid,text)','EXECUTE')`), 't');
   for (const r of ['anon', 'authenticated', 'service_role', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
    assert.equal(query(`SELECT has_function_privilege(${lit(r)},'sgtca.marcar_guia_visto(text)','EXECUTE') OR has_function_privilege(${lit(r)},'sgtca.listar_guias_vistos()','EXECUTE')`), 'f', r);
   }
   for (const r of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
    assert.equal(query(`SELECT has_table_privilege(${lit(r)},'sgtca.guias_vistos','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`), 'f', r);
   }
   for (const f of ['sgtca._exportar_meus_dados_antes_104()', 'sgtca._painel_excluir_conta_antes_104(text,uuid,text)']) {
    assert.equal(query(`SELECT has_function_privilege('sgtca_api',${lit(f)},'EXECUTE')`), 'f', f);
   }
   assert.equal(query(`SELECT string_agg(DISTINCT pg_get_userbyid(proowner),',') FROM pg_proc WHERE oid IN ('sgtca.listar_guias_vistos()'::regprocedure,
    'sgtca.marcar_guia_visto(text)'::regprocedure,'sgtca.exportar_meus_dados()'::regprocedure,'sgtca._exportar_meus_dados_antes_104()'::regprocedure,
    'sgtca.painel_excluir_conta(text,uuid,text)'::regprocedure,'sgtca._painel_excluir_conta_antes_104(text,uuid,text)'::regprocedure)`), 'sgtca_owner');
   assert.equal(query(`SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='sgtca.guias_vistos'::regclass`), 't');
   // a tabela, vista pela API, não deixa ler nem escrever
   denied(api(aluno, 'SELECT count(*) FROM sgtca.guias_vistos'), /permission denied|permissão negada/);
   denied(api(aluno, "INSERT INTO sgtca.guias_vistos(id_usuario,guia) VALUES(gen_random_uuid(),'aluno')"), /permission denied|permissão negada/);
  });

  await check('104: cadeia de embrulhos — a vigente chama a _antes_104, que chama a da 088 (… 080, 079, 074, 069)', () => {
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca.exportar_meus_dados()'::regprocedure`), /_exportar_meus_dados_antes_104\(\)/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._exportar_meus_dados_antes_104()'::regprocedure`), /_exportar_meus_dados_antes_088\(\)/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._exportar_meus_dados_antes_088()'::regprocedure`), /_exportar_meus_dados_079\(\)/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca.painel_excluir_conta(text,uuid,text)'::regprocedure`), /_painel_excluir_conta_antes_104\(/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._painel_excluir_conta_antes_104(text,uuid,text)'::regprocedure`), /_painel_excluir_conta_antes_088\(/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._painel_excluir_conta_antes_088(text,uuid,text)'::regprocedure`), /_painel_excluir_conta_074\(/);
  });

  await check('104: "Meus dados" traz as marcas da conta; quem não tem marca recebe o arquivo de antes, sem o campo; exportação auditada uma vez', () => {
   const dados = call(aluno, 'SELECT sgtca.exportar_meus_dados()');
   assert.deepEqual(dados.guias_de_primeiro_acesso.map(g => g.guia).sort(), ['aluno', 'coordenacao']);
   assert.ok(dados.guias_de_primeiro_acesso.every(g => Object.keys(g).sort().join() === 'guia,visto_em'), 'sem id nem id de conta');
   assert.match(dados.observacao, /guias_de_primeiro_acesso/);
   assert.ok(dados.conta && Array.isArray(dados.projetos), 'o arquivo da 069 continua inteiro');
   assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='lgpd.dados_exportados' AND id_ator=${lit(aluno)}`), '2', 'uma antes da 104 e uma depois');
   const semMarca = call(gestor, 'SELECT sgtca.exportar_meus_dados()');
   assert.equal(semMarca.guias_de_primeiro_acesso, undefined);
   assert.doesNotMatch(semMarca.observacao, /guias_de_primeiro_acesso/);
   // O arquivo de quem não viu guia nenhum é o mesmo de antes da 104 (aluno sem marca: usamos a exportação tirada antes).
   const novo = person('aluno', 'aluno');
   const d = call(novo, 'SELECT sgtca.exportar_meus_dados()');
   assert.deepEqual(Object.keys(d).sort(), Object.keys(exportAntes).sort());
   // a exportação de uma conta não traz as marcas de outra
   assert.equal(call(aluno2, 'SELECT sgtca.exportar_meus_dados()').guias_de_primeiro_acesso.length, 1);
  });

  await check('104: nenhum evento de auditoria é gravado ao marcar ou listar (preferência de interface)', () => {
   const antes = query('SELECT count(*) FROM sgtca.eventos_auditoria');
   const p = person('aluno', 'aluno');
   const depoisPessoa = query('SELECT count(*) FROM sgtca.eventos_auditoria');
   marcar(p, 'aluno'); listar(p);
   assert.equal(query('SELECT count(*) FROM sgtca.eventos_auditoria'), depoisPessoa);
   assert.ok(Number(antes) <= Number(depoisPessoa));
  });

  await check('104: excluir a conta pelo painel apaga as marcas da conta e só dela; recusa do painel não apaga nada', () => {
   const S = 'B'.repeat(43);
   query(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em,sessao_hash,ativada_em,risco_ate)
    VALUES(${lit(gestor)},${lit('0'.repeat(64))},now()+interval '1 hour',encode(sha256(convert_to(${lit(S)},'UTF8')),'hex'),now(),now()+interval '15 minutes')`);
   const outros = linhas(aluno2);
   assert.ok(linhas(aluno) > 0);
   denied(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(aluno)},'excluir_conta')`), /PAINEL_CONFIRMACAO_MFA/);
   assert.ok(linhas(aluno) > 0);
   const r = j(query(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(aluno)},'excluir_conta')`, `SELECT set_config('sgtca.mfa_recente','1',true);`)));
   assert.equal(r.excluida, true);
   assert.equal(linhas(aluno), 0); assert.equal(linhas(aluno2), outros);
   assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.excluida' AND id_recurso=${lit(aluno)}`), '1');
  });

  await check('104: reaplicar a migração é recusado sem alterar nada (BASELINE_AUSENTE)', () => {
   const antes = query('SELECT count(*) FROM sgtca.guias_vistos');
   denied(source(MIGRATION), /BASELINE_AUSENTE/);
   assert.equal(query('SELECT count(*) FROM sgtca.guias_vistos'), antes);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca.exportar_meus_dados()'::regprocedure`), /_exportar_meus_dados_antes_104\(\)/);
  });
 } finally {
  const r = raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
  if (r.code !== 0) console.error('Não consegui apagar ' + database + ': ' + r.err);
 }
 console.log(JSON.stringify({checks: report.checks.length, version: report.version}));
}
main().catch(error => {console.error(error); process.exitCode = 1;});
