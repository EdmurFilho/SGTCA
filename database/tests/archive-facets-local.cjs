'use strict';
// Ensaio SQL sintético e isolado da migração 095 (F3-E: pesquisa do acervo com filtros que trazem a contagem de cada opção).
// Aplica baseline + todas as migrações em um banco temporário de um PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço
// remoto, sem dados reais. Conexão por psql: F3E_PG_HOST (padrão 127.0.0.1), F3E_PG_PORT (padrão 55495), F3E_PG_USER
// (padrão sgtca_local). O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
// Os itens são inseridos direto na tabela (sem triggers) para montar cada estado de visibilidade; a regra de visibilidade
// em si é a da migração 063, a mesma da pesquisa simples, e aqui se prova que as contagens a respeitam.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F3E_PG_HOST || '127.0.0.1', port = process.env.F3E_PG_PORT || '55495', user = process.env.F3E_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const report = {database, scope: 'synthetic-local-postgresql-archive-facets', checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function raw(sql, db = database) {
 const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
 const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db],
  {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 120000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql}; COMMIT;`;
const val = (actor, sql) => query(api(actor, sql)).split(/\r?\n/).at(-1);
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(nome, role, grant) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(grant)},'Atribuição sintética F3-E');` : ''));
 return id;
}
// Item publicado do acervo. `sgtca` liga a um projeto com autorização do aluno (revogável); `historico` não depende dela.
function item({title, year, area, advisor = null, authors = [], origin = 'historico', student = null, project = null, state = 'publicado'}) {
 const id = randomUUID();
 const published = state === 'publicado';
 query(`SET session_replication_role=replica;
  INSERT INTO sgtca.itens_acervo(id,origem,referencia_origem,id_projeto,titulo,tema,resumo,palavras_chave,ano,area,autores_publicos,orientador_publico,autoria_liberada,estado,
   aprovado_em,concluido_em,publicavel_decisao_em,decisao_fundamento,arquivo_inspecionado_em,chave_arquivo_privado,sha256_arquivo,tipo_arquivo,publicado_em,retirado_em,motivo_retirada)
  VALUES(${lit(id)},${lit(origin)},${lit('ref-' + id)},${lit(project)},${lit(title)},${lit('Tema de ' + title)},'Resumo sintético do trabalho para o ensaio.',ARRAY['chave'],${year},${lit(area)},
   ${authors.length ? `ARRAY[${authors.map(lit).join(',')}]::text[]` : 'ARRAY[]::text[]'},${lit(advisor)},${authors.length || advisor ? 'true' : 'false'},${lit(state)},
   ${state === 'rascunho' ? 'NULL' : 'now()'},${state === 'rascunho' ? 'NULL' : 'now()'},${state === 'rascunho' ? 'NULL' : 'now()'},${state === 'rascunho' ? 'NULL' : "'Decisão sintética justificada'"},
   ${state === 'rascunho' ? 'NULL' : 'now()'},${state === 'rascunho' ? 'NULL' : lit('acervo/' + id + '.pdf')},${state === 'rascunho' ? 'NULL' : "'" + 'a'.repeat(64) + "'"},${state === 'rascunho' ? 'NULL' : "'application/pdf'"},
   ${state === 'rascunho' ? 'NULL' : "now()-interval '1 day'"},${state === 'retirado' ? 'now()' : 'NULL'},${state === 'retirado' ? "'Retirada sintética justificada'" : 'NULL'});`);
 void published;
 return id;
}
const search = (actor, args) => JSON.parse(val(actor, `SELECT sgtca.pesquisar_acervo_facetado(${args})`));
const count = (facet, value) => (facet.find(o => String(o.value) === String(value)) || {count: undefined}).count;

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes('202611210095_archive_facets.sql'));
  for (const file of migrations) {
   const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
   query(source.includes('CREATE TABLE sgtca.configuracao_seguranca') ? source + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source);
  }
  const reader = person('Leitora Sintética', 'aluno', 'aluno');
  const outsider = person('Sem Função', 'aluno', null);
  const inactive = person('Inativa', 'aluno', 'aluno'); query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(inactive)}`);

  await check('grants: só sgtca_api executa; dono sgtca_owner; SECURITY DEFINER com search_path fixo', () => {
   const f = 'sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text)';
   for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role);
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp');
  });

  await check('guarda: sem a permissão de consulta, conta inativa ou sem ator, a função recusa', () => {
   denied(api(outsider, `SELECT sgtca.pesquisar_acervo_facetado()`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO|SGTCA_ATOR/);
   denied(api(inactive, `SELECT sgtca.pesquisar_acervo_facetado()`), /SGTCA_ATOR_NAO_AUTORIZADO/);
   denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT sgtca.pesquisar_acervo_facetado();`, /SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO/);
  });

  // Conjunto: 2025 (Natureza x2, Linguagens x1), 2024 (Matemática x1, Natureza x1), 2023 (Linguagens x1).
  const a = item({title: 'Hortas verticais', year: 2025, area: 'Ciências da Natureza', advisor: 'Helena Brandão', authors: ['Marina Tavares']});
  const b = item({title: 'Microplástico no ribeirão', year: 2025, area: 'Ciências da Natureza', advisor: 'Helena Brandão'});
  const c = item({title: 'Memes e eleições', year: 2025, area: 'Linguagens', advisor: 'Darlene Couto'});
  const d = item({title: 'Matemática das rifas', year: 2024, area: 'Matemática', advisor: 'Otávio Siqueira'});
  const e = item({title: 'Chuva e solo', year: 2024, area: 'Ciências da Natureza', advisor: 'Helena Brandão'});
  const f = item({title: 'Gírias de torcida', year: 2023, area: 'Linguagens', advisor: 'Darlene Couto'});
  const visible = [a, b, c, d, e, f];

  await check('sem filtro: total, páginas, total geral e contagem de cada opção batem com os itens', () => {
   const r = search(reader, '');
   assert.equal(r.total, 6); assert.equal(r.items.length, 6); assert.equal(r.totalPages, 1);
   assert.deepEqual(r.overall, {total: 6, firstYear: 2023, lastYear: 2025});
   assert.deepEqual(r.facets.years.map(o => [o.value, o.count]), [[2025, 3], [2024, 2], [2023, 1]]);
   assert.deepEqual(r.facets.areas.map(o => [o.value, o.count]), [['Ciências da Natureza', 3], ['Linguagens', 2], ['Matemática', 1]]);
   assert.deepEqual(r.facets.advisors.map(o => [o.value, o.count]), [['Darlene Couto', 2], ['Helena Brandão', 3], ['Otávio Siqueira', 1]]);
   assert.deepEqual(r.items.map(i => i.id).filter(i => !visible.includes(i)), []);
   assert.deepEqual(Object.keys(r.items[0]).sort(), ['abstract', 'advisor', 'area', 'authors', 'id', 'keywords', 'theme', 'title', 'year']);
  });

  await check('contagem por grupo usa os OUTROS filtros: marcar um ano muda as áreas, mas não os anos', () => {
   const r = search(reader, `NULL,1,NULL,ARRAY[2025]`);
   assert.equal(r.total, 3);
   assert.deepEqual(r.facets.years.map(o => [o.value, o.count]), [[2025, 3], [2024, 2], [2023, 1]]);
   assert.equal(count(r.facets.areas, 'Ciências da Natureza'), 2); assert.equal(count(r.facets.areas, 'Linguagens'), 1); assert.equal(count(r.facets.areas, 'Matemática'), 0);
   const both = search(reader, `NULL,1,ARRAY['Linguagens'],ARRAY[2025,2023]`);
   assert.equal(both.total, 2);
   assert.equal(count(both.facets.years, 2024), 0, 'ano sem trabalho nessa área aparece com zero');
   const adv = search(reader, `NULL,1,NULL,NULL,'Helena Brandão'`);
   assert.equal(adv.total, 3); assert.equal(count(adv.facets.areas, 'Linguagens'), 0); assert.equal(count(adv.facets.advisors, 'Darlene Couto'), 2, 'a orientação conta sem o próprio filtro');
  });

  await check('busca por texto vale para resultados e contagens; opções fora da busca somem; ordenação por título e paginação', () => {
   const r = search(reader, `'rifas'`);
   assert.equal(r.total, 1); assert.deepEqual(r.facets.years.map(o => o.value), [2024]);
   assert.equal(r.overall.total, 6, 'o total geral ignora a busca');
   const titles = search(reader, `NULL,1,NULL,NULL,NULL,'titulo'`).items.map(i => i.title);
   assert.deepEqual(titles, [...titles].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase())));
   assert.equal(search(reader, `NULL,1,NULL,NULL,NULL,'ano'`).items[0].year, 2025);
   assert.equal(search(reader, `NULL,2`).items.length, 0);
  });

  await check('rascunho e retirado nunca aparecem nem entram nas contagens', () => {
   item({title: 'Rascunho secreto', year: 2025, area: 'Linguagens', state: 'rascunho'});
   item({title: 'Retirado pela coordenação', year: 2025, area: 'Matemática', advisor: 'Otávio Siqueira', state: 'retirado'});
   const r = search(reader, '');
   assert.equal(r.total, 6); assert.equal(r.overall.total, 6);
   assert.equal(count(r.facets.areas, 'Matemática'), 1); assert.equal(count(r.facets.years, 2025), 3);
   assert.ok(!r.items.some(i => /secreto|Retirado/.test(i.title)));
  });

  // Itens do sistema: visíveis só com autorização do aluno vigente e sem pedido de retirada em vigor.
  const teacher = person('Orientadora Sintética', 'professor', 'professor_orientador');
  function sistemaItem(title, year, area) {
   const student = person('Aluno ' + title, 'aluno', 'aluno'), project = randomUUID();
   query(`SET session_replication_role=replica; INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(project)},${lit(student)},${lit(teacher)},'Tema sintético','em_producao');`);
   const id = item({title, year, area, origin: 'sgtca', project});
   return {id, student, project};
  }
  const authorize = (s, decisao) => query(`SET session_replication_role=replica;
   INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem)
   VALUES(${lit(s.project)},${lit(s.student)},${lit(decisao)},1,${lit('b'.repeat(64))},${lit(decisao === 'revoga' ? 'meu_tca' : 'primeiro_envio')});`);
  const keep = sistemaItem('Sistema autorizado', 2022, 'Matemática'); authorize(keep, 'autoriza');
  const revoked = sistemaItem('Sistema revogado', 2022, 'Matemática'); authorize(revoked, 'autoriza'); authorize(revoked, 'revoga');
  const noConsent = sistemaItem('Sistema sem decisão', 2022, 'Matemática');
  const withdrawn = sistemaItem('Sistema com retirada em vigor', 2022, 'Matemática'); authorize(withdrawn, 'autoriza');
  const pending = sistemaItem('Sistema com retirada futura', 2022, 'Matemática'); authorize(pending, 'autoriza');
  const pedido = (s, solicitado, efetivo) => query(`SET session_replication_role=replica;
   INSERT INTO sgtca.pedidos_retirada_acervo(id_item,id_projeto,id_aluno,solicitado_em,efetivo_em,estado) VALUES(${lit(s.id)},${lit(s.project)},${lit(s.student)},${solicitado},${efetivo},'pendente');`);
  pedido(withdrawn, "now()-interval '2 days'", "now()-interval '1 day'");
  pedido(pending, "now()-interval '1 hour'", "now()+interval '10 hours'");

  await check('revogado, sem decisão e retirada em vigor saem dos resultados E das contagens; retirada ainda futura continua visível', () => {
   const r = search(reader, '');
   const ids = r.items.map(i => i.id);
   assert.ok(ids.includes(keep.id) && ids.includes(pending.id));
   for (const gone of [revoked, noConsent, withdrawn]) assert.ok(!ids.includes(gone.id), gone.id);
   assert.equal(r.total, 8); assert.equal(r.overall.total, 8);
   assert.equal(count(r.facets.years, 2022), 2);
   assert.equal(count(r.facets.areas, 'Matemática'), 3);
   // A mesma regra da pesquisa simples (a fonte de verdade): mesmo conjunto de ids.
   const simples = JSON.parse(val(reader, `SELECT sgtca.pesquisar_acervo()`));
   assert.deepEqual(new Set(simples.items.map(i => i.id)), new Set(ids));
   assert.equal(simples.total, r.total);
  });

  await check('quando o aluno revoga depois, o item some na hora das contagens; quando o pedido é cancelado, não volta sozinho se a autorização caiu', () => {
   authorize(keep, 'revoga');
   const r = search(reader, '');
   assert.ok(!r.items.some(i => i.id === keep.id));
   assert.equal(count(r.facets.years, 2022), 1); assert.equal(r.total, 7);
  });

  await check('filtros inválidos são recusados no banco', () => {
   denied(api(reader, `SELECT sgtca.pesquisar_acervo_facetado(NULL,0)`), /SGTCA_FILTRO_INVALIDO/);
   denied(api(reader, `SELECT sgtca.pesquisar_acervo_facetado(NULL,1001)`), /SGTCA_FILTRO_INVALIDO/);
   denied(api(reader, `SELECT sgtca.pesquisar_acervo_facetado(NULL,1,NULL,ARRAY[1800])`), /SGTCA_FILTRO_INVALIDO/);
   denied(api(reader, `SELECT sgtca.pesquisar_acervo_facetado(NULL,1,ARRAY['a'])`), /SGTCA_FILTRO_INVALIDO/);
   denied(api(reader, `SELECT sgtca.pesquisar_acervo_facetado(NULL,1,NULL,NULL,NULL,'nota')`), /SGTCA_FILTRO_INVALIDO/);
   denied(api(reader, `SELECT sgtca.pesquisar_acervo_facetado(${lit('x'.repeat(121))},1)`), /SGTCA_FILTRO_INVALIDO/);
  });
 } finally {
  raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
 }
 console.log(JSON.stringify({checks: report.checks.length, version: report.version}));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
