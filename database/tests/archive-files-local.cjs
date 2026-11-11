'use strict';
// Harness SQL sintético isolado para a migração 054 (J04/A1+A2: envio privado e inspeção dos arquivos do acervo).
// Aplica baseline + todas as migrações em banco temporário local. Sem dotenv, sem Storage, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-archive-files', checks: [], migrations: [], limitations: [
 'Dados sintéticos; sem Storage nem inspetor real (o worker é simulado por chamadas SQL). Entrega aos leitores (A3) não coberta.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker);}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql}; COMMIT;`;
const worker = sql => `BEGIN; SET LOCAL ROLE sgtca_document_worker; ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).at(-1);
const j = s => JSON.parse(last(s));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const hash = () => randomBytes(32).toString('hex');
let coord, outsider, student, nobody;
function newItem() { return last(query(api(coord, `SELECT (sgtca.criar_rascunho_acervo('{"origin":"historico","originRef":"${randomUUID()}","title":"Trabalho sintético","theme":"Tema sintético","year":"2015"}'::jsonb))->>'id'`))); }
const reserveSql = (it, {req = randomUUID(), nome = 'tca.pdf', tamanho = 1000, sha = hash(), who = coord} = {}) =>
 api(who, `SELECT sgtca.reservar_arquivo_acervo(${lit(it)},${lit(req)},${lit(nome)},${tamanho},${lit(sha)})`);
function upload(it, opts = {}) {
 const req = opts.req || randomUUID(); const sha = opts.sha || hash();
 const r = j(query(reserveSql(it, {...opts, req, sha})));
 const done = j(query(api(coord, `SELECT sgtca.concluir_recebimento_arquivo_acervo(${lit(it)},${lit(r.id)},${lit(req)})`)));
 return {...r, req, sha, done};
}
const claimSql = worker('SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_acervo() t');
const claim = () => {const o = query(claimSql); return o ? j(o) : null;};
const finishSql = (c, resultado, sha, evid, ferr = 'sgtca-pdf-inspection') => worker(`SELECT sgtca.concluir_inspecao_acervo(${lit(c.id_tarefa)},${lit(c.posse)},${lit(resultado)},${lit(sha)},${lit(ferr)},'1.0',${lit(JSON.stringify(evid))}::jsonb)`);
const clean = c => finishSql(c, 'limpo', c.sha256_original, {estrutura_pdf: true, antimalware: 'limpo'});
const itemRow = it => query(`SELECT coalesce(chave_arquivo_privado,'-')||'|'||coalesce(sha256_arquivo,'-')||'|'||coalesce(tipo_arquivo,'-')||'|'||(arquivo_inspecionado_em IS NOT NULL) FROM sgtca.itens_acervo WHERE id=${lit(it)}`);
const fileState = id => query(`SELECT estado||'|'||coalesce(motivo,'-') FROM sgtca.arquivos_acervo WHERE id=${lit(id)}`);
const taskState = id => query(`SELECT estado||'|'||tentativas FROM sgtca.tarefas_inspecao_acervo WHERE id_arquivo=${lit(id)}`);
const drain = () => { query(`UPDATE sgtca.tarefas_inspecao_acervo SET estado='cancelada',posse=NULL,posse_ate=NULL WHERE estado IN ('pendente','em_execucao')`); };

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611040054_archive_file_intake.sql') && migrations.includes('202611040055_archive_file_delivery.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 coord = randomUUID(); outsider = randomUUID(); student = randomUUID(); nobody = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(nobody)},'Sem função',${lit(nobody + '@example.test')},'aluno')`);
 for (const [id, role, inst] of [[coord, 'admin', 'coordenacao'], [outsider, 'professor', 'professor_orientador'], [student, 'aluno', 'aluno']]) {
  query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},'Pessoa sintética',${lit(id + '@example.test')},${lit(role)});
   INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(inst)},'Atribuição sintética para teste');`);
 }

 await check('reserva: permissão, nome, hash, tamanho e limite configurado de 15 MiB', () => {
  const it = newItem();
  assert.equal(query('SELECT limite_bytes FROM sgtca.configuracao_arquivo_acervo'), '15728640');
  denied(reserveSql(it, {who: outsider}), /SGTCA_ACESSO_NEGADO/);
  for (const bad of [{nome: 'tca.docx'}, {nome: 'a/b.pdf'}, {nome: '.pdf'}, {sha: 'x'.repeat(64)}, {tamanho: 0}])
   denied(reserveSql(it, bad), /ARQUIVO_ACERVO_ENTRADA_INVALIDA/);
  denied(reserveSql(it, {tamanho: 15728641}), /ARQUIVO_ACERVO_GRANDE/);
  denied(reserveSql(randomUUID()), /ACERVO_ITEM_NAO_ENCONTRADO/);
  const r = j(query(reserveSql(it, {tamanho: 15728640})));
  assert.equal(r.chave, `${it}/${r.id}/original.pdf`); assert.equal(r.estado, 'recebendo');
  query(`UPDATE sgtca.configuracao_arquivo_acervo SET limite_bytes=2097152`);
  denied(reserveSql(newItem(), {tamanho: 3000000}), /ARQUIVO_ACERVO_GRANDE/);
  query(`UPDATE sgtca.configuracao_arquivo_acervo SET limite_bytes=15728640`);
  denied(`UPDATE sgtca.configuracao_arquivo_acervo SET limite_bytes=500`, /check/i);
  denied(`DELETE FROM sgtca.configuracao_arquivo_acervo`, /ARQUIVO_ACERVO_IMUTAVEL/);
 });

 await check('reserva idempotente, conflito de requisição, um envio ativo por item e expiração', () => {
  const it = newItem(); const req = randomUUID(); const sha = hash();
  const a = j(query(reserveSql(it, {req, sha}))); const b = j(query(reserveSql(it, {req, sha})));
  assert.equal(a.id, b.id);
  denied(reserveSql(it, {req, sha: hash()}), /ARQUIVO_ACERVO_REQUISICAO_CONFLITANTE/);
  denied(reserveSql(it), /ARQUIVO_ACERVO_EM_ANDAMENTO/);
  query(`UPDATE sgtca.arquivos_acervo SET expira_em=clock_timestamp()-interval '1 second' WHERE id=${lit(a.id)}`);
  const c = j(query(reserveSql(it)));
  assert.notEqual(c.id, a.id); assert.equal(fileState(a.id), 'expirado|reserva_expirada');
  denied(api(coord, `SELECT sgtca.concluir_recebimento_arquivo_acervo(${lit(it)},${lit(a.id)},${lit(req)})`), /ARQUIVO_ACERVO_ESTADO_INVALIDO/);
 });

 await check('recebimento cria tarefa uma vez; worker reivindica formato compatível e aprova', () => {
  drain();
  const it = newItem(); const up = upload(it);
  assert.equal(up.done.estado, 'quarentena');
  j(query(api(coord, `SELECT sgtca.concluir_recebimento_arquivo_acervo(${lit(it)},${lit(up.id)},${lit(up.req)})`)));
  assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_acervo WHERE id_arquivo=${lit(up.id)}`), '1');
  const c = claim();
  assert.equal(c.id_versao, null); assert.equal(c.id_tentativa, up.id); assert.equal(c.chave_original, `${it}/${up.id}/original.pdf`);
  assert.equal(c.tipo_original, 'application/pdf'); assert.equal(c.sha256_original, up.sha); assert.equal(c.tentativa, 1);
  assert.equal(claim(), null, 'uma tarefa em execução por vez');
  denied(finishSql({...c, posse: randomUUID()}, 'limpo', up.sha, {estrutura_pdf: true, antimalware: 'limpo'}), /TAREFA_ACERVO_POSSE_INVALIDA/);
  denied(finishSql(c, 'limpo', up.sha, {antimalware: 'limpo'}), /INSPECAO_ACERVO_INVALIDA/);
  denied(finishSql(c, 'limpo', up.sha, {estrutura_pdf: true, antimalware: 'limpo', extra: 1}), /INSPECAO_ACERVO_INVALIDA/);
  denied(finishSql(c, 'limpo', hash(), {estrutura_pdf: true, antimalware: 'limpo'}), /INSPECAO_ACERVO_HASH_DIVERGENTE/);
  denied(finishSql(c, 'rejeitado', null, {motivo: 'qualquer'}), /INSPECAO_ACERVO_INVALIDA/);
  assert.equal(last(query(clean(c))), 'limpo');
  assert.equal(fileState(up.id), 'aprovado|-'); assert.equal(taskState(up.id), 'concluida|1');
  assert.equal(itemRow(it), `${it}/${up.id}/original.pdf|${up.sha}|application/pdf|true`);
  denied(clean(c), /TAREFA_ACERVO_POSSE_INVALIDA/);
  const list = j(query(api(coord, `SELECT sgtca.listar_arquivos_acervo(${lit(it)})`)));
  assert.equal(list.limite_bytes, 15728640); assert.equal(list.arquivos[0].atual, true);
  assert.ok(!JSON.stringify(list).includes('original.pdf'), 'lista não expõe a chave do objeto');
 });

 await check('substituição: novo arquivo aprovado substitui o anterior; reprovado não altera o item', () => {
  drain();
  const it = newItem(); const first = upload(it); query(clean(claim()));
  const bad = upload(it); const cb = claim();
  query(finishSql(cb, 'rejeitado', bad.sha, {motivo: 'conteudo_ativo'}));
  assert.equal(fileState(bad.id), 'reprovado|conteudo_ativo');
  assert.equal(itemRow(it).split('|')[1], first.sha);
  const second = upload(it); query(clean(claim()));
  assert.equal(fileState(first.id), 'substituido|substituido_por_novo');
  assert.equal(itemRow(it).split('|')[1], second.sha);
  denied(`UPDATE sgtca.arquivos_acervo SET estado='aprovado' WHERE id=${lit(first.id)}`, /ARQUIVO_ACERVO_TRANSICAO_INVALIDA/);
 });

 await check('falha transitória: nova tentativa com espera, três falhas viram falhou; posse vencida é recuperada', () => {
  drain();
  const it = newItem(); const up = upload(it);
  for (let i = 1; i <= 3; i++) {
   query(`UPDATE sgtca.tarefas_inspecao_acervo SET proxima_tentativa_em=clock_timestamp() WHERE id_arquivo=${lit(up.id)}`);
   const c = claim(); assert.equal(c.tentativa, i);
   query(finishSql(c, 'falha_transitoria', null, {motivo: 'scanner_indisponivel'}));
  }
  assert.equal(taskState(up.id), 'falhou|3'); assert.equal(fileState(up.id), 'falhou|scanner_indisponivel');
  assert.equal(itemRow(it), '-|-|-|false');
  const up2 = upload(it); const c = claim();
  query(`UPDATE sgtca.tarefas_inspecao_acervo SET posse_ate=clock_timestamp()-interval '1 second' WHERE id_arquivo=${lit(up2.id)}`);
  denied(clean(c), /TAREFA_ACERVO_POSSE_INVALIDA/);
  const again = claim(); assert.equal(again.id_tentativa, up2.id); assert.equal(again.tentativa, 2);
  query(clean(again)); assert.equal(fileState(up2.id), 'aprovado|-');
 });

 await check('descarte com motivo; em inspeção é recusado; tarefa cancelada não é reivindicada', () => {
  drain();
  const it = newItem(); const up = upload(it);
  denied(api(coord, `SELECT sgtca.descartar_arquivo_acervo(${lit(it)},${lit(up.id)},'curto')`), /ARQUIVO_ACERVO_ENTRADA_INVALIDA/);
  const c = claim();
  denied(api(coord, `SELECT sgtca.descartar_arquivo_acervo(${lit(it)},${lit(up.id)},'Motivo sintético justificado')`), /ARQUIVO_ACERVO_EM_INSPECAO/);
  query(finishSql(c, 'falha_transitoria', null, {motivo: 'timeout'}));
  query(api(coord, `SELECT sgtca.descartar_arquivo_acervo(${lit(it)},${lit(up.id)},'Motivo sintético justificado')`));
  assert.equal(fileState(up.id), 'descartado|descartado_catalogacao'); assert.equal(taskState(up.id).split('|')[0], 'cancelada');
  query(`UPDATE sgtca.tarefas_inspecao_acervo SET proxima_tentativa_em=clock_timestamp()`);
  assert.equal(claim(), null);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(it)} AND acao LIKE 'acervo.arquivo_%'`), '3');
 });

 await check('item excluído (060): não aceita envio; envio pendente e inspeção em curso são descartados sem vincular', () => {
  drain();
  const it = newItem(); upload(it); query(clean(claim()));
  const running = newItem(); const r1 = upload(running); const c = claim(); assert.equal(c.id_tentativa, r1.id);
  const pending = upload(it);
  query(api(coord, `SELECT sgtca.excluir_item_acervo(${lit(it)},'Exclusão sintética justificada','EXCLUIR')`));
  query(api(coord, `SELECT sgtca.excluir_item_acervo(${lit(running)},'Exclusão sintética justificada','EXCLUIR')`));
  denied(reserveSql(it), /ACERVO_ITEM_NAO_EDITAVEL/);
  assert.equal(fileState(pending.id), 'descartado|item_excluido');
  assert.equal(last(query(clean(c))), 'descartado', 'inspeção em curso termina sem vincular');
  assert.equal(itemRow(running), '-|-|-|false');
  assert.equal(claim(), null);
 });

 await check('gestão do acervo (060): publicar, retirar, republicar, substituir PDF publicado e excluir de vez', () => {
  drain();
  const it = newItem();
  const pub = (id, a = false, o = false, f = 'Publicação sintética justificada', who = coord) => api(who, `SELECT sgtca.publicar_item_acervo(${lit(id)},${a},${o},false,${lit(f)})`);
  denied(pub(it), /SGTCA_ACERVO_SEM_ARQUIVO/);
  const first = upload(it); query(clean(claim()));
  for (const who of [outsider, student]) denied(pub(it, false, false, 'Publicação sintética justificada', who), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA/);
  denied(pub(it, false, false, 'curto'), /SGTCA_ACERVO_DADOS_INVALIDOS/);
  denied(pub(it, false, true), /SGTCA_ACERVO_DADOS_INVALIDOS/);
  const p1 = j(query(pub(it)));
  assert.equal(p1.state, 'publicado'); assert.equal(p1.hasFile, true); assert.equal(p1.showAuthors, false);
  assert.equal(j(query(api(student, `SELECT sgtca.consultar_item_acervo(${lit(it)})`))).id, it);
  denied(api(coord, `SELECT sgtca.atualizar_rascunho_acervo(${lit(it)},'{"origin":"historico","originRef":"x","title":"Novo","theme":"Tema","year":"2015"}'::jsonb)`), /SGTCA_ACERVO_ESTADO_INVALIDO/);
  denied(pub(it), /SGTCA_ACERVO_ESTADO_INVALIDO/);
  // substituir o PDF de item publicado: o novo aprovado passa a ser servido; o antigo fica guardado como substituído
  const second = upload(it); query(clean(claim()));
  assert.equal(fileState(first.id), 'substituido|substituido_por_novo'); assert.equal(fileState(second.id), 'aprovado|-');
  assert.equal(itemRow(it).split('|')[0], `${it}/${second.id}/original.pdf`);
  assert.equal(query(`SELECT estado FROM sgtca.itens_acervo WHERE id=${lit(it)}`), 'publicado');
  assert.equal(j(query(api(student, `SELECT sgtca.consultar_acesso_arquivo_acervo(${lit(it)})`))).disponivel, true);
  // retirar: some para o público; pode editar e republicar
  denied(api(coord, `SELECT sgtca.retirar_item_acervo(${lit(it)},'curto')`), /SGTCA_ACERVO_DADOS_INVALIDOS/);
  assert.equal(j(query(api(coord, `SELECT sgtca.retirar_item_acervo(${lit(it)},'Retirada sintética justificada')`))).state, 'retirado');
  denied(api(student, `SELECT sgtca.consultar_item_acervo(${lit(it)})`), /SGTCA_ACERVO_NAO_ENCONTRADO/);
  denied(api(coord, `SELECT sgtca.retirar_item_acervo(${lit(it)},'Retirada sintética justificada')`), /SGTCA_ACERVO_ESTADO_INVALIDO/);
  const ref = query(`SELECT referencia_origem FROM sgtca.itens_acervo WHERE id=${lit(it)}`);
  query(api(coord, `SELECT sgtca.atualizar_rascunho_acervo(${lit(it)},${lit(JSON.stringify({origin: 'historico', originRef: ref, title: 'Título revisto', theme: 'Tema sintético', year: '2016', authors: ['Ana Autora'], advisor: 'Prof. Bruno'}))}::jsonb)`));
  const p2 = j(query(pub(it, true, true, 'Republicação com autoria autorizada')));
  assert.equal(p2.state, 'publicado'); assert.equal(p2.showAuthors, true); assert.equal(p2.showAdvisor, true);
  const reader = j(query(api(student, `SELECT sgtca.consultar_item_acervo(${lit(it)})`)));
  assert.match(JSON.stringify(reader), /Ana Autora/); assert.match(JSON.stringify(reader), /Prof\. Bruno/);
  // gestão lista todos os estados; padrão esconde excluídos
  const listState = st => j(query(api(coord, `SELECT sgtca.pesquisar_itens_gestao_acervo(NULL,1,NULL,NULL,${st ? lit(st) : 'NULL'})`))).items.map(x => x.id);
  assert.ok(listState('publicado').includes(it)); assert.ok(listState(null).includes(it));
  denied(api(coord, `SELECT sgtca.pesquisar_itens_gestao_acervo(NULL,1,NULL,NULL,'outro')`), /SGTCA_FILTRO_INVALIDO/);
  // excluir de vez: confirmação digitada; definitivo; some de tudo menos do filtro "excluido"
  denied(api(coord, `SELECT sgtca.excluir_item_acervo(${lit(it)},'Exclusão sintética justificada','excluir')`), /SGTCA_ACERVO_CONFIRMACAO_EXCLUSAO/);
  assert.equal(j(query(api(coord, `SELECT sgtca.excluir_item_acervo(${lit(it)},'Exclusão sintética justificada','EXCLUIR')`))).state, 'excluido');
  denied(api(student, `SELECT sgtca.consultar_item_acervo(${lit(it)})`), /SGTCA_ACERVO_NAO_ENCONTRADO/);
  denied(api(student, `SELECT sgtca.consultar_acesso_arquivo_acervo(${lit(it)})`), /ACERVO|NAO/);
  for (const sql of [pub(it), `SELECT sgtca.retirar_item_acervo(${lit(it)},'Retirada sintética justificada')`, `SELECT sgtca.excluir_item_acervo(${lit(it)},'Exclusão sintética justificada','EXCLUIR')`])
   denied(sql.startsWith('BEGIN') ? sql : api(coord, sql), /SGTCA_ACERVO_ESTADO_INVALIDO/);
  denied(reserveSql(it), /ACERVO_ITEM_NAO_EDITAVEL/);
  denied(`UPDATE sgtca.itens_acervo SET titulo='Outro' WHERE id=${lit(it)}`, /SGTCA_ACERVO_ESTADO_INVALIDO/);
  denied(`DELETE FROM sgtca.itens_acervo WHERE id=${lit(it)}`, /SGTCA_ACERVO_ESTADO_INVALIDO/);
  assert.ok(!listState(null).includes(it)); assert.ok(listState('excluido').includes(it));
  report.excludedItem = it; report.excludedFiles = [first.id, second.id];
  assert.equal(query(`SELECT string_agg(acao,',' ORDER BY ocorrido_em) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(it)} AND acao LIKE 'acervo.item_%'`),
   'acervo.item_publicado,acervo.item_retirado,acervo.item_republicado,acervo.item_excluido');
 });

 await check('arquivo do item só muda pela inspeção; nada é apagado; papéis sem acesso direto', () => {
  const it = newItem(); const other = newItem();
  denied(`UPDATE sgtca.itens_acervo SET chave_arquivo_privado='x/y/original.pdf' WHERE id=${lit(it)}`, /ACERVO_ARQUIVO_SOMENTE_PELA_INSPECAO/);
  denied(`BEGIN; SELECT set_config('sgtca.arquivo_acervo_aprovacao','sim',true); UPDATE sgtca.itens_acervo SET chave_arquivo_privado=${lit(other + '/' + randomUUID() + '/original.pdf')},sha256_arquivo=${lit(hash())},tipo_arquivo='application/pdf',arquivo_inspecionado_em=clock_timestamp() WHERE id=${lit(it)}; COMMIT;`, /ACERVO_ARQUIVO_SOMENTE_PELA_INSPECAO/);
  denied(`DELETE FROM sgtca.arquivos_acervo`, /ARQUIVO_ACERVO_IMUTAVEL/);
  denied(`TRUNCATE sgtca.arquivos_acervo CASCADE`, /ARQUIVO_ACERVO_IMUTAVEL/);
  denied(`DELETE FROM sgtca.tarefas_inspecao_acervo`, /ARQUIVO_ACERVO_IMUTAVEL/);
  denied(`UPDATE sgtca.arquivos_acervo SET sha256=${lit(hash())}`, /ARQUIVO_ACERVO_IMUTAVEL/);
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
   for (const t of ['arquivos_acervo', 'tarefas_inspecao_acervo', 'configuracao_arquivo_acervo'])
    denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT 1 FROM sgtca.${t}; COMMIT;`, /permission denied/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT * FROM sgtca.reivindicar_inspecao_acervo(); COMMIT;`, /permission denied/);
  denied(worker(`SELECT sgtca.listar_arquivos_acervo(${lit(it)})`), /permission denied/);
  for (const role of ['anon', 'authenticated', 'service_role'])
   denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT sgtca.reservar_arquivo_acervo(${lit(it)},${lit(randomUUID())},'a.pdf',1,${lit(hash())}); COMMIT;`, /permission denied/);
  assert.equal(query(`SELECT count(*) FROM pg_proc p WHERE p.pronamespace IN('public'::regnamespace,'sgtca'::regnamespace) AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e') AND (p.proowner='service_role'::regrole OR has_function_privilege('service_role',p.oid,'EXECUTE'))`), '0');
 });

 await check('concorrência: duas reservas simultâneas no mesmo item resultam em uma ativa', async () => {
  const it = newItem();
  const {launch} = createLocalTestClient({database});
  const [a, b] = await Promise.all([launch(reserveSql(it)), launch(reserveSql(it))]);
  assert.deepEqual([a.code, b.code].sort(), [0, 1]);
  assert.match([a, b].find(r => r.code !== 0).err, /ARQUIVO_ACERVO_EM_ANDAMENTO/);
 });
 const publish = it => query(`UPDATE sgtca.itens_acervo SET estado='publicado',publicado_em=clock_timestamp(),aprovado_em=clock_timestamp(),concluido_em=clock_timestamp(),
   publicavel_decisao_em=clock_timestamp(),decisao_fundamento='Fundamento sintético de publicação' WHERE id=${lit(it)}`);
 const access = (who, it) => j(query(api(who, `SELECT sgtca.consultar_acesso_arquivo_acervo(${lit(it)})`)));
 const authorize = (who, it, uso, fn = 'autorizar_arquivo_acervo') => api(who, `SELECT row_to_json(t) FROM sgtca.${fn}(${lit(it)},${lit(uso)}) t`);
 await check('A3 leitura: prévia para qualquer registrado, download só professores/coordenação, auditado', () => {
  drain();
  const it = newItem(); const up = upload(it); query(clean(claim()));
  denied(api(student, `SELECT sgtca.consultar_acesso_arquivo_acervo(${lit(it)})`), /SGTCA_ACERVO_NAO_ENCONTRADO/);
  denied(authorize(student, it, 'previa'), /ARQUIVO_ACERVO_INDISPONIVEL/);
  publish(it);
  const st = access(student, it); assert.deepEqual([st.disponivel, st.pode_baixar, st.tamanho], [true, false, 1000]);
  const pr = access(outsider, it); assert.deepEqual([pr.disponivel, pr.pode_baixar], [true, true]);
  assert.equal(access(coord, it).pode_baixar, true);
  const prev = j(query(authorize(student, it, 'previa')));
  assert.equal(prev.chave, `${it}/${up.id}/original.pdf`); assert.equal(prev.sha256, up.sha); assert.equal(prev.tipo, 'application/pdf');
  assert.match(prev.nome, /\(2015\)\.pdf$/);
  denied(authorize(student, it, 'download'), /SGTCA_ACESSO_NEGADO/);
  assert.equal(j(query(authorize(outsider, it, 'download'))).sha256, up.sha);
  query(authorize(outsider, it, 'download', 'reconfirmar_arquivo_acervo'));
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(it)} AND acao='acervo.arquivo_acessado'`), '2');
  assert.equal(query(`SELECT string_agg(metadados::text,',' ORDER BY metadados::text) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(it)} AND acao='acervo.arquivo_acessado'`), '{"uso": "download"},{"uso": "previa"}');
  denied(authorize(student, it, 'impressao'), /ARQUIVO_ACERVO_ENTRADA_INVALIDA/);
  denied(authorize(nobody, it, 'previa'), /SGTCA_ACESSO_NEGADO|SGTCA_ATOR/);
  denied(api(nobody, `SELECT sgtca.consultar_acesso_arquivo_acervo(${lit(it)})`), /SGTCA_ACESSO_NEGADO|SGTCA_ATOR/);
  query(`UPDATE sgtca.itens_acervo SET estado='retirado',retirado_em=clock_timestamp(),motivo_retirada='Retirada sintética para teste' WHERE id=${lit(it)}`);
  denied(authorize(outsider, it, 'previa'), /ARQUIVO_ACERVO_INDISPONIVEL/);
  denied(api(student, `SELECT sgtca.consultar_acesso_arquivo_acervo(${lit(it)})`), /SGTCA_ACERVO_NAO_ENCONTRADO/);
 });
 await check('A3 leitura: item publicado sem arquivo inspecionado pela 054 nunca é entregue; papéis sem acesso', () => {
  const it = last(query(`INSERT INTO sgtca.itens_acervo(origem,referencia_origem,titulo,tema,ano,estado,aprovado_em,concluido_em,publicavel_decisao_em,
    decisao_fundamento,arquivo_inspecionado_em,chave_arquivo_privado,sha256_arquivo,tipo_arquivo,publicado_em)
   VALUES('historico',${lit(randomUUID())},'Legado sintético','Tema legado',2010,'publicado',clock_timestamp(),clock_timestamp(),clock_timestamp(),
    'Fundamento sintético legado',clock_timestamp(),${lit('legado/' + randomUUID() + '.pdf')},${lit(hash())},'application/pdf',clock_timestamp()) RETURNING id`));
  assert.deepEqual(access(student, it), {disponivel: false, tamanho: null, pode_baixar: false});
  denied(authorize(coord, it, 'download'), /ARQUIVO_ACERVO_INDISPONIVEL/);
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_document_worker'])
   denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT * FROM sgtca.autorizar_arquivo_acervo(${lit(it)},'previa'); COMMIT;`, /permission denied/);
  denied(api(student, `SELECT * FROM sgtca._autorizar_arquivo_acervo_055(${lit(it)},'previa',false)`), /permission denied/);
  assert.equal(query(`SELECT count(*) FROM sgtca.funcoes_permissoes WHERE permissao_codigo='repositorio.arquivo.baixar'`), '3');
  assert.equal(query(`SELECT count(*) FROM sgtca.funcoes_permissoes WHERE permissao_codigo='repositorio.arquivo.baixar' AND funcao_codigo IN ('aluno','secretaria')`), '0');
 });
 await check('autorização de publicação: primeira escolha no envio, revogação, autorizar depois, termo versionado e append-only', () => {
  const project = randomUUID(); const other = randomUUID();
  query(`SET session_replication_role=replica; INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(project)},${lit(student)},${lit(outsider)},'Projeto sintético','em_producao');`);
  const state = who => j(query(api(who, `SELECT sgtca.consultar_autorizacao_acervo(${lit(project)})`)));
  const s0 = state(student);
  assert.equal(s0.decisao, null); assert.equal(s0.termo.versao, 1); assert.equal(s0.termo.minuta, true); assert.match(s0.termo.texto, /não exclusiva/);
  for (const who of [outsider, coord, nobody]) denied(api(who, `SELECT sgtca.consultar_autorizacao_acervo(${lit(project)})`), /ACERVO_AUTORIZACAO_NAO_AUTORIZADA|SGTCA_ATOR/);
  denied(api(student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(project)})`), /ACERVO_AUTORIZACAO_NAO_VIGENTE/);
  denied(api(student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(project)},true,2)`), /ACERVO_TERMO_DESATUALIZADO/);
  const s1 = j(query(api(student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(project)},true,1)`)));
  assert.equal(s1.decisao, 'autorizada'); assert.equal(s1.versao_termo_aceito, 1);
  denied(api(student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(project)},false,1)`), /ACERVO_AUTORIZACAO_JA_REGISTRADA/);
  assert.equal(j(query(api(coord, `SELECT sgtca.consultar_autorizacao_acervo_projeto(${lit(project)})`))).alunos[0].decisao, 'autorizada');
  denied(api(student, `SELECT sgtca.consultar_autorizacao_acervo_projeto(${lit(project)})`), /SGTCA_ACESSO_NEGADO/);
  assert.equal(j(query(api(student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(project)})`))).decisao, 'revogada');
  denied(api(student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(project)})`), /ACERVO_AUTORIZACAO_NAO_VIGENTE/);
  denied(api(student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(project)},true,1)`), /ACERVO_AUTORIZACAO_JA_REGISTRADA/);
  // revogou e pode autorizar de novo em Meu TCA; vale a decisão mais recente
  denied(api(student, `SELECT sgtca.autorizar_acervo_depois(${lit(project)},2)`), /ACERVO_TERMO_DESATUALIZADO/);
  assert.equal(j(query(api(student, `SELECT sgtca.autorizar_acervo_depois(${lit(project)},1)`))).decisao, 'autorizada');
  denied(api(student, `SELECT sgtca.autorizar_acervo_depois(${lit(project)},1)`), /ACERVO_AUTORIZACAO_JA_VIGENTE/);
  assert.equal(j(query(api(coord, `SELECT sgtca.consultar_autorizacao_acervo_projeto(${lit(project)})`))).alunos[0].decisao, 'autorizada');
  assert.equal(j(query(api(student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(project)})`))).decisao, 'revogada');
  // quem não autorizou no início não tem o que revogar, mas pode autorizar depois
  query(`SET session_replication_role=replica; INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(other)},${lit(student)},${lit(outsider)},'Outro projeto sintético','em_producao');`);
  denied(api(student, `SELECT sgtca.autorizar_acervo_depois(${lit(other)},1)`), /ACERVO_AUTORIZACAO_PENDENTE/);
  assert.equal(j(query(api(student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(other)},false,1)`))).decisao, 'nao_autorizada');
  denied(api(student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(other)})`), /ACERVO_AUTORIZACAO_NAO_VIGENTE/);
  denied(api(student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(other)},true,1)`), /ACERVO_AUTORIZACAO_JA_REGISTRADA/);
  const later = j(query(api(student, `SELECT sgtca.autorizar_acervo_depois(${lit(other)},1)`)));
  assert.equal(later.decisao, 'autorizada'); assert.equal(later.versao_termo_aceito, 1);
  denied(api(outsider, `SELECT sgtca.autorizar_acervo_depois(${lit(other)},1)`), /ACERVO_AUTORIZACAO_NAO_AUTORIZADA/);
  denied(`INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem) SELECT id_projeto,id_aluno,'nao_autoriza',versao_termo,sha256_termo,'meu_tca' FROM sgtca.autorizacoes_acervo_aluno LIMIT 1`, /chk_autorizacao_acervo_origem/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(project)} AND acao LIKE 'acervo.autorizacao_%'`), '4');
  denied(`UPDATE sgtca.autorizacoes_acervo_aluno SET decisao='autoriza'`, /ACERVO_AUTORIZACAO_IMUTAVEL/);
  denied(`DELETE FROM sgtca.autorizacoes_acervo_aluno`, /ACERVO_AUTORIZACAO_IMUTAVEL/);
  denied(`UPDATE sgtca.termos_autorizacao_acervo SET minuta=false`, /ACERVO_AUTORIZACAO_IMUTAVEL/);
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker'])
   denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT 1 FROM sgtca.autorizacoes_acervo_aluno; COMMIT;`, /permission denied/);
 });
 await check('limpeza do armazenamento (059): só arquivos nunca aprovados, chave exata, posse com prazo, nada é apagado', () => {
  drain();
  const maint = sql => `BEGIN; SET LOCAL ROLE sgtca_upload_maintenance; ${sql}; COMMIT;`;
  const claimClean = () => { const o = query(maint('SELECT row_to_json(t) FROM sgtca.reivindicar_limpeza_arquivo_acervo() t')); return o ? j(o) : null; };
  const finishClean = (c, posse = c.posse) => maint(`SELECT sgtca.concluir_limpeza_arquivo_acervo(${lit(c.id_arquivo)},${lit(posse)},true)`);
  // reserva "recebendo" vencida há mais de 5 minutos entra; uma vencida há 1 minuto ainda não.
  const it = newItem();
  const old = j(query(reserveSql(it)));
  query(`UPDATE sgtca.arquivos_acervo SET expira_em=clock_timestamp()-interval '10 minutes' WHERE id=${lit(old.id)}`);
  const it2 = newItem();
  const fresh = j(query(reserveSql(it2)));
  query(`UPDATE sgtca.arquivos_acervo SET expira_em=clock_timestamp()-interval '1 minute' WHERE id=${lit(fresh.id)}`);
  for (const role of ['sgtca_api', 'sgtca_document_worker', 'anon', 'authenticated', 'service_role'])
   denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT * FROM sgtca.reivindicar_limpeza_arquivo_acervo(); COMMIT;`, /permission denied/);
  const first = claimClean(); assert.ok(first);
  assert.equal(first.chave, query(`SELECT chave FROM sgtca.arquivos_acervo WHERE id=${lit(first.id_arquivo)}`));
  denied(finishClean(first, randomUUID()), /LIMPEZA_POSSE_INVALIDA/);
  denied(maint(`SELECT sgtca.concluir_limpeza_arquivo_acervo(${lit(first.id_arquivo)},${lit(first.posse)},false)`), /LIMPEZA_EVIDENCIA_INVALIDA/);
  // posse vencida: outra execução reivindica de novo e a posse antiga deixa de valer.
  query(`UPDATE sgtca.arquivos_acervo SET limpeza_posse_ate=clock_timestamp()-interval '1 second' WHERE id=${lit(first.id_arquivo)}`);
  const again = claimClean(); assert.equal(again.id_arquivo, first.id_arquivo); assert.notEqual(again.posse, first.posse);
  denied(finishClean(first), /LIMPEZA_POSSE_INVALIDA/);
  query(finishClean(again));
  const claimed = [again.id_arquivo];
  for (let c = claimClean(); c; c = claimClean()) { query(finishClean(c)); claimed.push(c.id_arquivo); assert.ok(claimed.length < 200); }
  const states = query(`SELECT string_agg(DISTINCT a.estado||':'||(i.estado='excluido'),',' ORDER BY a.estado||':'||(i.estado='excluido')) FROM sgtca.arquivos_acervo a JOIN sgtca.itens_acervo i ON i.id=a.id_item WHERE a.id IN (${claimed.map(lit).join(',')})`);
  assert.ok(states.split(',').every(x => ['descartado', 'reprovado', 'falhou', 'expirado'].includes(x.split(':')[0]) || x.endsWith(':true')), states);
  assert.ok(claimed.includes(old.id)); assert.equal(fileState(old.id).split('|')[0], 'expirado');
  assert.ok(!claimed.includes(fresh.id), 'reserva recém-vencida ainda pode estar recebendo bytes');
  assert.equal(query(`SELECT count(*) FROM sgtca.arquivos_acervo a JOIN sgtca.itens_acervo i ON i.id=a.id_item WHERE a.estado IN ('aprovado','substituido','quarentena') AND a.removido_em IS NOT NULL AND i.estado<>'excluido'`), '0');
  for (const id of report.excludedFiles) assert.ok(claimed.includes(id), 'PDFs (aprovado e substituído) do item excluído de vez são removidos');
  assert.equal(query(`SELECT count(*) FROM sgtca.arquivos_acervo a WHERE sgtca._arquivo_acervo_limpavel(a)`), '0');
  assert.ok(Number(query(`SELECT count(*) FROM sgtca.arquivos_acervo a JOIN sgtca.itens_acervo i ON i.id=a.id_item WHERE a.estado IN ('aprovado','substituido') AND i.estado<>'excluido' AND a.removido_em IS NULL`)) > 0, 'aprovados/substituídos de itens não excluídos ficam guardados');
  denied(finishClean(again), /LIMPEZA_POSSE_INVALIDA/);
  denied(`UPDATE sgtca.arquivos_acervo SET removido_em=NULL WHERE id=${lit(again.id_arquivo)}`, /ARQUIVO_ACERVO_IMUTAVEL/);
  denied(`DELETE FROM sgtca.arquivos_acervo WHERE id=${lit(again.id_arquivo)}`, /ARQUIVO_ACERVO_IMUTAVEL/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='acervo.arquivo_removido_armazenamento'`), String(claimed.length));
  assert.ok(!query(`SELECT string_agg(metadados::text,'') FROM sgtca.eventos_auditoria WHERE acao LIKE 'acervo.%limpeza%' OR acao='acervo.arquivo_removido_armazenamento'`).includes('original.pdf'), 'eventos sem chave');
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'archive-files-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
