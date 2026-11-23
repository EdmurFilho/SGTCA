'use strict';
// Harness SQL sintético isolado para a migração 089 (F2-H: abertura ao vivo das inscrições, só para a coordenação).
// Aplica baseline + todas as migrações e confere sgtca.consultar_abertura_campanha:
// (1) guarda (a da 065: só "campanhas.gerenciar"); (2) totais, ofertas visíveis e esgotamento; (3) inscrições por
// minuto (12 minutos, o atual parcial; canceladas contam no minuto em que foram feitas); (4) só contagens e nomes de
// exibição; (5) não espera lock da campanha nem da oferta; (6) não grava auditoria; (7) grants e definição;
// (8) custo com uma turma grande (tempo medido no relatório).
// Banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launchHeld} = createLocalTestClient({database, timeoutMs: 120000});
const GRANDE = 400;
const report = {database, scope: 'synthetic-local-postgresql-campaign-opening-live', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (id gerado aqui). Sem HTTP: a rota e a tela têm testes próprios em Node.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (actor, sql, extra = '') => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${extra} ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const j = s => JSON.parse(last(s));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(tipo, funcao, nome) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome || 'Pessoa ' + id.slice(0, 6))},${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética para teste')`);
 return id;
}

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const TARGET = '202611180089_campaign_opening_live.sql';
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes(TARGET));
 // F4-R4: ABERTURA_089_ATE=todas (ou o prefixo de uma migração, ex. 202611230111) aplica as migrações até ela, para
 // conferir a mesma leitura depois da 111/112 (campos novos aceitos abaixo) e medir o custo antes e depois.
 const ATE = process.env.ABERTURA_089_ATE === 'todas' ? migrations.at(-1)
  : process.env.ABERTURA_089_ATE ? migrations.filter(f => f.startsWith(process.env.ABERTURA_089_ATE)).at(-1) : TARGET;
 assert.ok(ATE && ATE >= TARGET, 'ABERTURA_089_ATE inválido');
 report.ate = ATE;
 for (const file of migrations.filter(f => f <= ATE)) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;

 // ---------------------------------------------------------------- cenário sintético
 const coord = person('admin', 'coordenacao', 'Coordenação sintética');
 const profA = person('professor', 'professor_orientador', 'Helena Brandão');
 const profB = person('professor', 'professor_orientador', 'Otávio Siqueira');
 const profC = person('professor', 'professor_orientador', 'Renato Vasques');
 const profInativo = person('professor', 'professor_orientador', 'Professor inativo');
 const alunos = Array.from({length: 5}, (_, i) => person('aluno', 'aluno', `Aluno sintético ${i + 1}`));
 const alunoFora = person('aluno', 'aluno', 'Aluno de turma não elegível');
 const ids = Object.fromEntries(['ciclo', 'unidade', 'etapa', 'turma', 'turmaFora', 'campanha', 'oA', 'oB', 'oC', 'oInativo', 'oDesligada', 'grande', 'oG1', 'oG2'].map(k => [k, randomUUID()]));
 const sfx = randomBytes(4).toString('hex').toUpperCase();
 query(`
INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(ids.ciclo)},'C-${sfx}','Ciclo sintético',current_date-1,current_date+30);
INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(ids.unidade)},'U-${sfx}','Unidade sintética');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(ids.etapa)},${lit(ids.unidade)},'E1','Etapa 1');
INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES
 (${lit(ids.turma)},${lit(ids.ciclo)},${lit(ids.etapa)},'T-A','Turma A'),
 (${lit(ids.turmaFora)},${lit(ids.ciclo)},${lit(ids.etapa)},'T-F','Turma fora');
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES
 ${alunos.map(a => `(${lit(a)},${lit(ids.turma)},clock_timestamp()-interval '1 day')`).join(',')},
 (${lit(alunoFora)},${lit(ids.turmaFora)},clock_timestamp()-interval '1 day');
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(ids.campanha)},${lit(ids.ciclo)},'TCA-${sfx}','TCA sintético','aberta',clock_timestamp()-interval '20 minutes',clock_timestamp()+interval '1 hour');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.campanha)},${lit(ids.turma)});
INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,area_interesse,capacidade,ocupadas,ativa) VALUES
 (${lit(ids.oA)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(profA)},'Helena Brandão','Natureza',3,0,true),
 (${lit(ids.oB)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(profB)},'Otávio Siqueira','Matemática',2,0,true),
 (${lit(ids.oC)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(profC)},'Renato Vasques',NULL,1,0,true),
 (${lit(ids.oInativo)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(profInativo)},'Professor inativo','Humanas',2,0,true);`);
 const consultar = who => j(query(api(who, `SELECT sgtca.consultar_abertura_campanha(${lit(ids.campanha)})`)));
 const inscrever = (aluno, oferta) => j(query(api(aluno, `SELECT sgtca.inscrever_em_campanha(${lit(ids.campanha)},${lit(oferta)},${lit(randomUUID())})`)));
 // 4 inscrições pela RPC: A×1, B×1, C×1 (esgota), A×1. Depois a do aluno 4 é cancelada (a coordenação cancelou).
 const feitas = [[alunos[0], ids.oA], [alunos[1], ids.oB], [alunos[2], ids.oC], [alunos[3], ids.oA]].map(([a, o]) => inscrever(a, o));
 // Espalha no tempo: 2 há 3 minutos, 1 há 1 minuto, 1 agora; e cancela a 4ª. A hora da inscrição é imutável pela
 // regra (trigger da 038) e o cancelamento real exige o fluxo da 058: aqui, SÓ no banco descartável, o ajuste é feito
 // com os triggers desligados na transação (session_replication_role), apenas para montar o cenário da leitura.
 query(`BEGIN; SET LOCAL session_replication_role=replica;
UPDATE sgtca.inscricoes_campanhas SET confirmada_em=date_trunc('minute',clock_timestamp())-interval '3 minutes'+interval '10 seconds' WHERE id IN (${lit(feitas[0].id_inscricao)},${lit(feitas[1].id_inscricao)});
UPDATE sgtca.inscricoes_campanhas SET confirmada_em=date_trunc('minute',clock_timestamp())-interval '1 minute'+interval '30 seconds' WHERE id=${lit(feitas[2].id_inscricao)};
UPDATE sgtca.inscricoes_campanhas SET estado='cancelada',cancelada_em=clock_timestamp(),cancelada_por=${lit(coord)},motivo_cancelamento='Cancelamento sintético de teste' WHERE id=${lit(feitas[3].id_inscricao)};
UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1 WHERE id=${lit(ids.oA)};
COMMIT;
UPDATE public.usuarios SET ativo=false WHERE id=${lit(profInativo)};`);
 // oferta desligada pela coordenação: não aparece
 query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas,ativa)
 VALUES(${lit(ids.oDesligada)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(person('professor', 'professor_orientador', 'Desligada'))},'Oferta desligada',5,0,false)`);

 await check('089: guarda da 065 — aluno, professor, campanha desconhecida, nula, sem ator e papéis do navegador são negados', () => {
  for (const who of [alunos[0], alunoFora, profA]) denied(api(who, `SELECT sgtca.consultar_abertura_campanha(${lit(ids.campanha)})`), /SGTCA_ACESSO_NEGADO/);
  denied(api(coord, `SELECT sgtca.consultar_abertura_campanha(${lit(randomUUID())})`), /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  denied(api(coord, `SELECT sgtca.consultar_abertura_campanha(NULL)`), /SGTCA_CAMPANHA_INVALIDA/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT sgtca.consultar_abertura_campanha(${lit(ids.campanha)}); COMMIT;`, /SGTCA_ATOR|ator/i);
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
   denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT sgtca.consultar_abertura_campanha(${lit(ids.campanha)}); COMMIT;`, /permission denied|permissão negada/);
 });

 await check('089: totais e ofertas — só ativas; vagas só das visíveis; esgotou_em na oferta cheia; cancelada não ocupa', () => {
  const r = consultar(coord);
  // 111 (F4-P) acrescenta inscricao_antecipada_em e por_etapa; nada além disso.
  const novos = ATE >= '202611230111' ? ['inscricao_antecipada_em', 'por_etapa'] : [];
  assert.deepEqual(Object.keys(r).sort(), ['abre_em', 'agora_servidor', 'codigo', 'encerra_em', 'estado', 'id', 'nome', 'ofertas', 'por_minuto', 'totais', ...novos].sort());
  if (novos.length) {
   assert.equal(r.inscricao_antecipada_em, null);
   assert.deepEqual(r.por_etapa.map(e => [e.nome, e.ofertas, e.capacidade, e.ocupadas, e.vagas_restantes, e.ofertas_esgotadas, e.elegiveis, e.sem_inscricao]),
    [['Etapa 1', 3, 6, 3, 3, 1, 5, 2]], 'a etapa única repete os totais');
  }
  assert.equal(r.id, ids.campanha); assert.equal(r.estado, 'aberta'); assert.ok(Number.isFinite(Date.parse(r.agora_servidor)));
  assert.deepEqual(r.ofertas.map(o => o.professor), ['Helena Brandão', 'Otávio Siqueira', 'Professor inativo', 'Renato Vasques']);
  for (const o of r.ofertas) assert.deepEqual(Object.keys(o).sort(), ['capacidade', 'esgotou_em', 'etapa', 'id', 'ocupadas', 'professor', 'ultima_em', 'vagas_restantes', 'visivel']);
  const por = id => r.ofertas.find(o => o.id === id);
  assert.deepEqual([por(ids.oA).ocupadas, por(ids.oA).vagas_restantes, por(ids.oA).esgotou_em], [1, 2, null]);
  assert.equal(por(ids.oA).etapa, 'Etapa 1');
  assert.equal(por(ids.oC).vagas_restantes, 0);
  assert.equal(Date.parse(por(ids.oC).esgotou_em), Date.parse(por(ids.oC).ultima_em), 'esgotou na última inscrição confirmada');
  assert.equal(por(ids.oInativo).visivel, false, 'professor inativo: o aluno não vê');
  assert.equal(por(ids.oA).visivel, true);
  assert.deepEqual(r.totais.ofertas, 3); assert.equal(r.totais.capacidade, 6); assert.equal(r.totais.ocupadas, 3);
  assert.equal(r.totais.vagas_restantes, 3); assert.equal(r.totais.ofertas_esgotadas, 1);
  assert.equal(r.totais.elegiveis, 5); assert.equal(r.totais.inscritos, 3); assert.equal(r.totais.sem_inscricao, 2);
  assert.ok(Number.isFinite(Date.parse(r.totais.ultima_em)));
  // mesmas vagas que o aluno vê na leitura leve (077)
  const v = j(query(api(alunos[4], `SELECT sgtca.consultar_vagas_campanha(${lit(ids.campanha)})`)));
  assert.deepEqual(v.ofertas.map(o => [o.id, o.vagas_restantes]).sort(), r.ofertas.filter(o => o.visivel).map(o => [o.id, o.vagas_restantes]).sort());
 });

 await check('089: por minuto — 12 minutos, o último é o atual; canceladas contam no minuto em que foram feitas', () => {
  const r = consultar(coord);
  assert.equal(r.por_minuto.length, 12);
  const minutos = r.por_minuto.map(m => Date.parse(m.minuto));
  for (let i = 1; i < 12; i++) assert.equal(minutos[i] - minutos[i - 1], 60000);
  const agora = Date.parse(r.agora_servidor);
  assert.ok(minutos[11] <= agora && agora - minutos[11] < 60000, 'o último é o minuto atual');
  assert.deepEqual(r.por_minuto.map(m => m.inscricoes), [0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 1]);
  assert.equal(r.por_minuto.reduce((s, m) => s + m.inscricoes, 0), 4, '3 confirmadas + 1 cancelada depois');
 });

 await check('089: só contagens e nomes de exibição — nenhum aluno, e-mail ou id de pessoa sai', () => {
  const bruto = JSON.stringify(consultar(coord));
  assert.doesNotMatch(bruto, /@example\.test|Aluno sintético|motivo|Cancelamento sintético/);
  for (const a of [...alunos, coord, profA, profB, profC]) assert.ok(!bruto.includes(a), 'id de pessoa no resultado');
 });

 await check('089: não espera o lock da campanha nem o da oferta', async () => {
  for (const [alvo, tabela] of [[ids.campanha, 'campanhas_academicas'], [ids.oA, 'ofertas_orientacao']]) {
   const held = launchHeld(`SELECT id FROM sgtca.${tabela} WHERE id=${lit(alvo)} FOR UPDATE`, 'f2h_lock');
   try {
    await held.ready();
    const r = raw(api(coord, `SELECT sgtca.consultar_abertura_campanha(${lit(ids.campanha)})`, `SET LOCAL lock_timeout='800ms';`));
    assert.equal(r.code, 0, r.err);
   } finally {held.finish(false); await held.done;}
  }
 });

 await check('089: nenhuma escrita — não grava auditoria nem altera a campanha', () => {
  const contar = () => query(`SELECT (SELECT count(*) FROM sgtca.eventos_auditoria)||'|'||(SELECT xmin::text FROM sgtca.campanhas_academicas WHERE id=${lit(ids.campanha)})`);
  const antes = contar(); consultar(coord); consultar(coord);
  assert.equal(contar(), antes);
 });

 await check('089: grants e definição — só sgtca_api; SECURITY DEFINER; search_path fixo; dono sgtca_owner', () => {
  const r = query(`SELECT string_agg(r||':'||has_function_privilege(r,'sgtca.consultar_abertura_campanha(uuid)','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) r`);
  assert.equal(r, 'anon:false,authenticated:false,service_role:false,sgtca_api:true,sgtca_document_worker:false,sgtca_upload_maintenance:false');
  assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid='sgtca.consultar_abertura_campanha(uuid)'::regprocedure`),
   'sgtca_owner|true|search_path=pg_catalog, pg_temp');
 });

 await check(`089: custo — turma de ${GRANDE} alunos, ${GRANDE} inscrições espalhadas em 12 min, 20 orientadores`, () => {
  const turma = randomUUID();
  query(`INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(turma)},${lit(ids.ciclo)},${lit(ids.etapa)},'T-G','Turma grande');
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(ids.grande)},${lit(ids.ciclo)},'G-${sfx}','Campanha grande','aberta',clock_timestamp()-interval '15 minutes',clock_timestamp()+interval '1 hour');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.grande)},${lit(turma)});
WITH novos AS (
 INSERT INTO public.usuarios(id,nome,email,funcao) SELECT gen_random_uuid(),'Aluno carga '||g,'carga'||g||'-${sfx}@example.test','aluno' FROM generate_series(1,${GRANDE}) g RETURNING id)
, f AS (INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) SELECT id,'aluno','Atribuição sintética para teste' FROM novos RETURNING id_usuario)
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) SELECT id_usuario,${lit(turma)},clock_timestamp()-interval '1 day' FROM f;`);
  const profs = Array.from({length: 20}, (_, i) => person('professor', 'professor_orientador', `Orientador carga ${i + 1}`));
  query(`INSERT INTO sgtca.ofertas_orientacao(id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
 ${profs.map((p, i) => `(${lit(ids.grande)},${lit(ids.etapa)},${lit(p)},'Orientador carga ${i + 1}',${GRANDE / 20},0)`).join(',')};`);
  // Inscrições inseridas direto, com os triggers desligados na transação, só no banco descartável e só para medir a
  // leitura (a 038 proíbe inserir fora da RPC; a corrida real da inscrição é medida na 081).
  query(`BEGIN; SET LOCAL session_replication_role=replica;
WITH a AS (SELECT vat.id_aluno,row_number() OVER (ORDER BY vat.id_aluno) n FROM sgtca.vinculos_alunos_turmas vat WHERE vat.id_turma=${lit(turma)}),
 o AS (SELECT id,id_professor,row_number() OVER (ORDER BY id)-1 k FROM sgtca.ofertas_orientacao WHERE id_campanha=${lit(ids.grande)})
INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,requisicao_id,confirmada_em,id_ciclo,id_etapa,id_professor)
SELECT ${lit(ids.grande)},o.id,a.id_aluno,gen_random_uuid(),clock_timestamp()-((a.n%12)||' minutes')::interval,${lit(ids.ciclo)},${lit(ids.etapa)},o.id_professor
FROM a JOIN o ON o.k=(a.n%20);
UPDATE sgtca.ofertas_orientacao o SET ocupadas=(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada') WHERE o.id_campanha=${lit(ids.grande)};
COMMIT;`);
  const tempos = [];
  let r;
  for (let i = 0; i < 6; i++) {
   const out = query(api(coord, `SELECT set_config('f2h.t0',clock_timestamp()::text,true);
SELECT set_config('f2h.r',sgtca.consultar_abertura_campanha(${lit(ids.grande)})::text,true);
SELECT json_build_object('ms',extract(epoch FROM clock_timestamp()-current_setting('f2h.t0')::timestamptz)*1000,'r',current_setting('f2h.r')::jsonb)`));
   const x = j(out); tempos.push(Math.round(x.ms * 10) / 10); r = x.r;
  }
  assert.equal(r.totais.elegiveis, GRANDE); assert.equal(r.totais.inscritos, GRANDE); assert.equal(r.totais.sem_inscricao, 0);
  assert.equal(r.totais.vagas_restantes, 0); assert.equal(r.totais.ofertas_esgotadas, 20);
  assert.equal(r.por_minuto.reduce((s, m) => s + m.inscricoes, 0), GRANDE);
  if (r.por_etapa) {
   assert.equal(r.por_etapa.length, 1);
   assert.deepEqual(['elegiveis', 'sem_inscricao', 'capacidade', 'vagas_restantes', 'ofertas_esgotadas'].map(k => r.por_etapa[0][k]),
    ['elegiveis', 'sem_inscricao', 'capacidade', 'vagas_restantes', 'ofertas_esgotadas'].map(k => r.totais[k]), 'por etapa soma os totais');
  }
  report.custo = {alunos: GRANDE, orientadores: 20, ms: tempos, bytes: JSON.stringify(r).length};
  console.log('custo', JSON.stringify(report.custo));
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'campaign-opening-live-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, custo: report.custo}));
});
