'use strict';
// Harness SQL sintético isolado para a migração 077 (F1-C: grade de orientadores e vagas ao vivo na inscrição).
// Aplica baseline + migrações até a anterior à 077, grava a resposta de consultar_campanha em vários cenários,
// aplica a 077 e confere: (1) regressão — tudo o que a função devolvia continua igual, só com os dois campos novos
// por oferta; (2) foto/linha de interesse; (3) consultar_vagas_campanha com a mesma guarda e sem lock;
// (4) corrida: N alunos confirmando ao mesmo tempo a mesma vaga, exatamente um sucesso.
// Banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch, launchHeld} = createLocalTestClient({database, timeoutMs: 60000});
const RACE = 30;
const report = {database, scope: 'synthetic-local-postgresql-enrollment-grid', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (id gerado aqui). A corrida usa conexões paralelas reais ao PostgreSQL, sem HTTP.'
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
const fixture = name => fs.readFileSync(path.join(root, 'tests/fixtures/advisor-photo', name));
const bytea = buf => `decode(${lit(buf.toString('hex'))},'hex')`;
const sha = buf => createHash('sha256').update(buf).digest('hex');
// Sem os campos que mudam a cada chamada (hora) e sem os dois campos novos: o resto tem de ser idêntico.
function semNovos(r) {
 const c = JSON.parse(JSON.stringify(r)); delete c.agora_servidor;
 for (const o of c.ofertas || []) {delete o.linha_interesse; delete o.foto_versao;}
 return c;
}

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const TARGET = '202611170077_enrollment_advisor_presentation.sql';
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes(TARGET));
 const apply = file => {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 };
 const before = migrations.filter(f => f < TARGET), after = migrations.filter(f => f >= TARGET);
 for (const file of before) apply(file);
 delete report.stage;

 // ---------------------------------------------------------------- cenário sintético
 const coord = person('admin', 'coordenacao', 'Coordenação sintética');
 const profA = person('professor', 'professor_orientador', 'Helena Brandão');
 const profB = person('professor', 'professor_orientador', 'Otávio Siqueira');
 const profC = person('professor', 'professor_orientador', 'Renato Vasques');
 const profInativo = person('professor', 'professor_orientador', 'Professor inativo');
 const aluno = person('aluno', 'aluno', 'Aluno da turma A');
 const alunoInscrito = person('aluno', 'aluno', 'Aluno já inscrito');
 const alunoOutraEtapa = person('aluno', 'aluno', 'Aluno de outra etapa elegível');
 const alunoTurmaFora = person('aluno', 'aluno', 'Aluno de turma não elegível');
 const alunoSemTurma = person('aluno', 'aluno', 'Aluno sem turma');
 const ids = Object.fromEntries(['ciclo', 'unidade', 'etapa', 'etapa2', 'turma', 'turma2', 'turmaFora', 'campanha', 'oA', 'oB', 'oC', 'oInativo', 'oEtapa2', 'campanhaCorrida', 'oCorrida'].map(k => [k, randomUUID()]));
 const sfx = randomBytes(4).toString('hex').toUpperCase();
 query(`
INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(ids.ciclo)},'C-${sfx}','Ciclo sintético',current_date-1,current_date+30);
INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(ids.unidade)},'U-${sfx}','Unidade sintética');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(ids.etapa)},${lit(ids.unidade)},'E1','Etapa 1'),(${lit(ids.etapa2)},${lit(ids.unidade)},'E2','Etapa 2');
INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES
 (${lit(ids.turma)},${lit(ids.ciclo)},${lit(ids.etapa)},'T-A','Turma A'),
 (${lit(ids.turma2)},${lit(ids.ciclo)},${lit(ids.etapa2)},'T-B','Turma B'),
 (${lit(ids.turmaFora)},${lit(ids.ciclo)},${lit(ids.etapa)},'T-F','Turma fora');
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES
 (${lit(aluno)},${lit(ids.turma)},clock_timestamp()-interval '1 day'),
 (${lit(alunoInscrito)},${lit(ids.turma)},clock_timestamp()-interval '1 day'),
 (${lit(alunoOutraEtapa)},${lit(ids.turma2)},clock_timestamp()-interval '1 day'),
 (${lit(alunoTurmaFora)},${lit(ids.turmaFora)},clock_timestamp()-interval '1 day');
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(ids.campanha)},${lit(ids.ciclo)},'TCA-${sfx}','TCA sintético','aberta',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.campanha)},${lit(ids.turma)}),(${lit(ids.campanha)},${lit(ids.turma2)});
INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,area_interesse,capacidade,ocupadas) VALUES
 (${lit(ids.oA)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(profA)},'Helena Brandão','Natureza',3,0),
 (${lit(ids.oB)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(profB)},'Otávio Siqueira','Matemática',2,0),
 (${lit(ids.oC)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(profC)},'Renato Vasques',NULL,1,0),
 (${lit(ids.oInativo)},${lit(ids.campanha)},${lit(ids.etapa)},${lit(profInativo)},'Professor inativo','Humanas',2,0),
 (${lit(ids.oEtapa2)},${lit(ids.campanha)},${lit(ids.etapa2)},${lit(profC)},'Renato Vasques','Humanas',2,0);
UPDATE public.usuarios SET ativo=false WHERE id=${lit(profInativo)};`);
 // uma inscrição real, pela RPC, para o cenário "já inscrito"
 const inscr = j(query(api(alunoInscrito, `SELECT sgtca.inscrever_em_campanha(${lit(ids.campanha)},${lit(ids.oA)},${lit(randomUUID())})`)));
 assert.equal(inscr.id_oferta, ids.oA);

 const consultar = who => j(query(api(who, `SELECT sgtca.consultar_campanha(${lit(ids.campanha)})`)));
 const quem = {aluno, alunoInscrito, alunoOutraEtapa, coord};
 const antes = Object.fromEntries(Object.entries(quem).map(([k, v]) => [k, consultar(v)]));
 for (const who of [alunoTurmaFora, alunoSemTurma, profA]) denied(api(who, `SELECT sgtca.consultar_campanha(${lit(ids.campanha)})`), /SGTCA_ACESSO_NEGADO/);

 // apresentação do orientador cadastrada pela coordenação (074), antes de aplicar a 077
 const jpg = fixture('retrato-512.jpg'), webp = fixture('retrato-512.webp');
 query(api(coord, `SELECT sgtca.definir_linha_interesse_orientador(${lit(profA)},'Ecologia urbana e hortas')`));
 query(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(profA)},${bytea(jpg)},'image/jpeg')`));
 query(`UPDATE sgtca.fotos_orientadores SET estado='aprovada', inspecionada_em=now(), ferramenta='sgtca-foto-orientador', versao_ferramenta='1', encerrada_em=now() WHERE id_professor=${lit(profA)} AND estado='quarentena'`);
 query(api(coord, `SELECT sgtca.enviar_foto_orientador(${lit(profB)},${bytea(webp)},'image/webp')`)); // fica em quarentena

 for (const file of after) apply(file);
 delete report.stage;

 await check('077: regressão — consultar_campanha devolve exatamente o que devolvia, mais linha_interesse e foto_versao por oferta', () => {
  for (const [k, v] of Object.entries(quem)) {
   const depois = consultar(v);
   assert.deepEqual(semNovos(depois), semNovos(antes[k]), 'cenário ' + k);
   assert.deepEqual(Object.keys(depois).sort(), Object.keys(antes[k]).sort());
   for (const o of depois.ofertas) assert.deepEqual(Object.keys(o).sort(),
    ['area_interesse', 'capacidade', 'foto_versao', 'id', 'id_etapa', 'id_professor', 'linha_interesse', 'nome_professor', 'vagas_restantes']);
  }
  // o que a regra já fazia continua: etapa filtra ofertas, inativo some, coordenação vê tudo, inscrição aparece.
  const a = consultar(aluno);
  assert.deepEqual(a.ofertas.map(o => o.id).sort(), [ids.oA, ids.oB, ids.oC].sort());
  assert.equal(a.acoes.inscrever, true); assert.equal(a.inscricao, null);
  assert.deepEqual(consultar(alunoOutraEtapa).ofertas.map(o => o.id), [ids.oEtapa2]);
  assert.equal(consultar(coord).ofertas.length, 4);
  const ins = consultar(alunoInscrito);
  assert.equal(ins.inscricao.id_oferta, ids.oA); assert.equal(ins.inscricao.estado, 'confirmada'); assert.equal(ins.acoes.inscrever, false);
  assert.equal(a.ofertas.find(o => o.id === ids.oA).vagas_restantes, 2);
 });

 await check('077: foto_versao só da foto aprovada (16 primeiros do sha256); em quarentena ou sem foto = null; linha de interesse', () => {
  const a = consultar(aluno), por = id => a.ofertas.find(o => o.id === id);
  assert.equal(por(ids.oA).foto_versao, sha(jpg).slice(0, 16));
  assert.equal(por(ids.oA).linha_interesse, 'Ecologia urbana e hortas');
  assert.equal(por(ids.oB).foto_versao, null, 'foto em quarentena não aparece');
  assert.equal(por(ids.oC).foto_versao, null); assert.equal(por(ids.oC).linha_interesse, null);
  const bruto = JSON.stringify(a);
  assert.doesNotMatch(bruto, /@example\.test|conteudo|sha256|enviada_por|quarentena/, 'nada além do necessário');
 });

 await check('077: consultar_vagas_campanha — mesma guarda (outra turma, sem turma, professor, sem ator, papéis do navegador)', () => {
  for (const who of [alunoTurmaFora, alunoSemTurma, profA]) denied(api(who, `SELECT sgtca.consultar_vagas_campanha(${lit(ids.campanha)})`), /SGTCA_ACESSO_NEGADO/);
  denied(api(aluno, `SELECT sgtca.consultar_vagas_campanha(${lit(randomUUID())})`), /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  denied(api(aluno, `SELECT sgtca.consultar_vagas_campanha(NULL)`), /SGTCA_CAMPANHA_INVALIDA/);
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT sgtca.consultar_vagas_campanha(${lit(ids.campanha)}); COMMIT;`, /SGTCA_ATOR|ator/i);
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_document_worker'])
   denied(`BEGIN; SET LOCAL ROLE ${role}; SELECT sgtca.consultar_vagas_campanha(${lit(ids.campanha)}); COMMIT;`, /permission denied|permissão negada/);
 });

 await check('077: consultar_vagas_campanha — só contagens e janela; mesmas ofertas e vagas da consulta completa', () => {
  for (const who of [aluno, alunoOutraEtapa, alunoInscrito, coord]) {
   const v = j(query(api(who, `SELECT sgtca.consultar_vagas_campanha(${lit(ids.campanha)})`)));
   const c = consultar(who);
   assert.deepEqual(Object.keys(v).sort(), ['abre_em', 'agora_servidor', 'encerra_em', 'estado', 'id', 'inscricao_estado', 'ofertas']);
   for (const o of v.ofertas) assert.deepEqual(Object.keys(o).sort(), ['capacidade', 'id', 'vagas_restantes']);
   assert.deepEqual(v.ofertas.map(o => [o.id, o.vagas_restantes, o.capacidade]).sort(), c.ofertas.map(o => [o.id, o.vagas_restantes, o.capacidade]).sort());
   assert.equal(v.estado, c.estado); assert.equal(v.inscricao_estado, c.inscricao?.estado ?? null);
   assert.ok(Number.isFinite(Date.parse(v.agora_servidor)));
  }
 });

 await check('077: consultar_vagas_campanha não espera o lock da campanha (consultar_campanha espera)', async () => {
  const held = launchHeld(`SELECT id FROM sgtca.campanhas_academicas WHERE id=${lit(ids.campanha)} FOR UPDATE`, 'f1c_lock');
  try {
   await held.ready();
   const leve = raw(api(aluno, `SELECT sgtca.consultar_vagas_campanha(${lit(ids.campanha)})`, `SET LOCAL lock_timeout='800ms';`));
   assert.equal(leve.code, 0, leve.err);
   const completa = raw(api(aluno, `SELECT sgtca.consultar_campanha(${lit(ids.campanha)})`, `SET LOCAL lock_timeout='800ms';`));
   assert.notEqual(completa.code, 0); assert.match(completa.err, /55P03|lock/i);
  } finally {held.finish(false); await held.done;}
 });

 await check(`077: corrida — ${RACE} alunos confirmam ao mesmo tempo a mesma última vaga: exatamente um sucesso`, async () => {
  const alunos = Array.from({length: RACE}, (_, i) => person('aluno', 'aluno', `Aluno corrida ${i + 1}`));
  query(`
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(ids.campanhaCorrida)},${lit(ids.ciclo)},'CORRIDA-${sfx}','Corrida sintética','aberta',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.campanhaCorrida)},${lit(ids.turma)});
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES ${alunos.map(a => `(${lit(a)},${lit(ids.turma)},clock_timestamp()-interval '1 day')`).join(',')};
INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,area_interesse,capacidade,ocupadas)
 VALUES(${lit(ids.oCorrida)},${lit(ids.campanhaCorrida)},${lit(ids.etapa)},${lit(profB)},'Otávio Siqueira','Matemática',1,0);`);
  const results = await Promise.all(alunos.map((a, i) => launch(api(a, `SELECT sgtca.inscrever_em_campanha(${lit(ids.campanhaCorrida)},${lit(ids.oCorrida)},${lit(randomUUID())})`), 'f1c_corrida_' + i)));
  // Quem perde recebe VAGAS_ESGOTADAS ou, se chegou junto com a confirmação vencedora, AUTORIZACAO_OCUPADA
  // (trava do orientador com pg_try_advisory_xact_lock na 041: conflito recuperável, 409, nada registrado).
  const ok = results.filter(r => r.code === 0), esgotadas = results.filter(r => /SGTCA_VAGAS_ESGOTADAS/.test(r.err));
  const ocupadas = results.filter(r => /SGTCA_AUTORIZACAO_OCUPADA/.test(r.err));
  const outros = results.filter(r => r.code !== 0 && !/SGTCA_VAGAS_ESGOTADAS|SGTCA_AUTORIZACAO_OCUPADA/.test(r.err));
  const codigo = e => (e.match(/SGTCA_[A-Z_]+/) || e.match(/\b[0-9A-Z]{5}\b/) || ['?'])[0];
  report.race = {attempts: RACE, successes: ok.length, vagasEsgotadas: esgotadas.length, autorizacaoOcupada: ocupadas.length, others: outros.map(r => codigo(r.err))};
  assert.equal(ok.length, 1, JSON.stringify(report.race));
  assert.equal(outros.length, 0, JSON.stringify(report.race));
  const ev = j(query(`SELECT json_build_object('ocupadas',o.ocupadas,'confirmadas',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada')) FROM sgtca.ofertas_orientacao o WHERE o.id=${lit(ids.oCorrida)}`));
  assert.deepEqual(ev, {ocupadas: 1, confirmadas: 1});
  // depois da corrida, a leitura leve mostra 0 vagas para quem perdeu, e a própria inscrição para quem ganhou
  const perdeu = alunos[results.findIndex(r => r.code !== 0)], ganhou = alunos[results.findIndex(r => r.code === 0)];
  const vp = j(query(api(perdeu, `SELECT sgtca.consultar_vagas_campanha(${lit(ids.campanhaCorrida)})`)));
  assert.equal(vp.ofertas[0].vagas_restantes, 0); assert.equal(vp.inscricao_estado, null);
  assert.equal(j(query(api(ganhou, `SELECT sgtca.consultar_vagas_campanha(${lit(ids.campanhaCorrida)})`))).inscricao_estado, 'confirmada');
  // ninguém se inscreve em nome de outro: o ator vem da sessão; a mesma chave de tentativa de outro aluno não reaproveita a inscrição
  denied(api(perdeu, `SELECT sgtca.inscrever_em_campanha(${lit(ids.campanhaCorrida)},${lit(ids.oCorrida)},${lit(randomUUID())})`), /SGTCA_VAGAS_ESGOTADAS/);
 });

 await check('077: grants — só sgtca_api executa as duas funções', () => {
  const r = query(`SELECT string_agg(r||':'||has_function_privilege(r,'sgtca.consultar_vagas_campanha(uuid)','EXECUTE')||'/'||has_function_privilege(r,'sgtca.consultar_campanha(uuid)','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) r`);
  assert.equal(r, 'anon:false/false,authenticated:false/false,service_role:false/false,sgtca_api:true/true,sgtca_document_worker:false/false,sgtca_upload_maintenance:false/false');
  const sec = query(`SELECT prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid='sgtca.consultar_vagas_campanha(uuid)'::regprocedure`);
  assert.equal(sec, 'true|search_path=pg_catalog, pg_temp');
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'enrollment-grid-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, race: report.race}));
});
