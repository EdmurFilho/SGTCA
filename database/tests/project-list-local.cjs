'use strict';
// Harness SQL sintético isolado para a migração 086 (F2-E: lista de projetos da coordenação com a etapa da Trilha).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1, porta 55432 ou SGTCA_TEST_PG_PORT). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const PORT = process.env.SGTCA_TEST_PG_PORT || '55432';
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-project-list', checks: [], migrations: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;${id ? `SELECT set_config('sgtca.actor_id',${lit(id)},true);` : ''}SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const json = (id, sql) => JSON.parse(query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1));
function denied(id, sql, marker) {const r = raw(rt(id, sql)); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(nome, role, grant, scope, ativo = true) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)},${ativo});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(id)},${lit(grant)},${lit(scope ? 'campanha' : 'global')},${scope ? lit(scope) : 'NULL'},'Concessão sintética de teste.');` : ''));
 return id;
}

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), new RegExp(`^sgtca_local\\|127\\.0\\.0\\.1(?:/32)?\\|${PORT}$`));
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611180086_project_list.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), klassA = randomUUID(), klassB = randomUUID();
 const campA = randomUUID(), campB = randomUUID(), offerA = randomUUID(), offerA2 = randomUUID(), offerB = randomUUID();
 const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const coordB = person('Coordenação Só B', 'professor', 'coordenacao', campB);
 const helena = person('Helena Brandão', 'professor', 'professor_orientador');
 const renato = person('Renato Vasques', 'professor', 'professor_orientador');
 const sec = person('Secretaria Sintética', 'admin', 'secretaria');
 const semFuncao = person('Sem Função', 'professor', null);
 const nomes = ['Ana Júlia Prado', 'Bruno Lima', 'Carla Nogueira', 'Davi Sampaio', 'Elisa Monteiro', 'Fábio Reis', 'Gabriela Dias', 'Heitor Alves'];
 const alunos = nomes.map(n => person(n, 'aluno', 'aluno'));
 const outroAluno = person('Aluno Da Campanha B', 'aluno', 'aluno');
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F2E'))},'Unidade F2-E');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(code('CIC'))},'Ciclo Letivo 2026','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(klassA)},${lit(cycle)},${lit(stage)},'T1','3º A'),(${lit(klassB)},${lit(cycle)},${lit(stage)},'T2','3º B');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em,criada_em) VALUES
   (${lit(campA)},${lit(cycle)},${lit(code('A'))},'Campanha Ágora','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day',clock_timestamp()-interval '2 hours'),
   (${lit(campB)},${lit(cycle)},${lit(code('B'))},'Campanha B','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day',clock_timestamp()-interval '1 hour');
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
   (${lit(offerA)},${lit(campA)},${lit(stage)},${lit(helena)},'Profa. Helena',10,0),(${lit(offerA2)},${lit(campA)},${lit(stage)},${lit(renato)},'Prof. Renato',10,0),
   (${lit(offerB)},${lit(campB)},${lit(stage)},${lit(helena)},'Profa. Helena',10,0);
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campA)},${lit(klassA)}),(${lit(campA)},${lit(klassB)}),(${lit(campB)},${lit(klassA)});`);
 [...alunos, outroAluno].forEach((s, i) => query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(i % 2 ? klassB : klassA)},clock_timestamp()-interval '2 days')`));
 // 8 alunos na campanha A (os 4 primeiros com Helena, os outros com Renato); 1 na campanha B.
 const enroll = (s, camp, offer) => json(s, `SELECT sgtca.inscrever_em_campanha(${lit(camp)},${lit(offer)},${lit(randomUUID())})`).id_projeto;
 const projetos = alunos.map((s, i) => enroll(s, campA, i < 4 ? offerA : offerA2));
 const pB = enroll(outroAluno, campB, offerB);
 // Estados e dados de apoio, direto nas tabelas (sem passar pelos fluxos, que têm outros testes).
 const estados = ['inscrito', 'em_producao', 'em_producao', 'enviado_banca', 'enviado_banca', 'ajustes_requeridos', 'aprovado', 'aprovado'];
 const sql = ["SET session_replication_role=replica;"];
 projetos.forEach((p, i) => {
  const tema = i === 2 ? "NULL" : lit(`Tema sintético número ${i} sobre a água`);
  sql.push(`UPDATE public.projetos_tca SET status=${lit(estados[i])}::public.status_projeto,tema_proposto=${tema} WHERE id=${lit(p)};`);
 });
 // 3 (enviado_banca): nota NÃO liberada; 4 (enviado_banca): nota liberada.
 for (const [i, liberado] of [[3, false], [4, true]]) {
  const b = randomUUID();
  sql.push(`INSERT INTO sgtca.bancas_projeto(id,id_projeto,estado,preparada_por) VALUES(${lit(b)},${lit(projetos[i])},'preparada',${lit(coord)});`);
  sql.push(`INSERT INTO sgtca.resultados_banca(id_banca,liberado_aluno,liberado_em) VALUES(${lit(b)},${liberado},${liberado ? 'clock_timestamp()' : 'NULL'});`);
 }
 // 6 (aprovado): item publicado → concluído; 7 (aprovado): sem item → acervo.
 sql.push(`INSERT INTO sgtca.itens_acervo(origem,titulo,tema,ano,estado,aprovado_em,concluido_em,publicavel_decisao_em,decisao_fundamento,arquivo_inspecionado_em,chave_arquivo_privado,sha256_arquivo,tipo_arquivo,publicado_em,id_projeto)
  VALUES('sgtca','Trabalho sintético','Tema sintético',2026,'publicado',now(),now(),now(),'Fundamento sintético de teste',now(),'acervo/sintetico/arquivo.pdf',${lit('a'.repeat(64))},'application/pdf',now(),${lit(projetos[6])});`);
 // Envios: o aluno 1 tem 3 versões (a mais recente há 2 dias); os demais, nenhuma.
 for (let k = 1; k <= 3; k++) {
  const v = randomUUID();
  sql.push(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por,inspecao_estado,criado_em)
   VALUES(${lit(v)},${lit(projetos[1])},${k},'x.pdf','application/pdf',32,${lit(createHash('sha256').update(v).digest('hex'))},${lit(projetos[1] + '/' + v + '/o.pdf')},'pronto',${lit(alunos[1])},'aprovado',now()-interval '${(4 - k) * 2} days');`);
 }
 query(sql.join('\n'));

 const list = (actor, o = {}) => json(actor, `SELECT sgtca.listar_projetos_coordenacao(${lit(o.camp ?? null)},${lit(o.q ?? '')},${lit(o.etapa ?? null)},${lit(o.turma ?? null)},${lit(o.orient ?? null)},${o.pagina ?? 1},${o.limite ?? 20})`);
 const por = r => Object.fromEntries(r.itens.map(i => [i.aluno, i]));

 await check('grants: só sgtca_api executa; dono sgtca_owner; SECURITY DEFINER com search_path fixo; nenhum evento gravado', () => {
  const f = 'sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer)';
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role);
  assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp');
  const before = query('SELECT count(*) FROM sgtca.eventos_auditoria'); list(coord);
  assert.equal(query('SELECT count(*) FROM sgtca.eventos_auditoria'), before);
 });

 await check('etapa da Trilha: cada estado cai na etapa certa (mesma tabela do Início do aluno)', () => {
  const r = list(coord, {camp: campA}), p = por(r);
  assert.equal(r.total, 8); assert.equal(r.itens.length, 8);
  const etapa = n => p[n].etapa;
  assert.equal(etapa('Ana Júlia Prado'), 'tema');       // inscrito
  assert.equal(etapa('Bruno Lima'), 'producao');        // em produção com tema
  assert.equal(etapa('Carla Nogueira'), 'tema');        // em produção SEM tema
  assert.equal(etapa('Davi Sampaio'), 'banca');         // enviado, nota não liberada
  assert.equal(etapa('Elisa Monteiro'), 'resultado');   // enviado, nota liberada
  assert.equal(etapa('Fábio Reis'), 'resultado');       // ajustes requeridos
  assert.equal(etapa('Gabriela Dias'), 'concluido');    // aprovado com item publicado
  assert.equal(etapa('Heitor Alves'), 'acervo');        // aprovado sem item
  assert.deepEqual(r.contagens, {todas: 8, inscricao: 0, tema: 2, producao: 1, banca: 1, resultado: 2, acervo: 1, concluido: 1});
  assert.equal(p['Bruno Lima'].versoes, 3); assert.ok(p['Bruno Lima'].ultimo_envio); assert.equal(p['Ana Júlia Prado'].versoes, 0); assert.equal(p['Ana Júlia Prado'].ultimo_envio, null);
  assert.equal(p['Ana Júlia Prado'].orientador, 'Profa. Helena'); assert.equal(p['Heitor Alves'].orientador, 'Prof. Renato');
  assert.equal(p['Ana Júlia Prado'].turma, '3º A'); assert.equal(p['Bruno Lima'].turma, '3º B');
  assert.ok(!JSON.stringify(r).includes('@escola.example'), 'nenhum e-mail sai na lista');
  assert.deepEqual(Object.keys(r.itens[0]).sort(), ['aluno', 'estado_projeto', 'etapa', 'id_projeto', 'orientador', 'tema', 'turma', 'ultimo_envio', 'versoes']);
 });

 await check('campanha padrão é a mais recente gerenciada; só aparecem as campanhas da conta; outra campanha não vaza', () => {
  const r = list(coord);
  assert.equal(r.campanhas.length, 2); assert.equal(r.campanha.id, campB, 'a mais recente (criada por último)');
  assert.deepEqual(r.itens.map(i => i.id_projeto), [pB]);
  const soB = list(coordB);
  assert.deepEqual(soB.campanhas.map(c => c.id), [campB]); assert.equal(soB.itens.length, 1);
  denied(coordB, `SELECT sgtca.listar_projetos_coordenacao(${lit(campA)},'',NULL,NULL,NULL,1,20)`, /SGTCA_PERMISSAO_NEGADA|SGTCA_ACESSO_NEGADO/);
 });

 await check('negativos: aluno, orientador, secretaria, sem função e sem sessão; campanha inexistente', () => {
  for (const actor of [alunos[0], helena, sec, semFuncao]) denied(actor, `SELECT sgtca.listar_projetos_coordenacao(${lit(campA)},'',NULL,NULL,NULL,1,20)`, /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  denied(null, `SELECT sgtca.listar_projetos_coordenacao(NULL,'',NULL,NULL,NULL,1,20)`, /SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO|SGTCA_ATOR_NAO_AUTORIZADO/);
  denied(coord, `SELECT sgtca.listar_projetos_coordenacao(${lit(randomUUID())},'',NULL,NULL,NULL,1,20)`, /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
 });

 await check('filtros: texto sem acento (aluno, orientador, tema), etapa, turma, orientador e combinações', () => {
  assert.deepEqual(list(coord, {camp: campA, q: 'JULIA'}).itens.map(i => i.aluno), ['Ana Júlia Prado']);
  assert.deepEqual(list(coord, {camp: campA, q: 'fabio'}).itens.map(i => i.aluno), ['Fábio Reis']);
  assert.equal(list(coord, {camp: campA, q: 'renato'}).total, 4, 'pelo nome do orientador');
  assert.equal(list(coord, {camp: campA, q: 'numero 6 sobre'}).total, 1, 'pelo tema');
  assert.equal(list(coord, {camp: campA, q: 'zzzz'}).total, 0);
  const tema = list(coord, {camp: campA, etapa: 'tema'});
  assert.deepEqual(tema.itens.map(i => i.aluno), ['Ana Júlia Prado', 'Carla Nogueira']); assert.equal(tema.total, 2);
  assert.equal(tema.contagens.todas, 8, 'a contagem por etapa não some quando uma etapa é escolhida');
  assert.equal(list(coord, {camp: campA, turma: klassB}).total, 4);
  assert.equal(list(coord, {camp: campA, orient: renato}).total, 4);
  const mix = list(coord, {camp: campA, orient: helena, turma: klassA});
  assert.deepEqual(mix.itens.map(i => i.aluno), ['Ana Júlia Prado', 'Carla Nogueira']);
  assert.equal(mix.contagens.todas, 2, 'a contagem respeita os outros filtros');
  const concl = list(coord, {camp: campA, etapa: 'concluido'}); assert.deepEqual(concl.itens.map(i => i.aluno), ['Gabriela Dias']);
 });

 await check('paginação: limite, página, total e ordem estável por nome; página além do fim vem vazia', () => {
  const p1 = list(coord, {camp: campA, limite: 3, pagina: 1}), p2 = list(coord, {camp: campA, limite: 3, pagina: 2}), p3 = list(coord, {camp: campA, limite: 3, pagina: 3}), p4 = list(coord, {camp: campA, limite: 3, pagina: 4});
  assert.equal(p1.total, 8);
  assert.deepEqual([p1, p2, p3].map(p => p.itens.length), [3, 3, 2]); assert.equal(p4.itens.length, 0); assert.equal(p4.total, 8);
  const nomesPaginas = [...p1.itens, ...p2.itens, ...p3.itens].map(i => i.aluno);
  assert.deepEqual(nomesPaginas, [...nomesPaginas].sort((a, b) => a.localeCompare(b, 'pt')));
  assert.equal(new Set(nomesPaginas).size, 8);
 });

 await check('entradas inválidas são recusadas antes de consultar', () => {
  const bad = (args) => denied(coord, `SELECT sgtca.listar_projetos_coordenacao(${args})`, /PROJETOS_ENTRADA_INVALIDA/);
  bad(`NULL,'',NULL,NULL,NULL,0,20`); bad(`NULL,'',NULL,NULL,NULL,1,0`); bad(`NULL,'',NULL,NULL,NULL,1,51`); bad(`NULL,'',NULL,NULL,NULL,100001,20`);
  bad(`NULL,'','etapa-falsa',NULL,NULL,1,20`); bad(`NULL,${lit('a'.repeat(201))},NULL,NULL,NULL,1,20`); bad(`NULL,${lit('a'.repeat(100))},NULL,NULL,NULL,1,20`);
  bad(`NULL,E'x\\ny',NULL,NULL,NULL,1,20`); bad(`NULL,'',NULL,NULL,NULL,NULL,20`);
 });

 await check('F4-R2 (109, I-1): filtro pelo id do projeto; outra campanha ou sem acesso dá lista vazia; a de 7 parâmetros = a de 8 com NULL', () => {
  const f8 = 'sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer,uuid)';
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f8)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role);
  assert.equal(query(`SELECT has_function_privilege('public',${lit(f8)},'EXECUTE')`), 'f');
  assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f8)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp');
  const list8 = (actor, o = {}) => json(actor, `SELECT sgtca.listar_projetos_coordenacao(${lit(o.camp ?? null)},${lit(o.q ?? '')},${lit(o.etapa ?? null)},${lit(o.turma ?? null)},${lit(o.orient ?? null)},${o.pagina ?? 1},${o.limite ?? 20},${lit(o.projeto ?? null)})`);
  const um = list8(coord, {camp: campA, projeto: projetos[4]});
  assert.deepEqual(um.itens.map(i => [i.id_projeto, i.aluno]), [[projetos[4], 'Elisa Monteiro']]);
  assert.equal(um.total, 1); assert.equal(um.contagens.todas, 1); assert.equal(um.contagens.resultado, 1);
  // Projeto de outra campanha, inexistente ou com outro filtro que o exclui: lista vazia (não diz se existe).
  assert.equal(list8(coord, {camp: campA, projeto: pB}).total, 0);
  assert.equal(list8(coord, {camp: campA, projeto: randomUUID()}).total, 0);
  assert.equal(list8(coord, {camp: campA, projeto: projetos[4], etapa: 'tema'}).itens.length, 0);
  // Quem não gerencia a campanha continua recusado, com ou sem o id.
  denied(coordB, `SELECT ${f8.replace(/\(.*/, '')}(${lit(campA)},'',NULL,NULL,NULL,1,20,${lit(projetos[4])})`, /SGTCA_PERMISSAO_NEGADA|SGTCA_ACESSO_NEGADO/);
  for (const actor of [alunos[4], helena, sec]) denied(actor, `SELECT ${f8.replace(/\(.*/, '')}(${lit(campA)},'',NULL,NULL,NULL,1,20,${lit(projetos[4])})`, /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  // Equivalência: a de 7 parâmetros devolve o mesmo que a de 8 com NULL (menos o relógio).
  const semRelogio = r => JSON.stringify({...r, agora: null});
  for (const o of [{}, {camp: campA}, {camp: campA, q: 'lima'}, {camp: campA, etapa: 'tema'}, {camp: campA, turma: klassB, limite: 2, pagina: 2}, {camp: campA, orient: renato}])
   assert.equal(semRelogio(list(coord, o)), semRelogio(list8(coord, o)), JSON.stringify(o));
  // Nenhum evento gravado (leitura de lista).
  const before = query('SELECT count(*) FROM sgtca.eventos_auditoria'); list8(coord, {camp: campA, projeto: projetos[1]});
  assert.equal(query('SELECT count(*) FROM sgtca.eventos_auditoria'), before);
 });

 await check('transferência posterior preserva a turma e o filtro do projeto já inscrito', () => {
  query(`UPDATE sgtca.vinculos_alunos_turmas SET fim_em=clock_timestamp()
   WHERE id_aluno=${lit(alunos[0])} AND fim_em IS NULL;
   INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma) VALUES(${lit(alunos[0])},${lit(klassB)});`);
  const anterior = list(coord, {camp: campA, q: 'Ana Júlia Prado', turma: klassA});
  assert.equal(anterior.itens[0]?.turma, '3º A');
  assert.equal(list(coord, {camp: campA, q: 'Ana Júlia Prado', turma: klassB}).total, 0);
 });

 await check('lista grande: 408 projetos respondem em uma chamada, paginados, com total e contagens corretos', () => {
  // carga sintética: 400 projetos a mais na campanha A
  query(`SET session_replication_role=replica;
   DO $$ DECLARE u uuid; ins uuid; pr uuid; i int; BEGIN
    FOR i IN 1..400 LOOP u:=gen_random_uuid(); ins:=gen_random_uuid(); pr:=gen_random_uuid();
     INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(u,'Aluno carga '||lpad(i::text,3,'0'),u||'@escola.example','aluno');
     INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_ciclo,id_etapa,id_professor)
      VALUES(ins,${lit(campA)},${lit(offerA)},u,gen_random_uuid(),${lit(cycle)},${lit(stage)},${lit(helena)});
     INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status,id_inscricao_campanha,id_ciclo,id_etapa)
      VALUES(pr,u,${lit(helena)},'Tema de carga sintético','em_producao',ins,${lit(cycle)},${lit(stage)});
    END LOOP; END $$;`);
  const t0 = Date.now(); const r = list(coord, {camp: campA, limite: 50, pagina: 3}); const ms = Date.now() - t0;
  assert.equal(r.total, 408); assert.equal(r.itens.length, 50); assert.equal(r.contagens.todas, 408); assert.ok(ms < 8000, 'demorou ' + ms + ' ms');
 });
}
main().then(() => {report.ok = true;}).catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 try {query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');} catch { /* banco descartável */ }
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, stage: report.stage}));
});
