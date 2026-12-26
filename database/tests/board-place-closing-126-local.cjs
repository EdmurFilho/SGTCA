'use strict';
// Harness SQL sintético isolado para a migração 126: local ocupado na agenda das bancas, estado da avaliação e ausência
// em Minhas bancas, campos novos dos relatórios e situação da avaliação no acervo.
// Aplica baseline + todas as migrações em um banco temporário de um PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço
// remoto, sem dados reais. Conexão por psql: F2F_PG_HOST (padrão 127.0.0.1), F2F_PG_PORT (padrão 55432), F2F_PG_USER
// (padrão sgtca_local). O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F2F_PG_HOST || '127.0.0.1', port = process.env.F2F_PG_PORT || '55432', user = process.env.F2F_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const report = {database, scope: 'synthetic-local-postgresql-board-place-closing-126', checks: []};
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

const definition = {nome: 'Modelo sintético 126', criterios: [{nome: 'Clareza', nota_maxima: 10, peso: 1}, {nome: 'Método', nota_maxima: 10, peso: 1}],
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
async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes('202612260126_bancas_local_encerramento_relatorios.sql'));
  for (const file of migrations) {
   const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
   // 070: os ensaios antigos usam contas de equipe sem sessão aal2 (mesma regra do local-test-client).
   query(source.includes('CREATE TABLE sgtca.configuracao_seguranca') ? source + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source);
  }
  query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");
  coordinator = person('Coordenação Sintética', 'admin', 'coordenacao');
  modelId = j(val(coordinator, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition)},'Modelo base sintético justificado')`)).id;

  const GRANTS = {'sgtca.configurar_agenda_banca(uuid,integer,timestamptz,timestamptz,text,text,text)': true, 'sgtca.listar_minhas_bancas(integer,uuid)': true,
   'sgtca.relatorio_inscricoes_campanha(uuid)': true, 'sgtca.relatorio_bancas_campanha(uuid)': true, 'sgtca._situacao_avaliacao_acervo(uuid)': false,
   'sgtca._marcar_avaliacao_fechada_banca()': false, 'sgtca._resumo_rascunho_acervo(sgtca.itens_acervo)': false};
  await check('grants: a API só executa as funções de sempre; auxiliares fechadas; dono e search_path fixos', () => {
   for (const [f, open] of Object.entries(GRANTS)) {
    for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
     assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), open && role === 'sgtca_api' ? 't' : 'f', role + ' ' + f);
    assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp');
   }
  });

  const DAY = '2031-10-01';
  const at = hour => `${DAY} ${hour}:00-03`;
  const scheduleSql = (f, from, to, place, {format = 'presencial', version = 0} = {}) =>
   api(coordinator, `SELECT versao FROM sgtca.configurar_agenda_banca(${lit(f.board)},${version},${lit(at(from))},${lit(at(to))},${lit(place)},${lit(format)},'Agendamento sintético justificado')`);
  const agenda = f => query(`SELECT agenda_versao||'|'||COALESCE(agenda_local,'-') FROM sgtca.bancas_projeto WHERE id=${lit(f.board)}`);
  const a = fixture({send: false}), b = fixture({send: false}), c = fixture({send: false});

  await check('local: mesmo lugar em horário sobreposto é recusado, sem diferenciar maiúsculas, acentos e espaços; nada é gravado', () => {
   query(scheduleSql(a, '14', '15', 'Auditório  Central'));
   for (const [from, to, place] of [['14', '15', 'Auditório Central'], ['13', '16', 'auditorio central'], ['14:30', '14:45', '  AUDITÓRIO   CENTRAL ']])
    denied(scheduleSql(b, from, to, place), /BANCA_AGENDA_LOCAL_OCUPADO/);
   denied(scheduleSql(b, '14', '15', 'Auditório Central', {format: 'hibrido'}), /BANCA_AGENDA_LOCAL_OCUPADO/);
   assert.equal(agenda(b), '0|-');
  });

  await check('local: horários encostados valem; outro lugar no mesmo horário vale; pessoas diferentes ficam em paralelo', () => {
   query(scheduleSql(b, '15', '16', 'Auditório Central'));
   query(scheduleSql(c, '14', '15', 'Sala 2'));
   assert.equal(agenda(b), '1|Auditório Central'); assert.equal(agenda(c), '1|Sala 2');
  });

  await check('local: a própria banca pode ser remarcada no mesmo lugar; bancas remotas com o mesmo nome de ferramenta não se bloqueiam', () => {
   query(scheduleSql(a, '14', '14:50', 'Auditório Central', {version: 1}));
   const r1 = fixture({send: false}), r2 = fixture({send: false}), r3 = fixture({send: false});
   query(scheduleSql(r1, '09', '10', 'Google Meet', {format: 'remoto'}));
   query(scheduleSql(r2, '09', '10', 'Google Meet', {format: 'remoto'}));
   query(scheduleSql(r3, '09', '10', 'Google Meet', {format: 'presencial'}));
  });

  await check('pessoa: ninguém fica em duas bancas ao mesmo tempo, mesmo em lugares diferentes; em seguida, vale', () => {
   const d = fixture({send: false}), e = fixture({send: false});
   query(`SET session_replication_role=replica; UPDATE sgtca.membros_banca SET id_usuario=${lit(d.specialist)} WHERE id_banca=${lit(e.board)} AND posicao='especialista'`);
   query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) SELECT ${lit(d.specialist)},'avaliador','Atribuição sintética' WHERE NOT EXISTS(SELECT 1 FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(d.specialist)})`);
   query(scheduleSql(d, '10', '11', 'Sala 5'));
   denied(scheduleSql(e, '10:30', '11:30', 'Sala 6'), /BANCA_AGENDA_CONFLITO/);
   query(scheduleSql(e, '11', '12', 'Sala 6'));
  });

  await check('concorrência: dois agendamentos simultâneos no mesmo lugar, só um entra', async () => {
   const pair = [fixture({send: false}), fixture({send: false})];
   const run = f => new Promise(resolve => {
    const child = spawn('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', database]);
    let err = ''; child.stderr.on('data', x => { err += x; }); child.on('close', code => resolve({code, err}));
    child.stdin.end(scheduleSql(f, '18', '19', 'Quadra').replace('; COMMIT;', '; SELECT pg_sleep(0.5); COMMIT;'));
   });
   const results = await Promise.all(pair.map(run));
   assert.equal(results.filter(r => r.code === 0).length, 1);
   assert.match(results.find(r => r.code !== 0).err, /BANCA_AGENDA_LOCAL_OCUPADO/);
  });

  const mine = (who, f) => { const rows = j(val(who, `SELECT COALESCE(json_agg(x),'[]') FROM sgtca.listar_minhas_bancas(50,NULL) x`)); return rows.find(r => r.id_banca === f.board); };
  const state = (who, f) => { const r = mine(who, f); return [r.estado_acesso, r.situacao_avaliacao, r.ausencia]; };
  const release = (f, open, from = "clock_timestamp()-interval '1 hour'", to = "clock_timestamp()+interval '1 hour'") =>
   query(api(coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,${open},${open ? from : 'NULL'},${open ? to : 'NULL'},'Liberação sintética justificada')`));

  await check('minhas bancas: aguardando, não aberta, aberta, suspensa e encerrada (pelo prazo, pela coordenação e pela retirada do acesso)', () => {
   const waiting = fixture({send: false}), f = fixture();
   assert.deepEqual(state(waiting.specialist, waiting), ['aguardando_envio', null, null]);
   assert.deepEqual(state(f.specialist, f), ['avaliacao_liberada', 'aberta', null]);
   const control = action => query(api(coordinator, `SELECT sgtca.controlar_janela_avaliacao_banca(${lit(f.board)},${lit(action)},'Controle sintético justificado')`));
   control('suspender'); assert.deepEqual(state(f.specialist, f), ['leitura_liberada', 'suspensa', null]);
   control('retomar'); assert.deepEqual(state(f.specialist, f), ['avaliacao_liberada', 'aberta', null]);
   control('encerrar'); assert.deepEqual(state(f.specialist, f), ['leitura_liberada', 'encerrada', null]);
   const g = fixture();
   release(g, false); assert.deepEqual(state(g.third, g), ['leitura_liberada', 'encerrada', null]);
   release(g, true); assert.deepEqual(state(g.third, g), ['avaliacao_liberada', 'aberta', null]);
   release(g, true, "clock_timestamp()+interval '1 hour'", "clock_timestamp()+interval '2 hours'"); assert.deepEqual(state(g.third, g), ['leitura_liberada', 'nao_aberta', null]);
   query(`SET session_replication_role=replica; UPDATE sgtca.bancas_projeto SET avaliacao_inicio=clock_timestamp()-interval '2 hours',avaliacao_fim=clock_timestamp()-interval '1 hour' WHERE id=${lit(g.board)}`);
   assert.deepEqual(state(g.third, g), ['leitura_liberada', 'encerrada', null]);
   const h = fixture(); release(h, false);
   query(scheduleSql(h, '20', '21', 'Sala 9'));
   assert.deepEqual(state(h.third, h), ['leitura_liberada', 'nao_aberta', null], 'remarcar volta ao estado "ainda não abriu"');
  });

  await check('minhas bancas: a ausência só aparece para a própria pessoa e some quando é desfeita; quem não é membro não vê a banca', () => {
   const f = fixture();
   const absence = (action, kind) => query(api(coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(f.board)},'terceiro',${lit(action)},${lit(kind)},'Ausência sintética justificada')`));
   absence('registrar', 'ausente');
   assert.equal(mine(f.third, f).ausencia, 'ausente'); assert.equal(mine(f.specialist, f).ausencia, null); assert.equal(mine(f.professor, f).ausencia, null);
   assert.equal(mine(f.student, f), undefined);
   absence('cancelar', null); assert.equal(mine(f.third, f).ausencia, null);
  });

  await check('relatórios: vagas garantidas no resumo e o fim da apresentação por projeto; sem permissão, recusados', () => {
   const id = Object.fromEntries(['cycle', 'unit', 'stage', 'klass', 'campaign', 'offer', 'enrollment'].map(k => [k, randomUUID()])), f = fixture({send: false, aluno: 'Aluna do Relatório'}), other = person('Aluno Marcado', 'aluno', 'aluno');
   query(`SET session_replication_role=replica;
    INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(id.cycle)},'C126','Ciclo 126',current_date-1,current_date+60);
    INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(id.unit)},'U126','Unidade 126');
    INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(id.stage)},${lit(id.unit)},'E126','Etapa 126');
    INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(id.klass)},${lit(id.cycle)},${lit(id.stage)},'T126','3º A');
    INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(f.student)},${lit(id.klass)},clock_timestamp()-interval '1 day'),(${lit(other)},${lit(id.klass)},clock_timestamp()-interval '1 day');
    INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES(${lit(id.campaign)},${lit(id.cycle)},'K126','Campanha 126','aberta',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 day');
    INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(id.campaign)},${lit(id.klass)});
    INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES(${lit(id.offer)},${lit(id.campaign)},${lit(id.stage)},${lit(f.professor)},'Orientadora Sintética',2,1);
    INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,estado,requisicao_id,confirmada_em,id_ciclo,id_etapa,id_professor)
     VALUES(${lit(id.enrollment)},${lit(id.campaign)},${lit(id.offer)},${lit(f.student)},'confirmada',${lit(randomUUID())},clock_timestamp(),${lit(id.cycle)},${lit(id.stage)},${lit(f.professor)});
    UPDATE public.projetos_tca SET id_inscricao_campanha=${lit(id.enrollment)},id_ciclo=${lit(id.cycle)},id_etapa=${lit(id.stage)} WHERE id=${lit(f.project)};
    INSERT INTO sgtca.vagas_garantidas(id_campanha,id_aluno) VALUES(${lit(id.campaign)},${lit(other)})`);
   query(scheduleSql(f, '08', '08:40', 'Sala 11'));
   const enrollments = j(val(coordinator, `SELECT sgtca.relatorio_inscricoes_campanha(${lit(id.campaign)})`));
   assert.equal(enrollments.resumo.vagas_garantidas, 1); assert.equal(enrollments.resumo.inscritos, 1);
   const [row] = j(val(coordinator, `SELECT sgtca.relatorio_bancas_campanha(${lit(id.campaign)})`)).projetos;
   assert.equal(row.aluno, 'Aluna do Relatório'); assert.equal(row.local, 'Sala 11');
   assert.equal(new Date(row.fim_banca) - new Date(row.data_banca), 40 * 60 * 1000);
   query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,criado_por,motivo) VALUES(${lit(coordinator)},'banca.gerenciar','banca',${lit(f.board)},${lit(coordinator)},'Bloqueio sintético desta banca')`);
   const [hidden] = j(val(coordinator, `SELECT sgtca.relatorio_bancas_campanha(${lit(id.campaign)})`)).projetos;
   assert.equal(hidden.restrito, true); assert.equal(hidden.local, null); assert.equal(hidden.data_banca, null); assert.equal(hidden.fim_banca, null);
   for (const who of [f.student, f.professor, f.specialist]) for (const name of ['relatorio_inscricoes_campanha', 'relatorio_bancas_campanha'])
    denied(api(who, `SELECT sgtca.${name}(${lit(id.campaign)})`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  });

  await check('acervo: com nenhuma, uma e duas avaliações confirmadas a situação muda; publicado e histórico não informam', () => {
   const f = fixture();
   query(`SET session_replication_role=replica; INSERT INTO sgtca.conclusoes_projeto(id_projeto,id_banca,aprovacao_registrada_em,aprovacao_registrada_por,motivo_aprovacao)
    VALUES(${lit(f.project)},${lit(f.board)},clock_timestamp(),${lit(coordinator)},'Aprovação sintética justificada')`);
   const status = () => query(`SELECT sgtca._situacao_avaliacao_acervo(${lit(f.project)})`);
   assert.equal(status(), 'sem_avaliacao');
   evaluate(f, f.professor, 8, 6);
   assert.equal(status(), 'um_avaliador');
   evaluate(f, f.specialist, 9, 9);
   for (const position of ['terceiro']) query(api(coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(f.board)},${lit(position)},'registrar','ausente','Ausência sintética justificada')`));
   query(api(coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(f.board)},'liberar_aluno','Liberação sintética justificada')`));
   assert.equal(status(), query(`SELECT CASE WHEN sgtca._avaliacao_publica_banca(${lit(f.project)}) IS NULL THEN 'sem_avaliacao' ELSE 'disponivel' END`));
   assert.equal(status(), 'disponivel');
   const summary = (origin, st) => j(query(`SELECT sgtca._resumo_rascunho_acervo(jsonb_populate_record(NULL::sgtca.itens_acervo,${json({id: randomUUID(), origem: origin, titulo: 'Item', tema: 'Tema', estado: st, autores_publicos: [], palavras_chave: []})}||jsonb_build_object('id_projeto',${lit(f.project)})))`)).evaluationStatus;
   assert.equal(summary('sgtca', 'rascunho'), 'disponivel'); assert.equal(summary('sgtca', 'retirado'), 'disponivel');
   assert.equal(summary('sgtca', 'publicado'), null); assert.equal(summary('historico', 'rascunho'), null);
  });
 } finally {
  raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
 }
 console.log(JSON.stringify({checks: report.checks.length, version: report.version}));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
