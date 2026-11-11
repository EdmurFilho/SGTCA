'use strict';
// Harness SQL sintético isolado para a migração 058 (J01B: cancelamento com projeto, arquivamento e reinscrição pela coordenação).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-enrollment-cancellation', checks: [], migrations: [], limitations: [
 'Dados sintéticos; sem Auth/Storage remotos. Versões e pareceres são inseridos como fixture (session_replication_role=replica).',
 'Download dos PDFs de projetos arquivados pela coordenação não faz parte desta migração.'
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
 assert.ok(migrations.includes('202611060058_enrollment_cancellation_archive.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 const coord = person('professor', 'coordenacao'), A = person('professor', 'professor_orientador'), B = person('professor', 'professor_orientador');
 const students = Array.from({length: 6}, () => person('aluno', 'aluno'));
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
 const [p1, p2, p3, p4, p5] = e.map(x => x.id_projeto);
 const occupied = id => query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(id)}`);
 const version = (project, student) => {
  const v = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(v)},${lit(project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(project + '/' + v + '/original.pdf')},'quarentena',${lit(student)});
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(v)};`);
  return v;
 };


 const cancel = (who, enrollment, why = 'Cancelamento sintético pela coordenação') => rt(who, `SELECT sgtca.cancelar_inscricao_campanha(${lit(enrollment)},${lit(why)})`);
 const reenroll = (who, enrollment, mode, offer = null, why = 'Reinscrição sintética pela coordenação') =>
  rt(who, `SELECT sgtca.reinscrever_inscricao_campanha(${lit(enrollment)},${lit(mode)},${offer ? lit(offer) : 'NULL'},${lit(why)})`);
 const last = sql => JSON.parse(query(sql).split(/\r?\n/).filter(Boolean).at(-1));
 const ownProjects = who => query(rt(who, 'SELECT id_projeto FROM sgtca.listar_projetos_proprios(50,NULL)')).split(/\r?\n/).filter(x => /^[0-9a-f-]{36}$/.test(x));
 const campaignView = who => json(who, `SELECT sgtca.consultar_campanha(${lit(campaign)})`);

 await check('058: coluna de arquivamento, unicidades parciais, registro append-only com RLS forçada e RPCs só para sgtca_api', () => {
  assert.equal(query("SELECT count(*) FROM pg_indexes WHERE indexname IN ('uq_projeto_aluno_contexto_ativo_058','uq_inscricao_campanha_aluno_confirmada_058')"), '2');
  assert.equal(query("SELECT count(*) FROM pg_indexes WHERE indexname='uq_projeto_aluno_contexto_038'"), '0');
  assert.equal(query("SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner)='sgtca_owner' FROM pg_class WHERE oid='sgtca.arquivamentos_projeto'::regclass"), 't');
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.arquivamentos_projeto','SELECT,INSERT,UPDATE,DELETE')`), 'f', role);
   assert.equal(query(`SELECT has_column_privilege(${lit(role)},'public.projetos_tca','arquivado_em','UPDATE')`), 'f', role);
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._arquivamento_em_curso(text,uuid,uuid,uuid,uuid)','EXECUTE')`), 'f', role);
   for (const fn of ['sgtca.reinscrever_inscricao_campanha(uuid,text,uuid,text)', 'sgtca.consultar_projeto_arquivado(uuid)', 'sgtca.listar_arquivamentos_campanha(uuid)', 'sgtca.cancelar_inscricao_campanha(uuid,text)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},'${fn}','EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + fn);
  }
 });

 let v1, m1, m2;
 await check('cancelamento com projeto: arquiva sem apagar; aluno e orientador perdem acesso; vaga liberada; auditado', () => {
  v1 = version(p1, students[0]);
  m1 = send(students[0], p1, 'Mensagem do aluno antes do cancelamento');
  m2 = send(A, p1, 'Resposta do orientador antes do cancelamento');
  query(`SET session_replication_role=replica;INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,corrigida_em,publicada_em,numero_revisao,versao_controle)
   VALUES(${lit(randomUUID())},${lit(v1)},${lit(A)},'Parecer publicado antes do cancelamento',true,clock_timestamp(),clock_timestamp(),1,1)`);
  query(`SET session_replication_role=replica;INSERT INTO sgtca.comentarios_orientacao(id_versao,id_autor,texto,ancora,publicado_em) VALUES(${lit(v1)},${lit(A)},'Comentário publicado na versão 1','{"pagina":1}',clock_timestamp())`);
  assert.ok(ownProjects(students[0]).includes(p1)); assert.ok(teacherProjects(A).includes(p1));
  const before = Number(occupied(offerA));
  query(cancel(coord, e[0].id_inscricao, 'Aluno desistiu do curso neste semestre'));
  assert.equal(query(`SELECT i.estado||'|'||(p.arquivado_em IS NOT NULL) FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id WHERE i.id=${lit(e[0].id_inscricao)}`), 'cancelada|true');
  assert.equal(Number(occupied(offerA)), before - 1);
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(p1)}`), '1');
  assert.equal(query(`SELECT count(*) FROM public.mensagens_projeto WHERE id_projeto=${lit(p1)}`), '2');
  assert.ok(!ownProjects(students[0]).includes(p1)); assert.ok(!teacherProjects(A).includes(p1));
  denied(rt(students[0], `SELECT * FROM sgtca.consultar_projeto_proprio(${lit(p1)})`), /NAO_AUTORIZADO|NEGADO|NAO_ENCONTRADO/);
  denied(rt(students[0], `SELECT sgtca.listar_mensagens_canal(${lit(p1)},50,NULL,NULL)`), /CANAL_NAO_AUTORIZADO/);
  denied(rt(A, `SELECT sgtca.listar_mensagens_canal(${lit(p1)},50,NULL,NULL)`), /CANAL_NAO_AUTORIZADO/);
  denied(rt(A, `SELECT sgtca.modelo_revisao_orientador(${lit(p1)},${lit(v1)})`), /NAO_AUTORIZAD|NEGAD/);
  denied(rt(students[0], `SELECT sgtca.consultar_autorizacao_acervo(${lit(p1)})`), /ACERVO_AUTORIZACAO_NAO_AUTORIZADA/);
  const view = campaignView(students[0]);
  assert.equal(view.inscricao.estado, 'cancelada'); assert.equal(view.inscricao.id_projeto, null); assert.equal(view.acoes.inscrever, false);
  denied(rt(students[0], `SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(offerB)},${lit(randomUUID())})`), /SGTCA_INSCRICAO_EXISTENTE/);
  const ev = query(`SELECT string_agg(acao,',' ORDER BY acao) FROM sgtca.eventos_auditoria WHERE id_recurso IN (${lit(p1)},${lit(e[0].id_inscricao)}) AND acao IN ('projeto.arquivado','campanha.inscricao_cancelada')`);
  assert.equal(ev, 'campanha.inscricao_cancelada,projeto.arquivado');
  denied(`INSERT INTO sgtca.bancas_projeto(id_projeto,preparada_por) VALUES(${lit(p1)},${lit(coord)})`, /BANCA_PROJETO_ARQUIVADO/);
  assert.match(query("SELECT prosrc FROM pg_proc WHERE proname='listar_projetos_gestao_banca'"), /arquivado_em IS NULL/);
 });

 await check('coordenação lê o projeto arquivado (versões, pareceres, comentários, histórico e todas as mensagens); aluno e orientador não', () => {
  const a = json(coord, `SELECT sgtca.consultar_projeto_arquivado(${lit(p1)})`);
  assert.equal(a.versoes.length, 1); assert.equal(a.pareceres[0].parecer, 'Parecer publicado antes do cancelamento');
  assert.equal(a.comentarios.length, 1); assert.equal(a.historico[0].acao, 'cancelamento');
  const msgs = archive(coord, p1);
  assert.equal(msgs.arquivado, true); assert.deepEqual(msgs.mensagens.map(m => m.id), [m1.id, m2.id]);
  for (const who of [students[0], A, B]) {
   denied(rt(who, `SELECT sgtca.consultar_projeto_arquivado(${lit(p1)})`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
   denied(rt(who, `SELECT sgtca.listar_arquivamentos_campanha(${lit(campaign)})`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  }
  denied(rt(coord, `SELECT sgtca.consultar_projeto_arquivado(${lit(p2)})`), /SGTCA_PROJETO_NAO_ARQUIVADO/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='projeto.arquivo_consultado' AND id_recurso=${lit(p1)}`), '1');
  assert.ok(!query(`SELECT metadados::text FROM sgtca.eventos_auditoria WHERE acao='projeto.arquivo_consultado' AND id_recurso=${lit(p1)}`).includes('Parecer'));
 });

 await check('edição direta bloqueada: desarquivar, reconfirmar inscrição, alterar ou apagar o registro', () => {
  denied(`UPDATE public.projetos_tca SET arquivado_em=NULL WHERE id=${lit(p1)}`, /SGTCA_ARQUIVAMENTO_NAO_AUTORIZADO/);
  denied(`UPDATE public.projetos_tca SET arquivado_em=clock_timestamp() WHERE id=${lit(p2)}`, /SGTCA_ARQUIVAMENTO_NAO_AUTORIZADO/);
  denied(`UPDATE sgtca.inscricoes_campanhas SET estado='confirmada',cancelada_em=NULL,cancelada_por=NULL,motivo_cancelamento=NULL WHERE id=${lit(e[0].id_inscricao)}`, /SGTCA_WORKSPACE_INDISPONIVEL/);
  denied(`UPDATE sgtca.arquivamentos_projeto SET justificativa='Alterada depois do fato' WHERE id_projeto=${lit(p1)}`, /SGTCA_ARQUIVAMENTO_IMUTAVEL/);
  denied(`DELETE FROM sgtca.arquivamentos_projeto WHERE id_projeto=${lit(p1)}`, /SGTCA_ARQUIVAMENTO_IMUTAVEL/);
  for (const who of [students[0], A]) denied(reenroll(who, e[0].id_inscricao, 'mesmo_projeto'), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  denied(reenroll(coord, e[1].id_inscricao, 'mesmo_projeto'), /SGTCA_INSCRICAO_NAO_CANCELADA/);
  denied(reenroll(coord, e[0].id_inscricao, 'mesmo_projeto', offerB), /SGTCA_REINSCRICAO_OFERTA_ORIGINAL/);
  denied(reenroll(coord, e[0].id_inscricao, 'outro'), /SGTCA_REINSCRICAO_INVALIDA/);
 });

 await check('reinscrição no mesmo projeto: tudo volta, menos as mensagens anteriores (só a coordenação lê)', () => {
  const before = Number(occupied(offerA));
  const r = last(reenroll(coord, e[0].id_inscricao, 'mesmo_projeto', null, 'Aluno retornou e retoma o mesmo trabalho'));
  assert.equal(r.id_projeto, p1); assert.equal(r.mensagens_arquivadas, 2); assert.equal(Number(occupied(offerA)), before + 1);
  assert.equal(query(`SELECT i.estado||'|'||(i.cancelada_em IS NULL)||'|'||(p.arquivado_em IS NULL) FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id WHERE i.id=${lit(e[0].id_inscricao)}`), 'confirmada|true|true');
  assert.ok(ownProjects(students[0]).includes(p1)); assert.ok(teacherProjects(A).includes(p1));
  assert.ok(JSON.stringify(json(A, `SELECT sgtca.modelo_revisao_orientador(${lit(p1)},${lit(v1)})`)).includes('Parecer publicado antes do cancelamento'));
  assert.equal(list(students[0], p1).mensagens.length, 0); assert.equal(list(A, p1).mensagens.length, 0);
  const m3 = send(students[0], p1, 'Voltei ao projeto');
  assert.deepEqual(list(A, p1).mensagens.map(m => m.id), [m3.id]);
  const arc = archive(coord, p1);
  assert.equal(arc.arquivado, false); assert.deepEqual(arc.mensagens.map(m => m.id), [m1.id, m2.id]);
  assert.deepEqual(arc.trocas.map(t => t.tipo), ['cancelamento', 'reativacao']);
  assert.equal(campaignView(students[0]).inscricao.id_projeto, p1);
  denied(reenroll(coord, e[0].id_inscricao, 'mesmo_projeto'), /SGTCA_INSCRICAO_NAO_CANCELADA/);
 });

 let p1new, e1new;
 await check('reinscrição com projeto novo: nova inscrição e projeto; o antigo fica arquivado e só a coordenação o vê', () => {
  query(cancel(coord, e[0].id_inscricao, 'Aluno trancou novamente o curso'));
  const r = last(reenroll(coord, e[0].id_inscricao, 'projeto_novo', offerB, 'Aluno recomeça com novo tema e orientador'));
  p1new = r.id_projeto; e1new = r.id_inscricao;
  assert.notEqual(p1new, p1); assert.equal(r.id_projeto_anterior, p1);
  assert.equal(query(`SELECT id_professor||'|'||status||'|'||(arquivado_em IS NULL) FROM public.projetos_tca WHERE id=${lit(p1new)}`), `${B}|inscrito|true`);
  assert.equal(query(`SELECT arquivado_em IS NOT NULL FROM public.projetos_tca WHERE id=${lit(p1)}`), 't');
  assert.deepEqual(ownProjects(students[0]).filter(x => x === p1 || x === p1new), [p1new]);
  assert.ok(teacherProjects(B).includes(p1new)); assert.ok(!teacherProjects(A).includes(p1));
  const view = campaignView(students[0]); assert.equal(view.inscricao.id, e1new); assert.equal(view.inscricao.estado, 'confirmada'); assert.equal(view.inscricao.id_projeto, p1new);
  assert.equal(list(students[0], p1new).mensagens.length, 0);
  assert.equal(json(coord, `SELECT sgtca.consultar_projeto_arquivado(${lit(p1)})`).versoes.length, 1);
  denied(reenroll(coord, e[0].id_inscricao, 'mesmo_projeto'), /SGTCA_INSCRICAO_EXISTENTE/);
  denied(reenroll(coord, e[0].id_inscricao, 'projeto_novo', offerA), /SGTCA_INSCRICAO_EXISTENTE/);
  const log = json(coord, `SELECT sgtca.listar_arquivamentos_campanha(${lit(campaign)})`).arquivamentos.filter(x => x.id_inscricao === e[0].id_inscricao);
  assert.deepEqual(log.map(x => x.acao).sort(), ['cancelamento', 'cancelamento', 'nova_inscricao', 'reativacao']);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='campanha.reinscricao_coordenacao' AND id_recurso=${lit(e1new)}`), '1');
 });

 await check('recusas: banca existente, projeto encerrado, aluno sem vínculo na etapa, vagas esgotadas', () => {
  query(`SET session_replication_role=replica;INSERT INTO sgtca.bancas_projeto(id_projeto,preparada_por) VALUES(${lit(p3)},${lit(coord)})`);
  denied(cancel(coord, e[2].id_inscricao), /SGTCA_CANCELAMENTO_BANCA_EXISTENTE/);
  query(`SET session_replication_role=replica;UPDATE public.projetos_tca SET status='aprovado' WHERE id=${lit(p4)}`);
  denied(cancel(coord, e[3].id_inscricao), /SGTCA_CANCELAMENTO_PROJETO_ENCERRADO/);
  query(cancel(coord, e[4].id_inscricao, 'Cancelamento para testar recusas'));
  denied(reenroll(coord, e[4].id_inscricao, 'projeto_novo', offerOther), /SGTCA_ALUNO_NAO_ELEGIVEL/);
  const prev = occupied(offerA);
  query(`UPDATE sgtca.ofertas_orientacao SET capacidade=ocupadas WHERE id=${lit(offerA)}`);
  denied(reenroll(coord, e[4].id_inscricao, 'mesmo_projeto'), /SGTCA_VAGAS_ESGOTADAS/);
  assert.equal(query(`SELECT estado FROM sgtca.inscricoes_campanhas WHERE id=${lit(e[4].id_inscricao)}`), 'cancelada');
  assert.equal(query(`SELECT arquivado_em IS NOT NULL FROM public.projetos_tca WHERE id=${lit(p5)}`), 't');
  assert.equal(occupied(offerA), prev);
  query(`UPDATE sgtca.ofertas_orientacao SET capacidade=10 WHERE id=${lit(offerA)}`);
  for (const x of [e[2], e[3]]) assert.equal(query(`SELECT estado FROM sgtca.inscricoes_campanhas WHERE id=${lit(x.id_inscricao)}`), 'confirmada');
 });

 await check('troca de orientador (057) continua funcionando depois da 058', () => {
  const r = last(reassign(coord, e[1].id_inscricao, offerB));
  assert.equal(r.troca_orientador, true); assert.ok(teacherProjects(B).includes(p2));
 });

 await check('revisão: coordenação e canal na mesma hora esperam um pelo outro, sem deadlock (troca, cancelamento, reinscrição)', async () => {
  const lockProject = (project, enrollment) => launch(`BEGIN;SELECT pg_advisory_xact_lock(hashtextextended(${lit(project)},0));SELECT pg_sleep(1.2);
   SELECT id FROM sgtca.inscricoes_campanhas WHERE id=${lit(enrollment)} FOR SHARE;SELECT pg_sleep(0.3);COMMIT;`);
  const pause = ms => new Promise(r => setTimeout(r, ms));
  for (const [project, enrollment, sql] of [
   [p2, e[1].id_inscricao, reassign(coord, e[1].id_inscricao, offerA)],
   [p2, e[1].id_inscricao, cancel(coord, e[1].id_inscricao, 'Cancelamento concorrente com o canal')],
   [p2, e[1].id_inscricao, reenroll(coord, e[1].id_inscricao, 'mesmo_projeto', null, 'Reinscrição concorrente com o canal')]]) {
   const a = lockProject(project, enrollment); await pause(400);
   const b = launch(sql);
   const [ra, rb] = await Promise.all([a, b]);
   assert.equal(ra.code, 0, ra.err); assert.equal(rb.code, 0, rb.err);
   assert.doesNotMatch(ra.err + rb.err, /deadlock/i);
  }
  assert.equal(query(`SELECT estado FROM sgtca.inscricoes_campanhas WHERE id=${lit(e[1].id_inscricao)}`), 'confirmada');
 });

 await check('revisão: projeto reativado depois do lote de produção entra pela exceção (não fica preso em inscrito)', () => {
  const s6 = students[5], e6 = e[5], p6 = e6.id_projeto;
  query(cancel(coord, e6.id_inscricao, 'Cancelado antes do início da produção'));
  query(`UPDATE sgtca.campanhas_academicas SET estado='encerrada' WHERE id=${lit(campaign)}`);
  const expected = query(`SELECT count(*) FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id WHERE i.id_campanha=${lit(campaign)} AND i.estado='confirmada' AND p.status='inscrito'`);
  last(rt(coord, `SELECT sgtca.iniciar_producao_campanha(${lit(campaign)},${lit(randomUUID())},${expected})`));
  assert.equal(query(`SELECT status FROM public.projetos_tca WHERE id=${lit(p6)}`), 'inscrito');
  last(reenroll(coord, e6.id_inscricao, 'mesmo_projeto', null, 'Aluno voltou depois do início da produção'));
  last(rt(coord, `SELECT sgtca.iniciar_producao_projeto_excecao(${lit(p6)},${lit(s6)},${lit(randomUUID())},'Reativado depois do lote de produção')`));
  assert.equal(query(`SELECT status FROM public.projetos_tca WHERE id=${lit(p6)}`), 'em_producao');
  denied(rt(coord, `SELECT sgtca.iniciar_producao_projeto_excecao(${lit(p2)},${lit(students[1])},${lit(randomUUID())},'Projeto que já estava no lote')`), /PRODUCAO_EXCECAO_INVALIDA|PRODUCAO_PROJETO_ESTADO_INVALIDO/);
 });

 report.ok = true;
}

main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'enrollment-cancellation-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
