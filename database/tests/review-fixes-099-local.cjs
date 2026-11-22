'use strict';
// Harness SQL sintético isolado para a migração 099 (F3-R2: correções da revisão da fase 3).
//  - I-2: listar_modelos_avaliacao_banca (catálogo e grants; o caso de ponta a ponta está no ensaio da 098).
//  - M-1: _possui_permissao com saída cedo. Compara, caso a caso, com uma cópia exata da versão da 098 (_pp_098):
//    contas com atribuições e bloqueios sorteados (inclusive por ciclo e campanha), projetos reais em campanhas,
//    projetos legados, bancas reais, e mede o custo da lista de projetos da gestão de bancas antes e depois.
// PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço remoto, sem dados reais.
// Conexão por psql: F3R2_PG_HOST (padrão 127.0.0.1), F3R2_PG_PORT (padrão 55499), F3R2_PG_USER (padrão sgtca_local).
// O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F3R2_PG_HOST || '127.0.0.1', port = process.env.F3R2_PG_PORT || '55499', user = process.env.F3R2_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const MIGRATION = '202611220099_review_fixes_phase3.sql';
const report = {database, checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function raw(sql, db = database) {
 const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
 const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db],
  {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 600000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql}; COMMIT;`;
const val = (actor, sql) => query(api(actor, sql)).split(/\r?\n/).at(-1);
function denied(actor, sql, marker = /SGTCA_ACESSO_NEGADO/) {
 const r = raw(api(actor, sql)); assert.notEqual(r.code, 0, 'esperava erro em: ' + sql); assert.match(r.err, marker, r.err);
}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const applyMigration = file => {
 const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
 query(source.includes('CREATE TABLE sgtca.configuracao_seguranca') ? source + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source);
};
// Sorteio reprodutível (sem Math.random), para o mesmo conjunto a cada execução.
let seed = 20261122;
const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const pick = list => list[rnd(list.length)];

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes(MIGRATION));
  assert.ok(!migrations.some(f => f.startsWith('202611210094')), 'a 094 foi retirada (número vago)');
  for (const file of migrations.filter(f => f < MIGRATION)) applyMigration(file);
  // Cópia exata da _possui_permissao da 098, para comparar e medir.
  query(`DO $$ DECLARE d text; BEGIN
   d := pg_get_functiondef('sgtca._possui_permissao(uuid,text,text[],uuid[])'::regprocedure);
   d := replace(d, 'FUNCTION sgtca._possui_permissao(', 'FUNCTION sgtca._pp_098(');
   EXECUTE d; END $$;`);
  {
   const src = fs.readFileSync(path.join(root, 'database/migrations/202609110008_permissions_foundation.sql'), 'utf8');
   const a = src.indexOf('CREATE OR REPLACE FUNCTION sgtca._possui_permissao(');
   query(src.slice(a, src.indexOf('$$;', a) + 3).replace('FUNCTION sgtca._possui_permissao(', 'FUNCTION sgtca._pp_008('));
  }
  const def098 = query("SELECT pg_get_functiondef('sgtca._possui_permissao(uuid,text,text[],uuid[])'::regprocedure)");
  assert.match(def098, /098: banca\.gerenciar segue o alcance da campanha/);
  for (const file of migrations.filter(f => f >= MIGRATION)) applyMigration(file);

  await check('099: funções com dono sgtca_owner, SECURITY DEFINER e search_path fixo; listar_modelos_avaliacao_banca só para a API; _possui_permissao para ninguém', () => {
   for (const f of ['sgtca._possui_permissao(uuid,text,text[],uuid[])', 'sgtca.listar_modelos_avaliacao_banca(uuid)']) {
    assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`),
     'sgtca_owner|true|search_path=pg_catalog, pg_temp', f);
    for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
     assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`),
      role === 'sgtca_api' && f.includes('listar_modelos') ? 't' : 'f', `${f} ${role}`);
   }
   assert.equal(query("SELECT has_function_privilege('public','sgtca.listar_modelos_avaliacao_banca(uuid)','EXECUTE')"), 'f');
   // A função auxiliar da derivação não é SECURITY DEFINER e ninguém a executa diretamente.
   const h = 'sgtca._escopo_banca_derivado_099(text[],uuid[],text,uuid)';
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(h)}::regprocedure`), 'sgtca_owner|false|search_path=pg_catalog, pg_temp');
   for (const role of ['public', 'anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(h)},'EXECUTE')`), 'f', h + ' ' + role);
   // Reaplicar não quebra nada (CREATE OR REPLACE).
   applyMigration(MIGRATION);
  });

  // ── Dados sintéticos: 2 ciclos, 10 campanhas, 3000 projetos em campanha, 50 legados, 30 bancas ──
  const unit = randomUUID(), stage = randomUUID(), cycles = [randomUUID(), randomUUID()], turmas = [randomUUID(), randomUUID()];
  const camps = Array.from({length: 10}, (_, k) => ({id: randomUUID(), ciclo: cycles[k % 2], oferta: randomUUID()}));
  const professor = randomUUID(), coordGlobal = randomUUID(), esp = randomUUID(), ter = randomUUID();
  const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
  query(`SET session_replication_role=replica;
   INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('R2'))},'Unidade F3-R2');
   INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
   INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES
    (${lit(cycles[0])},${lit(code('C1'))},'Ciclo 1 F3-R2','2026-01-01','2027-12-31'),(${lit(cycles[1])},${lit(code('C2'))},'Ciclo 2 F3-R2','2026-01-01','2027-12-31');
   INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(turmas[0])},${lit(cycles[0])},${lit(stage)},'T1','3º A'),(${lit(turmas[1])},${lit(cycles[1])},${lit(stage)},'T2','3º B');
   INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
    (${lit(professor)},'Orientadora Fictícia','orientadora.r2@escola.example','professor'),
    (${lit(coordGlobal)},'Coordenação Geral Fictícia','coord.r2@escola.example','admin'),
    (${lit(esp)},'Especialista Fictícia','esp.r2@escola.example','avaliador'),(${lit(ter)},'Terceiro Fictício','ter.r2@escola.example','avaliador');
   INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES
    (${lit(coordGlobal)},'coordenacao','Atribuição sintética F3-R2'),(${lit(esp)},'avaliador','Atribuição sintética F3-R2'),
    (${lit(ter)},'avaliador','Atribuição sintética F3-R2'),(${lit(professor)},'professor_orientador','Atribuição sintética F3-R2');
   ${camps.map((c, k) => `INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
     (${lit(c.id)},${lit(c.ciclo)},${lit(code('K' + k))},'Campanha ${k}','aberta',clock_timestamp()-interval '30 days',clock_timestamp()+interval '30 days');
    INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas,area_interesse)
     VALUES(${lit(c.oferta)},${lit(c.id)},${lit(stage)},${lit(professor)},'Orientadora Fictícia',500,0,'História');`).join('\n')}
   CREATE TEMP TABLE camp(k int, id uuid, ciclo uuid, oferta uuid);
   INSERT INTO camp VALUES ${camps.map((c, k) => `(${k},${lit(c.id)},${lit(c.ciclo)},${lit(c.oferta)})`).join(',')};
   CREATE TEMP TABLE gen AS SELECT g, gen_random_uuid() AS aluno, gen_random_uuid() AS insc, gen_random_uuid() AS proj FROM generate_series(1,3050) g;
   INSERT INTO public.usuarios(id,nome,email,funcao) SELECT aluno,'Aluno Fictício '||g,'aluno'||g||'.r2@escola.example','aluno' FROM gen;
   INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_ciclo,id_etapa,id_professor)
    SELECT gen.insc,c.id,c.oferta,gen.aluno,gen_random_uuid(),c.ciclo,${lit(stage)},${lit(professor)} FROM gen JOIN camp c ON c.k=gen.g%10 WHERE gen.g<=3000;
   INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status,id_inscricao_campanha,id_ciclo,id_etapa)
    SELECT gen.proj,gen.aluno,${lit(professor)},'Tema fictício '||g,'em_producao',CASE WHEN g<=3000 THEN gen.insc END,
     CASE WHEN g<=3000 THEN c.ciclo END,CASE WHEN g<=3000 THEN ${lit(stage)}::uuid END
    FROM gen LEFT JOIN camp c ON c.k=gen.g%10;`);
  const projects = query("SELECT string_agg(id::text,',' ORDER BY id) FROM public.projetos_tca").split(',');
  const legacy = query("SELECT string_agg(id::text,',') FROM public.projetos_tca WHERE id_inscricao_campanha IS NULL").split(',');
  assert.equal(projects.length, 3050); assert.equal(legacy.length, 50);
  const withBoard = [...new Set([...projects.filter((_, k) => k % 100 === 0), ...legacy.slice(0, 5)])];
  query(api(coordGlobal, withBoard.map(p => `SELECT id FROM sgtca.preparar_banca_projeto(${lit(p)},${lit(esp)},${lit(ter)})`).join(';\n')));
  const boards = query('SELECT string_agg(id::text,\',\') FROM sgtca.bancas_projeto').split(',');
  assert.equal(boards.length, withBoard.length);

  // Contas sorteadas: 30, duas atribuições cada (escopos global, ciclo, turma, campanha, projeto, banca; 15% vencidas),
  // 16 bloqueios (metade em banca.gerenciar por ciclo ou campanha, inclusive sobre coordenação global).
  const funcs = ['coordenacao', 'coordenacao', 'professor_orientador', 'avaliador', 'aluno', 'secretaria'];
  const scopeOf = () => { const t = pick(['global', 'ciclo', 'turma', 'campanha', 'campanha', 'projeto', 'banca']);
   return [t, {global: null, ciclo: pick(cycles), turma: pick(turmas), campanha: pick(camps).id, projeto: pick(projects), banca: pick(boards)}[t]]; };
  const actors = Array.from({length: 30}, () => randomUUID());
  const sqlActors = [];
  actors.forEach((a, k) => {
   sqlActors.push(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(a)},'Conta Sorteada ${k}','sorteada${k}.r2@escola.example','professor');`);
   for (let n = 0; n < 2; n++) {
    const [t, id] = scopeOf(), vencida = rnd(100) < 15;
    sqlActors.push(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,inicio_em,fim_em,motivo_concessao)
     VALUES(${lit(a)},${lit(pick(funcs))},${lit(t)},${lit(id)},clock_timestamp()-interval '10 days',${vencida ? "clock_timestamp()-interval '1 day'" : 'NULL'},'Atribuição sorteada F3-R2');`);
   }
  });
  for (let n = 0; n < 16; n++) {
   const who = n < 3 ? coordGlobal : pick(actors);
   const [t, id] = n % 2 === 0 ? [pick(['ciclo', 'campanha']), null] : scopeOf();
   const scopeId = t === 'global' ? null : id ?? (t === 'ciclo' ? pick(cycles) : pick(camps).id);
   sqlActors.push(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo)
    VALUES(${lit(who)},${lit(n % 4 === 3 ? 'campanhas.gerenciar' : 'banca.gerenciar')},${lit(t)},${lit(scopeId)},'Bloqueio sorteado F3-R2');`);
  }
  query(sqlActors.join('\n'));

  await check('M-1: _possui_permissao da 099 dá o mesmo resultado que a da 098 em todos os casos sorteados', () => {
   const sample = [...projects.filter((_, k) => k % 61 === 0), ...legacy.slice(0, 8), randomUUID()];
   const boardSample = [...boards, randomUUID()];
   const projOfBoard = new Map(query("SELECT string_agg(id||':'||id_projeto,',') FROM sgtca.bancas_projeto").split(',').map(s => s.split(':')));
   const scopes = [[[], []], [['ciclo'], [cycles[0]]], [['ciclo', 'campanha'], [camps[0].ciclo, camps[0].id]], [['turma'], [turmas[0]]]];
   for (const p of sample) scopes.push([['projeto'], [p]]);
   for (const b of boardSample) { scopes.push([['banca'], [b]]); scopes.push([['projeto', 'banca'], [projOfBoard.get(b) || randomUUID(), b]]); }
   for (let n = 0; n < 40; n++) scopes.push([['ciclo', 'campanha', 'projeto', 'banca'], [pick(cycles), pick(camps).id, pick(projects), pick(boards)]]);
   for (let n = 0; n < 20; n++) scopes.push([['projeto', 'projeto'], [pick(projects), pick(legacy)]]);
   const perms = ['banca.gerenciar', 'campanhas.gerenciar', 'banca.atribuida.acessar', 'projeto.orientado.acessar', 'permissao.inexistente', null];
   const people = [...actors, coordGlobal, professor, esp, ter];
   query(`CREATE TABLE public.f3r2_casos(tipos text[], ids uuid[]); INSERT INTO public.f3r2_casos VALUES ${scopes.map(([t, i]) =>
    `(ARRAY[${t.map(lit).join(',')}]::text[],ARRAY[${i.map(lit).join(',')}]::uuid[])`).join(',')};
    CREATE TABLE public.f3r2_pessoas(id uuid); INSERT INTO public.f3r2_pessoas VALUES ${people.map(p => `(${lit(p)})`).join(',')};
    CREATE TABLE public.f3r2_perms(p text); INSERT INTO public.f3r2_perms VALUES ${perms.map(p => `(${lit(p)})`).join(',')};`);
   const out = query(`SELECT count(*)||'|'||count(*) FILTER (WHERE a IS DISTINCT FROM b)||'|'||count(*) FILTER (WHERE b)
    ||'|'||count(*) FILTER (WHERE b AND p.p='banca.gerenciar' AND 'projeto' = ANY(c.tipos))
    FROM public.f3r2_pessoas x CROSS JOIN public.f3r2_perms p CROSS JOIN public.f3r2_casos c
    CROSS JOIN LATERAL (SELECT sgtca._pp_098(x.id,p.p,c.tipos,c.ids) AS a, sgtca._possui_permissao(x.id,p.p,c.tipos,c.ids) AS b) r`);
   const [total, divergencias, verdadeiras, viaProjeto] = out.split('|').map(Number);
   report.equivalencia = {total, divergencias, verdadeiras, viaProjeto};
   console.log('  equivalência: ' + JSON.stringify(report.equivalencia));
   assert.equal(divergencias, 0);
   assert.ok(verdadeiras > 100 && viaProjeto > 10, 'o conjunto precisa ter casos verdadeiros, também por projeto');
   // O caso que a saída cedo não pode quebrar: coordenação global com bloqueio por campanha continua barrada.
   const bloqueada = query(`SELECT b.escopo_id FROM sgtca.bloqueios_permissoes b WHERE b.id_usuario=${lit(coordGlobal)} AND b.permissao_codigo='banca.gerenciar' AND b.escopo_tipo='campanha' LIMIT 1`);
   if (bloqueada) {
    const p = query(`SELECT p.id FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha WHERE i.id_campanha=${lit(bloqueada)} LIMIT 1`);
    assert.equal(query(`SELECT sgtca._possui_permissao(${lit(coordGlobal)},'banca.gerenciar',ARRAY['projeto'],ARRAY[${lit(p)}]::uuid[])`), 'f');
   }
  });

  await check('M-1: custo da conferência e da lista de projetos da gestão de bancas, 098 contra 099 (mínimo de 12 rodadas)', () => {
   const aluno = query("SELECT id FROM public.usuarios WHERE nome='Aluno Fictício 7'");
   query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(aluno)},'aluno','Atribuição sintética F3-R2')`);
   const coordCamp = randomUUID(), coordGeral = randomUUID();
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(coordCamp)},'Coordenação de Campanha Medida','coordcamp.r2@escola.example','professor'),
     (${lit(coordGeral)},'Coordenação Geral Medida','coordgeral.r2@escola.example','admin');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(coordCamp)},'coordenacao','campanha',${lit(camps[3].id)},'Atribuição sintética F3-R2');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(coordGeral)},'coordenacao','Atribuição sintética F3-R2');`);
   const def099 = query("SELECT pg_get_functiondef('sgtca._possui_permissao(uuid,text,text[],uuid[])'::regprocedure)");
   const swap = def => query(def + ';\nALTER FUNCTION sgtca._possui_permissao(uuid,text,text[],uuid[]) OWNER TO sgtca_owner;');
   const ms = text => [...text.matchAll(/ms=([\d.]+) n=(\d+)/g)].map(m => [Number(m[1]), Number(m[2])]);
   // (a) a conferência isolada: 008 (antes da 098), 098 e 099 alternadas na mesma sessão, uma chamada por projeto (3050),
   //     12 rodadas, mínimo de cada.
   const direct = who => {
    const fns = ['_pp_008', '_pp_098', '_possui_permissao'];
    const r = raw(`DO $m$ DECLARE t timestamptz; n int; BEGIN FOR i IN 1..12 LOOP ${fns.map(fn => `
      t:=clock_timestamp(); SELECT count(*) INTO n FROM public.projetos_tca p WHERE sgtca.${fn}(${lit(who)},'banca.gerenciar',ARRAY['projeto'],ARRAY[p.id]);
      RAISE NOTICE 'ms=% n=%', round((extract(epoch FROM clock_timestamp()-t)*1000)::numeric,1), n;`).join('')} END LOOP; END $m$`);
    assert.equal(r.code, 0, r.err);
    const runs = ms(r.err);
    const by = k => runs.filter((_, i) => i % 3 === k);
    const [v008, v098, v099] = [0, 1, 2].map(by);
    assert.ok(v098.every(x => x[1] === v099[0][1]) && v099.every(x => x[1] === v099[0][1]), 'mesmo resultado na 098 e na 099');
    const min = list => Math.min(...list.map(x => x[0]));
    return {v008: min(v008), antes: min(v098), depois: min(v099), n: v099[0][1]};
   };
   // (b) a lista da gestão de bancas (058) pela API, com a 098 e com a 099 trocadas no lugar; 12 rodadas, mínimo.
   const listing = (who, limit) => {
    const r = raw(api(who, `DO $m$ DECLARE t timestamptz; n int; BEGIN FOR i IN 1..12 LOOP t:=clock_timestamp();
      SELECT count(*) INTO n FROM sgtca.listar_projetos_gestao_banca(${limit},NULL);
      RAISE NOTICE 'ms=% n=%', round((extract(epoch FROM clock_timestamp()-t)*1000)::numeric,1), n; END LOOP; END $m$`));
    assert.equal(r.code, 0, r.err);
    const runs = ms(r.err);
    return {ms: Math.min(...runs.map(x => x[0])), n: runs[0][1]};
   };
   const cases = [['aluno', aluno, 1], ['coordenação de campanha', coordCamp, 50], ['coordenação geral', coordGeral, 50]];
   const result = {};
   for (const [name, who] of cases) result[name] = {conferencia: direct(who)};
   swap(def098);
   for (const [name, who, limit] of cases) result[name].lista = {antes: listing(who, limit)};
   swap(def099);
   for (const [name, who, limit] of cases) result[name].lista.depois = listing(who, limit);
   report.custo = result;
   for (const [name, r] of Object.entries(result)) {
    console.log(`  ${name}: 3050 conferências 008 ${r.conferencia.v008} ms, 098 ${r.conferencia.antes} ms → 099 ${r.conferencia.depois} ms (verdadeiras ${r.conferencia.n});`
     + ` lista (limite ${cases.find(c => c[0] === name)[2]}) 098 ${r.lista.antes.ms} ms → 099 ${r.lista.depois.ms} ms (linhas ${r.lista.depois.n})`);
    assert.equal(r.lista.antes.n, r.lista.depois.n, name + ': mesmo resultado');
   }
   assert.equal(result.aluno.lista.depois.n, 0);
   assert.ok(result.aluno.conferencia.depois < result.aluno.conferencia.antes, 'o aluno deixa de pagar a derivação');
   assert.ok(result['coordenação geral'].conferencia.depois < result['coordenação geral'].conferencia.antes, 'a coordenação geral também');
  });

  await check('I-2: modelos da banca — só vigentes, só para quem gerencia a banca; nada gravado; catálogo global intacto', () => {
   const json = v => lit(JSON.stringify(v)) + '::jsonb';
   const coordGeralSemBloqueio = query("SELECT id FROM public.usuarios WHERE nome='Coordenação Geral Medida'");
   const def = n => ({nome: 'Modelo sintético ' + n, criterios: [{nome: 'Problema', nota_maxima: 10, peso: 1}], equacao_avaliador: 'c1',
    equacao_final: 'media(orientador;especialista;terceiro)', casas_decimais: 1, arredondamento: 'proximo', nota_maxima: 10});
   const m1 = JSON.parse(val(coordGeralSemBloqueio, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(def('A'))},'Modelo base sintético justificado')`));
   const m1v2 = JSON.parse(val(coordGeralSemBloqueio, `SELECT sgtca.salvar_modelo_avaliacao(${lit(m1.id_familia)},1,${json(def('A2'))},'Nova versão sintética justificada')`));
   const board = boards[0];
   const campOf = query(`SELECT i.id_campanha FROM sgtca.bancas_projeto b JOIN public.projetos_tca p ON p.id=b.id_projeto JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha WHERE b.id=${lit(board)}`);
   const coordDaBanca = randomUUID(), coordOutra = randomUUID();
   const outra = camps.find(c => c.id !== campOf).id;
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(coordDaBanca)},'Coordenação da Banca','coordbanca.r2@escola.example','professor'),(${lit(coordOutra)},'Coordenação de Outra','coordoutra.r2@escola.example','professor');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES
     (${lit(coordDaBanca)},'coordenacao','campanha',${lit(campOf)},'Atribuição sintética F3-R2'),(${lit(coordOutra)},'coordenacao','campanha',${lit(outra)},'Atribuição sintética F3-R2');`);
   const eventos = query('SELECT count(*) FROM sgtca.eventos_auditoria');
   const lista = JSON.parse(val(coordDaBanca, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(board)})`));
   assert.deepEqual(lista.map(m => m.id), [m1v2.id], 'só a versão vigente');
   assert.deepEqual(Object.keys(lista[0]).sort(), Object.keys(JSON.parse(val(coordGeralSemBloqueio, 'SELECT sgtca.listar_modelos_avaliacao(false)'))[0]).sort(), 'mesmo formato do catálogo');
   assert.equal(query('SELECT count(*) FROM sgtca.eventos_auditoria'), eventos, 'não grava nada');
   assert.deepEqual(JSON.parse(val(coordGeralSemBloqueio, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(board)})`)).map(m => m.id), [m1v2.id]);
   denied(coordOutra, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(board)})`);
   for (const who of [esp, ter, professor]) denied(who, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(board)})`);
   denied(coordDaBanca, 'SELECT sgtca.listar_modelos_avaliacao_banca(NULL)', /BANCA_NAO_AUTORIZADA/);
   denied(coordDaBanca, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(randomUUID())})`, /BANCA_NAO_AUTORIZADA/);
   denied(null, `SELECT sgtca.listar_modelos_avaliacao_banca(${lit(board)})`, /ATOR/);
   // O catálogo continua global.
   denied(coordDaBanca, 'SELECT sgtca.listar_modelos_avaliacao(true)');
   denied(coordDaBanca, `SELECT sgtca.testar_modelo_avaliacao(${json(def('B'))},'[]'::jsonb)`);
  });
 } finally {
  raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
 }
 console.log(JSON.stringify({checks: report.checks.length, version: report.version, equivalencia: report.equivalencia}));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
