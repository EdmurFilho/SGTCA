'use strict';
// Harness SQL sintético isolado para a migração 067 (B1: prazos gerais e prorrogações).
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
const report = {database, scope: 'synthetic-local-postgresql-deadlines', checks: [], migrations: [], limitations: [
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
 assert.ok(migrations.includes('202611130067_deadlines.sql'));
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


 const sec = person('admin', 'secretaria');
 const outsider = students[4];
 const iso = d => new Date(d).toISOString();
 const day = n => iso(Date.now() + n * 86400000);
 const mk = (who, tipo, titulo, abre, vence) => json(who, `SELECT sgtca.criar_prazo(${lit(campaign)},${lit(tipo)},${lit(titulo)},${abre ? lit(abre) : 'NULL'},${lit(vence)})`);
 let P1, P2, P3, PF;

 await check('067: tabelas com RLS forçada e sem acesso da API; só coordenação (escopo da campanha) gerencia', () => {
  for (const t of ['prazos_campanha', 'prorrogacoes_prazo', 'historico_prazos'])
   assert.equal(query(`SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner)='sgtca_owner' FROM pg_class WHERE oid='sgtca.${t}'::regclass`), 't');
  denied(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT * FROM sgtca.prazos_campanha;COMMIT;`, /permission denied/);
  for (const who of [A, students[0], sec]) denied(rt(who, `SELECT sgtca.criar_prazo(${lit(campaign)},'informativo','Reunião geral',NULL,${lit(day(5))})`), /SGTCA_ACESSO_NEGADO/);
  assert.equal(json(coord, 'SELECT sgtca.listar_campanhas_prazos()').some(c => c.id === campaign), true);
  assert.deepEqual(json(A, 'SELECT sgtca.listar_campanhas_prazos()'), []);
  for (const bad of [['entrega_versao', 'ab', null, day(3)], ['outro', 'Capítulo 1', null, day(3)], ['entrega_versao', 'Capítulo 1', day(4), day(3)]])
   denied(rt(coord, `SELECT sgtca.criar_prazo(${lit(campaign)},${lit(bad[0])},${lit(bad[1])},${bad[2] ? lit(bad[2]) : 'NULL'},${lit(bad[3])})`), /PRAZO_ENTRADA_INVALIDA/);
  denied(rt(coord, `SELECT sgtca.listar_prazos_campanha(${lit(randomUUID())})`), /SGTCA_ACESSO_NEGADO/, 'inexistente não se distingue de negado');
  denied(rt(coord, `SELECT sgtca.panorama_prazo(${lit(randomUUID())})`), /SGTCA_ACESSO_NEGADO/);
 });

 await check('067: prazo geral cria histórico, auditoria e aviso a aluno e orientador (sem duplicar)', () => {
  P1 = mk(coord, 'entrega_versao', 'Capítulo 1', day(-10), day(-1));   // já vencido
  P2 = mk(coord, 'entrega_versao', 'Capítulo 2', day(-1), day(10));
  PF = mk(coord, 'versao_final', 'Versão final', null, day(20));
  P3 = mk(coord, 'entrega_versao', 'Capítulo 3', null, day(15));       // sem abertura: conta a partir do prazo anterior
  assert.equal(json(coord, `SELECT sgtca.listar_prazos_campanha(${lit(campaign)})`).length, 4);
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE titulo='Novo prazo' AND id_usuario=${lit(students[0])}`), '4');
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE titulo='Novo prazo' AND id_usuario=${lit(A)}`), String(4 * 5));
  assert.equal(query(`SELECT count(*) FROM sgtca.historico_prazos WHERE acao='prazo_criado'`), '4');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='prazo.criado'`), '4');
 });

 await check('067: situação usa o prazo efetivo: atrasado, cumprido, cumprido com atraso e pendente', () => {
  version(p2, students[1], 1, `now()-interval '5 days'`);          // dentro do Capítulo 1
  version(p3, students[2], 1, `now()-interval '12 hours'`);         // depois do vencimento do Capítulo 1
  const pan = json(coord, `SELECT sgtca.panorama_prazo(${lit(P1.id)})`);
  const by = Object.fromEntries(pan.projetos.map(x => [x.id_projeto, x]));
  assert.equal(by[p1].situacao, 'atrasado'); assert.equal(by[p2].situacao, 'cumprido'); assert.equal(by[p3].situacao, 'cumprido_com_atraso');
  assert.equal(by[p1].turma, 'T1'); assert.equal(by[p1].prorrogado, false);
  const p2pan = Object.fromEntries(json(coord, `SELECT sgtca.panorama_prazo(${lit(P2.id)})`).projetos.map(x => [x.id_projeto, x]));
  assert.equal(p2pan[p3].situacao, 'cumprido', 'versão a partir da abertura do Capítulo 2 conta para ele');
  assert.equal(p2pan[p1].situacao, 'pendente');
  const p3pan = Object.fromEntries(json(coord, `SELECT sgtca.panorama_prazo(${lit(P3.id)})`).projetos.map(x => [x.id_projeto, x]));
  assert.equal(p3pan[p3].situacao, 'pendente', 'versão antiga não cumpre o prazo seguinte sem abertura');
  const failed = version(p4, students[3], 1, `now()-interval '2 days'`);
  query(`UPDATE public.versoes_projeto SET estado='falha_conversao' WHERE id=${lit(failed)}`);
  assert.equal(Object.fromEntries(json(coord, `SELECT sgtca.panorama_prazo(${lit(P1.id)})`).projetos.map(x => [x.id_projeto, x]))[p4].situacao, 'atrasado',
   'versão com falha de conversão não conta como entrega');
 });

 await check('067: prorrogação individual e coletiva; altera preservando histórico; aluno nunca vê o motivo', () => {
  denied(rt(coord, `SELECT sgtca.prorrogar_prazo(${lit(P1.id)},ARRAY[${lit(p1)}]::uuid[],${lit(day(-2))},'Atestado médico apresentado')`), /PRAZO_DATA_INVALIDA/);
  denied(rt(coord, `SELECT sgtca.prorrogar_prazo(${lit(P1.id)},ARRAY[${lit(p1)}]::uuid[],${lit(day(3))},'curto')`), /PRAZO_ENTRADA_INVALIDA/);
  denied(rt(coord, `SELECT sgtca.prorrogar_prazo(${lit(P1.id)},ARRAY[${lit(randomUUID())}]::uuid[],${lit(day(3))},'Atestado médico apresentado')`), /PRAZO_PROJETO_FORA_DA_CAMPANHA/);
  denied(rt(coord, `SELECT sgtca.prorrogar_prazo(${lit(P1.id)},ARRAY[${lit(p1)},${lit(p1)}]::uuid[],${lit(day(3))},'Atestado médico apresentado')`), /PRAZO_ENTRADA_INVALIDA/);
  for (const who of [A, students[0]]) denied(rt(who, `SELECT sgtca.prorrogar_prazo(${lit(P1.id)},ARRAY[${lit(p1)}]::uuid[],${lit(day(3))},'Tentativa indevida de prorrogar')`), /SGTCA_ACESSO_NEGADO/);
  const one = json(coord, `SELECT sgtca.prorrogar_prazo(${lit(P1.id)},ARRAY[${lit(p1)}]::uuid[],${lit(day(3))},'Atestado médico apresentado')`);
  assert.equal(one.concedidas, 1);
  let pan = Object.fromEntries(json(coord, `SELECT sgtca.panorama_prazo(${lit(P1.id)})`).projetos.map(x => [x.id_projeto, x]));
  assert.equal(pan[p1].situacao, 'pendente'); assert.equal(pan[p1].prorrogado, true); assert.equal(pan[p1].prorrogacao.motivo, 'Atestado médico apresentado');
  assert.equal(pan[p4].situacao, 'atrasado', 'prorrogação individual não altera terceiros');
  const many = json(coord, `SELECT sgtca.prorrogar_prazo(${lit(P1.id)},ARRAY[${lit(p1)},${lit(p4)}]::uuid[],${lit(day(5))},'Turma afetada pela greve de transporte')`);
  assert.deepEqual([many.concedidas, many.alteradas], [1, 1]);
  assert.equal(query(`SELECT count(*) FROM sgtca.prorrogacoes_prazo WHERE id_prazo=${lit(P1.id)} AND revogada_em IS NULL`), '2');
  assert.equal(query(`SELECT string_agg(acao,',' ORDER BY ocorrido_em) FROM sgtca.historico_prazos WHERE id_projeto=${lit(p1)}`), 'prorrogacao_concedida,prorrogacao_alterada');
  const mine = json(students[0], 'SELECT sgtca.meus_prazos()');
  assert.equal(mine.papel, 'aluno'); assert.equal(mine.projetos.length, 1);
  const cap1 = mine.projetos[0].prazos.find(x => x.id_prazo === P1.id);
  assert.equal(cap1.prorrogado, true); assert.equal(iso(cap1.vence_efetivo), day(5).slice(0, 16) + iso(cap1.vence_efetivo).slice(16));
  assert.ok(!JSON.stringify(mine).includes('greve') && !JSON.stringify(mine).includes('Atestado'), 'motivo nunca chega ao aluno');
  const teacher = json(A, 'SELECT sgtca.meus_prazos()');
  assert.equal(teacher.papel, 'orientador'); assert.equal(teacher.projetos.length, 5);
  assert.ok(!JSON.stringify(teacher).includes('greve'));
  assert.ok(!JSON.stringify(json(B, 'SELECT sgtca.meus_prazos()').projetos).includes(p1), 'outro professor não vê');
  assert.ok(query(`SELECT string_agg(corpo,'|') FROM public.notificacoes WHERE titulo='Prazo prorrogado' AND id_usuario=${lit(students[0])}`).includes('para'));
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE corpo LIKE '%greve%' OR corpo LIKE '%Atestado%'`), '0');
 });

 await check('067: revogação volta ao geral; alteração do geral nunca deixa o efetivo antes dele; CAS de revisão; cancelamento', () => {
  const id = query(`SELECT id FROM sgtca.prorrogacoes_prazo WHERE id_prazo=${lit(P1.id)} AND id_projeto=${lit(p4)} AND revogada_em IS NULL`);
  denied(rt(coord, `SELECT sgtca.revogar_prorrogacao(${lit(id)},'x')`), /PRAZO_ENTRADA_INVALIDA/);
  json(coord, `SELECT sgtca.revogar_prorrogacao(${lit(id)},'Concedida por engano à turma')`);
  denied(rt(coord, `SELECT sgtca.revogar_prorrogacao(${lit(id)},'Concedida por engano à turma')`), /PRAZO_PRORROGACAO_REVOGADA/);
  let pan = Object.fromEntries(json(coord, `SELECT sgtca.panorama_prazo(${lit(P1.id)})`).projetos.map(x => [x.id_projeto, x]));
  assert.equal(pan[p4].situacao, 'atrasado'); assert.equal(pan[p4].prorrogado, false);
  denied(rt(coord, `SELECT sgtca.alterar_prazo(${lit(P1.id)},99,'Capítulo 1',NULL,${lit(day(1))},'Ajuste do calendário escolar')`), /PRAZO_REVISAO_DESATUALIZADA/);
  const changed = json(coord, `SELECT sgtca.alterar_prazo(${lit(P1.id)},1,'Capítulo 1',NULL,${lit(day(8))},'Ajuste do calendário escolar')`);
  assert.equal(changed.revisao, 2);
  pan = Object.fromEntries(json(coord, `SELECT sgtca.panorama_prazo(${lit(P1.id)})`).projetos.map(x => [x.id_projeto, x]));
  assert.equal(iso(pan[p1].vence_efetivo), iso(changed.vence_em), 'prorrogação anterior ao novo geral: vale o geral');
  assert.equal(pan[p1].prorrogado, false, 'prorrogação superada não aparece'); assert.equal(pan[p1].prorrogacao, undefined);
  assert.equal(pan[p4].situacao, 'pendente');
  assert.ok(!query(`SELECT string_agg(corpo,'|') FROM public.notificacoes WHERE titulo='Prazo alterado' AND id_usuario=${lit(students[0])}`).includes('continua valendo'));
  assert.equal(json(students[0], 'SELECT sgtca.meus_prazos()').projetos[0].prazos.find(x => x.id_prazo === P1.id).prorrogado, false);
  json(coord, `SELECT sgtca.prorrogar_prazo(${lit(P2.id)},ARRAY[${lit(p1)}]::uuid[],${lit(day(12))},'Turma afetada pela greve de transporte')`);
  json(coord, `SELECT sgtca.cancelar_prazo(${lit(PF.id)},1,'Versão final será definida depois')`);
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE titulo='Prazo cancelado' AND id_usuario=${lit(students[0])}`), '1', 'aviso de cancelamento chega a quem recebeu o de criação');
  denied(rt(coord, `SELECT sgtca.prorrogar_prazo(${lit(PF.id)},ARRAY[${lit(p1)}]::uuid[],${lit(day(30))},'Atestado médico apresentado')`), /PRAZO_CANCELADO/);
  assert.ok(!json(students[0], 'SELECT sgtca.meus_prazos()').projetos[0].prazos.some(x => x.id_prazo === PF.id), 'cancelado some do aluno');
  const hist = json(coord, `SELECT sgtca.historico_prazo(${lit(P1.id)})`);
  denied(rt(coord, `SELECT sgtca.cancelar_prazo(${lit(randomUUID())},1,'Prazo que não existe')`), /SGTCA_ACESSO_NEGADO/);
  assert.ok(hist.some(h => h.acao === 'prorrogacao_revogada' && h.motivo === 'Concedida por engano à turma'));
  const rel = json(coord, `SELECT sgtca.relacao_prorrogacoes(${lit(campaign)})`);
  assert.equal(rel.length, 1); assert.equal(rel[0].motivo, 'Turma afetada pela greve de transporte');
  denied(rt(A, `SELECT sgtca.relacao_prorrogacoes(${lit(campaign)})`), /SGTCA_ACESSO_NEGADO/);
  denied(rt(A, `SELECT sgtca.historico_prazo(${lit(P1.id)})`), /SGTCA_ACESSO_NEGADO/);
 });

 await check('067: histórico imutável; sem exclusão nem truncate; aluno que também coordena não prorroga o próprio projeto', () => {
  denied(`UPDATE sgtca.historico_prazos SET motivo='Adulterado pelo teste'`, /SGTCA_HISTORICO_PRAZOS_IMUTAVEL/);
  denied(`DELETE FROM sgtca.prorrogacoes_prazo`, /SGTCA_HISTORICO_PRAZOS_IMUTAVEL/);
  denied(`TRUNCATE sgtca.prazos_campanha CASCADE`, /SGTCA_HISTORICO_PRAZOS_IMUTAVEL/);
  query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(students[0])},'coordenacao','Concessão sintética de teste')`);
  denied(rt(students[0], `SELECT sgtca.prorrogar_prazo(${lit(P2.id)},ARRAY[${lit(p2)}]::uuid[],${lit(day(30))},'Tentativa de autoconcessão')`), /PRAZO_PROPRIO_PROJETO/);
  denied(rt(students[0], `SELECT sgtca.alterar_prazo(${lit(P2.id)},1,'Capítulo 2',NULL,${lit(day(40))},'Tentativa de mudar o geral')`), /PRAZO_PROPRIO_PROJETO/,
   'quem tem projeto na campanha não mexe nem no prazo geral');
  for (const f of ['sgtca._avisar_prazo_067(gen_random_uuid(),\'x\',\'y\',gen_random_uuid())', `sgtca._exigir_gestao_prazo_067(${lit(campaign)})`])
   denied(rt(coord, `SELECT ${f}`), /permission denied/);
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'deadlines-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
