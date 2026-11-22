'use strict';
// Harness SQL sintético isolado para a migração 087 (F2-F: listas da área de Bancas e busca de candidatos da composição).
// Aplica baseline + todas as migrações em um banco temporário de um PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço
// remoto, sem dados reais. Conexão por psql: F2F_PG_HOST (padrão 127.0.0.1), F2F_PG_PORT (padrão 55432), F2F_PG_USER
// (padrão sgtca_local). O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F2F_PG_HOST || '127.0.0.1', port = process.env.F2F_PG_PORT || '55432', user = process.env.F2F_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const report = {database, scope: 'synthetic-local-postgresql-board-coordination-lists', checks: []};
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

const definition = {nome: 'Modelo sintético F2-F', criterios: [{nome: 'Clareza', nota_maxima: 10, peso: 1}, {nome: 'Método', nota_maxima: 10, peso: 1}],
 equacao_avaliador: '(c1 + c2) / 2', equacao_final: 'media(orientador;especialista;terceiro)', casas_decimais: 1, arredondamento: 'proximo', nota_maxima: 10};
let modelId = null, coordinator = null;
function person(nome, role, inst) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)});` +
  (inst ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(inst)},'Atribuição sintética para teste');` : ''));
 return id;
}
// Banca sintética: preparada (sem envio) ou enviada com modelo aplicado e rubrica publicada; agenda opcional.
function fixture({aluno = 'Aluno Sintético', send = true, when = null, specialistName = 'Especialista Sintética', thirdName = 'Terceiro Sintético'} = {}) {
 const f = {student: person(aluno, 'aluno', 'aluno'), professor: person('Orientadora Sintética', 'professor', 'professor_orientador'),
  specialist: person(specialistName, 'avaliador', 'avaliador'), third: person(thirdName, 'avaliador', 'avaliador'), project: randomUUID(), version: randomUUID()};
 query(`SET session_replication_role=replica;INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Tema sintético','em_producao');
  INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
  VALUES(${lit(f.version)},${lit(f.project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(f.project + '/' + f.version + '/original.pdf')},'quarentena',${lit(f.student)});
  UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(f.version)};`);
 query(api(coordinator, `SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)})`));
 f.board = query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`);
 if (when) query(`SET session_replication_role=replica; UPDATE sgtca.bancas_projeto SET agenda_versao=1,agenda_inicio=${when},agenda_fim=(${when})+interval '1 hour',agenda_local='Sala 3',agenda_formato='presencial' WHERE id=${lit(f.board)}`);
 if (send) {
  query(api(f.professor, `SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)})`));
  query(api(coordinator, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(f.board)},${lit(modelId)},0,'Aplicação sintética justificada')`));
  query(api(coordinator, `SELECT estado FROM sgtca.publicar_rubrica_banca(${lit(f.board)},1,'Publicação sintética justificada')`));
  query(api(coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,false,NULL,NULL,'Leitura sintética justificada')`));
  query(api(coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,true,clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour','Avaliação sintética justificada')`));
 }
 return f;
}
const evaluate = (f, who, n1, n2) => {
 const req = randomUUID();
 query(api(who, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(req)},0,'Parecer sintético SEGREDO',${json([{ordem: 1, nota: n1, comentario: 'Comentário SEGREDO'}, {ordem: 2, nota: n2}])})`));
 query(api(who, `SELECT sgtca.confirmar_avaliacao_banca(${lit(f.board)},${lit(randomUUID())},1)`));
};
const list = (who, filtro, {desde = null, limite = 100, quando = null, id = null} = {}) =>
 j(val(who, `SELECT sgtca.listar_bancas_coordenacao(${lit(filtro)},${desde ? lit(desde) + '::timestamptz' : 'NULL'},${limite},${quando ? lit(quando) + '::timestamptz' : 'NULL'},${id ? lit(id) + '::uuid' : 'NULL'})`));
const search = (who, project, q) => j(val(who, `SELECT sgtca.buscar_candidatos_banca(${lit(project)},${lit(q)})`));

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes('202611180087_board_coordination_lists.sql'));
  for (const file of migrations) {
   const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
   // 070: os ensaios antigos usam contas de equipe sem sessão aal2 (mesma regra do local-test-client).
   query(source.includes('CREATE TABLE sgtca.configuracao_seguranca') ? source + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source);
  }
  query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");
  coordinator = person('Coordenação Sintética', 'admin', 'coordenacao');
  modelId = j(val(coordinator, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition)},'Modelo base sintético justificado')`)).id;

  await check('grants: só sgtca_api executa; dono sgtca_owner; SECURITY DEFINER com search_path fixo', () => {
   for (const f of ['sgtca.listar_bancas_coordenacao(text,timestamptz,integer,timestamptz,uuid)', 'sgtca.buscar_candidatos_banca(uuid,text)']) {
    for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
     assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + ' ' + f);
    assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp');
   }
  });

  const later = "clock_timestamp()+interval '3 days'", sooner = "clock_timestamp()+interval '1 day'", past = "clock_timestamp()-interval '5 days'";
  const a = fixture({aluno: 'Beatriz Agendada', when: later});
  const b = fixture({aluno: 'Caio Antes', when: sooner, send: false});
  const c = fixture({aluno: 'Diana Passada', when: past});
  const d = fixture({aluno: 'Eduardo Sem Data', send: false});
  const e = fixture({aluno: 'Fábio Enviado Sem Data'});
  const all = [a, b, c, d, e].map(x => x.board);
  const mine = items => items.map(i => i.id_banca).filter(id => all.includes(id));

  await check('agendadas: ordem por data, "desde" corta as que já terminaram, membros na ordem e com os nomes da composição', () => {
   const r = list(coordinator, 'agendadas');
   assert.deepEqual(mine(r.itens), [c.board, b.board, a.board]);
   assert.equal(r.mais, false); assert.equal(r.proximo, null);
   const future = list(coordinator, 'agendadas', {desde: new Date().toISOString()});
   assert.deepEqual(mine(future.itens), [b.board, a.board]);
   const item = r.itens.find(i => i.id_banca === b.board);
   assert.deepEqual(item.membros.map(m => [m.posicao, m.nome]), [['orientador', 'Orientadora Sintética'], ['especialista', 'Especialista Sintética'], ['terceiro', 'Terceiro Sintético']]);
   assert.equal(item.aluno, 'Caio Antes'); assert.equal(item.estado_banca, 'preparada'); assert.equal(item.resultado, null);
   assert.equal(item.agenda.local, 'Sala 3'); assert.equal(item.agenda.versao, 1); assert.equal(item.acesso.leitura_liberada, false);
  });

  await check('sem_data e enviadas: recortes corretos; enviadas sem data vão por último', () => {
   assert.deepEqual(mine(list(coordinator, 'sem_data').itens), [d.board, e.board].sort());
   assert.deepEqual(mine(list(coordinator, 'enviadas').itens), [c.board, a.board, e.board]);
  });

  await check('paginação por posição: teto respeitado, "mais" e "proximo" seguem sem repetir nem pular', () => {
   const seen = []; let cursor = {};
   for (let i = 0; i < 20; i++) {
    const r = list(coordinator, 'enviadas', {limite: 1, ...cursor});
    assert.ok(r.itens.length <= 1);
    seen.push(...r.itens.map(x => x.id_banca));
    if (!r.mais) { assert.equal(r.proximo, null); break; }
    cursor = {quando: r.proximo.quando, id: r.proximo.id};
   }
   assert.deepEqual(seen.filter(id => all.includes(id)), [c.board, a.board, e.board]);
   assert.equal(new Set(seen).size, seen.length);
  });

  await check('resultado: estados por membro, ausência, nota final e liberação; nunca notas por critério, comentários ou pareceres', () => {
   evaluate(a, a.professor, 8, 6); evaluate(a, a.specialist, 9, 9);
   query(api(coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(a.board)},'terceiro','registrar','impedido','Impedimento sintético justificado')`));
   let item = list(coordinator, 'enviadas').itens.find(i => i.id_banca === a.board);
   assert.deepEqual(item.membros.map(m => [m.posicao, m.avaliacao, m.ausencia]), [['orientador', 'confirmada', null], ['especialista', 'confirmada', null], ['terceiro', 'impedido', 'impedido']]);
   assert.equal(item.resultado.confirmadas, 2); assert.equal(item.resultado.ausencias, 1);
   assert.equal(item.resultado.completo, true); assert.equal(item.resultado.nota_final, 8); assert.equal(item.resultado.liberado_aluno, false);
   query(api(coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(a.board)},'liberar_aluno','Liberação sintética justificada')`));
   item = list(coordinator, 'enviadas').itens.find(i => i.id_banca === a.board);
   assert.equal(item.resultado.liberado_aluno, true); assert.equal(item.conclusao, null);
   const text = val(coordinator, `SELECT sgtca.listar_bancas_coordenacao('enviadas',NULL,100,NULL,NULL)`);
   assert.doesNotMatch(text, /SEGREDO|"parecer"|"notas"|"comentario"|"criterios"/);
   const pending = list(coordinator, 'enviadas').itens.find(i => i.id_banca === e.board);
   assert.equal(pending.resultado.confirmadas, 0); assert.equal(pending.resultado.nota_final, null); assert.equal(pending.resultado.completo, false);
  });

  await check('negativos: sem banca.gerenciar a lista vem vazia; bloqueio por banca e projeto arquivado ficam fora; entrada inválida recusada', () => {
   for (const who of [a.student, a.specialist, a.professor, person('Sem Função', 'professor', null)])
    for (const filtro of ['agendadas', 'sem_data', 'enviadas']) assert.deepEqual(list(who, filtro).itens, [], filtro);
   query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,criado_por,motivo)
    VALUES(${lit(coordinator)},'banca.gerenciar','banca',${lit(c.board)},${lit(coordinator)},'Bloqueio sintético desta banca')`);
   assert.ok(!mine(list(coordinator, 'agendadas').itens).includes(c.board));
   query(`SET session_replication_role=replica; UPDATE public.projetos_tca SET arquivado_em=clock_timestamp() WHERE id=${lit(d.project)}`);
   assert.ok(!mine(list(coordinator, 'sem_data').itens).includes(d.board));
   for (const sql of [`'outro',NULL,10,NULL,NULL`, `'agendadas',NULL,0,NULL,NULL`, `'agendadas',NULL,101,NULL,NULL`, `'enviadas',clock_timestamp(),10,NULL,NULL`,
    `'agendadas','infinity',10,NULL,NULL`, `'agendadas',NULL,10,clock_timestamp(),NULL`, `NULL,NULL,10,NULL,NULL`])
    denied(api(coordinator, `SELECT sgtca.listar_bancas_coordenacao(${sql})`), /BANCA_LISTA_INVALIDA/);
   denied(api(null, `SELECT sgtca.listar_bancas_coordenacao('agendadas',NULL,10,NULL,NULL)`), /SGTCA_ATOR|ATOR/);
  });

  await check('leitura não grava nada: nenhum evento de auditoria novo e nenhuma linha de banca alterada', () => {
   const before = query('SELECT count(*) FROM public.eventos_auditoria') + '|' + query('SELECT md5(string_agg(to_jsonb(b)::text,\'\' ORDER BY id)) FROM sgtca.bancas_projeto b');
   list(coordinator, 'agendadas'); list(coordinator, 'enviadas'); search(coordinator, a.project, 'sint');
   assert.equal(query('SELECT count(*) FROM public.eventos_auditoria') + '|' + query('SELECT md5(string_agg(to_jsonb(b)::text,\'\' ORDER BY id)) FROM sgtca.bancas_projeto b'), before);
  });

  await check('busca de candidatos: mesma regra de listar_candidatos_banca, sem acento, e-mail mascarado, teto e negativos', () => {
   const g = fixture({send: false, specialistName: 'Márcia Avaliadora', thirdName: 'Marco Antônio'});
   const inactive = person('Marcela Inativa', 'avaliador', 'avaliador'); query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(inactive)}`);
   const noRole = person('Marcos Sem Função', 'professor', null);
   const r = search(coordinator, g.project, 'MARC');
   const names = r.itens.map(i => i.rotulo);
   assert.ok(names.includes('Márcia Avaliadora') && names.includes('Marco Antônio'));
   assert.ok(!names.includes('Marcela Inativa') && !names.includes('Marcos Sem Função'));
   assert.deepEqual(new Set(r.itens.flatMap(Object.keys)), new Set(['id', 'rotulo', 'detalhe']));
   assert.ok(r.itens.every(i => /^\w{1,2}\*\*\*@escola\.example$/.test(i.detalhe)));
   const listed = new Set(query(api(coordinator, `SELECT id_usuario FROM sgtca.listar_candidatos_banca(${lit(g.project)},50,NULL)`)).split(/\r?\n/).filter(x => /^[0-9a-f-]{36}$/.test(x)));
   assert.ok(r.itens.every(i => listed.has(i.id)), 'a busca só devolve quem a lista oficial devolveria');
   assert.ok(!search(coordinator, g.project, 'Orientadora').itens.length, 'orientador do projeto não é candidato');
   assert.ok(!search(coordinator, g.project, 'Aluno').itens.some(i => i.id === g.student), 'aluno do projeto não é candidato');
   assert.ok(search(coordinator, g.project, 'marcia').itens.some(i => i.rotulo === 'Márcia Avaliadora'));
   for (let i = 0; i < 22; i++) person(`Avaliador Teto ${String(i).padStart(2, '0')}`, 'avaliador', 'avaliador');
   const many = search(coordinator, g.project, 'teto');
   assert.equal(many.itens.length, 20); assert.equal(many.mais, true);
   denied(api(g.specialist, `SELECT sgtca.buscar_candidatos_banca(${lit(g.project)},'marc')`), /SGTCA_ACESSO_NEGADO/);
   denied(api(coordinator, `SELECT sgtca.buscar_candidatos_banca(${lit(randomUUID())},'marc')`), /SGTCA_ACESSO_NEGADO/);
   denied(api(coordinator, `SELECT sgtca.buscar_candidatos_banca(${lit(g.project)},'m')`), /BUSCA_TEXTO_INVALIDO/);
   denied(api(coordinator, `SELECT sgtca.buscar_candidatos_banca(NULL,'marc')`), /BANCA_ENTRADA_INVALIDA/);
   void noRole;
  });
 } finally {
  raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
 }
 console.log(JSON.stringify({checks: report.checks.length, version: report.version}));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
