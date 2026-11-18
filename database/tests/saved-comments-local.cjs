'use strict';
// Ensaio SQL sintético e isolado da migração 080 (F1-I: comentários salvos do orientador).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto,
// sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch, launchHeld} = createLocalTestClient({database, timeoutMs: 60000});
const report = {database, scope: 'synthetic-local-postgresql-saved-comments', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (sgtca.actor_id gerado aqui). A rota HTTP e a tela ficam nos testes Node.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (actor, sql, extra = '') => `BEGIN; SET LOCAL ROLE sgtca_api; ${actor === null ? '' : `SELECT set_config('sgtca.actor_id',${lit(actor)},true);`} SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${extra} ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const j = s => JSON.parse(last(s));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit('Pessoa ' + id.slice(0, 6))},${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}
const listar = who => j(query(api(who, 'SELECT sgtca.listar_comentarios_salvos()')));
const salvar = (who, id, texto) => j(query(api(who, `SELECT sgtca.salvar_comentario_salvo(${lit(id)},${lit(texto)})`)));
const salvarSql = (id, texto) => `SELECT sgtca.salvar_comentario_salvo(${lit(id)},${lit(texto)})`;
const removerSql = id => `SELECT sgtca.remover_comentario_salvo(${lit(id)})`;
const linhas = who => Number(query(`SELECT count(*) FROM sgtca.comentarios_salvos_professor WHERE id_professor=${lit(who)}`));

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611180080_saved_comments.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 const prof = person('professor', 'professor_orientador'), prof2 = person('professor', 'professor_orientador');
 const aluno = person('aluno', 'aluno'), avaliador = person('avaliador', 'avaliador');
 const coord = person('admin', 'coordenacao'), secretaria = person('admin', 'secretaria');

 await check('080: grants — API executa só as 3 RPCs e as LGPD; nenhum papel lê a tabela; internas e renomeadas fora do alcance', () => {
  assert.equal(query(`SELECT has_function_privilege('sgtca_api','sgtca.listar_comentarios_salvos()','EXECUTE')
   AND has_function_privilege('sgtca_api','sgtca.salvar_comentario_salvo(uuid,text)','EXECUTE')
   AND has_function_privilege('sgtca_api','sgtca.remover_comentario_salvo(uuid)','EXECUTE')
   AND has_function_privilege('sgtca_api','sgtca.exportar_meus_dados()','EXECUTE')
   AND has_function_privilege('sgtca_api','sgtca.painel_excluir_conta(text,uuid,text)','EXECUTE')`), 't');
  for (const f of ['sgtca._exigir_professor_080()', 'sgtca._texto_comentario_salvo_080(text)', 'sgtca._exportar_meus_dados_079()', 'sgtca._exportar_meus_dados_074()',
   'sgtca._painel_excluir_conta_074(text,uuid,text)', 'sgtca._exportar_meus_dados_069()']) {
   assert.equal(query(`SELECT has_function_privilege('sgtca_api',${lit(f)},'EXECUTE')`), 'f', f);
  }
  for (const role of ['sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance', 'anon', 'authenticated', 'service_role']) {
   denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT count(*) FROM sgtca.comentarios_salvos_professor; COMMIT;`, /permission denied/);
   if (role !== 'sgtca_api') denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT sgtca.listar_comentarios_salvos(); COMMIT;`, /permission denied/);
  }
  // SECURITY DEFINER e search_path fixo em todas as funções novas.
  const sem = query(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='sgtca'
   AND p.proname IN ('_exigir_professor_080','_texto_comentario_salvo_080','_comentario_salvo_json_080','listar_comentarios_salvos',
    'salvar_comentario_salvo','remover_comentario_salvo','exportar_meus_dados','painel_excluir_conta')
   AND (NOT p.prosecdef OR NOT (p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']))`);
  assert.equal(sem, '0');
  assert.equal(query(`SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='sgtca.comentarios_salvos_professor'::regclass`), 't');
 });

 await check('080: dono cria, lista, edita e remove; texto normalizado; ordem da mais recente', () => {
  assert.deepEqual(listar(prof), {limite: 30, tamanho_maximo: 300, itens: []});
  const a = salvar(prof, null, '  Falta a fonte desta figura.\r\n');
  assert.equal(a.texto, 'Falta a fonte desta figura.'); assert.equal(a.ja_existia, false);
  const b = salvar(prof, null, 'Confira a norma:\nespaçamento 1,5.');
  assert.equal(b.texto, 'Confira a norma:\nespaçamento 1,5.');
  assert.deepEqual(listar(prof).itens.map(i => i.id), [b.id, a.id]);
  const a2 = salvar(prof, a.id, 'Falta a fonte desta figura (autor, ano).');
  assert.equal(a2.id, a.id); assert.equal(a2.texto, 'Falta a fonte desta figura (autor, ano).');
  assert.deepEqual(listar(prof).itens.map(i => i.id), [a.id, b.id]);
  assert.deepEqual(j(query(api(prof, removerSql(b.id)))), {id: b.id, removido: true});
  assert.deepEqual(listar(prof).itens.map(i => i.texto), ['Falta a fonte desta figura (autor, ano).']);
 });

 await check('080: outro professor, aluno, avaliador, coordenação, secretaria e sem ator — negados; frase alheia "não encontrada"', () => {
  const minha = listar(prof).itens[0];
  assert.deepEqual(listar(prof2).itens, [], 'outro professor não vê as frases do primeiro');
  denied(api(prof2, salvarSql(minha.id, 'Tentativa de outro professor')), /COMENTARIO_SALVO_NAO_ENCONTRADO/);
  denied(api(prof2, removerSql(minha.id)), /COMENTARIO_SALVO_NAO_ENCONTRADO/);
  for (const who of [aluno, avaliador, coord, secretaria]) {
   denied(api(who, 'SELECT sgtca.listar_comentarios_salvos()'), /COMENTARIOS_SALVOS_NEGADO/);
   denied(api(who, salvarSql(null, 'Frase de quem não é professor')), /COMENTARIOS_SALVOS_NEGADO/);
   denied(api(who, salvarSql(minha.id, 'Frase de quem não é professor')), /COMENTARIOS_SALVOS_NEGADO/);
   denied(api(who, removerSql(minha.id)), /COMENTARIOS_SALVOS_NEGADO/);
  }
  denied(api(null, 'SELECT sgtca.listar_comentarios_salvos()'), /SGTCA_ATOR|ator/i);
  denied(api(randomUUID(), 'SELECT sgtca.listar_comentarios_salvos()'), /SGTCA_ATOR_NAO_AUTORIZADO/);
  denied(api(prof, removerSql(randomUUID())), /COMENTARIO_SALVO_NAO_ENCONTRADO/);
  denied(api(prof, removerSql(null)), /COMENTARIO_SALVO_NAO_ENCONTRADO/);
  assert.equal(listar(prof).itens[0].texto, minha.texto, 'nada mudou');
 });

 await check('080: limites — vazio, só espaços, 301 caracteres, controle, NULL; 300 e quebra de linha passam', () => {
  for (const bad of ['', '   \n  ', 'x'.repeat(301), 'tab\taqui', 'sino\u0007', null]) {
   denied(api(prof, salvarSql(null, bad)), /COMENTARIO_SALVO_INVALIDO/);
  }
  const longo = salvar(prof, null, 'á'.repeat(300));
  assert.equal([...longo.texto].length, 300);
  query(api(prof, removerSql(longo.id)));
  denied(`INSERT INTO sgtca.comentarios_salvos_professor(id_professor,texto) VALUES(${lit(prof)},' borda')`, /chk_comentario_salvo_texto/);
 });

 await check('080: mesma frase não duplica (idempotente ao criar; DUPLICADO ao editar para outra existente)', () => {
  const antes = linhas(prof);
  const x = salvar(prof, null, 'Revise a concordância verbal.');
  const y = salvar(prof, null, 'Revise a concordância verbal.  ');
  assert.equal(y.id, x.id); assert.equal(y.ja_existia, true); assert.equal(linhas(prof), antes + 1);
  const z = salvar(prof, null, 'Inclua a referência completa.');
  denied(api(prof, salvarSql(z.id, 'Revise a concordância verbal.')), /COMENTARIO_SALVO_DUPLICADO/);
  // A mesma frase em outro professor é independente.
  assert.equal(salvar(prof2, null, 'Revise a concordância verbal.').ja_existia, false);
 });

 await check('080: no máximo 30 por professor; remover libera vaga; limite é por professor', () => {
  const p3 = person('professor', 'professor_orientador');
  const ids = [];
  for (let i = 1; i <= 30; i++) ids.push(salvar(p3, null, `Frase sintética número ${i}.`).id);
  denied(api(p3, salvarSql(null, 'Trigésima primeira frase.')), /COMENTARIOS_SALVOS_LIMITE/);
  assert.equal(salvar(p3, null, 'Frase sintética número 7.').ja_existia, true, 'repetir uma existente não estoura o limite');
  assert.equal(salvar(p3, ids[0], 'Frase editada no limite.').id, ids[0], 'editar no limite continua permitido');
  query(api(p3, removerSql(ids[1])));
  assert.equal(salvar(p3, null, 'Trigésima primeira frase.').ja_existia, false);
  assert.equal(linhas(p3), 30);
  assert.equal(salvar(prof2, null, 'Outro professor segue livre.').ja_existia, false);
 });

 await check('080: duas abas criando ao mesmo tempo na 30ª vaga — uma grava, a outra recebe LIMITE', async () => {
  const p4 = person('professor', 'professor_orientador');
  for (let i = 1; i <= 29; i++) salvar(p4, null, `Base ${i}.`);
  const prefix = `SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(p4)},true); SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); `;
  const held = launchHeld(prefix + salvarSql(null, 'Concorrente A.'), 'f1i_a');
  await held.ready();                                   // A gravou a 30ª e segura a trava do professor
  const second = launch(api(p4, salvarSql(null, 'Concorrente B.')), 'f1i_b');
  await new Promise(r => setTimeout(r, 300));          // B espera na trava
  held.finish(true);
  const [r1, r2] = await Promise.all([held.done, second]);
  const failed = [r1, r2].filter(r => /COMENTARIOS_SALVOS_LIMITE/.test(r.err + r.out));
  assert.equal(failed.length, 1, JSON.stringify([r1, r2]));
  assert.equal(linhas(p4), 30);
 });

 await check('080: conta inativa ou trocada para aluno perde o acesso', () => {
  const p5 = person('professor', 'professor_orientador');
  salvar(p5, null, 'Frase antes de desativar.');
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(p5)}`);
  denied(api(p5, 'SELECT sgtca.listar_comentarios_salvos()'), /SGTCA_ATOR_NAO_AUTORIZADO|COMENTARIOS_SALVOS_NEGADO/);
  query(`UPDATE public.usuarios SET ativo=true, funcao='aluno' WHERE id=${lit(p5)}`);
  denied(api(p5, 'SELECT sgtca.listar_comentarios_salvos()'), /COMENTARIOS_SALVOS_NEGADO/);
 });

 await check('080: "Meus dados" traz as frases do professor; de quem não tem frases, nada muda; exportação auditada uma vez', () => {
  const dados = j(query(api(prof, 'SELECT sgtca.exportar_meus_dados()')));
  assert.ok(Array.isArray(dados.comentarios_salvos));
  assert.ok(dados.comentarios_salvos.some(c => c.texto === 'Revise a concordância verbal.'));
  assert.equal(dados.comentarios_salvos.some(c => 'id' in c || 'id_professor' in c), false);
  assert.match(dados.observacao, /comentarios_salvos/);
  assert.ok(dados.conta && Array.isArray(dados.projetos), 'o arquivo da 069 continua inteiro');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='lgpd.dados_exportados' AND id_ator=${lit(prof)}`), '1');
  const doAluno = j(query(api(aluno, 'SELECT sgtca.exportar_meus_dados()')));
  assert.equal(doAluno.comentarios_salvos, undefined);
  assert.doesNotMatch(doAluno.observacao, /comentarios_salvos/);
 });

 await check('080: excluir a conta pelo painel apaga as frases do professor e só dele; recusa do painel não apaga nada', () => {
  const gestor = person('admin', 'gestor_permissoes'), S = 'B'.repeat(43);
  query(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em,sessao_hash,ativada_em,risco_ate)
   VALUES(${lit(gestor)},${lit('0'.repeat(64))},now()+interval '1 hour',encode(sha256(convert_to(${lit(S)},'UTF8')),'hex'),now(),now()+interval '15 minutes')`);
  const outros = linhas(prof2);
  assert.ok(linhas(prof) > 0);
  // Sem a confirmação de MFA recente o painel recusa e as frases ficam.
  denied(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(prof)},'excluir_conta')`), /PAINEL_CONFIRMACAO_MFA/);
  assert.ok(linhas(prof) > 0);
  const r = j(query(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(prof)},'excluir_conta')`, `SELECT set_config('sgtca.mfa_recente','1',true);`)));
  assert.equal(r.excluida, true);
  assert.equal(linhas(prof), 0);
  assert.equal(linhas(prof2), outros);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.excluida' AND id_recurso=${lit(prof)}`), '1');
  // Sem auditoria de conteúdo: nenhum evento guarda o texto das frases.
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE metadados::text LIKE '%concordância verbal%'`), '0');
 });
 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'saved-comments-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
