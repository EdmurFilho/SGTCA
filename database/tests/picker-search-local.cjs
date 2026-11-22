'use strict';
// Harness SQL sintético isolado para a migração 082 (F2-A: buscas do seletor .picker).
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
const report = {database, scope: 'synthetic-local-postgresql-picker-search', checks: [], migrations: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;${id ? `SELECT set_config('sgtca.actor_id',${lit(id)},true);` : ''}SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const json = (id, sql) => JSON.parse(query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1));
function denied(id, sql, marker) {const r = raw(rt(id, sql)); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(nome, role, grant, scope, ativo = true) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)},${ativo});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(id)},${lit(grant)},${lit(scope ? 'campanha' : 'global')},${scope ? lit(scope) : 'NULL'},'Concessão sintética F2-A');` : ''));
 return id;
}

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611180082_picker_search.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), cycle2 = randomUUID(), klass = randomUUID();
 const campA = randomUUID(), campB = randomUUID(), offerA = randomUUID();
 const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const coordB = person('Coordenação Só B', 'professor', 'coordenacao', campB);
 const helena = person('Helena Brandão', 'professor', 'professor_orientador');
 const helder = person('Hélder Matos', 'professor', 'professor_orientador');
 const inactive = person('Helena Inativa', 'professor', 'professor_orientador', null, false);
 const semFuncao = person('Heloísa Sem Função', 'professor', null);
 const sec = person('Secretaria Sintética', 'admin', 'secretaria');
 const auditor = person('Auditoria Sintética', 'admin', 'auditoria');
 const ana = person('Ana Júlia Prado', 'aluno', 'aluno'), anaB = person('Anabela Souza', 'aluno', 'aluno'), bruno = person('Bruno Lima', 'aluno', 'aluno');
 for (let i = 0; i < 23; i++) person(`Professor Teto ${String(i).padStart(2, '0')}`, 'professor', 'professor_orientador');
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F2A'))},'Unidade F2-A');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(code('CIC'))},'Ciclo Letivo 2026','2026-01-01','2027-12-31'),
   (${lit(cycle2)},${lit(code('OUT'))},'Ciclo Outro','2025-01-01','2025-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'T1','3º A');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
   (${lit(campA)},${lit(cycle)},${lit(code('A'))},'Campanha Ágora','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day'),
   (${lit(campB)},${lit(cycle)},${lit(code('B'))},'Campanha B','rascunho',NULL,NULL);
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
   (${lit(offerA)},${lit(campA)},${lit(stage)},${lit(helena)},'Profa. Helena',10,0);
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campA)},${lit(klass)});`);
 for (const s of [ana, anaB]) query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(klass)},clock_timestamp()-interval '2 days')`);
 const enroll = s => json(s, `SELECT sgtca.inscrever_em_campanha(${lit(campA)},${lit(offerA)},${lit(randomUUID())})`).id_projeto;
 const pAna = enroll(ana), pAnaB = enroll(anaB);
 const profs = (actor, camp, q) => json(actor, `SELECT sgtca.buscar_professores_oferta(${lit(camp)},${lit(q)})`);
 const studs = (actor, cyc, q) => json(actor, `SELECT sgtca.buscar_alunos_ciclo(${lit(cyc)},${lit(q)})`);
 const projs = (actor, camp, q) => json(actor, `SELECT sgtca.buscar_projetos_excecao(${lit(camp)},${lit(q)})`);
 const cycles = (actor, q) => json(actor, `SELECT sgtca.buscar_ciclos(${lit(q)})`);
 const records = (actor, q) => json(actor, `SELECT sgtca.buscar_registros_auditoria(${lit(q)})`);

 await check('grants: só sgtca_api executa as buscas; auxiliares fechadas; dono sgtca_owner; nenhum evento gravado', () => {
  const fns = ['sgtca.buscar_professores_oferta(uuid,text)', 'sgtca.buscar_alunos_ciclo(uuid,text)', 'sgtca.buscar_projetos_excecao(uuid,text)', 'sgtca.buscar_ciclos(text)', 'sgtca.buscar_registros_auditoria(text)'];
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   for (const f of fns) assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + ' ' + f);
   for (const f of ['sgtca._texto_busca_082(text)', 'sgtca._email_mascarado_082(text)', 'sgtca._exigir_texto_busca_082(text,integer)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), 'f', role + ' ' + f);
  }
  for (const f of fns) {
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp');
  }
 });

 await check('professores: coordenação acha por parte do nome, sem acento nos dois sentidos; só ativos com orientação; e-mail mascarado', () => {
  const before = query('SELECT count(*) FROM sgtca.eventos_auditoria');
  for (const q of ['hel', 'HEL', 'hél', '  Hel  ']) {
   const r = profs(coord, campB, q);
   assert.deepEqual(r.itens.map(i => i.rotulo), ['Hélder Matos', 'Helena Brandão'], q);
   assert.equal(r.mais, false);
  }
  const r = profs(coord, campB, 'helder');
  assert.deepEqual(r.itens.map(i => i.id), [helder]);
  assert.deepEqual(Object.keys(r.itens[0]).sort(), ['detalhe', 'id', 'rotulo']);
  assert.match(r.itens[0].detalhe, /^p[0-9a-f]\*\*\*@escola\.example$/);
  assert.ok(!JSON.stringify(profs(coord, campB, 'helo')).includes(semFuncao), 'sem função de orientação não aparece');
  assert.ok(!JSON.stringify(profs(coord, campB, 'inativa')).includes(inactive), 'conta inativa não aparece');
  assert.equal(query('SELECT count(*) FROM sgtca.eventos_auditoria'), before, 'busca não grava evento');
 });

 await check('teto de 20 resultados com "mais"; texto curto, vazio, nulo ou longo é recusado', () => {
  const r = profs(coord, campB, 'teto');
  assert.equal(r.itens.length, 20); assert.equal(r.mais, true);
  assert.equal(r.itens[0].rotulo, 'Professor Teto 00');
  for (const bad of ['h', ' ', '', 'x'.repeat(81)]) denied(coord, `SELECT sgtca.buscar_professores_oferta(${lit(campB)},${lit(bad)})`, /BUSCA_TEXTO_INVALIDO/);
  denied(coord, `SELECT sgtca.buscar_professores_oferta(${lit(campB)},NULL)`, /BUSCA_TEXTO_INVALIDO/);
  denied(coord, `SELECT sgtca.buscar_registros_auditoria('a')`, /BUSCA_TEXTO_INVALIDO/);
  assert.equal(profs(coord, campB, 'x'.repeat(80)).itens.length, 0);
 });

 await check('professores: aluno, orientador, secretaria, auditoria, coordenação de outra campanha e sem ator são negados', () => {
  for (const actor of [ana, helena, sec, auditor]) denied(actor, `SELECT sgtca.buscar_professores_oferta(${lit(campB)},'hel')`, /SGTCA_ACESSO_NEGADO|SGTCA_ATOR/);
  denied(coordB, `SELECT sgtca.buscar_professores_oferta(${lit(campA)},'hel')`, /SGTCA_ACESSO_NEGADO/);
  assert.equal(profs(coordB, campB, 'hel').itens.length, 2, 'coordenação da própria campanha busca');
  denied(null, `SELECT sgtca.buscar_professores_oferta(${lit(campB)},'hel')`, /SGTCA_ATOR/);
  denied(coord, `SELECT sgtca.buscar_professores_oferta(${lit(randomUUID())},'hel')`, /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  // Campanha aberta: a criação da oferta exige "campanhas.intervir"; a busca também (coordenação tem as duas).
  assert.equal(profs(coord, campA, 'hel').itens.length, 2);
 });

 await check('alunos do ciclo: só quem pode se inscrever no ciclo; turma vigente no detalhe; negados os demais perfis', () => {
  const r = studs(coord, cycle, 'ana');
  assert.deepEqual(r.itens.map(i => i.rotulo), ['Ana Júlia Prado', 'Anabela Souza']);
  assert.match(r.itens[0].detalhe, /^3º A · p[0-9a-f]\*\*\*@escola\.example$/);
  assert.match(studs(coord, cycle, 'bruno').itens[0].detalhe, /^Sem turma neste ciclo · /);
  assert.equal(studs(coord, cycle, 'helena').itens.length, 0, 'professor não aparece como aluno');
  assert.equal(studs(coord, cycle, 'julia').itens[0].id, ana, 'sem acento');
  for (const actor of [ana, helena, sec, auditor, coordB]) denied(actor, `SELECT sgtca.buscar_alunos_ciclo(${lit(cycle)},'ana')`, /SGTCA_ACESSO_NEGADO/);
  denied(null, `SELECT sgtca.buscar_alunos_ciclo(${lit(cycle)},'ana')`, /SGTCA_ATOR/);
 });

 await check('projetos da exceção: sem lote nada; com lote só os de fora do lote; devolve o aluno; negados os demais perfis', () => {
  assert.deepEqual(projs(coord, campA, 'ana'), {itens: [], mais: false});
  query(`SET session_replication_role=replica;UPDATE sgtca.campanhas_academicas SET estado='encerrada',encerra_em=clock_timestamp()-interval '1 minute' WHERE id=${lit(campA)};
   INSERT INTO sgtca.liberacoes_producao_campanha(id_campanha,confirmada_por,confirmada_em,requisicao,quantidade,quantidade_esperada,projetos)
    VALUES(${lit(campA)},${lit(coord)},clock_timestamp()-interval '1 hour',${lit(randomUUID())},1,1,ARRAY[${lit(pAna)}]::uuid[]);`);
  const r = projs(coord, campA, 'ANA');
  assert.deepEqual(r.itens, [{id: pAnaB, rotulo: 'Anabela Souza', detalhe: 'Orientação: Profa. Helena', aluno: {id: anaB, nome: 'Anabela Souza'}}]);
  for (const actor of [ana, helena, sec, auditor, coordB]) denied(actor, `SELECT sgtca.buscar_projetos_excecao(${lit(campA)},'ana')`, /SGTCA_ACESSO_NEGADO/);
 });

 await check('ciclos: lista vazia permitida, filtra sem acento; quem não gerencia campanha em nenhum ciclo é negado', () => {
  const all = cycles(coord, '');
  assert.deepEqual(all.itens.filter(i => [cycle, cycle2].includes(i.id)).map(i => i.rotulo), ['Ciclo Letivo 2026', 'Ciclo Outro']);
  assert.match(all.itens.find(i => i.id === cycle).detalhe, / · 01\/01\/2026 a 31\/12\/2027$/);
  assert.deepEqual(cycles(coord, 'létivo').itens.map(i => i.id), [cycle]);
  for (const actor of [ana, helena, sec, auditor, coordB]) denied(actor, `SELECT sgtca.buscar_ciclos('')`, /SGTCA_ACESSO_NEGADO/);
 });

 await check('auditoria: contas, projetos e campanhas para quem consulta a auditoria; negada para coordenação e demais', () => {
  const r = records(auditor, 'ana');
  const tipos = r.itens.map(i => i.tipo);
  assert.deepEqual(tipos.slice(0, 2), ['conta', 'conta']);
  assert.ok(r.itens.some(i => i.tipo === 'projeto' && i.id === pAna && i.rotulo === 'Projeto de Ana Júlia Prado'));
  assert.deepEqual(records(auditor, 'agora').itens.map(i => [i.tipo, i.id]), [['campanha', campA]]);
  assert.match(r.itens[0].detalhe, /^Conta · p[0-9a-f]\*\*\*@escola\.example$/);
  for (const actor of [coord, ana, helena, sec]) denied(actor, `SELECT sgtca.buscar_registros_auditoria('ana')`, /SGTCA_ACESSO_NEGADO/);
  assert.equal(records(auditor, 'teto').itens.length, 20); assert.equal(records(auditor, 'teto').mais, true);
 });
}
main().then(() => {report.ok = true;}).catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 try {query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');} catch { /* banco descartável */ }
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, stage: report.stage}));
});
