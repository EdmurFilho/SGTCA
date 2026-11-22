'use strict';
// Harness SQL sintético isolado para a migração 093 (F3-C: nota calculada ao vivo na avaliação da banca).
// Aplica baseline + todas as migrações em um banco temporário de um PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço
// remoto, sem dados reais. Conexão por psql: F3C_PG_HOST (padrão 127.0.0.1), F3C_PG_PORT (padrão 55493), F3C_PG_USER
// (padrão sgtca_local). O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F3C_PG_HOST || '127.0.0.1', port = process.env.F3C_PG_PORT || '55493', user = process.env.F3C_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const report = {database, scope: 'synthetic-local-postgresql-board-live-grade', checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const json = v => lit(JSON.stringify(v)) + '::jsonb';
function raw(sql, db = database) {
 const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
 const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db],
  {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 120000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker);}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql}; COMMIT;`;
const val = (actor, sql) => query(api(actor, sql)).split(/\r?\n/).at(-1);
const j = s => JSON.parse(s);
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}

// Média ponderada pelos pesos da rubrica (p1, p2 vêm da própria rubrica da banca).
const definition = {nome: 'Modelo sintético F3-C', criterios: [{nome: 'Problema', nota_maxima: 10, peso: 2}, {nome: 'Método', nota_maxima: 10, peso: 3}],
 equacao_avaliador: '(c1*p1 + c2*p2) / (p1 + p2)', equacao_final: 'media(orientador;especialista;terceiro)', casas_decimais: 1, arredondamento: 'proximo', nota_maxima: 10};
let modelId = null, coordinator = null;
function person(nome, role, inst) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)});` +
  (inst ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(inst)},'Atribuição sintética para teste');` : ''));
 return id;
}
function fixture() {
 const f = {student: person('Aluno Sintético', 'aluno', 'aluno'), professor: person('Orientadora Sintética', 'professor', 'professor_orientador'),
  specialist: person('Especialista Sintética', 'avaliador', 'avaliador'), third: person('Terceiro Sintético', 'avaliador', 'avaliador'), project: randomUUID(), version: randomUUID()};
 query(`SET session_replication_role=replica;INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Tema sintético','em_producao');
  INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
  VALUES(${lit(f.version)},${lit(f.project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(f.project + '/' + f.version + '/original.pdf')},'quarentena',${lit(f.student)});
  UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(f.version)};`);
 query(api(coordinator, `SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)})`));
 f.board = query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`);
 query(api(f.professor, `SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)})`));
 query(api(coordinator, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(f.board)},${lit(modelId)},0,'Aplicação sintética justificada')`));
 query(api(coordinator, `SELECT estado FROM sgtca.publicar_rubrica_banca(${lit(f.board)},1,'Publicação sintética justificada')`));
 query(api(coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,false,NULL,NULL,'Leitura sintética justificada')`));
 query(api(coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,true,clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour','Avaliação sintética justificada')`));
 return f;
}
const calc = (who, board, notas) => j(val(who, `SELECT sgtca.calcular_minha_nota_banca(${lit(board)},${json(notas)})`));
const calcSql = (who, board, notas) => api(who, `SELECT sgtca.calcular_minha_nota_banca(${lit(board)},${typeof notas === 'string' ? notas : json(notas)})`);
const save = (who, board, version, notas) => j(val(who, `SELECT sgtca.salvar_avaliacao_banca(${lit(board)},${lit(randomUUID())},${version},'Parecer sintético SEGREDO',${json(notas)})`));
const snapshot = () => ['sgtca.eventos_auditoria', 'sgtca.avaliacoes_membro_banca', 'sgtca.notas_avaliacao_banca', 'sgtca.operacoes_avaliacao_banca']
 .map(t => query(`SELECT count(*) FROM ${t}`)).join('|') + '|' + query("SELECT md5(string_agg(to_jsonb(a)::text,'' ORDER BY id)) FROM sgtca.avaliacoes_membro_banca a");

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes('202611210093_board_evaluation_live_grade.sql'));
  for (const file of migrations) {
   const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
   query(source.includes('CREATE TABLE sgtca.configuracao_seguranca') ? source + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source);
  }
  query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");
  coordinator = person('Coordenação Sintética', 'admin', 'coordenacao');
  modelId = j(val(coordinator, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition)},'Modelo base sintético justificado')`)).id;

  await check('grants: só sgtca_api executa; dono sgtca_owner; SECURITY DEFINER com search_path fixo', () => {
   const f = 'sgtca.calcular_minha_nota_banca(uuid,jsonb)';
   for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role);
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp');
  });

  const a = fixture();
  await check('mesmo cálculo do servidor: igual à nota que o rascunho salvo devolve (pesos, arredondamento e casas do modelo)', () => {
   for (const [n1, n2] of [[8, 7.5], [10, 0], [6.3, 9.9], [0, 0]]) {
    const notas = [{ordem: 1, nota: n1}, {ordem: 2, nota: n2}];
    const live = calc(a.specialist, a.board, notas);
    const before = j(val(a.specialist, `SELECT sgtca.consultar_minha_avaliacao_banca(${lit(a.board)})`));
    const saved = save(a.specialist, a.board, before.versao_controle, notas);
    assert.equal(live.nota_calculada, saved.nota_calculada, `${n1}/${n2}`);
    assert.equal(live.completa, true); assert.equal(live.faltam, 0); assert.equal(live.calculo_invalido, false);
   }
   assert.equal(calc(a.specialist, a.board, [{ordem: 1, nota: 8}, {ordem: 2, nota: 7.5}]).nota_calculada, 7.7);
   const r = calc(a.third, a.board, [{ordem: 1, nota: 8}, {ordem: 2, nota: 7.5}]);
   assert.deepEqual(Object.keys(r).sort(), ['calculo_invalido', 'casas_decimais', 'completa', 'faltam', 'nota_calculada', 'nota_maxima']);
   assert.equal(r.casas_decimais, 1); assert.equal(r.nota_maxima, 10);
  });

  await check('incompleta: sem nota, diz quantos critérios faltam (a regra de 053 continua: nota só com todos os critérios)', () => {
   assert.deepEqual(calc(a.third, a.board, [{ordem: 2, nota: 9}]), {completa: false, faltam: 1, nota_calculada: null, calculo_invalido: false, casas_decimais: 1, nota_maxima: 10});
   assert.equal(calc(a.third, a.board, []).faltam, 2);
  });

  await check('não grava nada: sem avaliação, sem operação de idempotência, sem evento de auditoria', () => {
   const before = snapshot();
   calc(a.third, a.board, [{ordem: 1, nota: 8}, {ordem: 2, nota: 7}]); calc(a.specialist, a.board, [{ordem: 1, nota: 1}]);
   assert.equal(snapshot(), before);
   assert.equal(query(`SELECT count(*) FROM sgtca.avaliacoes_membro_banca WHERE id_banca=${lit(a.board)} AND id_membro=${lit(a.third)}`), '0');
  });

  await check('só a própria conta: não devolve nada de outros membros nem do rascunho salvo', () => {
   const text = val(a.third, `SELECT sgtca.calcular_minha_nota_banca(${lit(a.board)},${json([{ordem: 1, nota: 5}, {ordem: 2, nota: 5}])})`);
   assert.doesNotMatch(text, /SEGREDO|parecer|posicao|membro|id_|7\.7/);
   assert.equal(j(text).nota_calculada, 5);
  });

  await check('notas inválidas: mesmas regras de salvar (faixa do critério, casas do modelo, ordem, repetição, campos)', () => {
   for (const notas of [[{ordem: 1, nota: 10.5}], [{ordem: 1, nota: -1}], [{ordem: 1, nota: 7.25}], [{ordem: 3, nota: 5}], [{ordem: 0, nota: 5}],
    [{ordem: 1, nota: 5}, {ordem: 1, nota: 6}], [{ordem: 1, nota: '5'}], [{ordem: 1.5, nota: 5}], [{ordem: 1, nota: 5, comentario: 'x'}], [5]])
    denied(calcSql(a.third, a.board, notas), /AVALIACAO_NOTA_INVALIDA/);
   for (const bad of ["'{}'::jsonb", 'NULL', json(Array.from({length: 21}, (_, i) => ({ordem: i + 1, nota: 1})))])
    denied(calcSql(a.third, a.board, bad), /AVALIACAO_ENTRADA_INVALIDA/);
  });

  await check('portão do avaliador: quem não é membro, ausente, janela suspensa ou encerrada e avaliação confirmada são recusados', () => {
   const ok = [{ordem: 1, nota: 8}, {ordem: 2, nota: 8}];
   for (const who of [a.student, coordinator, person('Outro Avaliador', 'avaliador', 'avaliador')]) denied(calcSql(who, a.board, ok), /BANCA_NAO_AUTORIZADA/);
   denied(calcSql(a.third, randomUUID(), ok), /BANCA_NAO_AUTORIZADA/);
   const b = fixture();
   query(api(coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(b.board)},'terceiro','registrar','ausente','Ausência sintética justificada')`));
   denied(calcSql(b.third, b.board, ok), /BANCA_MEMBRO_AUSENTE/);
   assert.equal(calc(b.specialist, b.board, ok).nota_calculada, 8);
   query(api(coordinator, `SELECT sgtca.controlar_janela_avaliacao_banca(${lit(b.board)},'suspender','Suspensão sintética justificada')`));
   denied(calcSql(b.specialist, b.board, ok), /BANCA_AVALIACAO_NAO_LIBERADA/);
   query(api(coordinator, `SELECT sgtca.controlar_janela_avaliacao_banca(${lit(b.board)},'retomar','Retomada sintética justificada')`));
   assert.equal(calc(b.specialist, b.board, ok).nota_calculada, 8);
   query(api(coordinator, `SELECT sgtca.controlar_janela_avaliacao_banca(${lit(b.board)},'encerrar','Encerramento sintético justificado')`));
   denied(calcSql(b.specialist, b.board, ok), /BANCA_AVALIACAO_NAO_LIBERADA/);
   const c = fixture();
   save(c.professor, c.board, 0, ok);
   query(api(c.professor, `SELECT sgtca.confirmar_avaliacao_banca(${lit(c.board)},${lit(randomUUID())},1)`));
   denied(calcSql(c.professor, c.board, ok), /AVALIACAO_CONFIRMADA_IMUTAVEL/);
   denied(api(null, `SELECT sgtca.calcular_minha_nota_banca(${lit(c.board)},'[]'::jsonb)`), /ATOR/);
  });
 } finally {
  raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
 }
 console.log(JSON.stringify({checks: report.checks.length, version: report.version}));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
