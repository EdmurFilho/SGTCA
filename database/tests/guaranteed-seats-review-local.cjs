'use strict';
// Harness SQL sintético isolado para a migração 112 (F4-R4: correções da revisão F4-R3 sobre as vagas garantidas).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto,
// sem dados reais. Cenário fictício com duas etapas educacionais. Confere:
//  M-5  "Meus dados" do aluno marcado não traz a marca e continua completo (igual ao arquivo da 104); a exclusão de
//       conta continua apagando a marca; cadeia de embrulhos 112 -> 111 -> 104;
//  M-2  quem não tem permissão é recusado sem travar a campanha; desmarcar não trava a campanha e continua serializado
//       com a inscrição pela linha da marca;
//  M-3  depois da abertura geral, a data antecipada pode ser apagada ou recuada (não adiada nem criada), e a abertura
//       geral pode então ser corrigida para antes da data antiga;
//  M-1  a abertura ao vivo dá os mesmos totais da regra da 065, os subtotais por etapa somam os totais, e o custo com
//       400 alunos em duas etapas fica perto do da 089 (teto no ensaio).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch, launchHeld} = createLocalTestClient({database, timeoutMs: 60000});
const report = {database, scope: 'synthetic-local-postgresql-guaranteed-seats-review-112', checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const ctx = actor => `SELECT set_config('sgtca.actor_id',${lit(actor)},true); SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true);`;
const api = (actor, sql, extra = '') => `BEGIN; SET LOCAL ROLE sgtca_api; ${ctx(actor)} ${extra} ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const j = s => JSON.parse(last(s));
const call = (actor, sql) => j(query(api(actor, sql)));
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(nome, tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética F4-R4')`);
 return id;
}
const n = sql => Number(query(sql));
const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|\d+$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611230112_guaranteed_seats_review.sql'));
 for (const file of migrations) {report.stage = file; query(fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8'));}
 delete report.stage;

 // ---------------------------------------------------------------- cenário fictício
 const coord = person('Coordenação Sintética R4', 'admin', 'coordenacao');
 const gestor = person('Gestão Sintética R4', 'admin', 'gestor_permissoes');
 const helena = person('Helena Brandão', 'professor', 'professor_orientador');   // Anos finais
 const helder = person('Hélder Matos', 'professor', 'professor_orientador');     // Ensino médio
 const marcada = person('Lívia Marcada R4', 'aluno', 'aluno'), outra = person('Bia Marcada R4', 'aluno', 'aluno');
 const semMarca = person('Nina Sem Marca R4', 'aluno', 'aluno'), emAluno = person('Davi Ensino Médio R4', 'aluno', 'aluno');
 const ids = Object.fromEntries(['ciclo', 'uF', 'uM', 'AF', 'EM', 't9a', 't9b', 't3a', 'camp', 'oHelena', 'oHelder'].map(k => [k, randomUUID()]));
 const sfx = randomBytes(3).toString('hex').toUpperCase();
 query(`
INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(ids.ciclo)},'C-${sfx}','Ciclo F4-R4',current_date-1,current_date+60);
INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(ids.uF)},'UF-${sfx}','Fundamental R4'),(${lit(ids.uM)},'UM-${sfx}','Médio R4');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(ids.AF)},${lit(ids.uF)},'AF','Anos finais'),(${lit(ids.EM)},${lit(ids.uM)},'EM','Ensino médio');
INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES
 (${lit(ids.t9a)},${lit(ids.ciclo)},${lit(ids.AF)},'9A','9º A'),(${lit(ids.t9b)},${lit(ids.ciclo)},${lit(ids.AF)},'9B','9º B'),
 (${lit(ids.t3a)},${lit(ids.ciclo)},${lit(ids.EM)},'3A','3º A');
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES
 ${[marcada, outra, semMarca].map(a => `(${lit(a)},${lit(ids.t9a)},clock_timestamp()-interval '1 day')`).join(',')},
 (${lit(emAluno)},${lit(ids.t3a)},clock_timestamp()-interval '1 day');
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(ids.camp)},${lit(ids.ciclo)},'R4-${sfx}','TCA F4-R4','agendada',clock_timestamp()+interval '2 hours',clock_timestamp()+interval '1 day');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.camp)},${lit(ids.t9a)}),(${lit(ids.camp)},${lit(ids.t9b)}),(${lit(ids.camp)},${lit(ids.t3a)});
INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
 (${lit(ids.oHelena)},${lit(ids.camp)},${lit(ids.AF)},${lit(helena)},'Helena Brandão',3,0),
 (${lit(ids.oHelder)},${lit(ids.camp)},${lit(ids.EM)},${lit(helder)},'Hélder Matos',2,0);`);
 const camp = lit(ids.camp);
 const marcar = (who, aluno, on = true) => call(who, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(aluno)},${on})`);
 const definir = (who, expr) => call(who, `SELECT sgtca.definir_inscricao_antecipada(${camp},${expr})`);
 const inscrever = (who, oferta) => `SELECT sgtca.inscrever_em_campanha(${camp},${lit(oferta)},${lit(randomUUID())})`;
 const antecipada = () => query(`SELECT inscricao_antecipada_em FROM sgtca.campanhas_academicas WHERE id=${camp}`);

 definir(coord, `clock_timestamp()+interval '1 hour'`);
 marcar(coord, marcada); marcar(coord, outra);

 await check('112: definição — RPCs só para a API, SECURITY DEFINER, search_path fixo, dono sgtca_owner; renomeada fechada', () => {
  for (const r of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   for (const f of ['sgtca.marcar_vaga_garantida(uuid,uuid,boolean)', 'sgtca.definir_inscricao_antecipada(uuid,timestamptz)', 'sgtca.consultar_abertura_campanha(uuid)', 'sgtca.exportar_meus_dados()'])
    assert.equal(query(`SELECT has_function_privilege(${lit(r)},${lit(f)},'EXECUTE')`), r === 'sgtca_api' ? 't' : 'f', r + ' ' + f);
   for (const f of ['sgtca._exportar_meus_dados_antes_112()', 'sgtca._exportar_meus_dados_antes_111()', 'sgtca._vagas_garantidas_json_111(uuid)'])
    assert.equal(query(`SELECT has_function_privilege(${lit(r)},${lit(f)},'EXECUTE')`), 'f', r + ' ' + f);
  }
  for (const f of ['sgtca.marcar_vaga_garantida(uuid,uuid,boolean)', 'sgtca.definir_inscricao_antecipada(uuid,timestamptz)', 'sgtca.consultar_abertura_campanha(uuid)', 'sgtca.exportar_meus_dados()', 'sgtca._exportar_meus_dados_antes_112()'])
   assert.equal(query(`SELECT pg_get_userbyid(proowner)||'|'||prosecdef||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), 'sgtca_owner|true|search_path=pg_catalog, pg_temp', f);
 });

 await check('112 (M-5): "Meus dados" do aluno marcado não traz a marca e é o mesmo arquivo da 104 (mais só chaves de turma permanente, da 117); o não marcado não muda', () => {
  // Comportamento, não nomes: novos embrulhos (117, 120...) acrescentam chaves permitidas, mas nunca a marca.
  // a exclusão não foi embrulhada de novo: continua a da 111 (apaga a marca)
  assert.equal(query(`SELECT to_regprocedure('sgtca._painel_excluir_conta_antes_112(text,uuid,text)') IS NULL`), 't');
  assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca.painel_excluir_conta(text,uuid,text)'::regprocedure`), /DELETE FROM sgtca\.vagas_garantidas/);
  const d = call(marcada, 'SELECT sgtca.exportar_meus_dados()');
  const txt = JSON.stringify(d);
  assert.equal(d.vagas_garantidas, undefined);
  assert.doesNotMatch(txt, /garantid|vagas_garantidas|antecipad/i, 'nenhum rastro da marca');
  // o mesmo arquivo da 104 (antes da marca existir): mesmas chaves e mesma observação; a marca continua na tabela
  const base = j(query(`BEGIN; ${ctx(marcada)} SELECT sgtca._exportar_meus_dados_antes_111(); COMMIT;`));
  const EXTRAS_PERMITIDAS = ['turmas_permanentes'];   // 117: só a matrícula do próprio aluno; nada de marca
  assert.deepEqual(Object.keys(d).filter(k => !EXTRAS_PERMITIDAS.includes(k)).sort(), Object.keys(base).sort());
  assert.equal(d.observacao, base.observacao);
  assert.deepEqual(d.conta, base.conta); assert.deepEqual(d.projetos, base.projetos);
  // a envoltória da 111 ainda traria a marca (prova de que a 112 a tira)
  const v111 = j(query(`BEGIN; ${ctx(marcada)} SELECT sgtca._exportar_meus_dados_antes_112(); COMMIT;`));
  assert.ok(Array.isArray(v111.vagas_garantidas) && /vagas_garantidas/.test(v111.observacao));
  const s = call(semMarca, 'SELECT sgtca.exportar_meus_dados()');
  assert.deepEqual(Object.keys(s).sort(), Object.keys(d).sort()); assert.equal(s.observacao, d.observacao, 'marcado e não marcado: mesmo formato');
  assert.equal(n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno=${lit(marcada)}`), 1, 'exportar não apaga a marca');
 });

 await check('112 (M-2): sem permissão é recusado sem esperar a trava da campanha; marcar e definir com permissão esperam', async () => {
  const held = launchHeld(`SELECT id FROM sgtca.campanhas_academicas WHERE id=${camp} FOR UPDATE`, 'r4_trava_campanha');
  try {
   await held.ready();
   const fast = `SET LOCAL lock_timeout='300ms';`;
   for (const who of [semMarca, helena]) {
    for (const sql of [`SELECT sgtca.marcar_vaga_garantida(${camp},${lit(semMarca)},true)`, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(marcada)},false)`,
     `SELECT sgtca.definir_inscricao_antecipada(${camp},NULL)`]) {
     const r = raw(api(who, sql, fast));
     assert.notEqual(r.code, 0); assert.match(r.err, /SGTCA_ACESSO_NEGADO/, r.err);
     assert.doesNotMatch(r.err, /lock|trava|bloqueio/i);
    }
   }
   // com permissão: marcar e definir travam a campanha (esperam); desmarcar não trava a campanha
   for (const sql of [`SELECT sgtca.marcar_vaga_garantida(${camp},${lit(semMarca)},true)`, `SELECT sgtca.definir_inscricao_antecipada(${camp},clock_timestamp()+interval '50 minutes')`])
    denied(api(coord, sql, fast), /lock timeout|lock_not_available|canceling statement due to lock/i);
   const r = raw(api(coord, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(outra)},false)`, fast));
   assert.equal(r.code, 0, 'desmarcar não espera a campanha: ' + r.err);
   assert.equal(j(r.out).alterou, true);
  } finally {held.finish(false); await held.done;}
  marcar(coord, outra);
 });

 await check('112 (M-2): desmarcar continua serializado com a inscrição pela linha da marca (janela antecipada aberta)', async () => {
  definir(coord, `clock_timestamp()-interval '1 second'`);   // a janela antecipada abre
  // desmarcar segura a transação; a inscrição da aluna espera a marca e, quando desmarcar confirma, cai em "fechada"
  const held = launchHeld(`SET LOCAL ROLE sgtca_api; ${ctx(coord)} SELECT sgtca.marcar_vaga_garantida(${camp},${lit(outra)},false)`, 'r4_desmarca');
  await held.ready();
  const t0 = Date.now();
  const insc = launch(api(outra, inscrever(outra, ids.oHelena)), 'r4_inscricao');
  await new Promise(r => setTimeout(r, 400));
  held.finish(true); await held.done;
  const r = await insc;
  report.esperaInscricao = Date.now() - t0;
  assert.notEqual(r.code, 0); assert.match(r.err, /SGTCA_CAMPANHA_FECHADA/, r.err);
  assert.ok(report.esperaInscricao >= 350, 'a inscrição esperou a marca: ' + report.esperaInscricao);
  assert.equal(n(`SELECT count(*) FROM sgtca.inscricoes_campanhas WHERE id_aluno=${lit(outra)}`), 0);
  // a marcada que continua com a marca se inscreve normalmente
  assert.equal(call(marcada, inscrever(marcada, ids.oHelena)).id_oferta, ids.oHelena);
 });

 await check('112 (M-3): depois da abertura geral a data só é apagada ou recuada; a abertura geral pode então ir para antes da data antiga', () => {
  const antiga = antecipada();
  query(api(coord, `SELECT sgtca.configurar_campanha(${camp},'agendada',clock_timestamp(),clock_timestamp()+interval '1 day',NULL)`));
  let l = call(coord, `SELECT sgtca.listar_vagas_garantidas(${camp})`);
  assert.deepEqual([l.estado, l.pode_marcar, l.pode_definir_data, l.data_so_recua], ['aberta', false, true, true]);
  // a abertura geral quer ir para antes da janela antecipada: o CHECK recusa (o impasse da revisão)
  denied(api(coord, `SELECT sgtca.configurar_campanha(${camp},'aberta',${lit(antiga)}::timestamptz-interval '1 minute',clock_timestamp()+interval '1 day','Correção sintética da abertura geral')`), /chk_campanha_antecipada_111/);
  // adiar ou criar: recusado
  denied(api(coord, `SELECT sgtca.definir_inscricao_antecipada(${camp},${lit(antiga)}::timestamptz+interval '1 second')`), /VAGA_GARANTIDA_FORA_DO_PRAZO/);
  // recuar: aceito (e auditado)
  const antes = n(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='campanha.inscricao_antecipada_definida'`);
  const d = definir(coord, `${lit(antiga)}::timestamptz-interval '10 minutes'`);
  assert.equal(Date.parse(d.inscricao_antecipada_em), Date.parse(antiga) - 600000);
  assert.equal(n(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='campanha.inscricao_antecipada_definida'`), antes + 1);
  // agora a abertura geral pode ir para entre a data recuada e a antiga
  query(api(coord, `SELECT sgtca.configurar_campanha(${camp},'aberta',${lit(antiga)}::timestamptz-interval '1 minute',clock_timestamp()+interval '1 day','Correção sintética da abertura geral')`));
  // apagar com aluno marcado: aceito depois da abertura geral (a janela já passou)
  assert.ok(n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_campanha=${camp}`) >= 1);
  l = definir(coord, 'NULL');
  assert.deepEqual([l.inscricao_antecipada_em, l.pode_definir_data, l.data_so_recua, l.pode_marcar], [null, false, true, false]);
  denied(api(coord, `SELECT sgtca.definir_inscricao_antecipada(${camp},clock_timestamp()-interval '3 hours')`), /VAGA_GARANTIDA_FORA_DO_PRAZO/);
  // a marca continua (o relatório da coordenação a mostra) e o marcado inscrito continua inscrito
  assert.equal(call(coord, `SELECT sgtca.relatorio_inscricoes_lista_campanha(${camp})`).inscricoes.find(i => i.aluno === 'Lívia Marcada R4').vaga_garantida, true);
  // quem não tem permissão continua recusado
  denied(api(semMarca, `SELECT sgtca.definir_inscricao_antecipada(${camp},NULL)`), /SGTCA_ACESSO_NEGADO/);
 });

 await check('112 (M-3): antes da abertura geral vale a regra da 111 — com aluno marcado a data não sai; pode_definir_data e data_so_recua', () => {
  const c2 = randomUUID();
  query(`INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(c2)},${lit(ids.ciclo)},'R4B-${sfx}','TCA F4-R4 B','agendada',clock_timestamp()+interval '2 hours',clock_timestamp()+interval '1 day');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(c2)},${lit(ids.t9a)});`);
  let l = call(coord, `SELECT sgtca.listar_vagas_garantidas(${lit(c2)})`);
  assert.deepEqual([l.pode_marcar, l.pode_definir_data, l.data_so_recua], [false, true, false]);
  call(coord, `SELECT sgtca.definir_inscricao_antecipada(${lit(c2)},clock_timestamp()+interval '1 hour')`);
  call(coord, `SELECT sgtca.marcar_vaga_garantida(${lit(c2)},${lit(semMarca)},true)`);
  denied(api(coord, `SELECT sgtca.definir_inscricao_antecipada(${lit(c2)},NULL)`), /ANTECIPADA_OBRIGATORIA/);
  // antes da abertura, adiar (ainda antes da geral) continua valendo
  l = call(coord, `SELECT sgtca.definir_inscricao_antecipada(${lit(c2)},clock_timestamp()+interval '90 minutes')`);
  assert.equal(l.pode_marcar, true);
  denied(api(coord, `SELECT sgtca.definir_inscricao_antecipada(${lit(c2)},clock_timestamp()+interval '3 hours')`), /ANTECIPADA_DEPOIS_DA_ABERTURA/);
 });

 await check('112 (M-1): abertura ao vivo — totais iguais à regra da 065 e por etapa somando os totais (vínculo em duas turmas, sem permissão, inativo)', () => {
  // aluno com vínculo em duas turmas elegíveis de etapas diferentes (vale a de menor nome: "3º A"), aluno sem papel de
  // aluno (sem "campanhas.inscrever") e aluno inativo: os dois últimos não são elegíveis
  const duplo = person('Aluno Dois Vínculos', 'aluno', 'aluno'), semPapel = person('Aluno Sem Papel', 'aluno', null), inativo = person('Aluno Inativo', 'aluno', 'aluno');
  // Desde a 114 o gatilho recusa um 2º vínculo aberto no mesmo ciclo. O caso de dois vínculos só existe como dado antigo,
  // anterior ao gatilho; por isso o 2º vínculo entra com os gatilhos desligados nesta sessão (como se já estivesse lá).
  query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES
 (${lit(duplo)},${lit(ids.t9b)},clock_timestamp()-interval '1 day'),
 (${lit(semPapel)},${lit(ids.t9b)},clock_timestamp()-interval '1 day'),(${lit(inativo)},${lit(ids.t9b)},clock_timestamp()-interval '1 day');
SET session_replication_role = replica;
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES (${lit(duplo)},${lit(ids.t3a)},clock_timestamp()-interval '1 day');
RESET session_replication_role;
UPDATE public.usuarios SET ativo=false WHERE id=${lit(inativo)};`);
  const r = call(coord, `SELECT sgtca.consultar_abertura_campanha(${camp})`);
  const e065 = n(`SELECT count(*) FROM sgtca._elegiveis_campanha_065(${camp})`);
  const s065 = n(`SELECT count(*) FROM sgtca._elegiveis_campanha_065(${camp}) g WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=${camp} AND i.id_aluno=g.id_aluno AND i.estado='confirmada')`);
  assert.equal(r.totais.elegiveis, e065); assert.equal(r.totais.sem_inscricao, s065);
  assert.equal(e065, 5, 'Lívia, Bia, Nina, Davi e o de dois vínculos');
  const pe = Object.fromEntries(r.por_etapa.map(e => [e.nome, e]));
  assert.deepEqual([pe['Anos finais'].elegiveis, pe['Ensino médio'].elegiveis], [3, 2], 'o de dois vínculos conta no Ensino médio ("3º A" < "9º B")');
  for (const k of ['elegiveis', 'sem_inscricao', 'capacidade', 'ocupadas', 'vagas_restantes', 'ofertas_esgotadas', 'ofertas'])
   assert.equal(r.por_etapa.reduce((s, e) => s + e[k], 0), r.totais[k], 'soma por etapa = total: ' + k);
  assert.deepEqual(Object.keys(r).sort(), ['abre_em', 'agora_servidor', 'codigo', 'encerra_em', 'estado', 'id', 'inscricao_antecipada_em', 'nome', 'ofertas', 'por_etapa', 'por_minuto', 'totais']);
  assert.doesNotMatch(JSON.stringify(r), /Lívia|Bia Marcada|garantid/);
 });

 await check('112 (M-1): custo com 400 alunos em duas etapas e 6 turmas — uma passada; teto de 80 ms (mediana de 6)', () => {
  const G = 400, c3 = randomUUID(), turmas = Array.from({length: 6}, (_, i) => [randomUUID(), i < 3 ? ids.AF : ids.EM, `Carga ${i + 1}`]);
  query(`INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES ${turmas.map(([t, e, nome], i) => `(${lit(t)},${lit(ids.ciclo)},${lit(e)},'CG${i}',${lit(nome)})`).join(',')};
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(c3)},${lit(ids.ciclo)},'R4C-${sfx}','Campanha carga R4','aberta',clock_timestamp()-interval '15 minutes',clock_timestamp()+interval '1 hour');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES ${turmas.map(([t]) => `(${lit(c3)},${lit(t)})`).join(',')};
WITH novos AS (
 INSERT INTO public.usuarios(id,nome,email,funcao) SELECT gen_random_uuid(),'Aluno carga R4 '||g,'r4carga'||g||'-${sfx}@example.test','aluno' FROM generate_series(1,${G}) g RETURNING id)
, f AS (INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) SELECT id,'aluno','Atribuição sintética F4-R4' FROM novos RETURNING id_usuario)
, k AS (SELECT id_usuario,row_number() OVER (ORDER BY id_usuario) n FROM f)
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em)
 SELECT k.id_usuario,(ARRAY[${turmas.map(([t]) => `${lit(t)}::uuid`).join(',')}])[1+(k.n%6)],clock_timestamp()-interval '1 day' FROM k;`);
  const profs = Array.from({length: 20}, (_, i) => person(`Orientador carga R4 ${i + 1}`, 'professor', 'professor_orientador'));
  query(`INSERT INTO sgtca.ofertas_orientacao(id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
 ${profs.map((p, i) => `(${lit(c3)},${lit(i < 10 ? ids.AF : ids.EM)},${lit(p)},'Orientador carga R4 ${i + 1}',20,0)`).join(',')};`);
  const tempos = []; let r;
  for (let i = 0; i < 6; i++) {
   const x = j(query(api(coord, `SELECT set_config('r4.t0',clock_timestamp()::text,true);
SELECT set_config('r4.r',sgtca.consultar_abertura_campanha(${lit(c3)})::text,true);
SELECT json_build_object('ms',extract(epoch FROM clock_timestamp()-current_setting('r4.t0')::timestamptz)*1000,'r',current_setting('r4.r')::jsonb)`)));
   tempos.push(Math.round(x.ms * 10) / 10); r = x.r;
  }
  const t065 = [];
  for (let i = 0; i < 6; i++) t065.push(Number(j(query(`SELECT set_config('r4.t0',clock_timestamp()::text,false); SELECT count(*) FROM sgtca._elegiveis_campanha_065(${lit(c3)}); SELECT json_build_object('ms',extract(epoch FROM clock_timestamp()-current_setting('r4.t0')::timestamptz)*1000)`)).ms.toFixed(1)));
  assert.equal(r.totais.elegiveis, G); assert.equal(r.totais.sem_inscricao, G);
  assert.deepEqual(r.por_etapa.map(e => [e.nome, e.elegiveis, e.capacidade]), [['Anos finais', 200, 200], ['Ensino médio', 200, 200]]);
  report.custo = {alunos: G, turmas: 6, etapas: 2, orientadores: 20, ms: tempos, mediana: median(tempos), elegiveis065_ms: t065};
  console.log('custo', JSON.stringify(report.custo));
  assert.ok(median(tempos) < 80, 'custo acima do teto: ' + JSON.stringify(report.custo));
 });

 await check('112 (M-5): excluir a conta continua apagando a marca (e só a dela)', () => {
  const S = 'D'.repeat(43);
  query(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em,sessao_hash,ativada_em,risco_ate)
   VALUES(${lit(gestor)},${lit('0'.repeat(64))},now()+interval '1 hour',encode(sha256(convert_to(${lit(S)},'UTF8')),'hex'),now(),now()+interval '15 minutes')`);
  const outros = n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno<>${lit(marcada)}`);
  assert.ok(outros >= 1);
  assert.equal(n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno=${lit(marcada)}`), 1);
  const r = j(query(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(marcada)},'excluir_conta')`, `SELECT set_config('sgtca.mfa_recente','1',true);`)));
  assert.equal(r.excluida, true);
  assert.equal(n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno=${lit(marcada)}`), 0);
  assert.equal(n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno<>${lit(marcada)}`), outros);
 });

 report.ok = true;
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, version: report.version, esperaInscricao: report.esperaInscricao, custo: report.custo}));
}
main().catch(error => {console.error(error.stack || error.message); console.log(JSON.stringify({ok: false, stage: report.stage, checks: report.checks.length})); process.exitCode = 1;});
