'use strict';
// Harness SQL sintético isolado para a migração 075 (F1-J: lista de conferência antes do envio da versão).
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
const report = {database, scope: 'synthetic-local-postgresql-campaign-checklist', checks: [], migrations: [], limitations: [
 'Dados sintéticos; inspeção do documento simulada pelas RPCs do worker; sem Auth/Storage remotos.',
 'Status em_producao do projeto ajustado como fixture (session_replication_role=replica).'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const arr = ids => `ARRAY[${ids.map(lit).join(',')}]::uuid[]`;
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(id)},true);SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const value = (id, sql) => query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1);
const json = (id, sql) => JSON.parse(value(id, sql));
function denied(id, sql, marker) {const r = raw(rt(id, sql)); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(role, grant, scope) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit('Pessoa ' + id.slice(0, 6))},${lit(id + '@example.test')},${lit(role)});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(id)},${lit(grant)},${lit(scope ? 'campanha' : 'global')},${scope ? lit(scope) : 'NULL'},'Concessão sintética F1-J');` : ''));
 return id;
}
const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const worker = sql => 'BEGIN;SET LOCAL ROLE sgtca_document_worker;' + sql + ';COMMIT;';
function ready(student, project) {
 const p = json(student, `SELECT row_to_json(t) FROM sgtca.reservar_tentativa_documento(${lit(project)},${lit(randomUUID())},'versao.pdf','application/pdf',32,${lit(hash())}) t`);
 json(student, `SELECT sgtca.concluir_recebimento_tentativa(${lit(project)},${lit(p.id)},${lit(p.requisicao_upload)})`);
 const c = JSON.parse(query(worker('SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v2() t')));
 assert.equal(c.id_tentativa, p.id);
 query(worker(`SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(p.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`));
 return p;
}
const oldConfirm = (project, id, req = randomUUID(), rev = 3) => `SELECT sgtca.confirmar_tentativa_documento(${lit(project)},${lit(id)},${lit(req)},${rev})`;
const confirm = (project, id, items, req = randomUUID(), rev = 3) => `SELECT sgtca.confirmar_tentativa_conferida(${lit(project)},${lit(id)},${lit(req)},${rev},${items === null ? 'NULL' : arr(items)})`;
const count = (t, where = 'true') => Number(query(`SELECT count(*) FROM ${t} WHERE ${where}`));
const state = id => query(`SELECT estado FROM sgtca.tentativas_documento WHERE id=${lit(id)}`);

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611170075_campaign_checklist.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), klass = randomUUID();
 const campA = randomUUID(), campB = randomUUID(), offerA = randomUUID(), offerB = randomUUID();
 const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
 const coord = person('professor', 'coordenacao');
 const coordB = person('professor', 'coordenacao', campB);          // coordenação só da campanha B
 const advisor = person('professor', 'professor_orientador');
 const evaluator = person('professor', 'avaliador');
 const sec = person('admin', 'secretaria');
 const s1 = person('aluno', 'aluno'), s2 = person('aluno', 'aluno'), s3 = person('aluno', 'aluno');
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F1J'))},'Unidade F1-J');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(code('F1J'))},'Ciclo F1-J','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'T1','3º A');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
   (${lit(campA)},${lit(cycle)},${lit(code('A'))},'Campanha A','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day'),
   (${lit(campB)},${lit(cycle)},${lit(code('B'))},'Campanha B','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
   (${lit(offerA)},${lit(campA)},${lit(stage)},${lit(advisor)},'Profa. Fictícia',10,0),(${lit(offerB)},${lit(campB)},${lit(stage)},${lit(advisor)},'Profa. Fictícia',10,0);
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campA)},${lit(klass)}),(${lit(campB)},${lit(klass)});`);
 for (const s of [s1, s2, s3]) query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(klass)},clock_timestamp()-interval '2 days')`);
 const enroll = (s, c, o) => json(s, `SELECT sgtca.inscrever_em_campanha(${lit(c)},${lit(o)},${lit(randomUUID())})`).id_projeto;
 const p1 = enroll(s1, campA, offerA), p2 = enroll(s2, campA, offerA), p3 = enroll(s3, campB, offerB);
 query(`SET session_replication_role=replica;UPDATE public.projetos_tca SET status='em_producao',tema_proposto='Tema sintético da F1-J' WHERE id IN (${[p1, p2, p3].map(lit).join(',')})`);
 const legacy = query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE LIMIT 1');

 await check('catálogo: RLS forçada, nenhuma tabela aberta, funções só para sgtca_api', () => {
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   for (const t of ['itens_conferencia_campanha', 'conferencias_versao'])
    assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.${t}','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')`), 'f');
   for (const f of ['sgtca.confirmar_tentativa_documento(uuid,uuid,uuid,integer)', 'sgtca.confirmar_tentativa_conferida(uuid,uuid,uuid,integer,uuid[])',
    'sgtca.criar_item_conferencia(uuid,text)', 'sgtca.lista_conferencia_projeto(uuid)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + ' ' + f);
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._campanha_projeto_075(uuid)','EXECUTE')`), 'f');
  }
  assert.equal(query("SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class WHERE oid IN ('sgtca.itens_conferencia_campanha'::regclass,'sgtca.conferencias_versao'::regclass)"), 't');
  assert.equal(query("SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='sgtca.confirmar_tentativa_documento(uuid,uuid,uuid,integer)'::regprocedure"), 'sgtca_owner');
 });

 await check('campanha sem itens: confirmação antiga e nova funcionam como antes e não gravam registro', () => {
  assert.deepEqual(json(s1, `SELECT sgtca.lista_conferencia_projeto(${lit(p1)})`).itens, []);
  const a = ready(s1, p1); const req = randomUUID();
  const r = json(s1, oldConfirm(p1, a.id, req));
  assert.equal(r.tentativa.estado, 'confirmada'); assert.equal(r.tentativa.versao_confirmada.numero_versao, 1); assert.equal(r.replay, false);
  assert.equal(json(s1, oldConfirm(p1, a.id, req)).replay, true);
  const b = ready(s1, p1);
  assert.equal(json(s1, confirm(p1, b.id, [])).tentativa.versao_confirmada.numero_versao, 2);
  const c = ready(s1, p1);
  assert.equal(json(s1, confirm(p1, c.id, null)).tentativa.estado, 'confirmada');
  assert.equal(count('sgtca.conferencias_versao'), 0);
  assert.equal(count('sgtca.eventos_auditoria', `acao='documento.preparacao_confirmar'`), 3);
 });

 let items;
 await check('coordenação cria, edita (id novo), reordena e remove; limites de quantidade e tamanho', () => {
  for (const t of ['Formatação ABNT conferida', 'Referências completas', 'Resumo revisado']) items = json(coord, `SELECT sgtca.criar_item_conferencia(${lit(campA)},${lit(t)})`).itens;
  assert.deepEqual(items.map(i => [i.ordem, i.texto]), [[1, 'Formatação ABNT conferida'], [2, 'Referências completas'], [3, 'Resumo revisado']]);
  const old = items[1].id;
  items = json(coord, `SELECT sgtca.alterar_item_conferencia(${lit(campA)},${lit(old)},'  Referências   completas e no padrão ')`).itens;
  assert.equal(items[1].texto, 'Referências completas e no padrão'); assert.notEqual(items[1].id, old); assert.equal(items[1].ordem, 2);
  items = json(coord, `SELECT sgtca.ordenar_itens_conferencia(${lit(campA)},${arr([items[2].id, items[0].id, items[1].id])})`).itens;
  assert.deepEqual(items.map(i => i.texto), ['Resumo revisado', 'Formatação ABNT conferida', 'Referências completas e no padrão']);
  denied(coord, `SELECT sgtca.ordenar_itens_conferencia(${lit(campA)},${arr([items[0].id, items[1].id])})`, /CONFERENCIA_LISTA_MUDOU/);
  denied(coord, `SELECT sgtca.ordenar_itens_conferencia(${lit(campA)},${arr([items[0].id, items[0].id, items[1].id])})`, /CONFERENCIA_ORDEM_INVALIDA/);
  denied(coord, `SELECT sgtca.ordenar_itens_conferencia(${lit(campA)},${arr([items[0].id, items[1].id, randomUUID()])})`, /CONFERENCIA_LISTA_MUDOU/);
  for (const bad of ['x'.repeat(121), 'ab', '   ', 'linha\u0001ruim'])
   denied(coord, `SELECT sgtca.criar_item_conferencia(${lit(campA)},${lit(bad)})`, /CONFERENCIA_TEXTO_INVALIDO/);
  denied(coord, `SELECT sgtca.criar_item_conferencia(${lit(campA)},NULL)`, /CONFERENCIA_TEXTO_INVALIDO/);
  // 120 caracteres é aceito; até 8 itens; o 9º é recusado.
  let tmp = json(coord, `SELECT sgtca.criar_item_conferencia(${lit(campA)},${lit('y'.repeat(120))})`).itens;
  assert.equal(tmp.length, 4);
  for (let i = 5; i <= 8; i++) tmp = json(coord, `SELECT sgtca.criar_item_conferencia(${lit(campA)},${lit('Item extra ' + i)})`).itens;
  assert.equal(tmp.length, 8);
  denied(coord, `SELECT sgtca.criar_item_conferencia(${lit(campA)},'Nono item')`, /CONFERENCIA_LIMITE/);
  assert.equal(count('sgtca.itens_conferencia_campanha', `id_campanha=${lit(campA)}`), 8);
  // Remover renumera sem buracos; volta a 3 itens.
  for (const extra of tmp.slice(3).reverse()) tmp = json(coord, `SELECT sgtca.remover_item_conferencia(${lit(campA)},${lit(extra.id)})`).itens;
  tmp = json(coord, `SELECT sgtca.remover_item_conferencia(${lit(campA)},${lit(items[0].id)})`).itens;
  assert.deepEqual(tmp.map(i => i.ordem), [1, 2]);
  items = json(coord, `SELECT sgtca.criar_item_conferencia(${lit(campA)},'Resumo revisado')`).itens;
  assert.deepEqual(items.map(i => i.ordem), [1, 2, 3]);
  denied(coord, `SELECT sgtca.remover_item_conferencia(${lit(campA)},${lit(randomUUID())})`, /CONFERENCIA_ITEM_NAO_ENCONTRADO/);
  assert.ok(count('sgtca.eventos_auditoria', `acao LIKE 'conferencia.%' AND id_recurso=${lit(campA)}`) >= 10);
 });

 await check('só quem gerencia a campanha: aluno, orientador, avaliador, secretaria e coordenação de outra campanha negados', () => {
  for (const who of [s1, advisor, evaluator, sec, coordB]) {
   denied(who, `SELECT sgtca.listar_conferencia_campanha(${lit(campA)})`, /SGTCA_ACESSO_NEGADO|SGTCA_ATOR/);
   denied(who, `SELECT sgtca.criar_item_conferencia(${lit(campA)},'Item indevido')`, /SGTCA_ACESSO_NEGADO|SGTCA_ATOR/);
   denied(who, `SELECT sgtca.remover_item_conferencia(${lit(campA)},${lit(items[0].id)})`, /SGTCA_ACESSO_NEGADO|SGTCA_ATOR/);
  }
  assert.equal(json(coordB, `SELECT sgtca.criar_item_conferencia(${lit(campB)},'Item da campanha B')`).itens.length, 1);
  denied(coord, `SELECT sgtca.listar_conferencia_campanha(${lit(legacy)})`, /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  denied(coord, `SELECT sgtca.listar_conferencia_campanha(${lit(randomUUID())})`, /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  const r = raw(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT sgtca.listar_conferencia_campanha(${lit(campA)});COMMIT;`);
  assert.notEqual(r.code, 0);   // sem ator
  for (const role of ['anon', 'authenticated', 'service_role']) {
   const x = raw(`BEGIN;SET LOCAL ROLE ${role};SELECT sgtca.criar_item_conferencia(${lit(campA)},'x y z');COMMIT;`);
   assert.notEqual(x.code, 0); assert.match(x.err, /permission denied/);
  }
  assert.equal(count('sgtca.itens_conferencia_campanha', `id_campanha=${lit(campA)}`), 3);
 });

 await check('aluno lê só a lista do próprio projeto; outro aluno, orientador e avaliador negados', () => {
  const l = json(s1, `SELECT sgtca.lista_conferencia_projeto(${lit(p1)})`);
  assert.deepEqual(l.itens.map(i => i.id), items.map(i => i.id));
  assert.deepEqual(Object.keys(l.itens[0]).sort(), ['id', 'ordem', 'texto']);
  for (const who of [s2, s3, advisor, evaluator, coord]) denied(who, `SELECT sgtca.lista_conferencia_projeto(${lit(p1)})`, /TENTATIVA_ACESSO_NEGADO|SGTCA_ATOR/);
 });

 let attempt;
 await check('com itens: antiga, nenhum, falta um, item inexistente e repetido são recusados sem criar versão', () => {
  attempt = ready(s1, p1);
  const before = [count('public.versoes_projeto'), count('sgtca.operacoes_tentativa_documento'), count('sgtca.conferencias_versao')];
  const ids = items.map(i => i.id);
  denied(s1, oldConfirm(p1, attempt.id), /CONFERENCIA_INCOMPLETA/);
  denied(s1, confirm(p1, attempt.id, []), /CONFERENCIA_INCOMPLETA/);
  denied(s1, confirm(p1, attempt.id, null), /CONFERENCIA_INCOMPLETA/);
  denied(s1, confirm(p1, attempt.id, ids.slice(0, 2)), /CONFERENCIA_INCOMPLETA/);
  denied(s1, confirm(p1, attempt.id, [...ids, randomUUID()]), /CONFERENCIA_DESATUALIZADA/);
  denied(s1, confirm(p1, attempt.id, [ids[0], ids[0], ids[1], ids[2]]), /CONFERENCIA_INVALIDA/);
  denied(s1, `SELECT sgtca.confirmar_tentativa_conferida(${lit(p1)},${lit(attempt.id)},${lit(randomUUID())},3,ARRAY[${lit(ids[0])},NULL]::uuid[])`, /CONFERENCIA_INVALIDA/);
  const bItem = json(coordB, `SELECT sgtca.listar_conferencia_campanha(${lit(campB)})`).itens[0].id;   // item de outra campanha
  denied(s1, confirm(p1, attempt.id, [...ids, bItem]), /CONFERENCIA_DESATUALIZADA/);
  assert.deepEqual([count('public.versoes_projeto'), count('sgtca.operacoes_tentativa_documento'), count('sgtca.conferencias_versao')], before);
  assert.equal(state(attempt.id), 'pronta_previa');
 });

 await check('outro aluno, orientador e avaliador não confirmam nem com todos os itens', () => {
  const ids = items.map(i => i.id);
  for (const who of [s2, s3, advisor, evaluator, coord]) denied(who, confirm(p1, attempt.id, ids), /TENTATIVA_ACESSO_NEGADO|SGTCA_ATOR/);
  assert.equal(state(attempt.id), 'pronta_previa');
 });

 await check('item editado depois de carregado: o id antigo é recusado', () => {
  const stale = items[2].id;
  items = json(coord, `SELECT sgtca.alterar_item_conferencia(${lit(campA)},${lit(stale)},'Resumo revisado pelo orientador')`).itens;
  denied(s1, confirm(p1, attempt.id, [items[0].id, items[1].id, stale]), /CONFERENCIA_DESATUALIZADA/);
 });

 await check('todos marcados: confirma, grava um registro por item com texto, ordem e instante, e audita', () => {
  const ids = items.map(i => i.id).reverse(); const req = randomUUID();
  const r = json(s1, confirm(p1, attempt.id, ids, req));
  assert.equal(r.tentativa.estado, 'confirmada'); assert.equal(r.replay, false);
  const v = r.tentativa.versao_confirmada.id;
  const rows = JSON.parse(query(`SELECT jsonb_agg(jsonb_build_object('id_item',id_item,'ordem',ordem,'texto',texto,'aluno',id_aluno,'campanha',id_campanha,'projeto',id_projeto,
    'recente',marcado_em BETWEEN clock_timestamp()-interval '1 minute' AND clock_timestamp()) ORDER BY ordem) FROM sgtca.conferencias_versao WHERE id_versao=${lit(v)}`));
  assert.deepEqual(rows.map(x => [x.id_item, x.ordem, x.texto]), items.map(i => [i.id, i.ordem, i.texto]));
  assert.ok(rows.every(x => x.aluno === s1 && x.campanha === campA && x.projeto === p1 && x.recente));
  assert.equal(count('sgtca.eventos_auditoria', `acao='documento.conferencia_registrada' AND id_recurso=${lit(v)}`), 1);
  // Repetição da mesma requisição: resposta gravada, sem segundo registro, mesmo que a lista mude depois.
  json(coord, `SELECT sgtca.criar_item_conferencia(${lit(campA)},'Item novo depois do envio')`);
  const again = json(s1, confirm(p1, attempt.id, ids, req));
  assert.equal(again.replay, true); assert.equal(again.tentativa.versao_confirmada.id, v);
  assert.equal(count('sgtca.conferencias_versao', `id_versao=${lit(v)}`), 3);
  assert.equal(json(s1, oldConfirm(p1, attempt.id, req)).replay, true);
  // Registro é imutável, mesmo para o dono.
  for (const sql of [`UPDATE sgtca.conferencias_versao SET texto='alterado' WHERE id_versao=${lit(v)}`, `DELETE FROM sgtca.conferencias_versao WHERE id_versao=${lit(v)}`]) {
   const x = raw(sql); assert.notEqual(x.code, 0); assert.match(x.err, /CONFERENCIA_REGISTRO_IMUTAVEL/);
  }
 });

 await check('demais regras da confirmação seguem valendo com a lista completa (conflito de revisão, descarte)', () => {
  const all = json(s1, `SELECT sgtca.lista_conferencia_projeto(${lit(p1)})`).itens.map(i => i.id);
  const a = ready(s1, p1);
  denied(s1, confirm(p1, a.id, all, randomUUID(), 2), /TENTATIVA_CONFLITO/);
  denied(s1, confirm(p1, randomUUID(), all), /TENTATIVA_NAO_ENCONTRADA/);
  assert.equal(json(s1, `SELECT sgtca.descartar_tentativa_documento(${lit(p1)},${lit(a.id)},${lit(randomUUID())},3)`).tentativa.estado, 'descartada');
  denied(s1, confirm(p1, a.id, all, randomUUID(), 4), /TENTATIVA_BLOQUEADA/);
  // Projeto da campanha B segue a lista da B, não a da A.
  const b = ready(s3, p3); const bIds = json(s3, `SELECT sgtca.lista_conferencia_projeto(${lit(p3)})`).itens.map(i => i.id);
  assert.equal(bIds.length, 1);
  denied(s3, confirm(p3, b.id, all), /CONFERENCIA_DESATUALIZADA/);
  assert.equal(json(s3, confirm(p3, b.id, bIds)).tentativa.estado, 'confirmada');
 });
}
main().then(() => {report.ok = true;}).catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 try {query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');} catch { /* banco descartável */ }
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
