'use strict';
// Ensaio SQL sintético e isolado da migração 125 ("Publicar junto": publicar o parecer publica os rascunhos do autor).
// Aplica baseline + todas as migrações num banco temporário (sgtca_test_<16 hex>) de um PostgreSQL LOCAL descartável.
// Porta: SGTCA_LOCAL_PG_PORT (só 554xx; padrão 55432). Usuário sgtca_local por confiança local, via psql.
// Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const port = process.env.SGTCA_LOCAL_PG_PORT || '55432';
if (!/^554\d\d$/.test(port)) throw new Error('SGTCA_LOCAL_PG_PORT precisa ser uma porta 554xx');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const ids = Object.fromEntries(['student', 'teacher', 'previous', 'project', 'version', 'version2', 'offer', 'inscription'].map(k => [k, randomUUID()]));
const report = {database, port, scope: 'synthetic-local-postgresql-drafts-with-review-125', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (sgtca.actor_id). Projeto legado, como nos ensaios da 044/076/090.',
 'O rascunho de outro professor (orientador anterior) é inserido direto pelo dono, como no ensaio da 044.'
]};
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
const psqlArgs = db => ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', 'sgtca_local', '-d', db];
function raw(sql, db = database) {
 if (db !== 'postgres' && db !== database) throw new Error('BANCO_NEGADO');
 const r = spawnSync('psql', psqlArgs(db), {input: sql, encoding: 'utf8', env, maxBuffer: 32 * 1024 * 1024, timeout: 120000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; ${actor === null ? '' : `SELECT set_config('sgtca.actor_id',${lit(actor)},true);`} SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const call = (actor, sql) => JSON.parse(last(query(api(actor, sql))));
function denied(actor, sql, marker) {const r = raw(api(actor, sql)); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const count = sql => Number(query(sql));

const parecerSql = o => `SELECT row_to_json(r) FROM sgtca.salvar_parecer_orientador_contextual(${lit(ids.project)},${lit(o.version || ids.version)},${lit(o.review || randomUUID())},${lit(o.request || randomUUID())},${lit(o.texto || 'Parecer sintético 125')},${o.publicar ? 'true' : 'false'},${o.esperada ?? 0},${lit(o.justificativa ?? null)}) r`;
const parecer = o => call(ids.teacher, parecerSql(o));
const comentarioSql = (o = {}) => `SELECT sgtca.salvar_comentario_versao(${lit(ids.project)},${lit(o.version || ids.version)},${lit(o.comment || null)},${lit(o.action || 'rascunho')},${lit(randomUUID())},${o.revision ?? 0},${lit(o.text === undefined ? 'Comentário sintético 125' : o.text)},${lit(o.anchor === undefined ? JSON.stringify({pagina: null, regiao: null, trecho: null}) : o.anchor)})`;
const rascunho = (o = {}) => call(ids.teacher, comentarioSql(o));
const linha = id => JSON.parse(query(`SELECT row_to_json(c) FROM sgtca.comentarios_orientacao c WHERE id=${lit(id)}`));
const lista = (actor, version = ids.version) => call(actor, `SELECT sgtca.modelo_comentarios_versao(${lit(ids.project)},${lit(version)},NULL,NULL,NULL,NULL,50)`).itens;
const eventosPublicacao = id => count(`SELECT count(*) FROM sgtca.eventos_comentario WHERE id_comentario=${lit(id)} AND tipo='publicacao'`);
const auditoriaPublicar = id => JSON.parse(query(`SELECT COALESCE(jsonb_agg(jsonb_build_object('ator',id_ator,'recurso',recurso,'m',metadados) ORDER BY ocorrido_em),'[]') FROM sgtca.eventos_auditoria WHERE acao='comentario.publicar' AND id_recurso=${lit(id)}`));
const estado = () => query(`SELECT (SELECT count(*) FROM public.revisoes_versao)||'|'||(SELECT count(*) FROM sgtca.comentarios_orientacao WHERE publicado_em IS NULL)||'|'||(SELECT count(*) FROM sgtca.eventos_comentario)||'|'||(SELECT count(*) FROM sgtca.eventos_auditoria)||'|'||(SELECT COALESCE(sum(versao_controle),0) FROM sgtca.comentarios_orientacao)`);

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202612080125_publicar_rascunhos_com_parecer.sql'));
 for (const file of migrations) {
  report.stage = file;
  if (file.startsWith('202610060038')) {
   // Projeto legado com inscrição na campanha legada (como nos ensaios da 044, 076 e 090).
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
    (${lit(ids.student)},'Aluna Sintética',${lit(ids.student + '@example.test')},'aluno'),
    (${lit(ids.teacher)},'Orientador Sintético',${lit(ids.teacher + '@example.test')},'professor'),
    (${lit(ids.previous)},'Orientadora Anterior Sintética',${lit(ids.previous + '@example.test')},'professor');
    INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
    (${lit(ids.project)},${lit(ids.student)},${lit(ids.teacher)},'Projeto sintético 125','em_producao');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
    (${lit(ids.student)},'aluno','global','Fixture 125'),(${lit(ids.teacher)},'professor_orientador','global','Fixture 125'),
    (${lit(ids.previous)},'professor_orientador','global','Fixture 125');`);
   ids.legacyCampaign = query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
   ids.legacyStage = query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
   query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
    (${lit(ids.offer)},${lit(ids.legacyCampaign)},${lit(ids.legacyStage)},${lit(ids.teacher)},'Orientador Sintético',10,1);
    INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado) VALUES
    (${lit(ids.inscription)},${lit(ids.legacyCampaign)},${lit(ids.offer)},${lit(ids.student)},${lit(randomUUID())},${lit(ids.project)});`);
  }
  let source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
  if (source.includes('CREATE TABLE sgtca.configuracao_seguranca')) source += '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;';
  query(source);
 }
 delete report.stage;
 for (const [id, n, h] of [[ids.version, 1, 'a'], [ids.version2, 2, 'b']])
  query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(id)},${lit(ids.project)},${n},'synthetic.pdf','application/pdf',32,${lit(h.repeat(64))},${lit(ids.project + '/' + id + '/original.pdf')},'quarentena',${lit(ids.student)});
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(id)};`);

 await check('125: catálogo — envoltória e funções internas: definer, dono sgtca_owner, search_path fixo; a API executa só a pública', () => {
  const publica = 'sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)';
  for (const f of [publica, 'sgtca._salvar_parecer_orientador_contextual_antes_125(uuid,uuid,uuid,uuid,text,boolean,bigint,text)',
   'sgtca._salvar_parecer_orientador_contextual_antes_090(uuid,uuid,uuid,uuid,text,boolean,bigint,text)', 'sgtca._publicar_rascunhos_com_parecer_125(uuid,uuid,uuid)']) {
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp', f);
   for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' && f === publica ? 't' : 'f', role + ' ' + f);
  }
  assert.equal(query(`SELECT prorettype::regtype::text FROM pg_proc WHERE oid=${lit(publica)}::regprocedure`), 'revisoes_versao');
 });

 let a, b, c, ja, outroProf, outraVersao, rascunhoParecer, publicado;
 await check('125: salvar o parecer como rascunho não publica comentário nenhum', () => {
  a = rascunho().id_comentario; b = rascunho({anchor: JSON.stringify({pagina: 2, regiao: null, trecho: 'trecho sintético'})}).id_comentario; c = rascunho().id_comentario;
  const p = rascunho(); ja = call(ids.teacher, comentarioSql({comment: p.id_comentario, action: 'publicar', revision: 1, text: null, anchor: null})).id_comentario;
  outraVersao = rascunho({version: ids.version2}).id_comentario;
  outroProf = randomUUID();
  query(`INSERT INTO sgtca.comentarios_orientacao(id,id_versao,id_autor,texto,ancora) VALUES
   (${lit(outroProf)},${lit(ids.version)},${lit(ids.previous)},'Rascunho da orientadora anterior','{"pagina":null,"regiao":null,"trecho":null}')`);
  assert.equal(lista(ids.student).length, 1);
  rascunhoParecer = parecer({publicar: false});
  assert.equal(rascunhoParecer.concluida, false);
  for (const id of [a, b, c, outroProf, outraVersao]) assert.equal(linha(id).publicado_em, null, id);
  assert.equal(lista(ids.student).length, 1);
 });

 await check('125: congelada pela banca — publicar o parecer é recusado e os rascunhos continuam rascunhos', () => {
  const antes = estado();
  query(`UPDATE public.versoes_projeto SET congelada_banca=true WHERE id=${lit(ids.version)}`);
  try { denied(ids.teacher, parecerSql({publicar: true, esperada: rascunhoParecer.versao_controle}), /REVISAO_BLOQUEADA/); }
  finally { query(`UPDATE public.versoes_projeto SET congelada_banca=false WHERE id=${lit(ids.version)}`); }
  assert.equal(estado(), antes);
 });

 await check('125: falha da auditoria de um comentário desfaz tudo (parecer, comentários, eventos)', () => {
  const antes = estado();
  query(`CREATE FUNCTION public.reject_comment_audit_125() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao='comentario.publicar' THEN RAISE EXCEPTION 'AUDITORIA_FIXTURE_FALHA_125';END IF;RETURN NEW;END $$;
   CREATE TRIGGER reject_comment_audit_125 BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.reject_comment_audit_125()`);
  try { denied(ids.teacher, parecerSql({publicar: true, esperada: rascunhoParecer.versao_controle}), /AUDITORIA_FIXTURE_FALHA_125/); }
  finally { query('DROP TRIGGER reject_comment_audit_125 ON sgtca.eventos_auditoria; DROP FUNCTION public.reject_comment_audit_125()'); }
  assert.equal(estado(), antes);
  assert.equal(count(`SELECT count(*) FROM public.revisoes_versao WHERE id_versao=${lit(ids.version)} AND concluida`), 0);
  // E a transação de fora que volta (ROLLBACK) também leva tudo.
  query(api(ids.teacher, parecerSql({publicar: true, esperada: rascunhoParecer.versao_controle})).replace(/COMMIT;$/, 'ROLLBACK;'));
  assert.equal(estado(), antes);
 });

 let requisicao;
 await check('125: publicar o parecer publica só os rascunhos do autor nesta versão, com evento, auditoria e versao_controle+1', () => {
  const antes = Object.fromEntries([a, b, c, ja, outroProf, outraVersao].map(id => [id, linha(id)]));
  requisicao = randomUUID();
  publicado = parecer({request: requisicao, review: randomUUID(), publicar: true, esperada: rascunhoParecer.versao_controle});
  assert.equal(publicado.concluida, true);
  const quando = Date.parse(publicado.publicada_em);
  for (const id of [a, b, c]) {
   const depois = linha(id);
   assert.notEqual(depois.publicado_em, null, id); assert.ok(Date.parse(depois.publicado_em) >= quando);
   assert.equal(depois.versao_controle, antes[id].versao_controle + 1);
   assert.equal(depois.texto, antes[id].texto); assert.deepEqual(depois.ancora, antes[id].ancora); assert.equal(depois.estado, antes[id].estado);
   assert.equal(eventosPublicacao(id), 1);
   const aud = auditoriaPublicar(id);
   assert.equal(aud.length, 1); assert.equal(aud[0].ator, ids.teacher); assert.equal(aud[0].recurso, 'comentario_orientacao');
   assert.deepEqual(aud[0].m, {id_versao: ids.version, versao_controle: depois.versao_controle, id_revisao: publicado.id});
  }
  // O que não é rascunho do autor nesta versão não muda.
  for (const id of [ja, outroProf, outraVersao]) assert.deepEqual(linha(id), antes[id], id);
  assert.equal(eventosPublicacao(ja), 1); assert.equal(eventosPublicacao(outroProf), 0); assert.equal(eventosPublicacao(outraVersao), 0);
  // O aluno passa a ver os três, mais o que já estava publicado; nunca o rascunho alheio nem o da outra versão.
  const vistos = lista(ids.student).map(i => i.id).sort();
  assert.deepEqual(vistos, [a, b, c, ja].sort());
  assert.deepEqual(lista(ids.student, ids.version2), []);
  // Ordem de publicação = ordem de criação (a numeração das correções que o aluno vê segue a publicação).
  const ordem = JSON.parse(query(`SELECT jsonb_agg(id ORDER BY publicado_em, id) FROM sgtca.comentarios_orientacao WHERE id IN (${[a, b, c].map(lit).join(',')})`));
  assert.deepEqual(ordem, [a, b, c]);
  // Parecer continua auditado uma vez só (090).
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='parecer.publicado' AND metadados->>'id_revisao'=${lit(publicado.id)}`), 1);
 });

 let novo;
 await check('125: repetição idempotente da mesma publicação não publica rascunho novo', () => {
  novo = rascunho().id_comentario;
  const antes = estado();
  const again = parecer({request: requisicao, review: publicado.id, publicar: true, esperada: rascunhoParecer.versao_controle});
  assert.equal(again.id, publicado.id);
  assert.equal(linha(novo).publicado_em, null);
  assert.equal(estado(), antes);
 });

 await check('125: corrigir o parecer publicado também publica os rascunhos do autor (e só eles)', () => {
  const correcao = parecer({publicar: true, esperada: publicado.versao_controle, texto: 'Parecer sintético corrigido 125', justificativa: 'Justificativa sintética da correção 125'});
  assert.equal(correcao.numero_revisao, 2);
  const n = linha(novo); assert.notEqual(n.publicado_em, null); assert.equal(n.versao_controle, 2); assert.equal(eventosPublicacao(novo), 1);
  assert.deepEqual(auditoriaPublicar(novo)[0].m, {id_versao: ids.version, versao_controle: 2, id_revisao: correcao.id});
  assert.equal(linha(outroProf).publicado_em, null); assert.equal(linha(outraVersao).publicado_em, null);
  // Nada a publicar: a correção seguinte passa sem tocar em comentário.
  const antes = query(`SELECT sum(versao_controle)||'|'||count(*) FROM sgtca.comentarios_orientacao`);
  const outra = parecer({publicar: true, esperada: correcao.versao_controle, texto: 'Parecer sintético corrigido de novo', justificativa: 'Outra justificativa sintética 125'});
  assert.equal(outra.numero_revisao, 3);
  assert.equal(query(`SELECT sum(versao_controle)||'|'||count(*) FROM sgtca.comentarios_orientacao`), antes);
 });

 await check('125: sem ator ou com outra conta, nada é gravado; o "Publicar rascunho" individual continua funcionando', () => {
  const antes = estado();
  denied(null, parecerSql({publicar: true, esperada: 0}), /ATOR_AUSENTE/);
  denied(ids.student, parecerSql({publicar: true, esperada: 0}), /REVISAO_NAO_AUTORIZADA|ATOR_NAO_AUTORIZADO/);
  denied(ids.previous, parecerSql({publicar: true, esperada: 0}), /REVISAO_NAO_AUTORIZADA|ATOR_NAO_AUTORIZADO/);
  assert.equal(estado(), antes);
  const r = rascunho({version: ids.version2});
  const p = call(ids.teacher, comentarioSql({version: ids.version2, comment: r.id_comentario, action: 'publicar', revision: 1, text: null, anchor: null}));
  assert.equal(p.versao_controle, 2); assert.notEqual(p.publicado_em, null);
  assert.equal(linha(outraVersao).publicado_em, null);
 });

 report.ok = true;
}

main().then(() => {
 console.log(JSON.stringify({database: report.database, version: report.version, checks: report.checks.length, ok: report.ok}));
}).catch(error => {
 console.error('FALHOU' + (report.stage ? ' em ' + report.stage : '') + ': ' + (error.stack || error.message));
 process.exitCode = 1;
}).finally(() => {
 const r = raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
 if (r.code !== 0) console.error('Aviso: não foi possível apagar o banco temporário ' + database);
});
