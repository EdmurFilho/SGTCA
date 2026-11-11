'use strict';
// Harness SQL sintético isolado para a migração 057 (J01B: troca de orientador com projeto e arquivo de mensagens).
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
const report = {database, scope: 'synthetic-local-postgresql-advisor-change', checks: [], migrations: [], limitations: [
 'Dados sintéticos; sem Auth/Storage remotos. Versões e pareceres são inseridos como fixture (session_replication_role=replica).',
 'Cancelamento de inscrição com projeto não faz parte desta migração (etapa separada aprovada pelo usuário).'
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
 assert.ok(migrations.includes('202611050057_advisor_change.sql'));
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
 const version = (project, student) => {
  const v = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(v)},${lit(project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(project + '/' + v + '/original.pdf')},'quarentena',${lit(student)});
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(v)};`);
  return v;
 };

 await check('057: tabela de trocas com RLS forçada, sem privilégios de runtime; RPCs só para sgtca_api; FK adiável mas imediata', () => {
  assert.equal(query("SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner)='sgtca_owner' FROM pg_class WHERE oid='sgtca.trocas_orientador_projeto'::regclass"), 't');
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.trocas_orientador_projeto','SELECT,INSERT,UPDATE,DELETE')`), 'f', role);
   for (const fn of ['sgtca._troca_orientador_em_curso(uuid,uuid,uuid,uuid,uuid,uuid)', 'sgtca._corte_canal_projeto(uuid)', 'sgtca._coordena_projeto(uuid)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},'${fn}','EXECUTE')`), 'f', role + fn);
   for (const fn of ['sgtca.reatribuir_inscricao_campanha(uuid,uuid,text)', 'sgtca.consultar_mensagens_arquivadas_projeto(uuid,integer,bigint)', 'sgtca.listar_trocas_orientador_campanha(uuid)', 'sgtca.listar_mensagens_canal(uuid,integer,uuid,uuid)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},'${fn}','EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + fn);
  }
  assert.equal(query("SELECT condeferrable::text||condeferred::text FROM pg_constraint WHERE conname='fk_projeto_inscricao_038'"), 'truefalse');
 });

 await check('edição direta continua bloqueada: projeto, inscrição e troca forjada em outra transação', () => {
  denied(`UPDATE public.projetos_tca SET id_professor=${lit(B)} WHERE id=${lit(p1)}`, /SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL/);
  denied(`UPDATE sgtca.inscricoes_campanhas SET id_oferta=${lit(offerB)} WHERE id=${lit(e[0].id_inscricao)}`, /SGTCA_WORKSPACE_INDISPONIVEL/);
  query(`INSERT INTO sgtca.trocas_orientador_projeto(id_projeto,id_inscricao,id_campanha,id_oferta_anterior,id_oferta_nova,id_professor_anterior,id_professor_novo,ordem_corte_canal,justificativa,trocado_por)
   VALUES(${lit(p4)},${lit(e[3].id_inscricao)},${lit(campaign)},${lit(offerA)},${lit(offerB)},${lit(A)},${lit(B)},0,'Forjada fora da RPC',${lit(coord)})`);
  denied(`UPDATE public.projetos_tca SET id_professor=${lit(B)} WHERE id=${lit(p4)}`, /SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL/);
  denied(`UPDATE sgtca.trocas_orientador_projeto SET justificativa='Alterada depois' WHERE id_projeto=${lit(p4)}`, /SGTCA_TROCA_ORIENTADOR_IMUTAVEL/);
  denied(`DELETE FROM sgtca.trocas_orientador_projeto WHERE id_projeto=${lit(p4)}`, /SGTCA_TROCA_ORIENTADOR_IMUTAVEL/);
  denied(reassign(A, e[0].id_inscricao, offerB), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  denied(reassign(students[0], e[0].id_inscricao, offerB), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
 });

 let m1, m2, v1;
 await check('troca: projeto, versões e pareceres seguem; vagas ajustadas; orientador antigo perde acesso; evento auditado', () => {
  v1 = version(p1, students[0]);
  m1 = send(students[0], p1, 'Mensagem do aluno antes da troca');
  m2 = send(A, p1, 'Resposta do orientador A antes da troca');
  list(students[0], p1); // gera recibos das mensagens antigas para o aluno
  query(`SET session_replication_role=replica;INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,corrigida_em,publicada_em,numero_revisao,versao_controle)
   VALUES(${lit(randomUUID())},${lit(v1)},${lit(A)},'Parecer concluído pelo orientador A',true,clock_timestamp(),clock_timestamp(),1,1)`);
  assert.ok(teacherProjects(A).includes(p1)); assert.ok(!teacherProjects(B).includes(p1));
  const before = [occupied(offerA), occupied(offerB)];
  const r = JSON.parse(query(reassign(coord, e[0].id_inscricao, offerB)).split(/\r?\n/).filter(Boolean).at(-1));
  assert.equal(r.troca_orientador, true); assert.equal(r.id_projeto, p1); assert.equal(r.mensagens_arquivadas, 2);
  assert.deepEqual([occupied(offerA), occupied(offerB)], [String(before[0] - 1), String(Number(before[1]) + 1)]);
  assert.equal(query(`SELECT p.id_professor=i.id_professor AND p.id_professor=${lit(B)}::uuid AND i.id_oferta=${lit(offerB)}::uuid FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha WHERE p.id=${lit(p1)}`), 't');
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(p1)}`), '1');
  assert.ok(teacherProjects(B).includes(p1)); assert.ok(!teacherProjects(A).includes(p1));
  const model = json(B, `SELECT sgtca.modelo_revisao_orientador(${lit(p1)},${lit(v1)})`);
  assert.ok(JSON.stringify(model).includes('Parecer concluído pelo orientador A'), 'novo orientador vê o parecer anterior');
  denied(rt(A, `SELECT sgtca.modelo_revisao_orientador(${lit(p1)},${lit(v1)})`), /NAO_AUTORIZAD|NEGAD/);
  const ev = JSON.parse(query(`SELECT metadados::text FROM sgtca.eventos_auditoria WHERE acao='projeto.orientador_trocado' AND id_recurso=${lit(p1)}`));
  assert.equal(ev.id_professor_anterior, A); assert.equal(ev.id_professor_novo, B); assert.equal(ev.mensagens_arquivadas_ate, 2);
  assert.ok(!JSON.stringify(ev).includes('antes da troca'), 'evento não contém conteúdo de mensagens');
 });

 await check('mensagens: anteriores arquivadas para aluno e orientadores; cursor, confirmação e replay antigos recusados', () => {
  let s = list(students[0], p1); assert.equal(s.mensagens.length, 0); assert.equal(s.nao_lidas, 0); assert.equal(s.limite_superior, null);
  denied(rt(A, `SELECT sgtca.listar_mensagens_canal(${lit(p1)},50,NULL,NULL)`), /CANAL_NAO_AUTORIZADO/);
  denied(rt(A, `SELECT sgtca.enviar_mensagem_canal(${lit(p1)},NULL,${lit(randomUUID())},'Tentativa do antigo')`), /CANAL_NAO_AUTORIZADO/);
  denied(rt(students[0], `SELECT sgtca.listar_mensagens_canal(${lit(p1)},50,${lit(m1.id)},NULL)`), /CANAL_CURSOR_INVALIDO/);
  denied(rt(students[0], `SELECT sgtca.confirmar_leitura_canal(${lit(p1)},ARRAY[${lit(m2.id)}]::uuid[])`), /CANAL_LEITURA_INVALIDA/);
  const replayReq = randomUUID();
  // replay: a requisição de m1 é recuperada pelo próprio autor; deve ser recusada, nunca devolver o conteúdo arquivado
  const m1req = query(`SELECT requisicao_cliente FROM public.mensagens_projeto WHERE id=${lit(m1.id)}`);
  denied(rt(students[0], `SELECT sgtca.enviar_mensagem_canal(${lit(p1)},NULL,${lit(m1req)},'Mensagem do aluno antes da troca')`), /REQUISICAO_REUTILIZADA/);
  const m3 = send(students[0], p1, 'Primeira mensagem com o orientador B', replayReq);
  assert.equal(send(students[0], p1, 'Primeira mensagem com o orientador B', replayReq).id, m3.id, 'replay posterior à troca continua idempotente');
  s = list(students[0], p1); assert.deepEqual(s.mensagens.map(m => m.id), [m3.id]);
  const b = list(B, p1); assert.deepEqual(b.mensagens.map(m => m.id), [m3.id]); assert.equal(b.nao_lidas, 1);
  const c = json(B, `SELECT sgtca.confirmar_leitura_canal(${lit(p1)},ARRAY[${lit(m3.id)}]::uuid[])`); assert.equal(c.nao_lidas, 0);
  const n = query(`SELECT count(*) FROM public.notificacoes WHERE id_usuario=${lit(B)} AND tipo='nova_mensagem'`); assert.equal(n, '1', 'aviso vai ao novo orientador');
 });

 await check('coordenação: lista trocas da campanha e lê o arquivo (auditado sem conteúdo); aluno e orientadores não leem', () => {
  const t = json(coord, `SELECT sgtca.listar_trocas_orientador_campanha(${lit(campaign)})`);
  assert.equal(t.trocas.filter(x => x.id_projeto === p1).length, 1);
  const a = archive(coord, p1);
  assert.deepEqual(a.mensagens.map(m => m.id), [m1.id, m2.id]); assert.equal(a.trocas.length, 1); assert.equal(a.cursor_anterior, null);
  const page = json(coord, `SELECT sgtca.consultar_mensagens_arquivadas_projeto(${lit(p1)},1,NULL)`);
  assert.deepEqual(page.mensagens.map(m => m.id), [m2.id]); assert.equal(page.cursor_anterior, '2');
  assert.deepEqual(archive(coord, p1, 2).mensagens.map(m => m.id), [m1.id]);
  for (const who of [students[0], A, B]) {
   denied(rt(who, `SELECT sgtca.consultar_mensagens_arquivadas_projeto(${lit(p1)},50,NULL)`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
   denied(rt(who, `SELECT sgtca.listar_trocas_orientador_campanha(${lit(campaign)})`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  }
  denied(rt(coord, `SELECT sgtca.consultar_mensagens_arquivadas_projeto(${lit(p3)},50,NULL)`), /CANAL_SEM_ARQUIVO/);
  const ev = query(`SELECT string_agg(metadados::text,'|') FROM sgtca.eventos_auditoria WHERE acao='canal.arquivo_consultado' AND id_recurso=${lit(p1)}`);
  assert.equal(ev.split('|').length, 3); assert.ok(!ev.includes('troca'), 'evento de leitura não contém conteúdo');
 });

 await check('segunda troca (volta ao A): novo corte; A só vê o que vier depois; coordenação vê todo o arquivo', () => {
  const m4 = send(B, p1, 'Mensagem com o orientador B antes da segunda troca');
  query(reassign(coord, e[0].id_inscricao, offerA));
  assert.equal(list(A, p1).mensagens.length, 0); assert.equal(list(students[0], p1).mensagens.length, 0);
  denied(rt(B, `SELECT sgtca.listar_mensagens_canal(${lit(p1)},50,NULL,NULL)`), /CANAL_NAO_AUTORIZADO/);
  assert.equal(archive(coord, p1).mensagens.at(-1).id, m4.id);
  assert.equal(archive(coord, p1).trocas.length, 2);
 });

 await check('recusas: outra etapa, parecer em rascunho, banca existente, projeto encerrado', () => {
  denied(reassign(coord, e[1].id_inscricao, offerOther), /SGTCA_TROCA_ETAPA_DIVERGENTE/);
  const v2 = version(p2, students[1]);
  query(`SET session_replication_role=replica;INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,numero_revisao,versao_controle)
   VALUES(${lit(randomUUID())},${lit(v2)},${lit(A)},'Rascunho do orientador A',false,1,1)`);
  denied(reassign(coord, e[1].id_inscricao, offerB), /SGTCA_TROCA_PARECER_PENDENTE/);
  query(`SET session_replication_role=replica;INSERT INTO sgtca.bancas_projeto(id_projeto,preparada_por) VALUES(${lit(p3)},${lit(coord)})`);
  denied(reassign(coord, e[2].id_inscricao, offerB), /SGTCA_TROCA_BANCA_EXISTENTE/);
  query(`SET session_replication_role=replica;UPDATE public.projetos_tca SET status='aprovado' WHERE id=${lit(e[4].id_projeto)}`);
  denied(reassign(coord, e[4].id_inscricao, offerB), /SGTCA_TROCA_PROJETO_ENCERRADO/);
  for (const x of [e[1], e[2], e[4]]) assert.equal(query(`SELECT id_professor FROM public.projetos_tca WHERE id=${lit(x.id_projeto)}`), A);
  assert.equal(query(`SELECT count(*) FROM sgtca.trocas_orientador_projeto WHERE id_projeto IN (${[p2, p3, e[4].id_projeto].map(lit).join(',')})`), '0');
 });

 await check('vagas: oferta de destino lotada recusa e nada muda', () => {
  const prev = occupied(offerB);
  query(`UPDATE sgtca.ofertas_orientacao SET ocupadas=capacidade WHERE id=${lit(offerB)}`);
  const v = query(`SELECT count(*) FROM sgtca.trocas_orientador_projeto`);
  denied(reassign(coord, e[3].id_inscricao, offerB), /SGTCA_VAGAS_ESGOTADAS/);
  assert.equal(query(`SELECT count(*) FROM sgtca.trocas_orientador_projeto`), v);
  assert.equal(query(`SELECT id_professor FROM public.projetos_tca WHERE id=${lit(p4)}`), A);
  query(`UPDATE sgtca.ofertas_orientacao SET ocupadas=${prev} WHERE id=${lit(offerB)}`);
 });

 report.ok = true;
}

main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'advisor-change-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
