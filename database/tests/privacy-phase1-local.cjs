'use strict';
// Ensaio SQL sintético e isolado da migração 079 (F1-N: tabelas novas da fase 1 em "Meus dados" e na exclusão da conta).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database, timeoutMs: 60000});
const ids = Object.fromEntries(['student','teacher','otherStudent','otherTeacher','coord','project','otherProject','version','otherVersion','offer','inscription','otherOffer','otherInscription'].map(k => [k, randomUUID()]));
const report = {database, scope: 'synthetic-local-postgresql-privacy-phase1', checks: [], migrations: [], limitations: [
 'Identidade de Auth sintética (sgtca.actor_id); projetos legados (campanha legada). As linhas de conferência e os itens da lista',
 'são inseridos como fixture (a confirmação com lista é provada no ensaio da 075).'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (id, sql, extra = '') => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(id)},true); SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${extra} ${sql}; COMMIT;`;
const json = (id, sql, extra) => JSON.parse(query(api(id, sql, extra)).split(/\r?\n/).filter(Boolean).at(-1));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const exportar = id => json(id, 'SELECT sgtca.exportar_meus_dados()');
const comentar = (teacher, project, version, texto) => json(teacher, `SELECT sgtca.salvar_comentario_versao(${lit(project)},${lit(version)},NULL,'publicar',${lit(randomUUID())},0,${lit(texto)},'{"pagina":1,"regiao":null,"trecho":"trecho"}'::jsonb)`).id_comentario;
const parecer = (teacher, project, version, texto) => json(teacher, `SELECT row_to_json(r) FROM sgtca.salvar_parecer_orientador_contextual(${lit(project)},${lit(version)},${lit(randomUUID())},${lit(randomUUID())},${lit(texto)},true,0,NULL) r`);
const counts = () => query(`SELECT (SELECT count(*) FROM sgtca.conferencias_versao)||'|'||(SELECT count(*) FROM sgtca.marcas_correcao_aluno)||'|'||(SELECT count(*) FROM sgtca.pareceres_vistos_aluno)||'|'||(SELECT count(*) FROM sgtca.itens_conferencia_campanha)`);

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611180079_privacy_phase1_tables.sql'));
 for (const file of migrations) {
  report.stage = file;
  if (file.startsWith('202610060038')) {
   // Mesmo arranjo dos ensaios da 044 e da 076: projetos legados com inscrição na campanha legada.
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
    (${lit(ids.student)},'Aluna Titular',${lit(ids.student + '@example.test')},'aluno'),
    (${lit(ids.otherStudent)},'Outro aluno',${lit(ids.otherStudent + '@example.test')},'aluno'),
    (${lit(ids.teacher)},'Orientador sintético',${lit(ids.teacher + '@example.test')},'professor'),
    (${lit(ids.otherTeacher)},'Outro orientador',${lit(ids.otherTeacher + '@example.test')},'professor'),
    (${lit(ids.coord)},'Coordenação sintética',${lit(ids.coord + '@example.test')},'professor');
    INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
    (${lit(ids.project)},${lit(ids.student)},${lit(ids.teacher)},'Projeto da titular','em_producao'),
    (${lit(ids.otherProject)},${lit(ids.otherStudent)},${lit(ids.otherTeacher)},'Projeto de outra pessoa','em_producao');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
    (${lit(ids.student)},'aluno','global','Fixture F1-N'),(${lit(ids.otherStudent)},'aluno','global','Fixture F1-N'),
    (${lit(ids.teacher)},'professor_orientador','global','Fixture F1-N'),(${lit(ids.otherTeacher)},'professor_orientador','global','Fixture F1-N'),
    (${lit(ids.coord)},'coordenacao','global','Fixture F1-N');`);
   ids.campaign = query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
   ids.stage = query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
   query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
    (${lit(ids.offer)},${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.teacher)},'Orientador sintético',10,1),
    (${lit(ids.otherOffer)},${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.otherTeacher)},'Outro orientador',10,1);
    INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado) VALUES
    (${lit(ids.inscription)},${lit(ids.campaign)},${lit(ids.offer)},${lit(ids.student)},${lit(randomUUID())},${lit(ids.project)}),
    (${lit(ids.otherInscription)},${lit(ids.campaign)},${lit(ids.otherOffer)},${lit(ids.otherStudent)},${lit(randomUUID())},${lit(ids.otherProject)});`);
  }
  const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 for (const [v, p] of [[ids.version, ids.project], [ids.otherVersion, ids.otherProject]]) {
  const owner = p === ids.project ? ids.student : ids.otherStudent;
  query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(v)},${lit(p)},1,'synthetic.pdf','application/pdf',32,${lit('a'.repeat(64))},${lit(p + '/' + v + '/original.pdf')},'quarentena',${lit(owner)});
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(v)};`);
 }
 // Fixture: lista escrita pela coordenação e a conferência de cada aluno (como a confirmação da 075 grava).
 query(`INSERT INTO sgtca.itens_conferencia_campanha(id_campanha,ordem,texto,criado_por) VALUES
   (${lit(ids.campaign)},1,'Revisei as normas da ABNT',${lit(ids.coord)}),(${lit(ids.campaign)},2,'Conferi as referências',${lit(ids.coord)});
  INSERT INTO sgtca.conferencias_versao(id_versao,id_projeto,id_campanha,id_aluno,id_item,ordem,texto)
   SELECT ${lit(ids.version)},${lit(ids.project)},${lit(ids.campaign)},${lit(ids.student)},i.id,i.ordem,i.texto FROM sgtca.itens_conferencia_campanha i;
  INSERT INTO sgtca.conferencias_versao(id_versao,id_projeto,id_campanha,id_aluno,id_item,ordem,texto)
   VALUES(${lit(ids.otherVersion)},${lit(ids.otherProject)},${lit(ids.campaign)},${lit(ids.otherStudent)},gen_random_uuid(),1,'Item que só o outro aluno marcou');`);
 // Pelas RPCs reais: correções, marcas, pareceres e carimbos dos dois alunos.
 const c1 = comentar(ids.teacher, ids.project, ids.version, 'Texto do orientador sobre a introdução');
 const c2 = comentar(ids.teacher, ids.project, ids.version, 'Texto do orientador sobre o método');
 const o1 = comentar(ids.otherTeacher, ids.otherProject, ids.otherVersion, 'Correção para outra pessoa');
 json(ids.student, `SELECT sgtca.marcar_correcao_aluno(${lit(ids.project)},${lit(ids.version)},${lit(c1)},'feito')`);
 json(ids.student, `SELECT sgtca.marcar_correcao_aluno(${lit(ids.project)},${lit(ids.version)},${lit(c2)},'a_fazer')`);
 json(ids.otherStudent, `SELECT sgtca.marcar_correcao_aluno(${lit(ids.otherProject)},${lit(ids.otherVersion)},${lit(o1)},'feito')`);
 parecer(ids.teacher, ids.project, ids.version, 'Parecer do orientador da titular');
 parecer(ids.otherTeacher, ids.otherProject, ids.otherVersion, 'Parecer de outra pessoa');
 const visto = json(ids.student, `SELECT sgtca.registrar_parecer_visto(${lit(ids.project)},${lit(ids.version)})`).parecer.visto_em;
 json(ids.otherStudent, `SELECT sgtca.registrar_parecer_visto(${lit(ids.otherProject)},${lit(ids.otherVersion)})`);

 await check('079: catálogo — envoltória SECURITY DEFINER com search_path fixo e dono sgtca_owner; a API executa só ela', () => {
  assert.equal(query(`SELECT p.prosecdef||'|'||array_to_string(p.proconfig,',')||'|'||pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid='sgtca.exportar_meus_dados()'::regprocedure`),
   'true|search_path=pg_catalog, pg_temp|sgtca_owner');
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca.exportar_meus_dados()','EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role);
   for (const f of ['sgtca._exportar_meus_dados_074()', 'sgtca._exportar_meus_dados_069()', 'sgtca._painel_excluir_conta_071(text,uuid,text)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), 'f', role + ' ' + f);
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca.painel_excluir_conta(text,uuid,text)','EXECUTE')`), role === 'sgtca_api' ? 't' : 'f');
  }
  denied(api(ids.student, 'SELECT sgtca._exportar_meus_dados_074()'), /permission denied/);
  // painel_excluir_conta continua chegando à envoltória da 074 (esta migração não a altera). Migrações posteriores a envolvem
  // de novo (080: _painel_excluir_conta_074; 088: _painel_excluir_conta_antes_088 …). F2-R2: em vez de exigir o nome do elo
  // vizinho, percorre a cadeia pelo pg_proc até a 074; cada elo interno é definer, com search_path fixo e fora da API.
  // O comportamento da exclusão é conferido de fato na última verificação deste ensaio.
  const cadeia = ['painel_excluir_conta'];
  for (let i = 0; i < 12 && !cadeia.includes('_painel_excluir_conta_074') && !cadeia.includes('_apagar_apresentacao_orientador_074'); i++) {
   const src = query(`SELECT prosrc FROM pg_proc WHERE oid=${lit('sgtca.' + cadeia.at(-1) + '(text,uuid,text)')}::regprocedure`);
   const prox = src.match(/sgtca\.(_painel_excluir_conta_[a-z0-9_]+)\s*\(/) || src.match(/sgtca\.(_apagar_apresentacao_orientador_074)\s*\(/);
   assert.ok(prox, 'elo seguinte não encontrado em ' + cadeia.at(-1));
   assert.ok(!cadeia.includes(prox[1]), 'cadeia circular em ' + prox[1]);
   cadeia.push(prox[1]);
  }
  assert.ok(cadeia.includes('_painel_excluir_conta_074') || cadeia.includes('_apagar_apresentacao_orientador_074'), 'cadeia: ' + cadeia.join(' -> '));
  for (const f of cadeia.slice(1).filter(n => n.startsWith('_painel_excluir_conta_'))) {
   const sig = 'sgtca.' + f + '(text,uuid,text)';
   assert.equal(query(`SELECT p.prosecdef||'|'||array_to_string(p.proconfig,',') FROM pg_proc p WHERE p.oid=${lit(sig)}::regprocedure`), 'true|search_path=pg_catalog, pg_temp', f);
   assert.equal(query(`SELECT has_function_privilege('sgtca_api',${lit(sig)},'EXECUTE')`), 'f', f);
  }
 });

 await check('079: "Meus dados" da titular traz conferências, marcas e carimbos dela, sem texto do orientador nem dados de outra pessoa', () => {
  const d = exportar(ids.student);
  const a = d.acompanhamento_das_versoes;
  assert.deepEqual(a.conferencias_de_envio.map(c => [c.projeto, c.versao, c.itens_marcados]),
   [['Projeto da titular', 1, [{ordem: 1, texto: 'Revisei as normas da ABNT'}, {ordem: 2, texto: 'Conferi as referências'}]]]);
  assert.ok(a.conferencias_de_envio[0].confirmada_em);
  assert.deepEqual(a.marcas_de_correcao.map(m => [m.projeto, m.versao, m.estado]), [['Projeto da titular', 1, 'feito'], ['Projeto da titular', 1, 'a_fazer']]);
  assert.ok(a.marcas_de_correcao.every(m => m.marcada_em && m.alterada_em && m.comentario_publicado_em));
  assert.deepEqual(a.pareceres_vistos.map(p => [p.projeto, p.versao, p.numero_revisao]), [['Projeto da titular', 1, 1]]);
  assert.equal(new Date(a.pareceres_vistos[0].visto_em).getTime(), new Date(visto).getTime());
  assert.deepEqual(a.itens_de_conferencia_escritos, []);
  assert.match(d.observacao, /acompanhamento_das_versoes/);
  assert.equal(d.conta.nome, 'Aluna Titular', 'o arquivo da 069 continua igual');
  const text = JSON.stringify(d);
  for (const alheio of ['Texto do orientador', 'Parecer do orientador', 'outra pessoa', 'Item que só o outro aluno marcou', ids.otherStudent, ids.otherProject])
   assert.ok(!text.includes(alheio), 'não sai: ' + alheio);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='lgpd.dados_exportados' AND id_ator=${lit(ids.student)}`), '1', 'exportação auditada uma vez');
 });

 await check('079: cada titular recebe só o próprio; orientador e coordenação recebem listas vazias (e a coordenação, os itens que escreveu)', () => {
  const o = exportar(ids.otherStudent).acompanhamento_das_versoes;
  assert.deepEqual(o.conferencias_de_envio.map(c => c.itens_marcados), [[{ordem: 1, texto: 'Item que só o outro aluno marcou'}]]);
  assert.deepEqual(o.marcas_de_correcao.map(m => [m.projeto, m.estado]), [['Projeto de outra pessoa', 'feito']]);
  assert.equal(o.pareceres_vistos.length, 1);
  assert.ok(!JSON.stringify(o).includes('Projeto da titular'));
  const t = exportar(ids.teacher).acompanhamento_das_versoes;
  assert.deepEqual(t, {conferencias_de_envio: [], marcas_de_correcao: [], pareceres_vistos: [], itens_de_conferencia_escritos: []});
  const c = exportar(ids.coord).acompanhamento_das_versoes;
  assert.deepEqual(c.itens_de_conferencia_escritos.map(i => [i.ordem, i.texto]), [[1, 'Revisei as normas da ABNT'], [2, 'Conferi as referências']]);
  assert.deepEqual([c.conferencias_de_envio, c.marcas_de_correcao, c.pareceres_vistos], [[], [], []]);
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT sgtca.exportar_meus_dados(); COMMIT;`, /ATOR|PERFIL|AUTORIZ/);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids.otherStudent)}`);
  try { denied(api(ids.otherStudent, 'SELECT sgtca.exportar_meus_dados()'), /SGTCA_ATOR_NAO_AUTORIZADO/); }
  finally { query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(ids.otherStudent)}`); }
 });

 await check('079: ninguém apaga nem altera o registro da 075 e o carimbo da 076 — superusuário, dono das tabelas e runtime', () => {
  for (const pre of ['', 'SET ROLE sgtca_owner;']) {
   denied(`${pre}DELETE FROM sgtca.conferencias_versao WHERE id_aluno=${lit(ids.student)}`, /CONFERENCIA_REGISTRO_IMUTAVEL/);
   denied(`${pre}TRUNCATE sgtca.conferencias_versao`, /CONFERENCIA_REGISTRO_IMUTAVEL/);
   denied(`${pre}DELETE FROM sgtca.pareceres_vistos_aluno WHERE id_aluno=${lit(ids.student)}`, /PARECER_VISTO_IMUTAVEL/);
   denied(`${pre}TRUNCATE sgtca.pareceres_vistos_aluno`, /PARECER_VISTO_IMUTAVEL/);
   denied(`${pre}UPDATE sgtca.pareceres_vistos_aluno SET visto_em=now()`, /PARECER_VISTO_IMUTAVEL/);
  }
  for (const role of ['sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance', 'anon', 'authenticated', 'service_role'])
   for (const t of ['conferencias_versao', 'pareceres_vistos_aluno', 'marcas_correcao_aluno', 'itens_conferencia_campanha'])
    denied(`BEGIN; SET LOCAL ROLE ${role}; DELETE FROM sgtca.${t}; COMMIT;`, /permission denied/);
  assert.equal(counts(), '3|3|2|2');
 });

 await check('079: excluir a conta pelo painel mantém o histórico (critério da 071) e o desliga da pessoa', () => {
  const gestor = query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(gen_random_uuid(),'Gestor sintético','gestor-' || gen_random_uuid() || '@example.test','admin') RETURNING id`).split(/\r?\n/).filter(Boolean)[0];
  query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(gestor)},'gestor_permissoes','Fixture F1-N')`);
  const S = 'B'.repeat(43);
  query(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em,sessao_hash,ativada_em,risco_ate)
   VALUES(${lit(gestor)},${lit('0'.repeat(64))},now()+interval '1 hour',encode(sha256(convert_to(${lit(S)},'UTF8')),'hex'),now(),now()+interval '15 minutes')`);
  const before = counts();
  const r = json(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(ids.student)},'excluir_conta')`, `SELECT set_config('sgtca.mfa_recente','1',true);`);
  assert.equal(r.excluida, true);
  assert.equal(counts(), before, 'nenhuma linha apagada');
  assert.equal(query(`SELECT nome||'|'||email||'|'||ativo FROM public.usuarios WHERE id=${lit(ids.student)}`),
   'Conta excluída|excluida+' + ids.student.replaceAll('-', '') + '@sgtca.invalid|false');
  // As linhas guardam só ids, instantes, estados e o texto institucional: nada com o nome ou o e-mail de antes.
  const linhas = query(`SELECT jsonb_build_array((SELECT jsonb_agg(c) FROM sgtca.conferencias_versao c WHERE id_aluno=${lit(ids.student)}),
    (SELECT jsonb_agg(m) FROM sgtca.marcas_correcao_aluno m WHERE id_aluno=${lit(ids.student)}),
    (SELECT jsonb_agg(p) FROM sgtca.pareceres_vistos_aluno p WHERE id_aluno=${lit(ids.student)}))`);
  assert.ok(!linhas.includes('Aluna Titular') && !linhas.includes('@example.test'));
  assert.equal(JSON.parse(linhas).map(x => x.length).join(','), '2,2,1');
  // O orientador continua vendo o acompanhamento (como já via os comentários e as respostas), agora de uma conta excluída.
  const lido = json(ids.teacher, `SELECT sgtca.acompanhamento_correcoes_versao(${lit(ids.project)},${lit(ids.version)})`);
  assert.equal(lido.parecer.numero_revisao, 1); assert.ok(lido.parecer.visto_em);
  assert.deepEqual(lido.marcas.map(m => m.estado), ['feito', 'a_fazer']);
  denied(api(ids.student, 'SELECT sgtca.exportar_meus_dados()'), /SGTCA_ATOR_NAO_AUTORIZADO/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.excluida' AND id_recurso=${lit(ids.student)} AND id_ator=${lit(gestor)}`), '1');
  // Os dados do outro aluno não mudaram.
  assert.equal(exportar(ids.otherStudent).acompanhamento_das_versoes.marcas_de_correcao.length, 1);
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'privacy-phase1-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, stage: report.stage}));
});
