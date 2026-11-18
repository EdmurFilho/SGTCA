'use strict';
// Harness SQL sintético isolado para a migração 074 (F1-B: foto e linha de interesse do orientador).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto,
// sem dados reais. As fotos são os arquivos fictícios de tests/fixtures/advisor-photo.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database, timeoutMs: 60000});
const report = {database, scope: 'synthetic-local-postgresql-advisor-photos', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (id gerado aqui). A conferência de tipo/dimensões e o ClamAV ficam na API e no worker (testes Node).'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (actor, sql, extra = '') => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${extra} ${sql}; COMMIT;`;
const worker = sql => `BEGIN; SET LOCAL ROLE sgtca_document_worker; ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const j = s => JSON.parse(last(s));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit('Pessoa ' + id.slice(0, 6))},${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}
const fixture = name => fs.readFileSync(path.join(root, 'tests/fixtures/advisor-photo', name));
const bytea = buf => `decode(${lit(buf.toString('hex'))},'hex')`;
const sha = buf => createHash('sha256').update(buf).digest('hex');

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611170074_advisor_photos.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 const coord = person('admin', 'coordenacao'), secretaria = person('admin', 'secretaria');
 const prof = person('professor', 'professor_orientador'), prof2 = person('professor', 'professor_orientador');
 const aluno = person('aluno', 'aluno'), avaliador = person('avaliador', 'avaliador');
 const jpg = fixture('retrato-512.jpg'), webp = fixture('retrato-512.webp');

 await check('074: só quem tem campanhas.gerenciar global lista, altera, envia e remove', () => {
  for (const who of [aluno, prof, avaliador, secretaria]) {
   denied(api(who, `SELECT sgtca.listar_orientadores_coordenacao()`), /SGTCA_ACESSO_NEGADO/);
   denied(api(who, `SELECT sgtca.definir_linha_interesse_orientador(${lit(prof)},'Hortas')`), /SGTCA_ACESSO_NEGADO/);
   denied(api(who, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},${bytea(jpg)},'image/jpeg')`), /SGTCA_ACESSO_NEGADO/);
   denied(api(who, `SELECT sgtca.remover_foto_orientador(${lit(prof)})`), /SGTCA_ACESSO_NEGADO/);
  }
  // coordenação com concessão só de um ciclo não passa (mesma regra de criar_ciclo_academico).
  const escopada = person('admin');
  query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(escopada)},'coordenacao','ciclo',${lit(randomUUID())},'Atribuição sintética escopada')`);
  denied(api(escopada, `SELECT sgtca.listar_orientadores_coordenacao()`), /SGTCA_ACESSO_NEGADO/);
  const lista = j(query(api(coord, `SELECT sgtca.listar_orientadores_coordenacao()`)));
  assert.ok(lista.orientadores.some(o => o.id === prof && o.foto === null && o.linha_interesse === null));
  assert.ok(!lista.orientadores.some(o => o.id === aluno), 'só professores');
 });

 await check('074: alvo que não é professor (aluno, avaliador, equipe, inexistente) é recusado', () => {
  for (const alvo of [aluno, avaliador, coord, randomUUID()]) {
   denied(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(alvo)},${bytea(jpg)},'image/jpeg')`), /ORIENTADOR_NAO_ENCONTRADO/);
   denied(api(coord, `SELECT sgtca.definir_linha_interesse_orientador(${lit(alvo)},'x')`), /ORIENTADOR_NAO_ENCONTRADO/);
  }
 });

 await check('074: linha de interesse normalizada, até 60 caracteres, auditada sem o texto', () => {
  const r = j(query(api(coord, `SELECT sgtca.definir_linha_interesse_orientador(${lit(prof)},'  Ecologia   urbana  e hortas ')`)));
  assert.equal(r.linha_interesse, 'Ecologia urbana e hortas');
  denied(api(coord, `SELECT sgtca.definir_linha_interesse_orientador(${lit(prof)},${lit('x'.repeat(61))})`), /ORIENTADOR_LINHA_INVALIDA/);
  denied(api(coord, `SELECT sgtca.definir_linha_interesse_orientador(${lit(prof)},${lit('a' + String.fromCharCode(7) + 'b')})`), /ORIENTADOR_LINHA_INVALIDA/);
  const ev = j(query(`SELECT metadados FROM sgtca.eventos_auditoria WHERE acao='orientador.linha_interesse_alterada' AND id_recurso=${lit(prof)}`));
  assert.deepEqual(ev, {caracteres: 24, havia_linha: false});
  assert.equal(j(query(api(coord, `SELECT sgtca.definir_linha_interesse_orientador(${lit(prof)},'')`))).linha_interesse, null, 'vazio = sem linha');
 });

 await check('074: banco recusa conteúdo cujo início não bate com o tipo, vazio ou acima de 400 KB', () => {
  denied(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},${bytea(jpg)},'image/webp')`), /ORIENTADOR_FOTO_INVALIDA/);
  denied(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},${bytea(fixture('retrato-512.png'))},'image/jpeg')`), /ORIENTADOR_FOTO_INVALIDA/);
  denied(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},${bytea(jpg)},'image/png')`), /ORIENTADOR_FOTO_INVALIDA/);
  denied(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},decode('ffd8ff','hex'),'image/jpeg')`), /ORIENTADOR_FOTO_INVALIDA/);
  denied(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},decode('ffd8ff','hex') || decode(repeat('00',409600),'hex'),'image/jpeg')`), /ORIENTADOR_FOTO_INVALIDA/);
 });

 let posse, idFoto;
 await check('074: envio fica em quarentena, não é entregue, e o worker reivindica um por vez', () => {
  const r = j(query(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},${bytea(jpg)},'image/jpeg')`)));
  assert.equal(r.tem_foto_atual, false); assert.ok(r.foto_em_verificacao.enviada_em);
  denied(api(aluno, `SELECT * FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`), /ORIENTADOR_SEM_FOTO/);
  const ev = j(query(`SELECT metadados FROM sgtca.eventos_auditoria WHERE acao='orientador.foto_enviada' AND id_recurso=${lit(prof)}`));
  assert.equal(ev.tamanho, jpg.length); assert.equal(ev.tipo, 'image/jpeg');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE metadados::text ILIKE '%ffd8%'`), '0', 'a imagem nunca vai para a auditoria');
  assert.equal(query(`SELECT id_ator FROM sgtca.eventos_auditoria WHERE acao='orientador.foto_enviada' AND id_recurso=${lit(prof)}`), coord);
  const row = query(worker(`SELECT id_foto||'|'||posse||'|'||sha256_esperado||'|'||octet_length(conteudo) FROM sgtca.reivindicar_inspecao_foto_orientador()`));
  [idFoto, posse] = last(row).split('|');
  assert.equal(last(row).split('|')[2], sha(jpg)); assert.equal(last(row).split('|')[3], String(jpg.length));
  query(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof2)},${bytea(webp)},'image/webp')`));
  assert.equal(query(worker(`SELECT count(*) FROM sgtca.reivindicar_inspecao_foto_orientador()`)).split(/\r?\n/).at(-1), '0', 'um por vez');
 });

 await check('074: worker não conclui com posse errada nem com hash divergente; API não alcança a fila', () => {
  denied(worker(`SELECT sgtca.concluir_inspecao_foto_orientador(${lit(idFoto)},${lit(randomUUID())},'limpo',${lit(sha(jpg))},'clamscan','1.4.6',NULL)`), /FOTO_POSSE_INVALIDA/);
  denied(worker(`SELECT sgtca.concluir_inspecao_foto_orientador(${lit(idFoto)},${lit(posse)},'limpo',${lit('0'.repeat(64))},'clamscan','1.4.6',NULL)`), /FOTO_HASH_DIVERGENTE/);
  denied(worker(`SELECT sgtca.concluir_inspecao_foto_orientador(${lit(idFoto)},${lit(posse)},'rejeitado',NULL,'clamscan','1.4.6','qualquer')`), /INSPECAO_FOTO_INVALIDA/);
  denied(api(coord, `SELECT * FROM sgtca.reivindicar_inspecao_foto_orientador()`), /permission denied/);
  denied(worker(`SELECT sgtca.enviar_foto_orientador(${lit(prof)},${bytea(jpg)},'image/jpeg')`), /permission denied/);
  denied(worker(`SELECT * FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`), /permission denied/);
 });

 await check('074: antivírus indisponível mantém em quarentena (fechado); limpo aprova e qualquer ator normal lê', () => {
  assert.equal(last(query(worker(`SELECT sgtca.concluir_inspecao_foto_orientador(${lit(idFoto)},${lit(posse)},'falha_transitoria',NULL,'clamscan','1.4.6','scanner_indisponivel')`))), 'falha_transitoria');
  assert.equal(query(`SELECT estado FROM sgtca.fotos_orientadores WHERE id=${lit(idFoto)}`), 'quarentena');
  denied(api(aluno, `SELECT * FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`), /ORIENTADOR_SEM_FOTO/);
  // A outra foto (prof2) é a próxima da fila: rejeitada como malware, conteúdo apagado.
  const [id2, posse2] = last(query(worker(`SELECT id_foto||'|'||posse FROM sgtca.reivindicar_inspecao_foto_orientador()`))).split('|');
  assert.equal(last(query(worker(`SELECT sgtca.concluir_inspecao_foto_orientador(${lit(id2)},${lit(posse2)},'rejeitado',${lit(sha(webp))},'clamscan','1.4.6','malware')`))), 'rejeitado');
  assert.equal(query(`SELECT estado||'|'||(conteudo IS NULL) FROM sgtca.fotos_orientadores WHERE id=${lit(id2)}`), 'rejeitada|true');
  const lista = j(query(api(coord, `SELECT sgtca.listar_orientadores_coordenacao()`)));
  assert.equal(lista.orientadores.find(o => o.id === prof2).ultima_recusa.situacao, 'rejeitada');
  // Nova tentativa da primeira depois do intervalo.
  query(`UPDATE sgtca.fotos_orientadores SET proxima_tentativa_em=now()-interval '1 second' WHERE id=${lit(idFoto)}`);
  const [, posse3] = last(query(worker(`SELECT id_foto||'|'||posse FROM sgtca.reivindicar_inspecao_foto_orientador()`))).split('|');
  assert.equal(last(query(worker(`SELECT sgtca.concluir_inspecao_foto_orientador(${lit(idFoto)},${lit(posse3)},'limpo',${lit(sha(jpg))},'clamscan','1.4.6',NULL)`))), 'limpo');
  for (const who of [aluno, prof2, avaliador, coord]) {
   const out = last(query(api(who, `SELECT foto_tipo||'|'||foto_sha256||'|'||octet_length(foto_conteudo) FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`)));
   assert.equal(out, `image/jpeg|${sha(jpg)}|${jpg.length}`);
  }
  assert.equal(last(query(api(aluno, `SELECT (foto_conteudo IS NULL)::text FROM sgtca.ler_foto_orientador(${lit(prof)},${lit(sha(jpg))})`))), 'true', 'mesma versão: sem bytes');
  const lista2 = j(query(api(coord, `SELECT sgtca.listar_orientadores_coordenacao()`)));
  assert.equal(lista2.orientadores.find(o => o.id === prof).foto.versao, sha(jpg).slice(0, 16));
 });

 await check('074: troca de senha pendente, sessão revogada e conta inativa não recebem a foto', () => {
  query(`INSERT INTO sgtca.contas_acesso(id_usuario,troca_senha_pendente,origem) VALUES(${lit(aluno)},true,'cadastro')`);
  denied(api(aluno, `SELECT * FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`), /SGTCA_TROCA_SENHA_PENDENTE/);
  query(`UPDATE sgtca.contas_acesso SET troca_senha_pendente=false, sessoes_validas_desde=clock_timestamp()+interval '1 hour' WHERE id_usuario=${lit(aluno)}`);
  denied(api(aluno, `SELECT * FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`), /SGTCA_SESSAO_REVOGADA/);
  const inativo = person('aluno', 'aluno'); query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(inativo)}`);
  denied(api(inativo, `SELECT * FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`), /SGTCA_ATOR_NAO_AUTORIZADO/);
 });

 await check('074: troca só substitui quando a nova é aprovada; remover apaga o conteúdo e audita', () => {
  query(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},${bytea(webp)},'image/webp')`));
  query(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof)},${bytea(webp)},'image/webp')`));
  assert.equal(query(`SELECT string_agg(estado,',' ORDER BY enviada_em) FROM sgtca.fotos_orientadores WHERE id_professor=${lit(prof)}`), 'aprovada,descartada,quarentena');
  assert.equal(last(query(api(prof2, `SELECT foto_tipo FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`))), 'image/jpeg', 'a atual continua até a nova ser aprovada');
  const r = j(query(api(coord, `SELECT sgtca.remover_foto_orientador(${lit(prof)})`)));
  assert.equal(r.foto, null);
  assert.equal(query(`SELECT count(*) FROM sgtca.fotos_orientadores WHERE id_professor=${lit(prof)} AND conteudo IS NOT NULL`), '0');
  denied(api(prof2, `SELECT * FROM sgtca.ler_foto_orientador(${lit(prof)},NULL)`), /ORIENTADOR_SEM_FOTO/);
  denied(api(coord, `SELECT sgtca.remover_foto_orientador(${lit(prof)})`), /ORIENTADOR_SEM_FOTO/);
  assert.deepEqual(j(query(`SELECT metadados FROM sgtca.eventos_auditoria WHERE acao='orientador.foto_removida' AND id_recurso=${lit(prof)}`)),
   {removeu_foto_atual: true, descartou_envio_pendente: true});
 });

 await check('074: privilégios — nenhum papel de execução lê as tabelas; funções renomeadas fora do alcance da API', () => {
  for (const role of ['sgtca_api', 'sgtca_document_worker', 'anon', 'authenticated', 'service_role']) {
   denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT count(*) FROM sgtca.fotos_orientadores; COMMIT;`, /permission denied/);
  }
  denied(api(coord, `SELECT sgtca._exportar_meus_dados_069()`), /permission denied/);
  denied(api(coord, `SELECT sgtca._painel_excluir_conta_071('x',${lit(prof)},'excluir_conta')`), /permission denied/);
  denied(`TRUNCATE sgtca.fotos_orientadores`, /SGTCA_ORIENTADORES_TRUNCATE_PROIBIDO/);
 });

 await check('074: "Meus dados" do orientador traz linha e foto atual em base64; de quem não é orientador, nada muda', () => {
  query(api(coord, `SELECT sgtca.definir_linha_interesse_orientador(${lit(prof2)},'Cidade, água e uso do solo')`));
  query(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(prof2)},${bytea(webp)},'image/webp')`));
  const [id, p] = last(query(worker(`SELECT id_foto||'|'||posse FROM sgtca.reivindicar_inspecao_foto_orientador()`))).split('|');
  query(worker(`SELECT sgtca.concluir_inspecao_foto_orientador(${lit(id)},${lit(p)},'limpo',${lit(sha(webp))},'clamscan','1.4.6',NULL)`));
  const dados = j(query(api(prof2, `SELECT sgtca.exportar_meus_dados()`)));
  assert.equal(dados.apresentacao_orientador.linha_interesse, 'Cidade, água e uso do solo');
  assert.ok(Buffer.from(dados.apresentacao_orientador.foto_atual.conteudo_base64, 'base64').equals(webp));
  assert.match(dados.observacao, /apresentacao_orientador/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='lgpd.dados_exportados' AND id_ator=${lit(prof2)}`), '1', 'exportação continua auditada uma vez');
  const doAluno = j(query(api(avaliador, `SELECT sgtca.exportar_meus_dados()`)));
  assert.equal(doAluno.apresentacao_orientador, undefined);
 });

 await check('074: excluir a conta pelo painel apaga foto e linha do orientador', () => {
  const gestor = person('admin', 'gestor_permissoes'), S = 'A'.repeat(43);
  query(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em,sessao_hash,ativada_em,risco_ate)
   VALUES(${lit(gestor)},${lit('0'.repeat(64))},now()+interval '1 hour',encode(sha256(convert_to(${lit(S)},'UTF8')),'hex'),now(),now()+interval '15 minutes')`);
  const r = j(query(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(prof2)},'excluir_conta')`, `SELECT set_config('sgtca.mfa_recente','1',true);`)));
  assert.equal(r.excluida, true);
  assert.equal(query(`SELECT count(*) FROM sgtca.fotos_orientadores WHERE id_professor=${lit(prof2)} AND conteudo IS NOT NULL`), '0');
  assert.equal(query(`SELECT count(*) FROM sgtca.perfis_orientadores WHERE id_professor=${lit(prof2)}`), '0');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='orientador.apresentacao_apagada' AND id_recurso=${lit(prof2)} AND id_ator=${lit(gestor)}`), '1');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.excluida' AND id_recurso=${lit(prof2)}`), '1');
 });

 await check('074: posse vencida volta à fila; depois de 3 tentativas a foto falha e o conteúdo é apagado', () => {
  const p3 = person('professor', 'professor_orientador');
  query(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(p3)},${bytea(jpg)},'image/jpeg')`));
  for (let i = 0; i < 3; i++) {
   if (i) query(worker(`SELECT count(*) FROM sgtca.reivindicar_inspecao_foto_orientador()`)); // devolve a posse vencida à fila
   query(`UPDATE sgtca.fotos_orientadores SET proxima_tentativa_em=now()-interval '1 second' WHERE id_professor=${lit(p3)} AND estado='quarentena'`);
   assert.match(last(query(worker(`SELECT tentativa FROM sgtca.reivindicar_inspecao_foto_orientador()`))), new RegExp(`^${i + 1}$`));
   query(`UPDATE sgtca.fotos_orientadores SET posse_ate=now()-interval '1 second' WHERE id_professor=${lit(p3)} AND estado='quarentena'`);
  }
  query(worker(`SELECT count(*) FROM sgtca.reivindicar_inspecao_foto_orientador()`));
  assert.equal(query(`SELECT estado||'|'||(conteudo IS NULL) FROM sgtca.fotos_orientadores WHERE id_professor=${lit(p3)}`), 'falhou|true');
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'advisor-photos-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
