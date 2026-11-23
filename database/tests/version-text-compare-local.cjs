'use strict';
// Ensaio SQL sintético e isolado da migração 102 (F4-B: texto das versões e comparação entre duas versões).
// PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço remoto, sem dados reais.
// Conexão por psql: F4B_PG_HOST (padrão 127.0.0.1), F4B_PG_PORT (padrão 55472, só 554xx), F4B_PG_USER (padrão sgtca_local).
// O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F4B_PG_HOST || '127.0.0.1', port = process.env.F4B_PG_PORT || '55472', user = process.env.F4B_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const MIGRATION = '202611220102_version_text_compare.sql';
const report = {database, checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function raw(sql, db = database) {
 const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
 const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db],
  {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 600000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); ${sql}; COMMIT;`;
const worker = sql => `BEGIN; SET LOCAL ROLE sgtca_document_worker; ${sql}; COMMIT;`;
const last = out => out.split(/\r?\n/).at(-1);
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro em: ' + sql); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const ids = Object.fromEntries(['student', 'teacher', 'otherStudent', 'otherTeacher', 'coord', 'project', 'otherProject', 'offer', 'otherOffer', 'inscription', 'otherInscription'].map(k => [k, randomUUID()]));
const hex = c => c.repeat(64);
const claim = () => {
 const out = query(worker(`SELECT row_to_json(r) FROM sgtca.reivindicar_extracao_texto_versao() r`));
 return out ? JSON.parse(last(out)) : null;
};
const conclude = (c, resultado, {sha = c.sha256_original, paginas = null, texto = null, motivo = null} = {}) =>
 `SELECT sgtca.concluir_extracao_texto_versao(${lit(c.id_versao)},${lit(c.posse)},${lit(resultado)},${lit(sha)},${paginas == null ? 'NULL' : paginas},${lit(texto)},${lit(motivo)})`;
const compareSql = (p, a, b) => `SELECT json_agg(row_to_json(r)) FROM sgtca.comparar_textos_versoes(${lit(p)},${lit(a)},${lit(b)}) r`;
const situacao = v => query(`SELECT situacao||'|'||tentativas||'|'||coalesce(motivo,'') FROM sgtca.textos_versao WHERE id_versao=${lit(v)}`);

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes(MIGRATION));
  for (const file of migrations) {
   if (file.startsWith('202610060038')) {
    // Mesmo arranjo dos ensaios da 044/076: projetos legados com inscrição na campanha legada.
    query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
     (${lit(ids.student)},'Aluno sintético',${lit(ids.student + '@example.test')},'aluno'),
     (${lit(ids.otherStudent)},'Outro aluno',${lit(ids.otherStudent + '@example.test')},'aluno'),
     (${lit(ids.teacher)},'Orientador sintético',${lit(ids.teacher + '@example.test')},'professor'),
     (${lit(ids.otherTeacher)},'Outro orientador',${lit(ids.otherTeacher + '@example.test')},'professor'),
     (${lit(ids.coord)},'Coordenação sintética',${lit(ids.coord + '@example.test')},'professor');
     INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
     (${lit(ids.project)},${lit(ids.student)},${lit(ids.teacher)},'Projeto sintético','em_producao'),
     (${lit(ids.otherProject)},${lit(ids.otherStudent)},${lit(ids.otherTeacher)},'Outro projeto','em_producao');
     INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
     (${lit(ids.student)},'aluno','global','Fixture F4-B'),(${lit(ids.otherStudent)},'aluno','global','Fixture F4-B'),
     (${lit(ids.teacher)},'professor_orientador','global','Fixture F4-B'),(${lit(ids.otherTeacher)},'professor_orientador','global','Fixture F4-B'),
     (${lit(ids.coord)},'coordenacao','global','Fixture F4-B');`);
    ids.campaign = query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
    ids.stage = query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
    query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
     (${lit(ids.offer)},${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.teacher)},'Orientador sintético',10,1),
     (${lit(ids.otherOffer)},${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.otherTeacher)},'Outro orientador',10,1);
     INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado) VALUES
     (${lit(ids.inscription)},${lit(ids.campaign)},${lit(ids.offer)},${lit(ids.student)},${lit(randomUUID())},${lit(ids.project)}),
     (${lit(ids.otherInscription)},${lit(ids.campaign)},${lit(ids.otherOffer)},${lit(ids.otherStudent)},${lit(randomUUID())},${lit(ids.otherProject)});`);
   }
   query(fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8'));
  }
  // Versões sintéticas: 1 e 2 aprovadas (PDF), 3 em quarentena, 4 rejeitada, 5 DOCX aprovada; outra projeto: 1 aprovada.
  const v = {};
  const addVersion = (key, project, n, {tipo = 'application/pdf', estado = 'pronto', inspecao = 'aprovado', sha, minutes = n} = {}) => {
   v[key] = randomUUID();
   const ext = tipo === 'application/pdf' ? 'pdf' : 'docx';
   const owner = project === ids.project ? ids.student : ids.otherStudent;
   query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por,criado_em)
    VALUES(${lit(v[key])},${lit(project)},${n},'sintetico.${ext}',${lit(tipo)},32,${lit(sha)},${lit(project + '/' + v[key] + '/original.' + ext)},'quarentena',${lit(owner)},now() - interval '1 hour' + make_interval(mins => ${minutes}));
    UPDATE public.versoes_projeto SET estado=${lit(estado)},inspecao_estado=${lit(inspecao)} WHERE id=${lit(v[key])};`);
  };
  addVersion('v1', ids.project, 1, {sha: hex('1')});
  addVersion('v2', ids.project, 2, {sha: hex('2')});
  addVersion('v3', ids.project, 3, {sha: hex('3'), estado: 'quarentena', inspecao: 'pendente'});
  addVersion('v4', ids.project, 4, {sha: hex('4'), estado: 'rejeitado', inspecao: 'rejeitado'});
  addVersion('v5', ids.project, 5, {sha: hex('5'), tipo: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
  addVersion('o1', ids.otherProject, 1, {sha: hex('6'), minutes: 0});

  await check('102: dono sgtca_owner, SECURITY DEFINER, search_path fixo; tabela sem privilégio para os papéis; grants mínimos', () => {
   for (const f of ['sgtca.reivindicar_extracao_texto_versao()', 'sgtca.concluir_extracao_texto_versao(uuid,uuid,text,text,integer,text,text)', 'sgtca.comparar_textos_versoes(uuid,uuid,uuid)']) {
    assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`),
     'sgtca_owner|true|search_path=pg_catalog, pg_temp', f);
    for (const role of ['public', 'anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
     const expected = (role === 'sgtca_api' && f.includes('comparar')) || (role === 'sgtca_document_worker' && !f.includes('comparar'));
     assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), expected ? 't' : 'f', `${f} ${role}`);
    }
   }
   for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_table_privilege(${lit(role)},'sgtca.textos_versao','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')`), 'f', role);
   assert.equal(query(`SELECT has_function_privilege('sgtca_document_worker','sgtca._versao_apta_texto_102(public.versoes_projeto)','EXECUTE')`), 'f');
   denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT * FROM sgtca.textos_versao; COMMIT;`, /permission denied/);
   denied(`BEGIN; SET LOCAL ROLE sgtca_document_worker; SELECT * FROM sgtca.textos_versao; COMMIT;`, /permission denied/);
   denied(api(ids.student, 'SELECT * FROM sgtca.reivindicar_extracao_texto_versao()'), /permission denied/);
  });

  let c;
  await check('fila: só versão PDF já aprovada pela quarentena (nunca quarentena, rejeitada nem DOCX); mais recente primeiro; uma por vez', () => {
   c = claim();
   assert.equal(c.id_versao, v.v2, 'a aprovada mais recente vem primeiro');
   assert.equal(c.sha256_original, hex('2')); assert.equal(c.chave_original, `${ids.project}/${v.v2}/original.pdf`); assert.equal(c.tentativa, 1);
   assert.equal(claim(), null, 'com uma posse ativa, ninguém mais é entregue');
   query(worker(conclude(c, 'extraido', {paginas: 2, texto: 'Introdução\nTexto da versão dois.'})));
   assert.equal(situacao(v.v2), 'extraido|1|');
   const seen = new Set([v.v2]);
   for (let i = 0; i < 2; i++) {
    const next = claim(); assert.ok(next); seen.add(next.id_versao);
    query(worker(conclude(next, 'sem_texto', {paginas: 1})));
   }
   assert.deepEqual([...seen].sort(), [v.v1, v.v2, v.o1].sort());
   query(`DELETE FROM sgtca.textos_versao WHERE id_versao IN (${lit(v.v1)},${lit(v.o1)})`);
   assert.equal(query(`SELECT count(*) FROM sgtca.textos_versao WHERE id_versao IN (${lit(v.v3)},${lit(v.v4)},${lit(v.v5)})`), '0');
  });

  await check('conclusão: posse errada, hash divergente e texto fora do contrato recusados; falha transitória volta à fila e esgota em 3', () => {
   c = claim(); assert.ok([v.v1, v.o1].includes(c.id_versao));
   denied(worker(conclude({...c, posse: randomUUID()}, 'extraido', {paginas: 1, texto: 'x'})), /EXTRACAO_TEXTO_POSSE_INVALIDA/);
   denied(worker(conclude(c, 'extraido', {sha: hex('f'), paginas: 1, texto: 'x'})), /EXTRACAO_TEXTO_HASH_DIVERGENTE/);
   denied(worker(conclude(c, 'extraido', {paginas: 1, texto: 'x'.repeat(400001)})), /EXTRACAO_TEXTO_INVALIDA/);
   denied(worker(conclude(c, 'extraido', {paginas: 1, texto: null})), /EXTRACAO_TEXTO_INVALIDA/);
   denied(worker(conclude(c, 'sem_texto', {paginas: 1, texto: 'x'})), /EXTRACAO_TEXTO_INVALIDA/);
   denied(worker(conclude(c, 'falhou', {motivo: 'hash_divergente'})), /EXTRACAO_TEXTO_INVALIDA/);
   denied(worker(conclude(c, 'falha_transitoria', {motivo: 'qualquer'})), /EXTRACAO_TEXTO_INVALIDA/);
   const target = c.id_versao;
   query(worker(conclude(c, 'falha_transitoria', {sha: null, motivo: 'timeout'})));
   assert.equal(situacao(target), 'pendente|1|timeout');
   assert.equal(query(`SELECT proxima_tentativa_em > clock_timestamp() FROM sgtca.textos_versao WHERE id_versao=${lit(target)}`), 't', 'espera antes da nova tentativa');
   query(`UPDATE sgtca.textos_versao SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id_versao=${lit(target)}`);
   // A versão em espera tem prioridade sobre a outra ainda sem linha.
   c = claim(); assert.equal(c.id_versao, target); assert.equal(c.tentativa, 2);
   // Posse vencida: a próxima reivindicação devolve à fila.
   query(`UPDATE sgtca.textos_versao SET posse_ate=clock_timestamp()-interval '1 second' WHERE id_versao=${lit(target)}`);
   denied(worker(conclude(c, 'extraido', {paginas: 1, texto: 'x'})), /EXTRACAO_TEXTO_POSSE_INVALIDA/);
   const other = claim(); assert.notEqual(other.id_versao, target, 'a vencida espera; a outra versão segue');
   query(worker(conclude(other, 'grande_demais', {paginas: 900})));
   assert.equal(situacao(other.id_versao), 'grande_demais|1|');
   query(`UPDATE sgtca.textos_versao SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id_versao=${lit(target)}`);
   c = claim(); assert.equal(c.id_versao, target); assert.equal(c.tentativa, 3);
   query(worker(conclude(c, 'falha_transitoria', {sha: null, motivo: 'erro_interno'})));
   assert.equal(situacao(target), 'falhou|3|erro_interno');
   assert.equal(claim(), null, 'nada mais na fila');
   // Reabre a v1 para a comparação (texto extraído) e deixa o outro projeto como está.
   query(`DELETE FROM sgtca.textos_versao WHERE id_versao=${lit(v.v1)}`);
   c = claim(); assert.equal(c.id_versao, v.v1);
   query(worker(conclude(c, 'extraido', {paginas: 1, texto: 'Introdução\nTexto da versão um.'})));
  });

  await check('comparação: aluno dono e orientador recebem os dois textos; evento sem texto; versão ainda sem texto vem como pendente', () => {
   const before = Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='versao.textos_comparados'`));
   for (const who of [ids.student, ids.teacher]) {
    const rows = JSON.parse(last(query(api(who, compareSql(ids.project, v.v2, v.v1)))));
    assert.deepEqual(rows.map(r => [r.numero_versao, r.situacao, r.texto]),
     [[1, 'pronto', 'Introdução\nTexto da versão um.'], [2, 'pronto', 'Introdução\nTexto da versão dois.']]);
    assert.equal(rows[0].caracteres, 'Introdução\nTexto da versão um.'.length);
   }
   const events = JSON.parse(last(query(`SELECT json_agg(metadados) FROM sgtca.eventos_auditoria WHERE acao='versao.textos_comparados'`)));
   assert.equal(events.length, before + 2);
   assert.deepEqual(Object.keys(events.at(-1)).sort(), ['id_projeto', 'versao_a', 'versao_b']);
   assert.ok(!JSON.stringify(events).includes('Texto da versão'));
   // Sem linha na tabela = pendente; o texto não vem.
   query(`DELETE FROM sgtca.textos_versao WHERE id_versao=${lit(v.v1)}`);
   const rows = JSON.parse(last(query(api(ids.student, compareSql(ids.project, v.v1, v.v2)))));
   assert.deepEqual(rows.map(r => [r.situacao, r.texto == null]), [['pendente', true], ['pronto', false]]);
  });

  await check('comparação negada: outro aluno, outro orientador, coordenação, versão de outro projeto, quarentena, rejeitada, DOCX, mesma versão, NULL e worker', () => {
   for (const who of [ids.otherStudent, ids.otherTeacher, ids.coord])
    denied(api(who, compareSql(ids.project, v.v1, v.v2)), /ENTREGA_NAO_AUTORIZADA/);
   denied(api(ids.student, compareSql(ids.project, v.v2, v.o1)), /DOCUMENTO_NAO_DISPONIVEL|ENTREGA_NAO_AUTORIZADA/);
   denied(api(ids.student, compareSql(ids.otherProject, v.o1, v.v2)), /ENTREGA_NAO_AUTORIZADA/);
   denied(api(ids.otherStudent, compareSql(ids.otherProject, v.o1, v.v2)), /DOCUMENTO_NAO_DISPONIVEL/);
   denied(api(ids.student, compareSql(ids.project, v.v2, v.v3)), /DOCUMENTO_NAO_DISPONIVEL/);
   // DOCX sem conversão (o DOCX segue desligado): a mesma recusa da prévia.
   denied(api(ids.student, compareSql(ids.project, v.v5, v.v2)), /DOCUMENTO_NAO_DISPONIVEL/);
   denied(api(ids.teacher, compareSql(ids.project, v.v4, v.v2)), /DOCUMENTO_NAO_DISPONIVEL/);
   denied(api(ids.student, compareSql(ids.project, v.v2, v.v2)), /COMPARACAO_ENTRADA_INVALIDA/);
   denied(api(ids.student, compareSql(ids.project, null, v.v2)), /COMPARACAO_ENTRADA_INVALIDA/);
   denied(api(randomUUID(), compareSql(ids.project, v.v1, v.v2)), /ATOR|PERFIL|SGTCA_/);
   denied(worker(compareSql(ids.project, v.v1, v.v2)), /permission denied/);
   // Nenhuma negação deixou evento de comparação.
   assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='versao.textos_comparados' AND (metadados->>'versao_a' IN (${lit(v.v3)},${lit(v.v4)},${lit(v.o1)}) OR metadados->>'versao_b' IN (${lit(v.v3)},${lit(v.o1)}))`), '0');
  });

  await check('versão que perde a liberação some da fila e da comparação; reaplicar a 102 não muda nada', () => {
   query(`DELETE FROM sgtca.textos_versao WHERE id_versao=${lit(v.v1)}`);
   query(`UPDATE public.versoes_projeto SET inspecao_estado='rejeitado', estado='rejeitado' WHERE id=${lit(v.v1)}`);
   assert.equal(claim(), null);
   denied(api(ids.student, compareSql(ids.project, v.v1, v.v2)), /DOCUMENTO_NAO_DISPONIVEL/);
   const before = query(`SELECT md5(string_agg(t::text, ',' ORDER BY id_versao)) FROM sgtca.textos_versao t`);
   query(fs.readFileSync(path.join(root, 'database/migrations', MIGRATION), 'utf8'));
   assert.equal(query(`SELECT md5(string_agg(t::text, ',' ORDER BY id_versao)) FROM sgtca.textos_versao t`), before);
   assert.equal(query(`SELECT has_function_privilege('sgtca_api','sgtca.comparar_textos_versoes(uuid,uuid,uuid)','EXECUTE')`), 't');
  });
 } finally {
  const r = raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
  report.dropped = r.code === 0;
 }
 console.log(JSON.stringify({database: report.database, version: report.version, checks: report.checks.length, dropped: report.dropped}));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
