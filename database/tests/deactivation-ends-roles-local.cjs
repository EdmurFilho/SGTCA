'use strict';
// Harness SQL sintético isolado para a migração 100 (F3-X: desativar conta encerra as funções; reativar não devolve).
//  - resíduo: contas já desativadas (pelo caminho antigo da 066 e por escrita legada) com funções abertas;
//  - desativar encerra (fim_em = agora) as vigentes, revoga as agendadas e audita cada uma; permissões param de valer;
//  - reativar não recria nada; nova concessão funciona; trava da conta; reaplicação idempotente; grants.
// PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço remoto, sem dados reais.
// Conexão por psql: F3X_PG_HOST (padrão 127.0.0.1), F3X_PG_PORT (padrão 55471), F3X_PG_USER (padrão sgtca_local).
// O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F3X_PG_HOST || '127.0.0.1', port = process.env.F3X_PG_PORT || '55471', user = process.env.F3X_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const MIGRATION = '202611220100_deactivation_ends_roles.sql';
const report = {database, checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
const psqlArgs = db => ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db];
function raw(sql, db = database) {
 const r = spawnSync('psql', psqlArgs(db), {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 600000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true);
 SELECT set_config('sgtca.auth_time',extract(epoch FROM clock_timestamp())::bigint::text,true); ${sql}; COMMIT;`;
const val = (actor, sql) => query(api(actor, sql)).split(/\r?\n/).at(-1);
function denied(actor, sql, marker) {
 const r = raw(api(actor, sql)); assert.notEqual(r.code, 0, 'esperava erro em: ' + sql); assert.match(r.err, marker, r.err);
}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const applyMigration = file => {
 const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
 query(source.includes('CREATE TABLE sgtca.configuracao_seguranca') ? source + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source);
};
function person(tipo, ...funcoes) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},'Pessoa sintética',${lit(id + '@example.test')},${lit(tipo)})`);
 for (const f of funcoes) grantRaw(id, f);
 return id;
}
// Escrita direta (superusuário do banco descartável): permite montar início/fim no passado ou no futuro.
function grantRaw(id, funcao, {escopo = 'global', escopoId = null, inicio = 'clock_timestamp()', fim = 'NULL', por = null} = {}) {
 return query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,inicio_em,fim_em,concedida_por,motivo_concessao)
  VALUES(${lit(id)},${lit(funcao)},${lit(escopo)},${lit(escopoId)},${inicio},${fim},${lit(por)},'Atribuição sintética para teste') RETURNING id`);
}
const abertas = id => Number(query(`SELECT count(*) FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(id)}
 AND revogada_em IS NULL AND COALESCE(fim_em,'infinity')>clock_timestamp()`));
const pode = (id, perm) => query(`SELECT sgtca._possui_permissao(${lit(id)},${lit(perm)})`) === 't';
const snapshot = () => query(`SELECT md5(string_agg(a::text, '|' ORDER BY a.id)) FROM sgtca.atribuicoes_funcoes a`);
const eventos = acao => Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao=${lit(acao)}`));
const DESATIVAR = (id, motivo = 'Saiu da escola em 2026') => `SELECT sgtca.alterar_situacao_conta(${lit(id)},false,${lit(motivo)})`;
const REATIVAR = (id, motivo = 'Voltou para a escola') => `SELECT sgtca.alterar_situacao_conta(${lit(id)},true,${lit(motivo)})`;

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  // F4-R2 (I-3): a 100 não precisa ser a última. Aplica as anteriores, monta o resíduo, aplica a 100 e depois as
  // posteriores (101 em diante), para ensaiar a desativação com a cadeia inteira do ramo.
  assert.ok(migrations.includes(MIGRATION), 'a 100 existe');
  const later = migrations.filter(f => f > MIGRATION);
  for (const file of migrations.filter(f => f < MIGRATION)) applyMigration(file);

  // Antes da 100: o estado que o servidor tem hoje.
  const gestor = person('admin', 'gestor_permissoes', 'secretaria');
  const secretaria = person('admin', 'secretaria');
  const ativoIntacto = person('professor', 'professor_orientador');
  // (a) desativada pelo caminho antigo (066): funções continuam abertas — vigente, com prazo, vencida e revogada.
  const resA = person('professor', 'professor_orientador');
  grantRaw(resA, 'avaliador', {fim: "clock_timestamp()+interval '30 days'"});
  const vencida = grantRaw(resA, 'avaliador', {escopo: 'campanha', escopoId: randomUUID(), inicio: "clock_timestamp()-interval '10 days'", fim: "clock_timestamp()-interval '1 day'"});
  // (b) desativada pelo caminho antigo com uma função AGENDADA (começa amanhã).
  const resB = person('aluno', 'aluno');
  const agendadaB = grantRaw(resB, 'avaliador', {inicio: "clock_timestamp()+interval '1 day'"});
  // (c) desativada por escrita legada (sem evento) com uma agendada sem quem concedeu: não há em nome de quem revogar.
  const resC = person('aluno', 'aluno');
  const agendadaC = grantRaw(resC, 'avaliador', {inicio: "clock_timestamp()+interval '1 day'"});
  for (const id of [resA, resB]) val(secretaria, DESATIVAR(id, 'Conta de teste encerrada'));
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(resC)}`);
  const revogada = grantRaw(resA, 'avaliador', {escopo: 'campanha', escopoId: randomUUID()});
  query(`UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(), revogada_por=${lit(gestor)}, motivo_revogacao='Revogação sintética anterior' WHERE id=${lit(revogada)}`);
  assert.equal(abertas(resA), 2); assert.equal(abertas(resB), 2); assert.equal(abertas(resC), 2);
  assert.equal(pode(resA, 'projeto.orientado.acessar'), true, 'hoje a conta desativada ainda "tem" a permissão');
  const antesVencida = query(`SELECT a::text FROM sgtca.atribuicoes_funcoes a WHERE id IN (${lit(vencida)},${lit(revogada)}) ORDER BY id`);

  applyMigration(MIGRATION);
  for (const file of later) applyMigration(file);
  report.posteriores = later.length;

  await check('resíduo: as funções abertas de contas já desativadas são encerradas; vencidas, revogadas e contas ativas ficam como estão', () => {
   assert.equal(abertas(resA), 0); assert.equal(abertas(resB), 0);
   assert.equal(query(`SELECT count(*) FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(resA)} AND revogada_em IS NULL AND fim_em<=clock_timestamp() AND fim_em>clock_timestamp()-interval '1 minute'`), '2', 'vigente e com prazo: fim_em = agora');
   assert.equal(query(`SELECT revogada_por=${lit(secretaria)} AND motivo_revogacao LIKE 'Conta desativada%' FROM sgtca.atribuicoes_funcoes WHERE id=${lit(agendadaB)}`), 't', 'agendada: revogada em nome de quem desativou');
   assert.equal(query(`SELECT fim_em IS NULL AND revogada_em IS NULL FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(resB)} AND funcao_codigo='aluno'`), 'f');
   assert.equal(abertas(resC), 1, 'a vigente de C é encerrada; a agendada sem autor fica aberta e é contada');
   assert.equal(query(`SELECT revogada_em IS NULL AND fim_em IS NULL FROM sgtca.atribuicoes_funcoes WHERE id=${lit(agendadaC)}`), 't');
   assert.equal(query(`SELECT a::text FROM sgtca.atribuicoes_funcoes a WHERE id IN (${lit(vencida)},${lit(revogada)}) ORDER BY id`), antesVencida);
   assert.equal(abertas(ativoIntacto), 1); assert.equal(abertas(gestor), 2);
   assert.equal(pode(resA, 'projeto.orientado.acessar'), false); assert.equal(pode(resB, 'campanhas.inscrever'), false);
   const ev = JSON.parse(query(`SELECT json_agg(json_build_object('ator_tipo',ator_tipo,'id_ator',id_ator,'id_recurso',id_recurso,'m',metadados))
     FROM sgtca.eventos_auditoria WHERE acao='funcao.encerradas_contas_inativas'`));
   assert.equal(ev.length, 1);
   assert.equal(ev[0].ator_tipo, 'migracao'); assert.equal(ev[0].id_ator, null); assert.equal(ev[0].id_recurso, null);
   assert.deepEqual(ev[0].m, {contas: 3, atribuicoes: 5, encerradas: 4, agendadas_revogadas: 1, nao_encerradas: 1, migracao: '202611220100'});
   assert.doesNotMatch(JSON.stringify(ev[0].m), /example\.test|sintética|[0-9a-f]{8}-[0-9a-f]{4}/, 'só contagens, sem nomes nem ids');
   report.residuo = ev[0].m;
  });

  await check('reaplicar a 100 é idempotente: nada muda e nenhum evento novo', () => {
   const antes = snapshot(), n = eventos('funcao.encerradas_contas_inativas'), total = query('SELECT count(*) FROM sgtca.eventos_auditoria');
   applyMigration(MIGRATION);
   assert.equal(snapshot(), antes); assert.equal(eventos('funcao.encerradas_contas_inativas'), n);
   assert.equal(query('SELECT count(*) FROM sgtca.eventos_auditoria'), total);
  });

  await check('grants: alterar_situacao_conta só para sgtca_api; _encerrar_funcoes_conta_100 sem grant; donos sgtca_owner', () => {
   assert.equal(query(`SELECT has_function_privilege('sgtca_api','sgtca.alterar_situacao_conta(uuid,boolean,text)','EXECUTE')`), 't');
   for (const r of ['sgtca_api', 'anon', 'authenticated', 'service_role', 'sgtca_document_worker']) {
    assert.equal(query(`SELECT has_function_privilege(${lit(r)},'sgtca._encerrar_funcoes_conta_100(uuid,uuid)','EXECUTE')`), 'f', r);
   }
   for (const r of ['anon', 'authenticated', 'service_role']) assert.equal(query(`SELECT has_function_privilege(${lit(r)},'sgtca.alterar_situacao_conta(uuid,boolean,text)','EXECUTE')`), 'f', r);
   assert.equal(query(`SELECT string_agg(DISTINCT pg_get_userbyid(proowner),',') FROM pg_proc WHERE oid IN ('sgtca._encerrar_funcoes_conta_100(uuid,uuid)'::regprocedure,'sgtca.alterar_situacao_conta(uuid,boolean,text)'::regprocedure)`), 'sgtca_owner');
   denied(secretaria, `SELECT sgtca._encerrar_funcoes_conta_100(${lit(ativoIntacto)},${lit(secretaria)})`, /permission denied|permissão negada/);
  });

  const prof = person('professor', 'professor_orientador');
  const campanha = randomUUID();
  const comPrazo = grantRaw(prof, 'avaliador', {fim: "clock_timestamp()+interval '30 days'"});
  const agendada = grantRaw(prof, 'avaliador', {escopo: 'campanha', escopoId: campanha, inicio: "clock_timestamp()+interval '2 days'", por: gestor});

  await check('desativar encerra as funções na mesma transação, audita cada uma e as permissões param de valer', () => {
   assert.equal(pode(prof, 'projeto.orientado.acessar'), true); assert.equal(pode(prof, 'banca.atribuida.acessar'), true);
   const r = JSON.parse(val(secretaria, DESATIVAR(prof)));
   assert.equal(r.ativo, false);
   assert.equal(abertas(prof), 0);
   const linhas = JSON.parse(query(`SELECT json_agg(json_build_object('id',id,'fim',fim_em IS NOT NULL AND fim_em<=clock_timestamp(),'rev',revogada_em IS NOT NULL,'por',revogada_por) ORDER BY id) FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(prof)}`));
   assert.equal(linhas.length, 3);
   for (const l of linhas) {
    if (l.id === agendada) {assert.equal(l.rev, true); assert.equal(l.por, secretaria); assert.equal(l.fim, false);}
    else {assert.equal(l.fim, true); assert.equal(l.rev, false);}
   }
   assert.equal(query(`SELECT fim_em<inicio_em+interval '31 days' FROM sgtca.atribuicoes_funcoes WHERE id=${lit(comPrazo)}`), 't', 'o prazo futuro vira agora');
   assert.equal(pode(prof, 'projeto.orientado.acessar'), false); assert.equal(pode(prof, 'banca.atribuida.acessar'), false);
   const ev = JSON.parse(query(`SELECT json_agg(json_build_object('ator',id_ator,'rec',recurso,'m',metadados) ORDER BY id_recurso) FROM sgtca.eventos_auditoria
     WHERE acao='funcao.encerrada' AND metadados->>'id_usuario'=${lit(prof)}`));
   assert.equal(ev.length, 3);
   for (const e of ev) {
    assert.equal(e.ator, secretaria); assert.equal(e.rec, 'atribuicao_funcao'); assert.equal(e.m.causa, 'conta_desativada');
    assert.ok(['professor_orientador', 'avaliador'].includes(e.m.funcao));
   }
   assert.equal(ev.filter(e => e.m.agendada === true).length, 1);
   assert.equal(query(`SELECT metadados->>'funcoes_encerradas' FROM sgtca.eventos_auditoria WHERE acao='conta.desativada' AND id_recurso=${lit(prof)}`), '3');
   // As funções são encerradas na mesma transação: se a transação desfizer, nada fica encerrado.
   const outro = person('professor', 'professor_orientador');
   query(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(secretaria)},true);
     SELECT set_config('sgtca.auth_time',extract(epoch FROM clock_timestamp())::bigint::text,true); ${DESATIVAR(outro)}; ROLLBACK;`);
   assert.equal(abertas(outro), 1); assert.equal(query(`SELECT ativo FROM public.usuarios WHERE id=${lit(outro)}`), 't');
   report.outro = outro;
  });

  await check('desativar de novo não faz nada (nenhum evento novo)', () => {
   const n = eventos('funcao.encerrada'), d = eventos('conta.desativada'), antes = snapshot();
   val(secretaria, DESATIVAR(prof, 'Repetição da desativação'));
   assert.equal(eventos('funcao.encerrada'), n); assert.equal(eventos('conta.desativada'), d); assert.equal(snapshot(), antes);
  });

  await check('reativar não devolve as funções; uma nova concessão funciona sem sobreposição', () => {
   const n = eventos('funcao.encerrada'), c = eventos('funcao.concedida'), antes = snapshot();
   assert.equal(JSON.parse(val(secretaria, REATIVAR(prof))).ativo, true);
   assert.equal(snapshot(), antes, 'nenhuma atribuição criada ou alterada');
   assert.equal(abertas(prof), 0); assert.equal(pode(prof, 'projeto.orientado.acessar'), false);
   assert.equal(eventos('funcao.encerrada'), n); assert.equal(eventos('funcao.concedida'), c);
   assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.reativada' AND id_recurso=${lit(prof)} AND NOT metadados ? 'funcoes_encerradas'`), '1');
   val(gestor, `SELECT sgtca.conceder_funcao(${lit(prof)},'professor_orientador','global',NULL,clock_timestamp(),NULL,'Concessão de novo após reativar')`);
   assert.equal(abertas(prof), 1); assert.equal(pode(prof, 'projeto.orientado.acessar'), true);
   // conta desativada não recebe função (008, inalterado)
   denied(gestor, `SELECT sgtca.conceder_funcao(${lit(resA)},'avaliador','global',NULL,clock_timestamp(),NULL,'Concessão a conta desativada')`, /SGTCA_ALVO_NAO_AUTORIZADO/);
  });

  await check('coordenação: a secretaria continua sem desativar conta de gestão; o gestor desativa e a coordenação acaba', () => {
   const coordAdmin = person('admin', 'coordenacao');
   const coordProf = person('professor', 'coordenacao', 'professor_orientador');
   denied(secretaria, DESATIVAR(coordAdmin), /CONTA_PRIVILEGIADA/);
   denied(secretaria, DESATIVAR(coordProf), /CONTA_PRIVILEGIADA/);
   assert.equal(abertas(coordAdmin), 1);
   for (const id of [coordAdmin, coordProf]) val(gestor, DESATIVAR(id, 'Fim do mandato da coordenação'));
   assert.equal(abertas(coordAdmin), 0); assert.equal(abertas(coordProf), 0);
   assert.equal(pode(coordAdmin, 'campanhas.gerenciar'), false);
   // tipo admin continua privilegiada (só o gestor reativa); professor que era coordenação deixa de ser (sem funções)
   denied(secretaria, REATIVAR(coordAdmin), /CONTA_PRIVILEGIADA/);
   assert.equal(JSON.parse(val(secretaria, REATIVAR(coordProf))).ativo, true);
   assert.equal(abertas(coordProf), 0, 'reativada pela secretaria, sem nenhuma função');
  });

  await check('trava da conta: com outra alteração em andamento, desativar recusa e não encerra nada', async () => {
   const alvo = report.outro;
   const hold = spawn('psql', psqlArgs(database), {env, stdio: ['pipe', 'pipe', 'pipe']});
   let out = '';
   hold.stdout.on('data', b => {out += b;});
   hold.stdin.write(`BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || ${lit(alvo)}, 0)); SELECT 'TRAVADO'; SELECT pg_sleep(4); COMMIT;\n`);
   hold.stdin.end();
   const until = Date.now() + 5000;
   while (!out.includes('TRAVADO') && Date.now() < until) await new Promise(r => setTimeout(r, 50));
   assert.ok(out.includes('TRAVADO'), 'a outra sessão segurou a trava');
   denied(secretaria, DESATIVAR(alvo), /SGTCA_AUTORIZACAO_OCUPADA/);
   assert.equal(abertas(alvo), 1); assert.equal(query(`SELECT ativo FROM public.usuarios WHERE id=${lit(alvo)}`), 't');
   await new Promise(r => hold.on('close', r));
   val(secretaria, DESATIVAR(alvo));
   assert.equal(abertas(alvo), 0);
  });
 } finally {
  const r = raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
  if (r.code !== 0) console.error('Não consegui apagar ' + database + ': ' + r.err);
 }
 console.log(JSON.stringify({checks: report.checks.length, residuo: report.residuo, posteriores: report.posteriores, version: report.version}));
}
main().catch(error => {console.error(error); process.exitCode = 1;});
