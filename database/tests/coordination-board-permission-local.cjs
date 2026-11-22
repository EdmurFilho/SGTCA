'use strict';
// Harness SQL sintético isolado para a migração 098 (F3-P: a coordenação recebe banca.gerenciar por padrão, com o
// alcance da campanha). Aplica baseline + migrações até a 097, cria atribuições de coordenação JÁ EXISTENTES, aplica a
// 098 e confere casos positivos e negativos. PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço remoto, sem dados reais.
// Conexão por psql: F3P_PG_HOST (padrão 127.0.0.1), F3P_PG_PORT (padrão 55498), F3P_PG_USER (padrão sgtca_local).
// O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F3P_PG_HOST || '127.0.0.1', port = process.env.F3P_PG_PORT || '55498', user = process.env.F3P_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const MIGRATION = '202611210098_coordination_board_management.sql';
const report = {database, checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function raw(sql, db = database) {
 const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
 const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db],
  {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 120000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql}; COMMIT;`;
const val = (actor, sql) => query(api(actor, sql)).split(/\r?\n/).at(-1);
const j = s => JSON.parse(s);
function denied(actor, sql, marker = /SGTCA_ACESSO_NEGADO/) {
 const r = raw(api(actor, sql)); assert.notEqual(r.code, 0, 'esperava erro em: ' + sql); assert.match(r.err, marker, r.err);
}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const applyMigration = file => {
 const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
 // 070: os ensaios antigos usam contas de equipe sem sessão aal2 (mesma regra do local-test-client).
 query(source.includes('CREATE TABLE sgtca.configuracao_seguranca') ? source + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source);
};
function person(nome, role, inst, escopo = null) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)});` +
  (inst ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao)
   VALUES(${lit(id)},${lit(inst)},${lit(escopo ? escopo[0] : 'global')},${escopo ? lit(escopo[1]) : 'NULL'},'Atribuição sintética F3-P');` : ''));
 return id;
}

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes(MIGRATION));
  const before = migrations.filter(f => f < MIGRATION), after = migrations.filter(f => f > MIGRATION);
  for (const file of before) applyMigration(file);
  assert.equal(query("SELECT count(*) FROM sgtca.funcoes_permissoes WHERE permissao_codigo='banca.gerenciar'"), '0');

  // Estrutura acadêmica sintética: ciclo 1 com campanhas A e B; ciclo 2 com campanha C. Uma turma por ciclo.
  const unit = randomUUID(), stage = randomUUID(), cy1 = randomUUID(), cy2 = randomUUID(), t1 = randomUUID(), t2 = randomUUID();
  const cA = randomUUID(), cB = randomUUID(), cC = randomUUID();
  const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
  query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F3P'))},'Unidade F3-P');
   INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
   INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES
    (${lit(cy1)},${lit(code('C1'))},'Ciclo 1 F3-P','2026-01-01','2027-12-31'),(${lit(cy2)},${lit(code('C2'))},'Ciclo 2 F3-P','2026-01-01','2027-12-31');
   INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(t1)},${lit(cy1)},${lit(stage)},'T1','3º A'),(${lit(t2)},${lit(cy2)},${lit(stage)},'T2','3º B');
   INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
    (${lit(cA)},${lit(cy1)},${lit(code('A'))},'Campanha A','aberta',clock_timestamp()-interval '30 days',clock_timestamp()+interval '30 days'),
    (${lit(cB)},${lit(cy1)},${lit(code('B'))},'Campanha B','aberta',clock_timestamp()-interval '30 days',clock_timestamp()+interval '30 days'),
    (${lit(cC)},${lit(cy2)},${lit(code('C'))},'Campanha C','aberta',clock_timestamp()-interval '30 days',clock_timestamp()+interval '30 days');`);

  // Pessoas e atribuições que JÁ EXISTEM antes da 098.
  const coordA = person('Coordenação da Campanha A', 'professor', 'coordenacao', ['campanha', cA]);
  const coordB = person('Coordenação da Campanha B', 'professor', 'coordenacao', ['campanha', cB]);
  const coordCiclo1 = person('Coordenação do Ciclo 1', 'professor', 'coordenacao', ['ciclo', cy1]);
  const coordCiclo2 = person('Coordenação do Ciclo 2', 'professor', 'coordenacao', ['ciclo', cy2]);
  const coordTurma = person('Coordenação da Turma 1', 'professor', 'coordenacao', ['turma', t1]);
  const coordGlobal = person('Coordenação Geral', 'admin', 'coordenacao');
  const secretaria = person('Secretaria Fictícia', 'admin', 'secretaria');
  const orient = person('Orientadora Fictícia', 'professor', 'professor_orientador');
  const esp = person('Especialista Fictícia', 'avaliador', 'avaliador'), ter = person('Terceiro Fictício', 'avaliador', 'avaliador');
  const offer = {}; const project = {}; const student = {};
  for (const [k, camp, turma] of [['A', cA, t1], ['B', cB, t1], ['C', cC, t2]]) {
   offer[k] = randomUUID();
   query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas,area_interesse)
    VALUES(${lit(offer[k])},${lit(camp)},${lit(stage)},${lit(orient)},'Orientadora Fictícia',5,0,'História');
    INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(camp)},${lit(turma)});`);
   student[k] = person('Aluno Fictício ' + k, 'aluno', 'aluno');
   query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(student[k])},${lit(turma)},clock_timestamp()-interval '90 days')`);
   project[k] = j(val(student[k], `SELECT sgtca.inscrever_em_campanha(${lit(camp)},${lit(offer[k])},${lit(randomUUID())})`)).id_projeto;
  }
  // Projeto legado, sem campanha.
  student.L = person('Aluno Legado Fictício', 'aluno', 'aluno'); project.L = randomUUID();
  query(`SET session_replication_role=replica; INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status)
   VALUES(${lit(project.L)},${lit(student.L)},${lit(orient)},'Tema legado fictício','em_producao');`);
  query(`SET session_replication_role=replica; UPDATE public.projetos_tca SET status='em_producao',tema_proposto='Tema fictício'
   WHERE id IN (${['A', 'B', 'C'].map(k => lit(project[k])).join(',')});`);

  const prepare = (who, k) => `SELECT id FROM sgtca.preparar_banca_projeto(${lit(project[k])},${lit(esp)},${lit(ter)})`;
  const agenda = (who, board) => `SELECT count(*) FROM sgtca.consultar_agenda_gestao_banca(${lit(board)})`;
  const schedule = (board, versao, dias) => `SELECT versao FROM sgtca.configurar_agenda_banca(${lit(board)},${versao},clock_timestamp()+interval '${dias} days',
   clock_timestamp()+interval '${dias} days 1 hour','Sala 5','presencial','Agenda sintética justificada')`;
  const lista = who => j(val(who, `SELECT sgtca.listar_bancas_coordenacao('agendadas',NULL,100,NULL,NULL)`)).itens.map(i => i.id_banca);
  const pode = (who, tipos, ids, perm = 'banca.gerenciar') =>
   query(`SELECT sgtca._possui_permissao(${lit(who)},${lit(perm)},ARRAY[${tipos.map(lit).join(',')}]::text[],ARRAY[${ids.map(lit).join(',')}]::uuid[])`) === 't';

  await check('antes da 098: coordenação de campanha não compõe banca (permissão não vinha com a função)', () => {
   denied(coordA, prepare(coordA, 'A'));
   denied(coordGlobal, prepare(coordGlobal, 'A'));
  });

  applyMigration(MIGRATION);
  for (const file of after) applyMigration(file);
  const coordANova = person('Coordenação Nova da Campanha A', 'professor', 'coordenacao', ['campanha', cA]);

  await check('098: banca.gerenciar só para a função coordenação; descrição atualizada; evento de migração gravado uma vez', () => {
   assert.equal(query("SELECT string_agg(funcao_codigo,',' ORDER BY funcao_codigo) FROM sgtca.funcoes_permissoes WHERE permissao_codigo='banca.gerenciar'"), 'coordenacao');
   assert.match(query("SELECT descricao FROM sgtca.permissoes WHERE codigo='banca.gerenciar'"), /padrão da coordenação/);
   assert.equal(query("SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='permissao.funcao_padrao' AND ator_tipo='migracao' AND metadados->>'permissao'='banca.gerenciar'"), '1');
   assert.equal(query("SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid='sgtca._possui_permissao(uuid,text,text[],uuid[])'::regprocedure"),
    'sgtca_owner|true|search_path=pg_catalog, pg_temp');
   for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._possui_permissao(uuid,text,text[],uuid[])','EXECUTE')`), 'f', role);
  });

  await check('reaplicar a 098 não duplica nada (idempotente)', () => {
   applyMigration(MIGRATION);
   assert.equal(query("SELECT count(*) FROM sgtca.funcoes_permissoes WHERE permissao_codigo='banca.gerenciar'"), '1');
   assert.equal(query("SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='permissao.funcao_padrao'"), '1');
  });

  const board = {};
  await check('coordenação da campanha (atribuição já existente) compõe a banca, agenda e vê a agenda e a lista', () => {
   board.A = val(coordA, prepare(coordA, 'A'));
   assert.equal(val(coordA, schedule(board.A, 0, 3)), '1');
   assert.equal(val(coordA, agenda(coordA, board.A)), '1');
   assert.ok(lista(coordA).includes(board.A));
   assert.ok(j(val(coordA, `SELECT sgtca.buscar_candidatos_banca(${lit(project.A)},'Fict')`)).itens.length > 0);
  });

  await check('coordenação de outra campanha não compõe nem vê a agenda; a lista dela não traz a banca da campanha A', () => {
   denied(coordB, prepare(coordB, 'A'));
   denied(coordB, agenda(coordB, board.A));
   denied(coordB, schedule(board.A, 1, 4));
   denied(coordB, `SELECT sgtca.buscar_candidatos_banca(${lit(project.A)},'Fict')`);
   assert.ok(!lista(coordB).includes(board.A));
   denied(coordA, prepare(coordA, 'B'));
   board.B = val(coordB, prepare(coordB, 'B'));
   assert.equal(val(coordB, schedule(board.B, 0, 2)), '1');
   denied(coordA, agenda(coordA, board.B));
   assert.deepEqual(lista(coordB).filter(id => [board.A, board.B].includes(id)), [board.B]);
   assert.deepEqual(lista(coordA).filter(id => [board.A, board.B].includes(id)), [board.A]);
  });

  await check('atribuição de coordenação criada depois da 098 também recebe a permissão', () => {
   assert.equal(val(coordANova, agenda(coordANova, board.A)), '1');
   denied(coordANova, agenda(coordANova, board.B));
  });

  await check('coordenação por ciclo alcança as campanhas do ciclo; de outro ciclo e de turma, não', () => {
   assert.equal(val(coordCiclo1, agenda(coordCiclo1, board.A)), '1');
   assert.equal(val(coordCiclo1, agenda(coordCiclo1, board.B)), '1');
   board.C = val(coordCiclo2, prepare(coordCiclo2, 'C'));
   denied(coordCiclo1, agenda(coordCiclo1, board.C));
   denied(coordCiclo2, agenda(coordCiclo2, board.A));
   denied(coordTurma, agenda(coordTurma, board.A));
   denied(coordTurma, prepare(coordTurma, 'L'));
  });

  await check('coordenação global alcança tudo, inclusive projeto legado sem campanha; coordenação de campanha não alcança o legado', () => {
   for (const b of [board.A, board.B, board.C]) assert.equal(val(coordGlobal, agenda(coordGlobal, b)), '1');
   denied(coordA, prepare(coordA, 'L'));
   board.L = val(coordGlobal, prepare(coordGlobal, 'L'));
   denied(coordA, agenda(coordA, board.L));
   assert.ok(lista(coordGlobal).includes(board.A) && lista(coordGlobal).includes(board.B));
  });

  await check('orientador, aluno, avaliadores e secretaria não recebem a permissão', () => {
   for (const who of [orient, student.A, esp, ter, secretaria]) {
    denied(who, agenda(who, board.A));
    denied(who, schedule(board.A, 1, 5));
    denied(who, `SELECT sgtca.buscar_candidatos_banca(${lit(project.A)},'Fict')`);
    assert.deepEqual(lista(who), []);
    assert.equal(pode(who, ['projeto', 'banca'], [project.A, board.A]), false);
    assert.equal(pode(who, [], []), false);
   }
   for (const k of ['B', 'C']) denied(student[k], agenda(student[k], board[k]));
  });

  await check('visão geral (F2-D): a coordenação da campanha passa a ver os blocos de bancas', () => {
   const v = j(val(coordA, `SELECT sgtca.visao_geral_coordenacao(${lit(cA)}::uuid)`));
   assert.equal(v.acesso.bancas, true);
   assert.notEqual(v.bancas_semana, null);
   assert.ok(v.bancas_semana.n >= 1);
  });

  await check('bloqueio por campanha prevalece também nas RPCs que passam só projeto/banca; outras permissões não herdam', () => {
   query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo)
    VALUES(${lit(coordGlobal)},'banca.gerenciar','campanha',${lit(cA)},'Bloqueio sintético F3-P')`);
   denied(coordGlobal, agenda(coordGlobal, board.A));
   assert.ok(!lista(coordGlobal).includes(board.A));
   assert.equal(val(coordGlobal, agenda(coordGlobal, board.B)), '1');
   // Sem herança para as demais permissões: campanhas.gerenciar continua exigindo que quem chama passe a campanha.
   assert.equal(pode(coordA, ['projeto'], [project.A], 'campanhas.gerenciar'), false);
   assert.equal(pode(coordA, ['ciclo', 'campanha'], [cy1, cA], 'campanhas.gerenciar'), true);
   // Escopo só de banca também resolve o projeto da banca.
   assert.equal(pode(coordA, ['banca'], [board.A]), true);
   assert.equal(pode(coordB, ['banca'], [board.A]), false);
   // Projeto ou banca inexistentes não abrem nada.
   assert.equal(pode(coordA, ['projeto', 'banca'], [randomUUID(), randomUUID()]), false);
  });

  // F3-R2 (I-2, 099): de ponta a ponta, sem a coordenação geral tocar na banca. A coordenação da campanha compõe (acima),
  // lista os modelos da banca, aplica, publica a rubrica e libera; os três membros avaliam e confirmam.
  await check('099: coordenação de campanha aplica o modelo à banca que compôs e os três membros conseguem avaliar', () => {
   const json = v => lit(JSON.stringify(v)) + '::jsonb';
   const definition = {nome: 'Modelo sintético F3-R2', criterios: [{nome: 'Problema', nota_maxima: 10, peso: 2}, {nome: 'Método', nota_maxima: 10, peso: 3}],
    equacao_avaliador: '(c1*p1 + c2*p2) / (p1 + p2)', equacao_final: 'media(orientador;especialista;terceiro)', casas_decimais: 1, arredondamento: 'proximo', nota_maxima: 10};
   const model = j(val(coordGlobal, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition)},'Modelo base sintético justificado')`)).id;
   // O catálogo continua só da coordenação geral.
   denied(coordA, 'SELECT sgtca.listar_modelos_avaliacao(false)');
   denied(coordA, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition)},'Tentativa sintética justificada')`);
   // Versão congelada enviada pela orientadora.
   const version = randomUUID();
   query(`SET session_replication_role=replica; INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
    VALUES(${lit(version)},${lit(project.A)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(project.A + '/' + version + '/original.pdf')},'quarentena',${lit(student.A)});
    UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(version)};`);
   query(api(orient, `SELECT id FROM sgtca.enviar_banca_com_versao(${lit(project.A)},${lit(version)})`));
   // Modelos da banca: a coordenação da campanha (e a do ciclo) listam; a de outra campanha, membros e aluno, não.
   const lista099 = who => j(val(who, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(board.A)})`));
   assert.deepEqual(lista099(coordA).map(m => m.id), [model]);
   assert.deepEqual(lista099(coordCiclo1).map(m => m.id), [model]);
   for (const who of [coordB, coordCiclo2, coordTurma, orient, esp, ter, student.A, secretaria]) denied(who, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(board.A)})`);
   denied(coordA, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(randomUUID())})`, /BANCA_NAO_AUTORIZADA/);
   denied(coordB, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(board.A)},${lit(model)},0,'Aplicação sintética justificada')`);
   const eventos = query("SELECT count(*) FROM sgtca.eventos_auditoria");
   lista099(coordA);
   assert.equal(query("SELECT count(*) FROM sgtca.eventos_auditoria"), eventos, 'listar não grava nada');
   // Aplicar, publicar e liberar: tudo pela coordenação da campanha.
   assert.equal(j(val(coordA, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(board.A)},${lit(model)},0,'Aplicação sintética justificada')`)).id_modelo, model);
   query(api(coordA, `SELECT estado FROM sgtca.publicar_rubrica_banca(${lit(board.A)},1,'Publicação sintética justificada')`));
   query(api(coordA, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(board.A)},true,false,NULL,NULL,'Leitura sintética justificada')`));
   query(api(coordA, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(board.A)},true,true,clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour','Avaliação sintética justificada')`));
   // Os três membros avaliam (antes: BANCA_MODELO_NAO_DEFINIDO).
   for (const [who, n1, n2] of [[orient, 8, 7], [esp, 9, 8], [ter, 7, 9]]) {
    const notas = [{ordem: 1, nota: n1, comentario: 'Comentário sintético'}, {ordem: 2, nota: n2, comentario: 'Comentário sintético'}];
    query(api(who, `SELECT sgtca.salvar_avaliacao_banca(${lit(board.A)},${lit(randomUUID())},0,'Parecer sintético',${json(notas)})`));
    query(api(who, `SELECT sgtca.confirmar_avaliacao_banca(${lit(board.A)},${lit(randomUUID())},1)`));
   }
   const andamento = val(coordA, `SELECT sgtca.consultar_andamento_avaliacoes_banca(${lit(board.A)})`);
   assert.equal((andamento.match(/confirmad/g) || []).length >= 3, true, andamento);
  });
 } finally {
  raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
 }
 console.log(JSON.stringify({checks: report.checks.length, version: report.version}));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
