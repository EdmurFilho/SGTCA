'use strict';
// Harness SQL sintético isolado para a migração 069 (B3: exportação dos próprios dados e retenção).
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
const report = {database, scope: 'synthetic-local-postgresql-privacy', checks: [], migrations: [], limitations: [
 'Dados sintéticos; sem Auth/Storage remotos. Versões são inseridas como fixture (session_replication_role=replica).'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(id)},true);SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const value = (id, sql) => query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1);
const json = (id, sql) => JSON.parse(value(id, sql));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(role, grant) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit('Pessoa ' + id.slice(0, 6))},${lit(id + '@example.test')},${lit(role)});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(grant)},'Concessão sintética J01B');` : ''));
 return id;
}
const reassign = (who, enrollment, offer, why = 'Troca sintética justificada pela coordenação') =>
 rt(who, `SELECT sgtca.reatribuir_inscricao_campanha(${lit(enrollment)},${lit(offer)},${lit(why)})`);
const send = (who, project, text, req = randomUUID()) => json(who, `SELECT sgtca.enviar_mensagem_canal(${lit(project)},NULL,${lit(req)},${lit(text)})`);
const list = (who, project, extra = 'NULL,NULL') => json(who, `SELECT sgtca.listar_mensagens_canal(${lit(project)},50,${extra})`);
const archive = (who, project, before = 'NULL') => json(who, `SELECT sgtca.consultar_mensagens_arquivadas_projeto(${lit(project)},50,${before})`);
const teacherProjects = who => query(rt(who, 'SELECT id_projeto FROM sgtca.listar_projetos_orientados(50,NULL)')).split(/\r?\n/).filter(x => /^[0-9a-f-]{36}$/.test(x));

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611130069_privacy_rights.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 const coord = person('professor', 'coordenacao'), A = person('professor', 'professor_orientador'), B = person('professor', 'professor_orientador');
 const students = Array.from({length: 5}, () => person('aluno', 'aluno'));
 const unit = randomUUID(), stage = randomUUID(), stage2 = randomUUID(), cycle = randomUUID(), klass = randomUUID(), campaign = randomUUID();
 const offerA = randomUUID(), offerB = randomUUID(), offerOther = randomUUID();
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(('J1B-' + unit.slice(0, 6)).toUpperCase())},'Unidade J01B');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1'),(${lit(stage2)},${lit(unit)},'E2','Etapa 2');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(('J1B-' + cycle.slice(0, 6)).toUpperCase())},'Ciclo J01B','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'T1','Turma J01B');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES(${lit(campaign)},${lit(cycle)},${lit(('J1B-' + campaign.slice(0, 6)).toUpperCase())},'Campanha J01B','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
   (${lit(offerA)},${lit(campaign)},${lit(stage)},${lit(A)},'Professor A',10,0),(${lit(offerB)},${lit(campaign)},${lit(stage)},${lit(B)},'Professor B',10,0),
   (${lit(offerOther)},${lit(campaign)},${lit(stage2)},${lit(B)},'Professor B outra etapa',10,0);
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campaign)},${lit(klass)})`);
 for (const s of students) query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(klass)},clock_timestamp()-interval '1 day')`);
 const enroll = s => json(s, `SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(offerA)},${lit(randomUUID())})`);
 const e = students.map(enroll);
 const [p1, p2, p3, p4] = e.map(x => x.id_projeto);
 const occupied = id => query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(id)}`);
 const version = (project, student, n = 1, at = 'now()') => {
  const v = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(v)},${lit(project)},${n},'teste.pdf','application/pdf',32,'${String(n).repeat(64).slice(0,64)}',${lit(project + '/' + v + '/original.pdf')},'quarentena',${lit(student)});
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado',criado_em=${at} WHERE id=${lit(v)};`);
  return v;
 };



 const other = students[1];
 version(p1, students[0], 1, `now()-interval '1 day'`);
 query(`INSERT INTO public.mensagens_projeto(id,id_projeto,enviado_por,requisicao_cliente,conteudo) VALUES
  (gen_random_uuid(),${lit(p1)},${lit(students[0])},gen_random_uuid(),'Minha dúvida sobre o capítulo'),
  (gen_random_uuid(),${lit(p1)},${lit(A)},gen_random_uuid(),'Resposta do orientador (texto de outra pessoa)')`);
 query(`INSERT INTO sgtca.prazos_campanha(id_campanha,tipo,titulo,vence_em,criado_por) VALUES(${lit(campaign)},'entrega_versao','Capítulo 1',now()+interval '3 days',${lit(coord)})`);
 query(`INSERT INTO sgtca.prorrogacoes_prazo(id_prazo,id_projeto,nova_data,motivo,id_lote,concedida_por)
  SELECT id,${lit(p1)},now()+interval '9 days','Motivo interno da coordenação',gen_random_uuid(),${lit(coord)} FROM sgtca.prazos_campanha WHERE id_campanha=${lit(campaign)}`);

 await check('069: exportação traz só os dados da própria conta, sem texto de terceiros nem justificativas internas, e é auditada', () => {
  const d = json(students[0], 'SELECT sgtca.exportar_meus_dados()');
  assert.equal(d.conta.email, students[0] + '@example.test'); assert.equal(d.conta.tipo, 'aluno');
  assert.match(d.observacao, /não pede nem cadastra documentos ou dados de identidade/);
  assert.equal(d.avisos_cortados, false); assert.equal(d.acoes_cortadas, false); assert.ok(Array.isArray(d.historico_da_conta));
  assert.equal(d.projetos.length, 1); assert.equal(d.projetos[0].versoes.length, 1); assert.equal(d.projetos[0].orientador, 'Pessoa ' + A.slice(0, 6));
  assert.equal(d.projetos[0].prazos[0].prorrogado, true);
  assert.equal(d.inscricoes.length, 1); assert.equal(d.turmas[0].turma, 'T1');
  assert.deepEqual(d.mensagens_escritas.map(m => m.texto), ['Minha dúvida sobre o capítulo']);
  const text = JSON.stringify(d);
  assert.ok(!text.includes('Resposta do orientador'), 'mensagem de outra pessoa não sai');
  assert.ok(!text.includes('Motivo interno'), 'justificativa interna não sai');
  assert.ok(!text.includes(other), 'nada de outro aluno');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='lgpd.dados_exportados' AND id_ator=${lit(students[0])}`), '1');
  query(`INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,chave_dedup) VALUES(${lit(students[0])},'nova_mensagem','Nova mensagem','Texto antigo do orientador repetido no aviso','legado-1')`);
  assert.ok(!JSON.stringify(json(students[0], 'SELECT sgtca.exportar_meus_dados()')).includes('Texto antigo do orientador'), 'aviso antigo não repete texto de outra pessoa');
  const t = json(A, 'SELECT sgtca.exportar_meus_dados()');
  assert.equal(t.projetos.length, 0); assert.deepEqual(t.mensagens_escritas.map(m => m.texto), ['Resposta do orientador (texto de outra pessoa)']);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(students[4])}`);
  denied(rt(students[4], 'SELECT sgtca.exportar_meus_dados()'), /SGTCA_ATOR_NAO_AUTORIZADO/);
 });

 await check('069: retenção indefinida por padrão; só coordenação global define, com justificativa e versão; prévia não apaga nada', () => {
  const pol = json(coord, 'SELECT sgtca.consultar_politica_retencao()');
  assert.equal(pol.length, 4); assert.ok(pol.every(p => p.dias === null && p.atingidos_hoje === null));
  for (const who of [A, students[0]]) denied(rt(who, 'SELECT sgtca.consultar_politica_retencao()'), /SGTCA_ACESSO_NEGADO/);
  denied(rt(coord, `SELECT sgtca.definir_retencao('eventos_auditoria',10,1,'Prazo aprovado pela escola')`), /RETENCAO_ENTRADA_INVALIDA/);
  denied(rt(coord, `SELECT sgtca.definir_retencao('outra',365,1,'Prazo aprovado pela escola')`), /RETENCAO_ENTRADA_INVALIDA/);
  denied(rt(coord, `SELECT sgtca.definir_retencao('avisos_lidos',365,1,'curto')`), /RETENCAO_ENTRADA_INVALIDA/);
  const before = query('SELECT count(*) FROM public.notificacoes');
  assert.equal(json(coord, `SELECT sgtca.definir_retencao('avisos_lidos',365,1,'Prazo aprovado pela escola em ata')`).versao, 2);
  denied(rt(coord, `SELECT sgtca.definir_retencao('avisos_lidos',400,1,'Prazo aprovado pela escola em ata')`), /RETENCAO_VERSAO_DESATUALIZADA/);
  const after = json(coord, 'SELECT sgtca.consultar_politica_retencao()').find(p => p.categoria === 'avisos_lidos');
  assert.equal(after.dias, 365); assert.equal(after.atingidos_hoje, null, 'prévia de avisos indisponível de propósito');
  json(coord, `SELECT sgtca.definir_retencao('contas_inativas',365,1,'Prazo aprovado pela escola em ata')`);
  json(coord, `SELECT sgtca.definir_retencao('mensagens_projetos_arquivados',730,1,'Prazo aprovado pela escola em ata')`);
  const all = json(coord, 'SELECT sgtca.consultar_politica_retencao()');
  assert.equal(all.find(p => p.categoria === 'contas_inativas').atingidos_hoje, 1, 'conta inativa sem data de desativação conta');
  assert.equal(all.find(p => p.categoria === 'mensagens_projetos_arquivados').atingidos_hoje, 0);
  assert.equal(query('SELECT count(*) FROM public.notificacoes'), before, 'nada é apagado');
  denied(`DELETE FROM sgtca.politica_retencao`, /SGTCA_POLITICA_RETENCAO_FIXA/);
  denied(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT * FROM sgtca.politica_retencao;COMMIT;`, /permission denied/);
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'privacy-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
