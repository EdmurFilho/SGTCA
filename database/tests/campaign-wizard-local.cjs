'use strict';
// Harness SQL sintético isolado para a migração 085 (F2-B: assistente de nova campanha, rascunho e cópia do ano anterior).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-campaign-wizard', checks: [], migrations: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;${id ? `SELECT set_config('sgtca.actor_id',${lit(id)},true);` : ''}SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const json = (id, sql) => JSON.parse(query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1));
function denied(id, sql, marker) {const r = raw(rt(id, sql)); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(nome, role, grant, scope, ativo = true) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)},${ativo});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(id)},${lit(grant)},${lit(scope ? 'campanha' : 'global')},${scope ? lit(scope) : 'NULL'},'Concessão sintética F2-B');` : ''));
 return id;
}
const count = sql => Number(query(sql));

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|\d+$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611180085_campaign_wizard.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 // Estrutura fictícia: ano 2090 (campanha de origem, já encerrada, com alunos, inscrição e prazos) e ano 2091 (novo).
 const unit = randomUUID(), stage = randomUUID(), cycle90 = randomUUID(), t3a = randomUUID(), t3b = randomUUID(), origin = randomUUID();
 const oHelena = randomUUID(), oHelder = randomUUID(), oInativa = randomUUID();
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const coordB = person('Coordenação Só Origem', 'professor', 'coordenacao', origin);
 const helena = person('Helena Brandão', 'professor', 'professor_orientador');
 const helder = person('Hélder Matos', 'professor', 'professor_orientador');
 const inativa = person('Rachel Inativa', 'professor', 'professor_orientador');
 const semFuncao = person('Heloísa Sem Função', 'professor', null);
 const sec = person('Secretaria Sintética', 'admin', 'secretaria');
 const ana = person('Ana Júlia Prado', 'aluno', 'aluno'), bruno = person('Bruno Lima', 'aluno', 'aluno'), caio = person('Caio Reis', 'aluno', 'aluno');
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},'F2B-${randomUUID().slice(0, 6).toUpperCase()}','Ensino Médio F2-B');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E3','3º ano');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle90)},'CICLO-2090','Ano letivo 2090','2090-01-01','2090-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(t3a)},${lit(cycle90)},${lit(stage)},'3A','3º A'),(${lit(t3b)},${lit(cycle90)},${lit(stage)},'3B','3º B');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
   (${lit(origin)},${lit(cycle90)},'TCA-2090','TCA 2090','aberta',clock_timestamp()-interval '2 days',clock_timestamp()+interval '1 day');
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(origin)},${lit(t3a)}),(${lit(origin)},${lit(t3b)});
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,area_interesse) VALUES
   (${lit(oHelena)},${lit(origin)},${lit(stage)},${lit(helena)},'Helena Brandão',10,'Biologia e saúde'),
   (${lit(oHelder)},${lit(origin)},${lit(stage)},${lit(helder)},'Hélder Matos',8,NULL),
   (${lit(oInativa)},${lit(origin)},${lit(stage)},${lit(inativa)},'Rachel Inativa',5,'Geografia');
  INSERT INTO sgtca.prazos_campanha(id_campanha,tipo,titulo,abre_em,vence_em,criado_por) VALUES
   (${lit(origin)},'entrega_versao','Primeira versão','2090-04-01 08:00-03','2090-04-20 18:00-03',${lit(coord)}),
   (${lit(origin)},'versao_final','Versão final',NULL,'2090-11-10 18:00-03',${lit(coord)});`);
 for (const [s, t] of [[ana, t3a], [bruno, t3b]]) query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(t)},clock_timestamp()-interval '2 days')`);
 json(ana, `SELECT sgtca.inscrever_em_campanha(${lit(origin)},${lit(oHelena)},${lit(randomUUID())})`);
 query(`SET session_replication_role=replica;UPDATE sgtca.campanhas_academicas SET estado='encerrada',encerra_em=clock_timestamp()-interval '1 minute' WHERE id=${lit(origin)};
  UPDATE public.usuarios SET ativo=false WHERE id=${lit(inativa)};`);
 const vinculosAntes = count('SELECT count(*) FROM sgtca.vinculos_alunos_turmas');
 const inscricoesAntes = count('SELECT count(*) FROM sgtca.inscricoes_campanhas');
 const projetosAntes = count('SELECT count(*) FROM public.projetos_tca');

 const call = (actor, fn, ...args) => json(actor, `SELECT sgtca.${fn}(${args.join(',')})`);
 const save = (actor, id, data) => call(actor, 'assistente_campanha_salvar', lit(id), lit(JSON.stringify(data)) + '::jsonb');
 let draft;

 await check('grants: só sgtca_api executa as RPCs; auxiliares e tabela fechadas; dono sgtca_owner com search_path fixo', () => {
  const fns = ['sgtca.assistente_campanha_inicio()', 'sgtca.assistente_campanha_criar(text,text,integer,text,uuid)', 'sgtca.assistente_campanha_consultar(uuid)',
   'sgtca.assistente_campanha_salvar(uuid,jsonb)', 'sgtca.assistente_campanha_copiar(uuid,text[])', 'sgtca.assistente_campanha_abrir(uuid)'];
  const helpers = ['sgtca.assistente_campanha_criar_turma(uuid,uuid,text,text)', 'sgtca._texto_085(text,integer,integer)', 'sgtca._exigir_rascunho_085(uuid)', 'sgtca._ano_campanha_085(uuid)', 'sgtca._professor_oferta_085(uuid,uuid,uuid)',
   'sgtca._sincronizar_ofertas_085(uuid,uuid)', 'sgtca._assistente_json_085(uuid)', 'sgtca._campanha_aluno_elegivel(uuid,uuid,uuid,timestamptz)'];
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   for (const f of fns) assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + ' ' + f);
   for (const f of helpers) assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), 'f', role + ' ' + f);
   assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.rascunhos_campanha','SELECT')`), 'f', role + ' tabela');
  }
  for (const f of [...fns, ...helpers.filter(h => !h.includes('_texto_085'))]) {
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp', f);
  }
 });

 await check('início e criação: coordenação cria o rascunho e o ciclo do ano; código repetido ou inválido é recusado; demais perfis negados', () => {
  const home = call(coord, 'assistente_campanha_inicio');
  assert.equal(home.pode_criar, true);
  assert.ok(home.origens.some(o => o.id === origin && o.ano_letivo === 2090 && o.turmas === 2 && o.orientadores === 3 && o.prazos === 2));
  draft = call(coord, 'assistente_campanha_criar', lit('  TCA   2091 '), lit('tca-2091'), '2091', lit('Trabalho de Conclusão do 3º ano.'), lit(origin));
  assert.equal(draft.nome, 'TCA 2091'); assert.equal(draft.codigo, 'TCA-2091'); assert.equal(draft.estado, 'rascunho');
  assert.equal(draft.ciclo.codigo, 'CICLO-2091'); assert.equal(draft.ano_letivo, 2091); assert.equal(draft.passo, 2);
  assert.equal(draft.origem.id, origin); assert.deepEqual(draft.turmas, []);
  assert.deepEqual(draft.pendencias, ['turmas', 'orientadores', 'datas']);
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='campanha.criada' AND id_recurso=${lit(draft.id)}`), 1);
  // Segunda campanha do mesmo ano reaproveita o ciclo; código repetido no ciclo é recusado.
  const other = call(coord, 'assistente_campanha_criar', lit('Outra 2091'), lit('OUTRA-2091'), '2091', 'NULL', 'NULL');
  assert.equal(other.ciclo.id, draft.ciclo.id);
  denied(coord, `SELECT sgtca.assistente_campanha_criar('Repetida','TCA-2091',2091,NULL,NULL)`, /ASSISTENTE_CODIGO_EM_USO/);
  denied(coord, `SELECT sgtca.assistente_campanha_criar('Código ruim','a b',2091,NULL,NULL)`, /ASSISTENTE_CODIGO_INVALIDO/);
  denied(coord, `SELECT sgtca.assistente_campanha_criar('X','XYZ-1',2091,NULL,NULL)`, /ASSISTENTE_DADOS_INVALIDOS/);
  denied(coord, `SELECT sgtca.assistente_campanha_criar('Ano ruim','ANO-1',1999,NULL,NULL)`, /ASSISTENTE_DADOS_INVALIDOS/);
  // Coordenação restrita a uma campanha não cria ciclo novo nem usa origem que não gerencia.
  denied(coordB, `SELECT sgtca.assistente_campanha_criar('Restrita','RES-2092',2092,NULL,NULL)`, /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  for (const actor of [ana, helena, sec]) {
   denied(actor, `SELECT sgtca.assistente_campanha_inicio()`, /SGTCA_ACESSO_NEGADO/);
   denied(actor, `SELECT sgtca.assistente_campanha_criar('Aluno cria','ALU-2093',2093,NULL,NULL)`, /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  }
  denied(null, `SELECT sgtca.assistente_campanha_inicio()`, /SGTCA_ATOR/);
  assert.ok(call(coord, 'assistente_campanha_inicio').rascunhos.some(r => r.id === draft.id));
 });

 await check('copiar do ano anterior: turmas sem alunos, orientadores com vagas, prazos um ano depois; nunca inscrição, vínculo ou projeto', () => {
  const emptyCopy = call(coord,'assistente_campanha_copiar',lit(draft.id),"ARRAY['turmas']");
  assert.equal(emptyCopy.copia.turmas_criadas,0);
  assert.equal(emptyCopy.copia.turmas_ignoradas,2);
  query(`UPDATE sgtca.turmas_academicas SET serie_codigo=CASE codigo WHEN '3A' THEN '2EM' WHEN '3B' THEN '3EM' END WHERE id_ciclo=${lit(cycle90)};
   INSERT INTO sgtca.turmas_academicas(id_ciclo,id_etapa,codigo,nome,serie_codigo) SELECT ${lit(draft.ciclo.id)},id_etapa,codigo,nome,serie_codigo FROM sgtca.turmas_academicas WHERE id_ciclo=${lit(cycle90)};`);
  const r = call(coord, 'assistente_campanha_copiar', lit(draft.id), "ARRAY['turmas','orientadores','prazos','inscricoes']");
  assert.deepEqual({...r.copia, janela_copiada: undefined}, {turmas_criadas: 0, turmas_incluidas: 2, turmas_ignoradas: 0, orientadores_incluidos: 2, orientadores_ignorados: 1,
   prazos_copiados: 2, prazos_ignorados: 0, anos: 1, janela_copiada: undefined});
  const a = r.assistente;
  assert.deepEqual(a.turmas.map(t => [t.codigo, t.nome, t.alunos, t.selecionada]), [['3A', '3º A', 0, true], ['3B', '3º B', 0, true]]);
  assert.ok(a.turmas.every(t => ![t3a, t3b].includes(t.id)), 'turmas novas no ciclo novo');
  // 110: as vagas vêm por etapa educacional ({<id_etapa>: n}); vagas_total soma as etapas das turmas escolhidas.
  assert.deepEqual(a.orientadores.map(o => [o.id_professor, o.vagas, o.vagas_total, o.area, o.apto]), [[helena, {[stage]: 10}, 10, 'Biologia e saúde', true], [helder, {[stage]: 8}, 8, null, true]]);
  assert.equal(a.orientadores[0].orientou_na_origem, 1);
  assert.deepEqual(a.prazos.map(p => [p.titulo, p.vence_em.slice(0, 10)]), [['Primeira versão', '2091-04-20'], ['Versão final', '2091-11-10']]);
  const abreOrigem = query(`SELECT to_char(abre_em + interval '1 year','YYYY-MM-DD') FROM sgtca.campanhas_academicas WHERE id=${lit(origin)}`);
  assert.equal(query(`SELECT to_char(${lit(a.inscricoes.abre_em)}::timestamptz,'YYYY-MM-DD')`), abreOrigem, 'janela um ano depois');
  assert.equal(a.totais.vagas, 18); assert.equal(a.totais.alunos, 0);
  assert.equal(count(`SELECT count(*) FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)}`), 2);
  assert.equal(count(`SELECT count(*) FROM sgtca.inscricoes_campanhas WHERE id_campanha=${lit(draft.id)}`), 0);
  assert.equal(count('SELECT count(*) FROM sgtca.vinculos_alunos_turmas'), vinculosAntes, 'nenhum vínculo de aluno copiado');
  assert.equal(count('SELECT count(*) FROM sgtca.inscricoes_campanhas'), inscricoesAntes);
  assert.equal(count('SELECT count(*) FROM public.projetos_tca'), projetosAntes);
  assert.ok(!JSON.stringify(a).includes(ana) && !JSON.stringify(a).includes(bruno), 'nenhum aluno na resposta');
  // Repetir não duplica nada.
  const again = call(coord, 'assistente_campanha_copiar', lit(draft.id), "ARRAY['turmas','orientadores','prazos']");
  assert.equal(again.copia.turmas_criadas, 0); assert.equal(again.copia.turmas_incluidas, 0); assert.equal(again.copia.orientadores_incluidos, 0);
  assert.equal(again.copia.prazos_copiados, 0); assert.equal(again.copia.prazos_ignorados, 2);
  denied(coord, `SELECT sgtca.assistente_campanha_copiar(${lit(draft.id)},ARRAY['inscritos'])`, /ASSISTENTE_DADOS_INVALIDOS/);
  for (const actor of [ana, helena, sec, coordB]) denied(actor, `SELECT sgtca.assistente_campanha_copiar(${lit(draft.id)},ARRAY['turmas'])`, /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
 });

 await check('rascunho é invisível para aluno da turma: lista, consulta, vagas e inscrição negadas', () => {
  const t3aNova = draft.id && call(coord, 'assistente_campanha_consultar', lit(draft.id)).turmas.find(t => t.codigo === '3A').id;
  query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(caio)},${lit(t3aNova)},clock_timestamp()-interval '1 hour')`);
  assert.ok(!JSON.stringify(json(caio, 'SELECT sgtca.listar_campanhas()')).includes(draft.id));
  denied(caio, `SELECT sgtca.consultar_campanha(${lit(draft.id)})`, /SGTCA_ACESSO_NEGADO/);
  denied(caio, `SELECT sgtca.consultar_vagas_campanha(${lit(draft.id)})`, /SGTCA_ACESSO_NEGADO/);
  const offer = query(`SELECT id FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)} LIMIT 1`);
  denied(caio, `SELECT sgtca.inscrever_em_campanha(${lit(draft.id)},${lit(offer)},${lit(randomUUID())})`, /SGTCA_/);
  for (const actor of [caio, helena]) denied(actor, `SELECT sgtca.assistente_campanha_consultar(${lit(draft.id)})`, /SGTCA_ACESSO_NEGADO/);
  // A coordenação continua vendo o rascunho na lista dela.
  assert.ok(JSON.stringify(json(coord, 'SELECT sgtca.listar_campanhas()')).includes(draft.id));
 });

 await check('salvar: só as chaves enviadas; turmas e orientadores refazem as ofertas; recusas de dado inválido, professor sem função e datas', () => {
  const a = call(coord, 'assistente_campanha_consultar', lit(draft.id));
  const [n3a, n3b] = a.turmas.map(t => t.id);
  let s = save(coord, draft.id, {turmas: [n3a], orientadores: [{id_professor: helena, vagas: 1, area: 'Ecologia'}], passo: 3});
  assert.equal(s.totais.turmas, 1); assert.equal(s.totais.vagas, 1); assert.equal(s.passo, 3); assert.equal(s.nome, 'TCA 2091');
  assert.equal(count(`SELECT count(*) FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)}`), 1);
  assert.equal(query(`SELECT capacidade||'|'||area_interesse FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)}`), '1|Ecologia');
  assert.equal(count(`SELECT count(*) FROM sgtca.elegibilidades_campanhas WHERE id_campanha=${lit(draft.id)}`), 1);
  assert.deepEqual(s.pendencias, []);
  s = save(coord, draft.id, {descricao: '', nome: 'TCA 2091 — 3º ano'});
  assert.equal(s.descricao, null); assert.equal(s.nome, 'TCA 2091 — 3º ano'); assert.equal(s.totais.turmas, 1);
  const bad = [[{chave: 1}, /ASSISTENTE_DADOS_INVALIDOS/], [{turmas: ['x']}, /ASSISTENTE_DADOS_INVALIDOS/], [{turmas: [t3a]}, /SGTCA_TURMA_INCOMPATIVEL/],
   [{orientadores: [{id_professor: helena, vagas: 0}]}, /ASSISTENTE_VAGAS_INVALIDAS/], [{orientadores: [{id_professor: helena, vagas: 2.5}]}, /ASSISTENTE_VAGAS_INVALIDAS/],
   [{orientadores: [{id_professor: helena, vagas: 2}, {id_professor: helena, vagas: 3}]}, /ASSISTENTE_ORIENTADOR_REPETIDO/],
   [{orientadores: [{id_professor: semFuncao, vagas: 2}]}, /SGTCA_PROFESSOR_NAO_AUTORIZADO/], [{orientadores: [{id_professor: inativa, vagas: 2}]}, /SGTCA_PROFESSOR_NAO_AUTORIZADO/],
   [{orientadores: [{id_professor: ana, vagas: 2}]}, /SGTCA_PROFESSOR_NAO_AUTORIZADO/],
   [{abre_em: '2091-02-12T18:00:00-03:00', encerra_em: '2091-02-01T08:00:00-03:00'}, /ASSISTENTE_DATAS_INVALIDAS/], [{abre_em: 'amanhã'}, /ASSISTENTE_DADOS_INVALIDOS/],
   [{passo: 9}, /ASSISTENTE_DADOS_INVALIDOS/], [{nome: 'x'}, /ASSISTENTE_DADOS_INVALIDOS/]];
  for (const [data, marker] of bad) denied(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},${lit(JSON.stringify(data))}::jsonb)`, marker);
  assert.equal(count(`SELECT count(*) FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)}`), 1, 'recusa não muda nada');
  for (const actor of [ana, helena, sec, coordB]) denied(actor, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},'{"passo":2}'::jsonb)`, /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  denied(null, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},'{"passo":2}'::jsonb)`, /SGTCA_ATOR/);
  save(coord, draft.id, {turmas: [n3a, n3b]});
 });

 await check('abrir: confere vagas para todos e datas; agenda pela regra de configurar_campanha; depois o aluno vê e o rascunho fecha', () => {
  save(coord, draft.id, {abre_em: null, encerra_em: null});
  denied(coord, `SELECT sgtca.assistente_campanha_abrir(${lit(draft.id)})`, /ASSISTENTE_DATAS_INVALIDAS/);
  save(coord, draft.id, {abre_em: new Date(Date.now() + 3600e3).toISOString(), encerra_em: new Date(Date.now() + 86400e3 * 12).toISOString()});
  // Caio está no 3º A novo; Helena com 1 vaga não basta para 2 alunos.
  const t3bNova = call(coord, 'assistente_campanha_consultar', lit(draft.id)).turmas.find(t => t.codigo === '3B').id;
  query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(bruno)},${lit(t3bNova)},clock_timestamp()-interval '1 hour')`);
  const pend = call(coord, 'assistente_campanha_consultar', lit(draft.id));
  assert.equal(pend.totais.alunos, 2); assert.deepEqual(pend.pendencias, ['vagas']);
  denied(coord, `SELECT sgtca.assistente_campanha_abrir(${lit(draft.id)})`, /ASSISTENTE_VAGAS_INSUFICIENTES/);
  save(coord, draft.id, {orientadores: []});
  denied(coord, `SELECT sgtca.assistente_campanha_abrir(${lit(draft.id)})`, /ASSISTENTE_SEM_ORIENTADORES/);
  save(coord, draft.id, {orientadores: [{id_professor: helena, vagas: 1}, {id_professor: helder, vagas: 2}]});
  for (const actor of [ana, helena, sec, coordB]) denied(actor, `SELECT sgtca.assistente_campanha_abrir(${lit(draft.id)})`, /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  const opened = call(coord, 'assistente_campanha_abrir', lit(draft.id));
  assert.equal(opened.estado, 'agendada');
  assert.equal(query(`SELECT estado FROM sgtca.campanhas_academicas WHERE id=${lit(draft.id)}`), 'agendada');
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='campanha.configurada' AND id_recurso=${lit(draft.id)}`), 1);
  assert.ok(JSON.stringify(json(caio, 'SELECT sgtca.listar_campanhas()')).includes(draft.id), 'aberta (agendada): o aluno da turma vê');
  assert.equal(json(caio, `SELECT sgtca.consultar_campanha(${lit(draft.id)})`).estado, 'agendada');
  denied(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},'{"passo":2}'::jsonb)`, /ASSISTENTE_JA_ABERTA/);
  denied(coord, `SELECT sgtca.assistente_campanha_abrir(${lit(draft.id)})`, /ASSISTENTE_JA_ABERTA/);
  assert.ok(!call(coord, 'assistente_campanha_inicio').rascunhos.some(r => r.id === draft.id));
  denied(coord, `SELECT sgtca.assistente_campanha_consultar(${lit(origin)})`, /ASSISTENTE_NAO_E_RASCUNHO/);
 });

 await check('turmas permanentes: seleção em outro ano, janela, transferência e turma histórica da confirmação', () => {
  const matriculado = person('Davi Turma Permanente', 'aluno', 'aluno');
  const espera = person('Eva Turma Permanente', 'aluno', 'aluno');
  const permitido = call(sec, 'turmas_criar_117', lit(stage), lit('8')).id;
  const externo = call(sec, 'turmas_criar_117', lit(stage), lit('9')).id;
  const novo = call(coord, 'assistente_campanha_criar', lit('Campanha Turmas Permanentes'), lit('PERMANENTES'), 2092, 'NULL', 'NULL');
  assert.ok(novo.turmas.some(t => t.id === permitido));
  save(coord, novo.id, {turmas: [permitido]});
  denied(sec, `SELECT sgtca.turmas_arquivar_117(${lit(permitido)})`, /TURMAS_COM_CAMPANHA/);
  call(sec, 'turmas_matricular_117', lit(externo), lit(matriculado));
  call(sec, 'turmas_matricular_117', lit(permitido), lit(espera));
  save(coord, novo.id, {orientadores: [{id_professor: helena, vagas: 5}],
   abre_em: new Date(Date.now() + 3600000).toISOString(),
   encerra_em: new Date(Date.now() + 7200000).toISOString(),
   inscricao_antecipada_em: new Date(Date.now() + 1800000).toISOString()
  });
  const busca = call(coord, 'buscar_alunos_vaga_garantida', lit(novo.id), lit('turma permanente'));
  assert.deepEqual(busca.itens.map(i => i.id), [espera]);
  assert.equal(call(coord, 'marcar_vaga_garantida', lit(novo.id), lit(espera), 'true').alunos[0].elegivel, true);
  denied(espera, `SELECT sgtca.consultar_campanha(${lit(novo.id)})`, /SGTCA_ACESSO_NEGADO/);
  assert.equal(call(coord, 'assistente_campanha_abrir', lit(novo.id)).estado, 'agendada');
  const visto = call(espera, 'consultar_campanha', lit(novo.id));
  const oferta = visto.ofertas[0].id;
  const tentativa = requisicao => `SELECT sgtca.inscrever_em_campanha(${lit(novo.id)},${lit(oferta)},${lit(requisicao)})`;
  denied(espera, tentativa(randomUUID()), /SGTCA_CAMPANHA_FECHADA/);

  query(`UPDATE sgtca.campanhas_academicas SET abre_em=clock_timestamp()-interval '1 hour',
    inscricao_antecipada_em=clock_timestamp()-interval '2 hours' WHERE id=${lit(novo.id)}`);
  denied(matriculado, `SELECT sgtca.consultar_campanha(${lit(novo.id)})`, /SGTCA_ACESSO_NEGADO/);
  denied(matriculado, tentativa(randomUUID()), /SGTCA_ALUNO_NAO_ELEGIVEL/);
  call(sec, 'turmas_trocar_117', lit(externo), lit(matriculado), lit(permitido));
  assert.equal(call(matriculado, 'consultar_campanha', lit(novo.id)).acoes.inscrever, true);
  const request = randomUUID();
  const inscricao = json(matriculado, tentativa(request));
  call(sec, 'turmas_trocar_117', lit(permitido), lit(matriculado), lit(externo));
  assert.equal(json(matriculado, tentativa(request)).id_projeto, inscricao.id_projeto);
  const admin = call(coord, 'consultar_administracao_campanha', lit(novo.id));
  assert.equal(admin.inscricoes[0].turma, '8º ano');
  assert.equal(admin.inscricoes[0].revisar_turma, true);
  assert.equal(call(coord, 'relatorio_inscricoes_lista_campanha', lit(novo.id)).inscricoes[0].turma, '8º ano');
  assert.equal(count(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(oferta)}`), 1);
  denied(matriculado, tentativa(randomUUID()), /SGTCA_INSCRICAO_EXISTENTE/);
  query(`UPDATE sgtca.campanhas_academicas SET encerra_em=clock_timestamp()-interval '1 minute'
    WHERE id=${lit(novo.id)}`);
  denied(espera, tentativa(randomUUID()), /SGTCA_CAMPANHA_FECHADA/);
  const copia = call(coord, 'assistente_campanha_criar', lit('Campanha Turmas Copiadas'), lit('PERMANENTES-COPIA'), 2093, 'NULL', lit(novo.id));
  const copiado = call(coord, 'assistente_campanha_copiar', lit(copia.id), "ARRAY['turmas']");
  assert.equal(copiado.copia.turmas_incluidas, 1);
  assert.equal(copiado.assistente.turmas.find(t => t.id === permitido)?.selecionada, true);
  save(coord, copia.id, {turmas: []});
  call(sec, 'turmas_trocar_117', lit(permitido), lit(espera), lit(externo));
  assert.equal(call(sec, 'turmas_arquivar_117', lit(permitido)).ativa, false);
  assert.equal(call(coord, 'consultar_administracao_campanha', lit(novo.id)).inscricoes[0].turma, '8º ano');
  denied(coord, `SELECT sgtca.configurar_campanha(${lit(novo.id)},'aberta',clock_timestamp()-interval '1 hour',
    clock_timestamp()+interval '1 hour','Prorrogação para verificação sintética')`, /SGTCA_TURMA_INCOMPATIVEL/);
 });
}
main().then(() => {report.ok = true;}).catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 try {query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');} catch { /* banco descartável */ }
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, stage: report.stage}));
});
