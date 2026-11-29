'use strict';
// Ensaio SQL sintético e isolado da migração 090 (F2-R2: correções da revisão da fase 2).
//   I-2 parecer auditado em sgtca.eventos_auditoria (e a cópia única dos eventos antigos);
//   I-3 campanha padrão da lista de Projetos (e M-7/M-8: envios que contam, vínculo vigente);
//   I-4 exportação de Projetos auditada; I-6 campanha com inscrição não volta ao rascunho.
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Um parecer é publicado ANTES da 090,
// pelo caminho antigo, para provar a cópia. Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database, timeoutMs: 60000});
const ids = Object.fromEntries(['student', 'teacher', 'project', 'version', 'offer', 'inscription'].map(k => [k, randomUUID()]));
const report = {database, scope: 'synthetic-local-postgresql-phase2-review-fixes', checks: [], migrations: [], limitations: [
 'Identidade de Auth sintética (sgtca.actor_id). O parecer usa projeto legado (mesmo arranjo dos ensaios da 044/076/079);',
 'a lista e a exportação usam campanhas novas com inscrição pela RPC real. Rotas HTTP e telas ficam nos testes Node.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (id, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; ${id ? `SELECT set_config('sgtca.actor_id',${lit(id)},true);` : ''} SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${sql}; COMMIT;`;
const json = (id, sql) => JSON.parse(query(api(id, sql)).split(/\r?\n/).filter(Boolean).at(-1));
function denied(id, sql, marker) {const r = raw(api(id, sql)); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const count = sql => Number(query(sql));
function person(nome, role, grant, scope) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(id)},${lit(grant)},${lit(scope ? 'campanha' : 'global')},${scope ? lit(scope) : 'NULL'},'Concessão sintética F2-R2.');` : ''));
 return id;
}
const parecer = (o) => json(ids.teacher, `SELECT row_to_json(r) FROM sgtca.salvar_parecer_orientador_contextual(${lit(ids.project)},${lit(ids.version)},${lit(o.review || randomUUID())},${lit(o.request || randomUUID())},${lit(o.texto || 'Parecer sintético F2-R2')},${o.publicar ? 'true' : 'false'},${o.esperada ?? 0},${lit(o.justificativa ?? null)}) r`);

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611190090_phase2_review_fixes.sql'));
 let antigo = null;
 for (const file of migrations) {
  report.stage = file;
  if (file.startsWith('202610060038')) {
   // Projeto legado com inscrição na campanha legada (como nos ensaios da 044, 076 e 079).
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
    (${lit(ids.student)},'Aluna Sintética',${lit(ids.student + '@example.test')},'aluno'),
    (${lit(ids.teacher)},'Orientador Sintético',${lit(ids.teacher + '@example.test')},'professor');
    INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
    (${lit(ids.project)},${lit(ids.student)},${lit(ids.teacher)},'Projeto sintético','em_producao');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
    (${lit(ids.student)},'aluno','global','Fixture F2-R2'),(${lit(ids.teacher)},'professor_orientador','global','Fixture F2-R2');`);
   ids.legacyCampaign = query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
   ids.legacyStage = query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
   query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
    (${lit(ids.offer)},${lit(ids.legacyCampaign)},${lit(ids.legacyStage)},${lit(ids.teacher)},'Orientador Sintético',10,1);
    INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado) VALUES
    (${lit(ids.inscription)},${lit(ids.legacyCampaign)},${lit(ids.offer)},${lit(ids.student)},${lit(randomUUID())},${lit(ids.project)});`);
  }
  if (file.startsWith('202611190090')) {
   // Antes da 090: versão pronta e um rascunho de parecer salvo pelo caminho antigo (só public.eventos_auditoria).
   query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
    VALUES(${lit(ids.version)},${lit(ids.project)},1,'synthetic.pdf','application/pdf',32,${lit('a'.repeat(64))},${lit(ids.project + '/' + ids.version + '/original.pdf')},'quarentena',${lit(ids.student)});
    UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(ids.version)};`);
   antigo = parecer({publicar: false, texto: 'Rascunho antigo, antes da 090'});
   assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao LIKE 'parecer.%'`), 0);
   assert.equal(count(`SELECT count(*) FROM public.eventos_auditoria WHERE evento='rascunho_parecer_salvo'`), 1);
  }
  const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 await check('090: catálogo — funções novas e alteradas: definer, dono sgtca_owner, search_path fixo; a API executa só as públicas', () => {
  const publicas = ['sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)', 'sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer)',
   'sgtca.exportar_projetos_coordenacao(uuid,uuid[])', 'sgtca.configurar_campanha(uuid,text,timestamptz,timestamptz,text)'];
  const internas = ['sgtca._salvar_parecer_orientador_contextual_antes_090(uuid,uuid,uuid,uuid,text,boolean,bigint,text)', 'sgtca._projetos_coordenacao_090(uuid,uuid)', 'sgtca._campanhas_projetos_090(uuid)'];
  for (const f of [...publicas, ...internas]) {
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp', f);
   for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' && publicas.includes(f) ? 't' : 'f', role + ' ' + f);
  }
 });

 await check('090 (I-2): cópia única — o rascunho salvo antes da 090 aparece em sgtca.eventos_auditoria com a data, o ator e o projeto', () => {
  const e = JSON.parse(query(`SELECT row_to_json(x) FROM (SELECT s.acao,s.recurso,s.id_recurso,s.id_ator,s.ator_tipo,s.metadados,s.ocorrido_em=o.ocorrido_em AS mesma_data
   FROM sgtca.eventos_auditoria s JOIN public.eventos_auditoria o ON o.id::text=s.metadados->>'id_evento_origem') x`));
  assert.equal(e.acao, 'parecer.rascunho_salvo'); assert.equal(e.recurso, 'projeto'); assert.equal(e.id_recurso, ids.project);
  assert.equal(e.id_ator, ids.teacher); assert.equal(e.ator_tipo, 'usuario'); assert.equal(e.mesma_data, true);
  assert.equal(e.metadados.id_revisao, antigo.id); assert.equal(e.metadados.copiado_de, 'public.eventos_auditoria');
  assert.ok(!JSON.stringify(e).includes('Rascunho antigo'), 'o texto do parecer não vai para a auditoria');
 });

 const auditor = person('Auditoria Sintética', 'admin', 'auditoria');
 const auditoria = (acao, idRecurso) => json(auditor, `SELECT sgtca.consultar_auditoria(now()-interval '1 day',now()+interval '1 hour',${lit(acao)},NULL,${lit(idRecurso)},NULL,NULL,100,NULL,NULL,false)`).eventos;

 await check('090 (I-2): publicar e corrigir o parecer gravam parecer.publicado na auditoria (sem texto); a Auditoria acha pelo projeto e pelo orientador', () => {
  const pubAntes = count(`SELECT count(*) FROM public.eventos_auditoria WHERE evento='parecer_orientacao_publicado'`);
  const req = randomUUID();
  const r1 = parecer({request: req, review: antigo.id, publicar: true, esperada: antigo.versao_controle, texto: 'Parecer sintético publicado'});
  assert.equal(r1.concluida, true);
  const ev = () => JSON.parse(query(`SELECT COALESCE(jsonb_agg(jsonb_build_object('acao',acao,'recurso',recurso,'id',id_recurso,'ator',id_ator,'m',metadados) ORDER BY ocorrido_em),'[]') FROM sgtca.eventos_auditoria WHERE acao LIKE 'parecer.%' AND NOT metadados ? 'copiado_de'`));
  let lista = ev();
  assert.equal(lista.length, 1); assert.equal(lista[0].acao, 'parecer.publicado'); assert.equal(lista[0].recurso, 'projeto');
  assert.equal(lista[0].id, ids.project); assert.equal(lista[0].ator, ids.teacher);
  assert.deepEqual(lista[0].m, {id_versao: ids.version, id_revisao: r1.id, numero_revisao: 1, versao_controle: r1.versao_controle, correcao: false});
  // O evento antigo continua um só por operação (não duplicado em public.eventos_auditoria).
  assert.equal(count(`SELECT count(*) FROM public.eventos_auditoria WHERE evento='parecer_orientacao_publicado'`), pubAntes + 1);
  // Repetição idempotente da mesma requisição: mesma resposta, nenhum evento novo em nenhuma das tabelas.
  const again = parecer({request: req, review: antigo.id, publicar: true, esperada: antigo.versao_controle, texto: 'Parecer sintético publicado'});
  assert.equal(again.id, r1.id); assert.equal(ev().length, 1);
  assert.equal(count(`SELECT count(*) FROM public.eventos_auditoria WHERE evento='parecer_orientacao_publicado'`), pubAntes + 1);
  // Correção (nova revisão) com justificativa: outro evento, marcado como correção, sem a justificativa.
  const r2 = parecer({publicar: true, esperada: r1.versao_controle, texto: 'Parecer sintético corrigido', justificativa: 'Justificativa sintética da correção'});
  lista = ev(); assert.equal(lista.length, 2); assert.equal(lista[1].m.correcao, true); assert.equal(lista[1].m.numero_revisao, 2); assert.equal(lista[1].m.id_revisao, r2.id);
  const texto = query(`SELECT string_agg(metadados::text,' ') FROM sgtca.eventos_auditoria WHERE acao LIKE 'parecer.%'`);
  for (const proibido of ['Parecer sintético', 'Justificativa sintética']) assert.ok(!texto.includes(proibido), proibido);
  // Recusa (versão esperada desatualizada) não grava evento: a transação inteira volta.
  denied(ids.teacher, `SELECT sgtca.salvar_parecer_orientador_contextual(${lit(ids.project)},${lit(ids.version)},${lit(randomUUID())},${lit(randomUUID())},'Parecer sintético atrasado',true,1,'Justificativa sintética atrasada')`, /REVISAO_DESATUALIZADA/);
  assert.equal(ev().length, 2);
  // Pela tela de Auditoria (068): filtro pelo projeto e pelo e-mail do orientador.
  const porProjeto = auditoria('parecer.', ids.project);
  assert.equal(porProjeto.length, 3, 'dois publicados agora e o rascunho copiado');
  assert.ok(porProjeto.every(e => e.recurso === 'projeto' && e.id_recurso === ids.project));
  const porAtor = json(auditor, `SELECT sgtca.consultar_auditoria(now()-interval '1 day',now()+interval '1 hour','parecer.publicado',NULL,NULL,${lit(ids.teacher + '@example.test')},NULL,100,NULL,NULL,false)`).eventos;
  assert.equal(porAtor.length, 2);
 });

 await check('090 (I-2): sem ator ou sem vínculo, nada é gravado (a recusa da 043 continua valendo)', () => {
  const antes = count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao LIKE 'parecer.%'`);
  denied(null, `SELECT sgtca.salvar_parecer_orientador_contextual(${lit(ids.project)},${lit(ids.version)},${lit(randomUUID())},${lit(randomUUID())},'Parecer indevido',true,0,NULL)`, /ATOR_AUSENTE/);
  denied(ids.student, `SELECT sgtca.salvar_parecer_orientador_contextual(${lit(ids.project)},${lit(ids.version)},${lit(randomUUID())},${lit(randomUUID())},'Parecer indevido',true,0,NULL)`, /REVISAO_NAO_AUTORIZADA|ATOR_NAO_AUTORIZADO/);
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao LIKE 'parecer.%'`), antes);
 });

 // ───── campanhas novas para a lista, a exportação e o rascunho ─────
 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), klass = randomUUID(), klassOld = randomUUID();
 const [campAberta, campRascunho, campCancelada, campAgendada] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
 const offer = randomUUID(), offerAg = randomUUID();
 const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
 const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
 const coordOutra = person('Coordenação de Outra Campanha', 'professor', 'coordenacao', campRascunho);
 const helena = person('Helena Brandão', 'professor', 'professor_orientador');
 const alunos = ['Ana Prado', 'Bruno Lima', 'Carla Nogueira'].map(n => person(n, 'aluno', 'aluno'));
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('R2'))},'Unidade F2-R2');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(code('CIC'))},'Ciclo 2026','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'T1','3º A'),(${lit(klassOld)},${lit(cycle)},${lit(stage)},'T0','Turma antiga');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em,criada_em) VALUES
   (${lit(campAberta)},${lit(cycle)},${lit(code('AB'))},'Campanha em andamento','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day',clock_timestamp()-interval '30 days'),
   (${lit(campAgendada)},${lit(cycle)},${lit(code('AG'))},'Campanha agendada','agendada',clock_timestamp()+interval '5 days',clock_timestamp()+interval '9 days',clock_timestamp()-interval '3 days'),
   (${lit(campCancelada)},${lit(cycle)},${lit(code('CA'))},'Campanha cancelada','cancelada',NULL,NULL,clock_timestamp()-interval '2 days'),
   (${lit(campRascunho)},${lit(cycle)},${lit(code('RA'))},'Campanha do ano seguinte','rascunho',NULL,NULL,clock_timestamp()-interval '1 hour');
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
   (${lit(offer)},${lit(campAberta)},${lit(stage)},${lit(helena)},'Profa. Helena',10,0),(${lit(offerAg)},${lit(campAgendada)},${lit(stage)},${lit(helena)},'Profa. Helena',10,0);
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campAberta)},${lit(klass)}),(${lit(campAgendada)},${lit(klass)});`);
 alunos.forEach(s => query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(klass)},clock_timestamp()-interval '2 days')`));
 const projetos = alunos.map(s => json(s, `SELECT sgtca.inscrever_em_campanha(${lit(campAberta)},${lit(offer)},${lit(randomUUID())})`).id_projeto);
 // M-8: vínculo legado e vínculo futuro na "Turma antiga" para a Ana não aparecem; M-7: versão rejeitada não conta.
 const sql = ['SET session_replication_role=replica;',
  `INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em,legado) VALUES(${lit(alunos[0])},${lit(klassOld)},clock_timestamp()-interval '400 days',true);`,
  `UPDATE public.projetos_tca SET status='em_producao',tema_proposto='Tema sintético' WHERE id=ANY(ARRAY[${projetos.map(lit).join(',')}]::uuid[]);`];
 for (const [k, estado, dias] of [[1, 'pronto', 5], [2, 'rejeitado', 1]]) {
  const v = randomUUID();
  sql.push(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por,inspecao_estado,criado_em)
   VALUES(${lit(v)},${lit(projetos[1])},${k},'x.pdf','application/pdf',32,${lit(createHash('sha256').update(v).digest('hex'))},${lit(projetos[1] + '/' + v + '/o.pdf')},${lit(estado)},${lit(alunos[1])},${lit(estado === 'pronto' ? 'aprovado' : 'rejeitado')},now()-interval '${dias} days');`);
 }
 query(sql.join('\n'));
 // Desde a 114 o gatilho recusa um 2º vínculo aberto no mesmo ciclo; o vínculo futuro só existe como dado antigo, anterior
 // ao gatilho, e por isso entra com os gatilhos desligados nesta sessão (a leitura da lista é o que se confere).
 query(`SET session_replication_role=replica;
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(alunos[2])},${lit(klassOld)},clock_timestamp()+interval '30 days');`);
 const list = (actor, camp = null) => json(actor, `SELECT sgtca.listar_projetos_coordenacao(${lit(camp)},'',NULL,NULL,NULL,1,20)`);

 await check('090 (I-3): sem campanha escolhida, a lista abre na campanha em andamento, não no rascunho nem na cancelada mais novos', () => {
  const r = list(coord);
  assert.equal(r.campanha.id, campAberta);
  assert.deepEqual(r.campanhas.map(c => c.id), [campAberta, campAgendada, campRascunho, campCancelada], 'ordem do Início; rascunho e cancelada no fim');
  assert.equal(r.total, 3);
  // Rascunho e cancelada continuam escolhíveis no seletor.
  assert.equal(list(coord, campRascunho).campanha.id, campRascunho);
  assert.equal(list(coord, campCancelada).total, 0);
  // Quem só gerencia um rascunho continua vendo esse rascunho (é o único da lista).
  assert.equal(list(coordOutra).campanha.id, campRascunho);
 });

 await check('090 (M-7, M-8): versões e último envio contam só envios válidos; turma só pelo vínculo vigente', () => {
  const p = Object.fromEntries(list(coord, campAberta).itens.map(i => [i.aluno, i]));
  assert.equal(p['Bruno Lima'].versoes, 1, 'a versão rejeitada não conta');
  assert.ok(Date.now() - Date.parse(p['Bruno Lima'].ultimo_envio) > 4 * 86400000, 'último envio = a versão válida, de 5 dias');
  assert.equal(p['Ana Prado'].turma, '3º A', 'vínculo legado fica de fora');
  assert.equal(p['Carla Nogueira'].turma, '3º A', 'vínculo que ainda não começou fica de fora');
 });

 const exportar = (actor, camp, lista) => json(actor, `SELECT sgtca.exportar_projetos_coordenacao(${lit(camp)},ARRAY[${lista.map(lit).join(',')}]::uuid[])`);
 await check('090 (I-4): exportação devolve só os projetos da campanha pedidos e grava projetos.exportados (campanha e quantidade, sem nomes)', () => {
  const antes = count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='projetos.exportados'`);
  const r = exportar(coord, campAberta, [projetos[0], projetos[2], projetos[2], ids.project, randomUUID()]);
  assert.deepEqual(r.itens.map(i => i.aluno), ['Ana Prado', 'Carla Nogueira']);
  assert.deepEqual(Object.keys(r.itens[0]).sort(), ['aluno', 'estado_projeto', 'etapa', 'id_projeto', 'orientador', 'tema', 'turma', 'ultimo_envio', 'versoes']);
  assert.equal(r.campanha.id, campAberta);
  const e = JSON.parse(query(`SELECT row_to_json(x) FROM (SELECT id_ator,recurso,id_recurso,metadados FROM sgtca.eventos_auditoria WHERE acao='projetos.exportados' ORDER BY ocorrido_em DESC LIMIT 1) x`));
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='projetos.exportados'`), antes + 1);
  assert.deepEqual(e, {id_ator: coord, recurso: 'campanha', id_recurso: campAberta, metadados: {quantidade: 2, pedidos: 4, formato: 'csv'}});
  assert.equal(auditoria('projetos.exportados', campAberta).length, 1, 'a tela de Auditoria acha a exportação');
 });

 await check('090 (I-4): negativos — outra coordenação, aluno, orientador, sem sessão; lista vazia, nula ou com nulo; nenhum evento', () => {
  const antes = count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='projetos.exportados'`);
  for (const actor of [coordOutra, alunos[0], helena]) denied(actor, `SELECT sgtca.exportar_projetos_coordenacao(${lit(campAberta)},ARRAY[${lit(projetos[0])}]::uuid[])`, /SGTCA_PERMISSAO_NEGADA|SGTCA_ACESSO_NEGADO/);
  denied(null, `SELECT sgtca.exportar_projetos_coordenacao(${lit(campAberta)},ARRAY[${lit(projetos[0])}]::uuid[])`, /SGTCA_ATOR_AUSENTE/);
  for (const arr of ['ARRAY[]::uuid[]', 'NULL', `ARRAY[${lit(projetos[0])},NULL]::uuid[]`])
   denied(coord, `SELECT sgtca.exportar_projetos_coordenacao(${lit(campAberta)},${arr})`, /PROJETOS_ENTRADA_INVALIDA/);
  denied(coord, `SELECT sgtca.exportar_projetos_coordenacao(${lit(randomUUID())},ARRAY[${lit(projetos[0])}]::uuid[])`, /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='projetos.exportados'`), antes);
 });

 const configurar = (camp, estado, janela) => `SELECT sgtca.configurar_campanha(${lit(camp)},${lit(estado)},${janela ? "clock_timestamp()+interval '1 day'" : 'NULL'},${janela ? "clock_timestamp()+interval '2 days'" : 'NULL'},'Justificativa sintética F2-R2')`;
 await check('090 (I-6): campanha com inscrição confirmada não volta ao rascunho; a inscrita continua vendo a campanha', () => {
  const antes = count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='campanha.configurada' AND id_recurso=${lit(campAberta)}`);
  denied(coord, configurar(campAberta, 'rascunho'), /SGTCA_CAMPANHA_COM_INSCRICOES/);
  assert.equal(query(`SELECT estado FROM sgtca.campanhas_academicas WHERE id=${lit(campAberta)}`), 'aberta');
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='campanha.configurada' AND id_recurso=${lit(campAberta)}`), antes);
  json(alunos[0], `SELECT sgtca.consultar_campanha(${lit(campAberta)})`); // não é negada: a campanha segue visível para a inscrita
  // Sem inscrição, a volta ao rascunho continua permitida (agendada → rascunho), e as outras mudanças também.
  assert.equal(json(coord, configurar(campAgendada, 'rascunho')).estado, 'rascunho');
  assert.equal(json(coord, configurar(campAgendada, 'agendada', true)).estado, 'agendada');
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'phase2-review-fixes-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, stage: report.stage}));
});
