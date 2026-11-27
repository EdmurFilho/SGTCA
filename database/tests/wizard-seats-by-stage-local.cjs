'use strict';
// Harness SQL sintético isolado para a migração 110 (F4-V: vagas por etapa educacional no assistente de nova campanha).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
// Cenário fictício: duas etapas educacionais ("Anos finais" e "Ensino médio"), cada uma com as suas turmas e orientadores.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-wizard-seats-by-stage', checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;${id ? `SELECT set_config('sgtca.actor_id',${lit(id)},true);` : ''}SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const json = (id, sql) => JSON.parse(query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1));
function denied(id, sql, marker) {const r = raw(rt(id, sql)); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(nome, role, grant) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)},true);` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(id)},${lit(grant)},'global',NULL,'Concessão sintética F4-V');` : ''));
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
 assert.ok(migrations.includes('202611230110_wizard_seats_by_stage.sql'));
 for (const file of migrations) {report.stage = file; query(fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8'));}
 delete report.stage;

 await check('primeira campanha: menu e assistente concordam com o escopo e a escrita revalida o ciclo', () => {
  const global = person('Coordenação geral', 'professor', 'coordenacao');
  const scoped = person('Coordenação de ciclo', 'professor', null);
  const student = person('Aluno de teste', 'aluno', 'aluno');
  const cycle = randomUUID();
  const list = 'SELECT sgtca.listar_campanhas()';
  const home = 'SELECT sgtca.assistente_campanha_inicio()';
  const createDraft = year => `SELECT sgtca.assistente_campanha_criar('Primeira campanha','PRIMEIRA',${year},NULL,NULL)`;
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._capacidade_criar_campanha_113(uuid)','EXECUTE')`), 'f', role);
  }
  assert.deepEqual(json(global, list).campanhas, []);
  assert.equal(json(global, list).pode_criar, true);
  assert.equal(json(global, home).pode_criar, true);
  assert.equal(json(student, list).pode_criar, false);
  denied(student, home, /SGTCA_ACESSO_NEGADO/);
  denied(student, createDraft(2095), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);

  query(`INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em)
   VALUES(${lit(cycle)},'CICLO-2095','Ciclo sintético','2095-01-01','2095-12-31');
   INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao)
   VALUES(${lit(scoped)},'coordenacao','ciclo',${lit(cycle)},'Ensaio primeira campanha');`);
  assert.deepEqual(json(scoped, list).campanhas, []);
  assert.equal(json(scoped, list).pode_criar, true);
  assert.equal(json(scoped, home).pode_criar, true);
  const ambiguous = randomUUID();
  query(`INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES
   (${lit(ambiguous)},'OUTRO-A','Primeiro ciclo','2097-01-01','2097-06-30'),
   (gen_random_uuid(),'OUTRO-B','Segundo ciclo','2097-07-01','2097-12-31');
   INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao)
   VALUES(${lit(scoped)},'coordenacao','ciclo',${lit(ambiguous)},'Ensaio de ciclo ambíguo');`);
  assert.deepEqual(json(scoped, home).criacao.anos, [2095]);
  denied(scoped, createDraft(2097), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  denied(scoped, createDraft(2096), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  assert.equal(json(scoped, createDraft(2095)).ciclo.id, cycle);
  assert.equal(json(global, createDraft(2096)).estado, 'rascunho');

  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo)
   VALUES(${lit(scoped)},'campanhas.gerenciar','ciclo',${lit(cycle)},'Bloqueio sintético');`);
  assert.equal(json(scoped, list).pode_criar, false);
  denied(scoped, home, /SGTCA_ACESSO_NEGADO/);
  denied(scoped, createDraft(2095), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
 });

 // Duas unidades, uma etapa educacional em cada. Ano 2090 = origem (encerrada); 2091 = campanha nova do assistente.
 const uFund = randomUUID(), uMed = randomUUID(), AF = randomUUID(), EM = randomUUID(), cycle90 = randomUUID(), origin = randomUUID();
 const t9a = randomUUID(), t1a = randomUUID(), t3a = randomUUID();
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const helena = person('Helena Brandão', 'professor', 'professor_orientador'); // nas duas etapas, vagas diferentes
 const helder = person('Hélder Matos', 'professor', 'professor_orientador'); // só no Ensino médio
 const otavio = person('Otávio Siqueira', 'professor', 'professor_orientador'); // só nos Anos finais
 const alunos = Array.from({length: 5}, (_, i) => person(`Aluno Sintético ${i + 1}`, 'aluno', 'aluno'));
 const sfx = randomUUID().slice(0, 6).toUpperCase();
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(uFund)},'F4V-F${sfx}','Ensino Fundamental F4-V'),(${lit(uMed)},'F4V-M${sfx}','Ensino Médio F4-V');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(AF)},${lit(uFund)},'AF','Anos finais'),(${lit(EM)},${lit(uMed)},'EM','Ensino médio');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle90)},'CICLO-2090','Ano letivo 2090','2090-01-01','2090-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES
   (${lit(t9a)},${lit(cycle90)},${lit(AF)},'9A','9º A'),(${lit(t1a)},${lit(cycle90)},${lit(EM)},'1A','1º A'),(${lit(t3a)},${lit(cycle90)},${lit(EM)},'3A','3º A');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
   (${lit(origin)},${lit(cycle90)},'TCA-2090','TCA 2090','encerrada',clock_timestamp()-interval '20 days',clock_timestamp()-interval '10 days');
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(origin)},${lit(t9a)}),(${lit(origin)},${lit(t1a)}),(${lit(origin)},${lit(t3a)});
  INSERT INTO sgtca.ofertas_orientacao(id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,area_interesse) VALUES
   (${lit(origin)},${lit(AF)},${lit(helena)},'Helena Brandão',4,'Biologia e saúde'),
   (${lit(origin)},${lit(EM)},${lit(helena)},'Helena Brandão',6,'Biologia e saúde'),
   (${lit(origin)},${lit(EM)},${lit(helder)},'Hélder Matos',5,NULL),
   (${lit(origin)},${lit(AF)},${lit(otavio)},'Otávio Siqueira',3,'Jogos e estatística');`);

 const call = (actor, fn, ...args) => json(actor, `SELECT sgtca.${fn}(${args.join(',')})`);
 const save = (actor, id, data) => call(actor, 'assistente_campanha_salvar', lit(id), lit(JSON.stringify(data)) + '::jsonb');
 const offers = id => query(`SELECT string_agg(e.codigo||':'||u.nome||':'||o.capacidade, ' | ' ORDER BY e.codigo,u.nome) FROM sgtca.ofertas_orientacao o
   JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa JOIN public.usuarios u ON u.id=o.id_professor WHERE o.id_campanha=${lit(id)} AND o.ativa`);
 const porEtapa = a => Object.fromEntries(a.por_etapa.map(p => [p.nome, [p.turmas, p.alunos, p.vagas, p.orientadores]]));
 let draft, turmas;

 await check('auxiliar e grants: _vagas_etapa_110 lê as duas formas e é fechada; RPCs seguem só para sgtca_api', () => {
  assert.equal(query(`SELECT sgtca._vagas_etapa_110('{"vagas":7}'::jsonb,${lit(AF)})`), '7');
  assert.equal(query(`SELECT sgtca._vagas_etapa_110(${lit(JSON.stringify({vagas: {[AF]: 3}}))}::jsonb,${lit(AF)})`), '3');
  assert.equal(query(`SELECT sgtca._vagas_etapa_110(${lit(JSON.stringify({vagas: {[AF]: 3}}))}::jsonb,${lit(EM)}) IS NULL`), 't');
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._vagas_etapa_110(jsonb,uuid)','EXECUTE')`), 'f', role);
   for (const f of ['sgtca.assistente_campanha_salvar(uuid,jsonb)', 'sgtca.assistente_campanha_copiar(uuid,text[])', 'sgtca.assistente_campanha_abrir(uuid)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + ' ' + f);
  }
  for (const f of ['sgtca._sincronizar_ofertas_085(uuid,uuid)', 'sgtca._assistente_json_085(uuid)', 'sgtca.assistente_campanha_salvar(uuid,jsonb)',
   'sgtca.assistente_campanha_copiar(uuid,text[])', 'sgtca.assistente_campanha_abrir(uuid)'])
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp', f);
 });

 await check('copiar do ano anterior: vagas de cada etapa vêm das ofertas da origem; orientador de uma etapa só fica só nela', () => {
  draft = call(coord, 'assistente_campanha_criar', lit('TCA 2091'), lit('TCA-2091'), '2091', 'NULL', lit(origin));
  const emptyCopy = call(coord,'assistente_campanha_copiar',lit(draft.id),"ARRAY['turmas']");
  assert.equal(emptyCopy.copia.turmas_criadas,0);
  assert.equal(emptyCopy.copia.turmas_ignoradas,3);
  query(`UPDATE sgtca.turmas_academicas SET serie_codigo=CASE codigo WHEN '9A' THEN '9' WHEN '1A' THEN '1EM' WHEN '3A' THEN '3EM' END WHERE id_ciclo=${lit(cycle90)};
   INSERT INTO sgtca.turmas_academicas(id_ciclo,id_etapa,codigo,nome,serie_codigo) SELECT ${lit(draft.ciclo.id)},id_etapa,codigo,nome,serie_codigo FROM sgtca.turmas_academicas WHERE id_ciclo=${lit(cycle90)};`);
  const r = call(coord, 'assistente_campanha_copiar', lit(draft.id), "ARRAY['turmas','orientadores']");
  assert.equal(r.copia.orientadores_incluidos, 3); assert.equal(r.copia.orientadores_ignorados, 0); assert.equal(r.copia.turmas_criadas, 0);
  const a = r.assistente;
  assert.deepEqual(a.orientadores.map(o => [o.nome, o.vagas, o.vagas_total]),
   [['Helena Brandão', {[AF]: 4, [EM]: 6}, 10], ['Hélder Matos', {[EM]: 5}, 5], ['Otávio Siqueira', {[AF]: 3}, 3]]);
  assert.equal(offers(draft.id), 'AF:Helena Brandão:4 | AF:Otávio Siqueira:3 | EM:Helena Brandão:6 | EM:Hélder Matos:5');
  assert.deepEqual(porEtapa(a), {'Anos finais': [1, 0, 7, 2], 'Ensino médio': [2, 0, 11, 2]});
  assert.equal(a.totais.vagas, 18); assert.equal(a.totais.etapas, 2);
  turmas = Object.fromEntries(a.turmas.map(t => [t.codigo, t.id]));
 });

 await check('duas etapas com orientadores diferentes e um orientador com vagas diferentes em cada: uma oferta por par com vagas', () => {
  let s = save(coord, draft.id, {orientadores: [
   {id_professor: helena, vagas: {[AF]: 2, [EM.toUpperCase()]: 9}, area: 'Ecologia'},
   {id_professor: helder, vagas: {[EM]: 3}},
   {id_professor: otavio, vagas: {[AF]: 5}, area: null}]});
  assert.equal(offers(draft.id), 'AF:Helena Brandão:2 | AF:Otávio Siqueira:5 | EM:Helena Brandão:9 | EM:Hélder Matos:3');
  assert.deepEqual(s.orientadores[0].vagas, {[AF]: 2, [EM]: 9}, 'chave guardada é o uuid canônico');
  assert.deepEqual(porEtapa(s), {'Anos finais': [1, 0, 7, 2], 'Ensino médio': [2, 0, 12, 2]});
  // Helena sai dos Anos finais: a oferta dela ali some; a do Ensino médio fica com a mesma linha.
  const emHelena = query(`SELECT id FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)} AND id_etapa=${lit(EM)} AND id_professor=${lit(helena)}`);
  s = save(coord, draft.id, {orientadores: [{id_professor: helena, vagas: {[EM]: 9}}, {id_professor: helder, vagas: {[EM]: 3}}, {id_professor: otavio, vagas: {[AF]: 5}}]});
  assert.equal(offers(draft.id), 'AF:Otávio Siqueira:5 | EM:Helena Brandão:9 | EM:Hélder Matos:3');
  assert.equal(query(`SELECT id FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)} AND id_etapa=${lit(EM)} AND id_professor=${lit(helena)}`), emHelena);
  assert.equal(count(`SELECT count(*) FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)}`), 3, 'nenhuma oferta desativada sobrando');
  // Validação: pelo menos uma etapa; 1 a 100; número inteiro; etapa existente e ativa; nada de chave repetida ou texto.
  const bad = [[{}, /ASSISTENTE_ORIENTADOR_SEM_VAGAS/], [{[AF]: 0}, /ASSISTENTE_VAGAS_INVALIDAS/], [{[AF]: 101}, /ASSISTENTE_VAGAS_INVALIDAS/],
   [{[AF]: 2.5}, /ASSISTENTE_VAGAS_INVALIDAS/], [{[AF]: '3'}, /ASSISTENTE_DADOS_INVALIDOS/], [{[AF]: null}, /ASSISTENTE_DADOS_INVALIDOS/],
   [{'nao-uuid': 3}, /ASSISTENTE_DADOS_INVALIDOS/], [{[randomUUID()]: 3}, /SGTCA_ETAPA_NAO_ENCONTRADA/], [[3], /ASSISTENTE_DADOS_INVALIDOS/],
   [{[AF]: 3, [AF.toUpperCase()]: 4}, /ASSISTENTE_DADOS_INVALIDOS/]];
  for (const [vagas, marker] of bad) denied(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},${lit(JSON.stringify({orientadores: [{id_professor: helena, vagas}]}))}::jsonb)`, marker);
  assert.equal(offers(draft.id), 'AF:Otávio Siqueira:5 | EM:Helena Brandão:9 | EM:Hélder Matos:3', 'recusa não muda nada');
 });

 await check('pendência por etapa: sobra num lado não cobre falta no outro; resumo mostra N vagas para M alunos por etapa; abrir recusa', () => {
  // 3 alunos nos Anos finais (5 vagas) e 2 no Ensino médio; depois o Ensino médio fica com 13 vagas e os Anos finais com 2.
  alunos.forEach((s, i) => query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(i < 3 ? turmas['9A'] : i === 3 ? turmas['1A'] : turmas['3A'])},clock_timestamp()-interval '1 hour')`));
  save(coord, draft.id, {abre_em: new Date(Date.now() + 3600e3).toISOString(), encerra_em: new Date(Date.now() + 86400e3 * 10).toISOString()});
  let s = save(coord, draft.id, {orientadores: [{id_professor: helena, vagas: {[EM]: 10}}, {id_professor: helder, vagas: {[EM]: 3}}, {id_professor: otavio, vagas: {[AF]: 2}}]});
  assert.deepEqual(porEtapa(s), {'Anos finais': [1, 3, 2, 1], 'Ensino médio': [2, 2, 13, 2]});
  assert.equal(s.totais.vagas, 15); assert.equal(s.totais.alunos, 5, 'no total sobra, mas os Anos finais não têm vagas para todos');
  assert.deepEqual(s.pendencias, ['vagas']);
  denied(coord, `SELECT sgtca.assistente_campanha_abrir(${lit(draft.id)})`, /ASSISTENTE_VAGAS_INSUFICIENTES/);
  s = save(coord, draft.id, {orientadores: [{id_professor: helena, vagas: {[AF]: 1, [EM]: 10}}, {id_professor: helder, vagas: {[EM]: 3}}, {id_professor: otavio, vagas: {[AF]: 2}}]});
  assert.deepEqual(porEtapa(s)['Anos finais'], [1, 3, 3, 2]); assert.deepEqual(s.pendencias, []);
  // Tirar a turma dos Anos finais deixa Otávio sem vaga em nenhuma etapa escolhida: pendência própria, sem oferta dele.
  s = save(coord, draft.id, {turmas: [turmas['1A'], turmas['3A']]});
  assert.deepEqual(s.pendencias, ['orientador_sem_vagas']);
  assert.equal(s.orientadores.find(o => o.id_professor === otavio).vagas_total, 0);
  assert.deepEqual(s.orientadores.find(o => o.id_professor === otavio).vagas, {[AF]: 2}, 'o rascunho guarda as vagas da etapa fora da campanha');
  assert.equal(offers(draft.id), 'EM:Helena Brandão:10 | EM:Hélder Matos:3');
  denied(coord, `SELECT sgtca.assistente_campanha_abrir(${lit(draft.id)})`, /ASSISTENTE_ORIENTADOR_SEM_VAGAS/);
  s = save(coord, draft.id, {turmas: Object.values(turmas)});
  assert.deepEqual(s.pendencias, []);
  assert.equal(offers(draft.id), 'AF:Helena Brandão:1 | AF:Otávio Siqueira:2 | EM:Helena Brandão:10 | EM:Hélder Matos:3');
 });

 await check('rascunho na forma antiga (vagas: n) vale n em cada etapa das turmas escolhidas, ao ler, ao refazer as ofertas e ao salvar', () => {
  const second = call(coord, 'assistente_campanha_criar', lit('Feira 2091'), lit('FEIRA-2091'), '2091', 'NULL', 'NULL');
  save(coord, second.id, {turmas: [turmas['9A'], turmas['1A']]});
  // Como um rascunho salvo antes da 110.
  query(`UPDATE sgtca.rascunhos_campanha SET orientadores=${lit(JSON.stringify([{id_professor: helena, vagas: 4, area: 'Ciências'}]))}::jsonb WHERE id_campanha=${lit(second.id)}`);
  let a = call(coord, 'assistente_campanha_consultar', lit(second.id));
  assert.equal(a.orientadores[0].vagas, 4); assert.equal(a.orientadores[0].vagas_total, 8);
  assert.deepEqual(porEtapa(a), {'Anos finais': [1, 3, 4, 1], 'Ensino médio': [1, 1, 4, 1]});
  assert.deepEqual(a.pendencias, ['datas']);
  a = save(coord, second.id, {turmas: [turmas['9A'], turmas['1A'], turmas['3A']]});
  assert.equal(offers(second.id), 'AF:Helena Brandão:4 | EM:Helena Brandão:4');
  // A forma antiga ainda é aceita ao salvar (tela aberta antes da atualização).
  a = save(coord, second.id, {orientadores: [{id_professor: helena, vagas: 6, area: null}]});
  assert.equal(a.orientadores[0].vagas, 6); assert.equal(offers(second.id), 'AF:Helena Brandão:6 | EM:Helena Brandão:6');
 });

 await check('depois de abrir: aluno de uma etapa não se inscreve em oferta da outra; vê e usa só as ofertas da etapa dele', () => {
  call(coord, 'assistente_campanha_abrir', lit(draft.id));
  query(`SET session_replication_role=replica;UPDATE sgtca.campanhas_academicas SET abre_em=clock_timestamp()-interval '1 minute' WHERE id=${lit(draft.id)};`);
  const of = (etapa, prof) => query(`SELECT id FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(draft.id)} AND id_etapa=${lit(etapa)} AND id_professor=${lit(prof)}`);
  const alunoAF = alunos[0], alunoEM = alunos[3];
  const vistas = json(alunoAF, `SELECT sgtca.consultar_vagas_campanha(${lit(draft.id)})`);
  const ids = JSON.stringify(vistas);
  assert.ok(ids.includes(of(AF, otavio)) && ids.includes(of(AF, helena)), 'vê as ofertas dos Anos finais');
  assert.ok(!ids.includes(of(EM, helena)) && !ids.includes(of(EM, helder)), 'não vê as do Ensino médio');
  denied(alunoAF, `SELECT sgtca.inscrever_em_campanha(${lit(draft.id)},${lit(of(EM, helena))},${lit(randomUUID())})`, /SGTCA_OFERTA_INVALIDA|SGTCA_ALUNO_NAO_ELEGIVEL/);
  denied(alunoEM, `SELECT sgtca.inscrever_em_campanha(${lit(draft.id)},${lit(of(AF, helena))},${lit(randomUUID())})`, /SGTCA_OFERTA_INVALIDA|SGTCA_ALUNO_NAO_ELEGIVEL/);
  assert.equal(count(`SELECT count(*) FROM sgtca.inscricoes_campanhas WHERE id_campanha=${lit(draft.id)}`), 0);
  json(alunoAF, `SELECT sgtca.inscrever_em_campanha(${lit(draft.id)},${lit(of(AF, helena))},${lit(randomUUID())})`);
  json(alunoEM, `SELECT sgtca.inscrever_em_campanha(${lit(draft.id)},${lit(of(EM, helena))},${lit(randomUUID())})`);
  assert.equal(query(`SELECT string_agg(e.codigo||':'||o.ocupadas||'/'||o.capacidade,' ' ORDER BY e.codigo) FROM sgtca.ofertas_orientacao o JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
    WHERE o.id_campanha=${lit(draft.id)} AND o.id_professor=${lit(helena)}`), 'AF:1/1 EM:1/10', 'cada etapa ocupa só as próprias vagas');
  // A vaga única de Helena nos Anos finais acabou; o aluno do Ensino médio não a ocupa, e o dos Anos finais não usa as do Ensino médio.
  denied(alunos[1], `SELECT sgtca.inscrever_em_campanha(${lit(draft.id)},${lit(of(AF, helena))},${lit(randomUUID())})`, /SGTCA_VAGAS_ESGOTADAS/);
  denied(alunos[1], `SELECT sgtca.inscrever_em_campanha(${lit(draft.id)},${lit(of(EM, helena))},${lit(randomUUID())})`, /SGTCA_OFERTA_INVALIDA|SGTCA_ALUNO_NAO_ELEGIVEL/);
 });
}
main().then(() => {report.ok = true;}).catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 try {query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');} catch { /* banco descartável */ }
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, stage: report.stage}));
});
