'use strict';
// Harness SQL sintético isolado para a migração 101 (F4-A: busca de pessoas e trabalhos na paleta de comandos).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1, porta 55432 ou SGTCA_TEST_PG_PORT). Sem dotenv,
// sem serviço remoto, sem dados reais. Além dos casos por perfil (positivos e negativos), compara cada resultado com o que
// as telas devolvem para a mesma conta e o mesmo texto (Orientandos, Projetos da coordenação, Contas).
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
const report = {database, scope: 'synthetic-local-postgresql-palette-search', checks: [], migrations: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;${id ? `SELECT set_config('sgtca.actor_id',${lit(id)},true);` : ''}SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const json = (id, sql) => JSON.parse(query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1));
function denied(id, sql, marker) {const r = raw(rt(id, sql)); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
function fails(id, sql) {return raw(rt(id, sql)).code !== 0;}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(nome, role, grant, scope, ativo = true) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)},true);` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(id)},${lit(grant)},${lit(scope ? 'campanha' : 'global')},${scope ? lit(scope) : 'NULL'},'Concessão sintética de teste.');` : '') +
  (ativo ? '' : `SET session_replication_role=replica;UPDATE public.usuarios SET ativo=false WHERE id=${lit(id)};SET session_replication_role=origin;`));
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
 assert.ok(migrations.includes('202611220101_palette_search.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 // ───── dados sintéticos (mesmo desenho do ensaio da 086) ─────
 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), klassA = randomUUID(), klassB = randomUUID();
 const campA = randomUUID(), campB = randomUUID(), offerA = randomUUID(), offerA2 = randomUUID(), offerB = randomUUID();
 const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const coordB = person('Coordenação Só B', 'professor', 'coordenacao', campB);
 const helena = person('Helena Brandão', 'professor', 'professor_orientador');
 const renato = person('Renato Vasques', 'professor', 'professor_orientador');
 const sec = person('Secretaria Sintética', 'admin', 'secretaria');
 const semFuncao = person('Sem Função', 'professor', null);
 const avaliador = person('Avaliadora Externa', 'avaliador', null);
 const nomes = ['Ana Júlia Prado', 'Bruno Lima', 'Carla Nogueira', 'Davi Sampaio', 'Elisa Monteiro', 'Fábio Reis', 'Gabriela Dias', 'Heitor Alves'];
 const alunos = nomes.map(n => person(n, 'aluno', 'aluno'));
 const outroAluno = person('Bruna Da Campanha B', 'aluno', 'aluno');
 const desativado = person('Bruno Desativado', 'aluno', 'aluno', null, false);
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F4A'))},'Unidade F4-A');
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
 const enroll = (s, camp, offer) => json(s, `SELECT sgtca.inscrever_em_campanha(${lit(camp)},${lit(offer)},${lit(randomUUID())})`).id_projeto;
 // Alunos 0–3 com Helena e 4–7 com Renato (campanha A); a aluna da campanha B com Helena.
 const projetos = alunos.map((s, i) => enroll(s, campA, i < 4 ? offerA : offerA2));
 const pB = enroll(outroAluno, campB, offerB);
 const sql = ['SET session_replication_role=replica;'];
 projetos.forEach((p, i) => sql.push(`UPDATE public.projetos_tca SET status=${lit(i % 2 ? 'em_producao' : 'inscrito')}::public.status_projeto,tema_proposto=${lit(`Tema sintético número ${i} sobre a água`)} WHERE id=${lit(p)};`));
 query(sql.join('\n'));
 const nomeDe = new Map([...alunos.map((a, i) => [projetos[i], nomes[i]]), [pB, 'Bruna Da Campanha B']]);

 const busca = (actor, q, limite = 20) => json(actor, `SELECT sgtca.buscar_paleta(${lit(q)},${limite})`);
 const tipos = r => [...new Set(r.itens.map(i => i.tipo))].sort();
 const ids = (r, tipo) => r.itens.filter(i => !tipo || i.tipo === tipo).map(i => i.id).sort();
 const eventos = () => query('SELECT count(*) FROM sgtca.eventos_auditoria');

 // O que cada TELA mostra para a conta, filtrado pelo mesmo texto (fonte de verdade da equivalência).
 const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
 function telaOrientandos(actor, q) {
  if (fails(actor, 'SELECT count(*) FROM sgtca.listar_projetos_orientados(50,NULL)')) return [];
  const out = query(rt(actor, `SELECT id_projeto||'|'||COALESCE(aluno_nome,'')||'|'||COALESCE(tema,'') FROM sgtca.listar_projetos_orientados(50,NULL)`))
   .split(/\r?\n/).filter(l => /^[0-9a-f-]{36}\|/.test(l)).map(l => l.split('|'));
  return out.filter(([, nome, tema]) => norm(`${nome} ${tema}`).includes(norm(q))).map(([id]) => id).sort();
 }
 function telaProjetos(actor, q) {
  const primeira = (() => { try { return json(actor, `SELECT sgtca.listar_projetos_coordenacao(NULL,'',NULL,NULL,NULL,1,1)`); } catch { return null; } })();
  if (!primeira) return [];
  return primeira.campanhas.flatMap(c => json(actor, `SELECT sgtca.listar_projetos_coordenacao(${lit(c.id)},${lit(q)},NULL,NULL,NULL,1,50)`).itens.map(i => i.id_projeto)).sort();
 }
 function telaContas(actor, q) {
  try { return json(actor, `SELECT sgtca.listar_contas_091(${lit(q)},NULL,NULL,1,50)`).contas.map(c => c.id).sort(); } catch { return []; }
 }

 await check('grants: só sgtca_api executa; dono sgtca_owner; SECURITY DEFINER com search_path fixo; nenhum evento gravado', () => {
  const f = 'sgtca.buscar_paleta(text,integer)';
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role);
  assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp');
  const antes = eventos();
  for (const a of [coord, helena, sec, alunos[0]]) busca(a, 'bru');
  assert.equal(eventos(), antes);
 });

 await check('aluno: nunca acha outro aluno, projeto nem conta (nem a si mesmo, nem o orientador)', () => {
  for (const q of ['bruno', 'Ana Júlia', 'helena', 'sintético', 'escola.example', 'campanha', 'renato']) {
   const r = busca(alunos[0], q); assert.deepEqual(r, {itens: [], mais: false}, q);
  }
  assert.deepEqual(busca(outroAluno, 'Bruno').itens, []);
 });

 await check('orientador: acha os próprios orientandos (nome ou tema, sem acento) e nunca os de outro orientador', () => {
  const r = busca(helena, 'bruno lima');
  assert.deepEqual(r.itens.map(i => [i.tipo, i.id, i.rotulo]), [['orientando', projetos[1], 'Bruno Lima']]);
  assert.match(r.itens[0].detalhe, /Tema sintético número 1/);
  assert.deepEqual(busca(helena, 'JULIA').itens.map(i => i.id), [projetos[0]]);
  assert.deepEqual(busca(helena, 'numero 2 sobre').itens.map(i => i.id), [projetos[2]]);
  assert.deepEqual(busca(helena, 'Bruna').itens.map(i => i.id), [pB], 'orientanda de outra campanha também é dela');
  // Negativos: alunos do Renato, contas, projetos fora da orientação.
  for (const q of ['fabio', 'Elisa', 'Heitor', 'número 5', 'Renato', 'escola.example', 'Secretaria']) assert.deepEqual(busca(helena, q).itens, [], q);
  assert.deepEqual(busca(renato, 'fabio').itens.map(i => i.id), [projetos[5]]);
  for (const q of ['bruno', 'julia', 'Bruna', 'número 1 sobre']) assert.deepEqual(busca(renato, q).itens, [], q);
  assert.deepEqual(tipos(busca(helena, 'sintético')), ['orientando']);
 });

 await check('orientador: aluno desativado não é achado pelo nome (a tela não o mostra); o tema ainda acha, sem nome', () => {
  query(`SET session_replication_role=replica;UPDATE public.usuarios SET ativo=false WHERE id=${lit(alunos[3])};SET session_replication_role=origin;`);
  try {
   assert.deepEqual(busca(helena, 'Davi').itens, []);
   const r = busca(helena, 'número 3 sobre');
   assert.deepEqual(r.itens.map(i => [i.id, i.rotulo]), [[projetos[3], 'Projeto sem aluno ativo']]);
  } finally { query(`SET session_replication_role=replica;UPDATE public.usuarios SET ativo=true WHERE id=${lit(alunos[3])};SET session_replication_role=origin;`); }
 });

 await check('coordenação: acha os projetos das campanhas que coordena (com a campanha) e não as contas', () => {
  const r = busca(coord, 'sintético');
  assert.deepEqual(tipos(r), ['projeto']);
  assert.deepEqual(ids(r), [...projetos].sort(), 'a aluna da campanha B não tem tema e não casa');
  const bruno = busca(coord, 'bruno lima').itens;
  assert.deepEqual(bruno.map(i => [i.tipo, i.id, i.rotulo, i.campanha]), [['projeto', projetos[1], 'Bruno Lima', campA]]);
  assert.match(bruno[0].detalhe, /Orientação: Profa\. Helena · Campanha Ágora/);
  assert.equal(busca(coord, 'renato').itens.length, 4, 'pelo nome do orientador, como a tela');
  for (const q of ['Secretaria', 'Sem Função', 'escola.example', 'Avaliadora', 'Bruno Desativado']) assert.deepEqual(busca(coord, q).itens, [], q);
  assert.ok(!JSON.stringify(r).includes('@'), 'nenhum e-mail sai no grupo de projetos');
 });

 await check('coordenação de uma campanha só: não acha projeto de outra campanha', () => {
  assert.deepEqual(ids(busca(coordB, 'sintético')), [], 'os projetos da A têm tema; a B não tem tema e não casa');
  assert.deepEqual(busca(coordB, 'Bruna').itens.map(i => [i.tipo, i.id, i.campanha]), [['projeto', pB, campB]]);
  for (const q of ['bruno', 'julia', 'fabio', 'renato']) assert.deepEqual(busca(coordB, q).itens, [], q);
 });

 await check('secretaria: acha contas (e-mail mascarado, tipo, desativada), nunca projetos', () => {
  const r = busca(sec, 'bruno');
  assert.deepEqual(tipos(r), ['conta']);
  assert.deepEqual(ids(r), [alunos[1], desativado].sort());
  const des = r.itens.find(i => i.id === desativado);
  assert.match(des.detalhe, /^Estudante · Desativada · p[0-9a-f]\*\*\*@escola\.example$/);
  assert.ok(r.itens.every(i => /^.{2}\*\*\*@escola\.example$/.test(i.detalhe.split(' · ').at(-1))), 'e-mail sempre mascarado');
  assert.ok(!JSON.stringify(r).match(/p[0-9a-f]{8}@/), 'nenhum e-mail inteiro');
  assert.deepEqual(busca(sec, 'sintético').itens.filter(i => i.tipo !== 'conta'), [], 'tema de projeto não aparece');
  assert.deepEqual(tipos(busca(sec, 'Helena')), ['conta']);
 });

 await check('sem função, avaliador de banca, sem sessão e conta desativada: nada ou recusa', () => {
  for (const a of [semFuncao, avaliador]) for (const q of ['bruno', 'helena', 'sintético', 'escola.example']) assert.deepEqual(busca(a, q), {itens: [], mais: false}, q);
  denied(null, `SELECT sgtca.buscar_paleta('bruno',8)`, /SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO|SGTCA_ATOR_NAO_AUTORIZADO/);
  denied(randomUUID(), `SELECT sgtca.buscar_paleta('bruno',8)`, /SGTCA_ATOR/);
  denied(desativado, `SELECT sgtca.buscar_paleta('bruno',8)`, /SGTCA_ATOR/);
 });

 await check('contra enumeração: mínimo de 3 caracteres normalizados, máximo de 80, limite de 1 a 20 e "mais" sem contagem', () => {
  for (const q of ['', '  ', 'br', ' b r ', 'a  b', 'á', null, 'x'.repeat(81), 'abc\u0001'])
   denied(coord, `SELECT sgtca.buscar_paleta(${lit(q)},8)`, /BUSCA_TEXTO_INVALIDO/);
  for (const l of [0, 21, -1, 'NULL']) denied(coord, `SELECT sgtca.buscar_paleta('bruno',${l})`, /BUSCA_LIMITE_INVALIDO/);
  const r = busca(coord, 'sintético', 3);
  assert.equal(r.itens.length, 3); assert.equal(r.mais, true); assert.deepEqual(Object.keys(r).sort(), ['itens', 'mais']);
  const todos = busca(coord, 'sintético', 20); assert.equal(todos.itens.length, 8); assert.equal(todos.mais, false);
  const s = busca(sec, 'escola.example', 2); assert.equal(s.itens.length, 2); assert.equal(s.mais, true);
  assert.deepEqual(busca(sec, '%%%').itens, [], 'curinga do LIKE é texto');
  assert.deepEqual(busca(sec, '___').itens, [], 'curinga do LIKE é texto');
 });

 await check('quem tem duas funções recebe os dois grupos, sem repetir o mesmo projeto', () => {
  query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(helena)},'coordenacao','campanha',${lit(campA)},'Concessão sintética de teste.');`);
  const r = busca(helena, 'sintético');
  assert.deepEqual(ids(r, 'orientando'), [projetos[0], projetos[1], projetos[2], projetos[3]].sort());
  assert.deepEqual(ids(r, 'projeto'), projetos.slice(4).sort(), 'os da coordenação, sem os que já vieram como orientandos');
  assert.equal(new Set(r.itens.map(i => i.id)).size, r.itens.length);
  assert.equal(r.itens.findIndex(i => i.tipo === 'projeto') > r.itens.findLastIndex(i => i.tipo === 'orientando'), true, 'orientandos primeiro');
 });

 await check('equivalência com as telas: para cada conta e cada texto, a busca devolve exatamente o que a tela mostra', () => {
  const contas = [coord, coordB, helena, renato, sec, semFuncao, avaliador, ...alunos, outroAluno];
  const textos = ['bru', 'bruno', 'julia', 'Júlia', 'sintético', 'numero 4', 'helena', 'renato', 'escola.example', 'ana', 'campanha', 'reis', 'xyz'];
  let casos = 0, divergencias = [];
  for (const a of contas) for (const q of textos) {
   const r = busca(a, q, 20); assert.equal(r.mais, false, 'teto não atingido neste ensaio');
   const orient = telaOrientandos(a, q), proj = telaProjetos(a, q).filter(id => !orient.includes(id)), contasTela = telaContas(a, q);
   const esperado = {orientando: orient, projeto: proj, conta: contasTela}, obtido = {orientando: ids(r, 'orientando'), projeto: ids(r, 'projeto'), conta: ids(r, 'conta')};
   if (JSON.stringify(esperado) !== JSON.stringify(obtido)) divergencias.push({a, q, esperado, obtido});
   casos++;
  }
  report.equivalencia = {casos, divergencias: divergencias.length};
  assert.deepEqual(divergencias, []);
  console.log(`  ${casos} casos, 0 divergências`);
 });

 await check('custo: 400 projetos a mais na campanha A (todos da Helena); coordenação e orientador respondem a tempo, no teto', () => {
  query(`SET session_replication_role=replica;
   DO $$ DECLARE u uuid; ins uuid; pr uuid; i int; BEGIN
    FOR i IN 1..400 LOOP u:=gen_random_uuid(); ins:=gen_random_uuid(); pr:=gen_random_uuid();
     INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(u,'Aluno carga '||lpad(i::text,3,'0'),u||'@escola.example','aluno');
     INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_ciclo,id_etapa,id_professor)
      VALUES(ins,${lit(campA)},${lit(offerA)},u,gen_random_uuid(),${lit(cycle)},${lit(stage)},${lit(helena)});
     INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status,id_inscricao_campanha,id_ciclo,id_etapa)
      VALUES(pr,u,${lit(helena)},'Tema de carga sintético','em_producao',ins,${lit(cycle)},${lit(stage)});
    END LOOP; END $$;`);
  const tempos = {};
  for (const [nome, a, q] of [['coordenacao', coord, 'carga'], ['orientador', helena, 'carga'], ['orientador_sem_achado', helena, 'zzzz'], ['secretaria', sec, 'carga']]) {
   const t0 = Date.now(); const r = busca(a, q, 8); tempos[nome] = Date.now() - t0;
   if (q === 'carga') { assert.equal(r.itens.length, 8, nome); assert.equal(r.mais, true, nome); } else assert.equal(r.itens.length, 0);
   assert.ok(tempos[nome] < 8000, `${nome} demorou ${tempos[nome]} ms`);
  }
  report.tempos = tempos; console.log('  tempos (ms, com o custo do processo do cliente): ' + JSON.stringify(tempos));
 });
}

main().then(() => {report.ok = true;}).catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 try {query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');} catch { /* banco descartável */ }
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, equivalencia: report.equivalencia, version: report.version, stage: report.stage}));
});
