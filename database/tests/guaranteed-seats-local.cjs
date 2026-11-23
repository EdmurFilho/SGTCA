'use strict';
// Harness SQL sintético isolado para a migração 111 (F4-P: vagas garantidas e janela de inscrição antecipada).
// Aplica TODAS as migrações: desde a 112 (F4-R4), "Meus dados" não traz a marca e, depois da abertura geral, a data
// antecipada pode ser apagada ou recuada (o ensaio da 112, guaranteed-seats-review-local.cjs, cobre as mudanças).
// Aplica baseline + todas as migrações em banco temporário local (127.0.0.1:55432). Sem dotenv, sem serviço remoto,
// sem dados reais. Cenário fictício: duas etapas educacionais ("Anos finais" e "Ensino médio"), uma campanha agendada,
// alunos com e sem vaga garantida. Corridas com conexões paralelas reais ao PostgreSQL, sem HTTP.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch} = createLocalTestClient({database, timeoutMs: 60000});
const report = {database, scope: 'synthetic-local-postgresql-guaranteed-seats', checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (actor, sql, extra = '') => `BEGIN; SET LOCAL ROLE sgtca_api; ${actor === null ? '' : `SELECT set_config('sgtca.actor_id',${lit(actor)},true);`} SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${extra} ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const j = s => JSON.parse(last(s));
const call = (actor, sql) => j(query(api(actor, sql)));
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(nome, tipo, funcao) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit(id + '@example.test')},${lit(tipo)})`);
 if (funcao) query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},'Atribuição sintética F4-P')`);
 return id;
}
const n = sql => Number(query(sql));

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|\d+$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes('202611230111_guaranteed_seats.sql'));
  for (const file of migrations) {report.stage = file; query(fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8'));}
  delete report.stage;

  // ---------------------------------------------------------------- cenário fictício
  const coord = person('Coordenação Sintética', 'admin', 'coordenacao');
  const gestor = person('Gestão Sintética', 'admin', 'gestor_permissoes');
  const helena = person('Helena Brandão', 'professor', 'professor_orientador');   // Anos finais, 2 vagas
  const otavio = person('Otávio Siqueira', 'professor', 'professor_orientador');  // Anos finais, 1 vaga (corrida)
  const helder = person('Hélder Matos', 'professor', 'professor_orientador');     // Ensino médio, 3 vagas
  const RACE_M = 12, RACE_N = 6, RACE_G = 10;
  const mAF = person('Lívia Marcada AF', 'aluno', 'aluno'), mEM = person('Caio Marcado EM', 'aluno', 'aluno');
  const mTarde = person('Rui Marcado Atrasado', 'aluno', 'aluno');                 // marcado, perde a janela antecipada
  const nAF = person('Nina Sem Marca AF', 'aluno', 'aluno'), nEM = person('Davi Sem Marca EM', 'aluno', 'aluno');
  const fora = person('Aluno Turma Fora', 'aluno', 'aluno');
  const corridaM = Array.from({length: RACE_M}, (_, i) => person(`Marcado Corrida ${i + 1}`, 'aluno', 'aluno'));
  const corridaN = Array.from({length: RACE_N}, (_, i) => person(`Sem Marca Corrida ${i + 1}`, 'aluno', 'aluno'));
  const corridaG = Array.from({length: RACE_G}, (_, i) => person(`Abertura Geral ${i + 1}`, 'aluno', 'aluno'));
  const ids = Object.fromEntries(['ciclo', 'uF', 'uM', 'AF', 'EM', 't9a', 't3a', 'tFora', 'camp', 'oHelena', 'oOtavio', 'oHelder'].map(k => [k, randomUUID()]));
  const sfx = randomBytes(3).toString('hex').toUpperCase();
  const afAlunos = [mAF, mTarde, nAF, ...corridaM, ...corridaN, ...corridaG], emAlunos = [mEM, nEM];
  query(`
INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(ids.ciclo)},'C-${sfx}','Ciclo F4-P',current_date-1,current_date+60);
INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(ids.uF)},'UF-${sfx}','Fundamental F4-P'),(${lit(ids.uM)},'UM-${sfx}','Médio F4-P');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(ids.AF)},${lit(ids.uF)},'AF','Anos finais'),(${lit(ids.EM)},${lit(ids.uM)},'EM','Ensino médio');
INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES
 (${lit(ids.t9a)},${lit(ids.ciclo)},${lit(ids.AF)},'9A','9º A'),(${lit(ids.t3a)},${lit(ids.ciclo)},${lit(ids.EM)},'3A','3º A'),
 (${lit(ids.tFora)},${lit(ids.ciclo)},${lit(ids.AF)},'9F','9º F');
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES
 ${afAlunos.map(a => `(${lit(a)},${lit(ids.t9a)},clock_timestamp()-interval '1 day')`).join(',')},
 ${emAlunos.map(a => `(${lit(a)},${lit(ids.t3a)},clock_timestamp()-interval '1 day')`).join(',')},
 (${lit(fora)},${lit(ids.tFora)},clock_timestamp()-interval '1 day');
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
 VALUES(${lit(ids.camp)},${lit(ids.ciclo)},'TCA-${sfx}','TCA F4-P','agendada',clock_timestamp()+interval '2 hours',clock_timestamp()+interval '1 day');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.camp)},${lit(ids.t9a)}),(${lit(ids.camp)},${lit(ids.t3a)});
INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,area_interesse,capacidade,ocupadas) VALUES
 (${lit(ids.oHelena)},${lit(ids.camp)},${lit(ids.AF)},${lit(helena)},'Helena Brandão','Natureza',2,0),
 (${lit(ids.oOtavio)},${lit(ids.camp)},${lit(ids.AF)},${lit(otavio)},'Otávio Siqueira','Jogos',1,0),
 (${lit(ids.oHelder)},${lit(ids.camp)},${lit(ids.EM)},${lit(helder)},'Hélder Matos',NULL,3,0);`);

  const camp = lit(ids.camp);
  const marcar = (who, aluno, on = true) => call(who, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(aluno)},${on})`);
  const definir = (who, expr) => call(who, `SELECT sgtca.definir_inscricao_antecipada(${camp},${expr})`);
  const inscrever = (who, oferta) => `SELECT sgtca.inscrever_em_campanha(${camp},${lit(oferta)},${lit(randomUUID())})`;
  const consultar = who => call(who, `SELECT sgtca.consultar_campanha(${camp})`);
  const vagas = who => call(who, `SELECT sgtca.consultar_vagas_campanha(${camp})`);
  const lista = who => call(who, 'SELECT sgtca.listar_campanhas()').campanhas.find(c => c.id === ids.camp);
  const ocupadas = oferta => n(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(oferta)}`);
  const eventos = acao => j(query(`SELECT COALESCE(json_agg(json_build_object('recurso',recurso,'id_recurso',id_recurso,'id_ator',id_ator,'metadados',metadados) ORDER BY ocorrido_em),'[]') FROM sgtca.eventos_auditoria WHERE acao=${lit(acao)}`));
  const geral = query(`SELECT abre_em FROM sgtca.campanhas_academicas WHERE id=${camp}`);

  await check('111: tabela só com a marca (sem motivo nem texto livre), fechada; RPCs só para a API; auxiliares e renomeadas fechadas; inscrição mantém a 081', () => {
   assert.equal(query(`SELECT string_agg(column_name,',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema='sgtca' AND table_name='vagas_garantidas'`), 'id_campanha,id_aluno,marcada_em');
   assert.equal(query(`SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='sgtca.vagas_garantidas'::regclass`), 't');
   for (const r of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
    assert.equal(query(`SELECT has_table_privilege(${lit(r)},'sgtca.vagas_garantidas','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`), 'f', r);
    for (const f of ['sgtca.listar_vagas_garantidas(uuid)', 'sgtca.marcar_vaga_garantida(uuid,uuid,boolean)', 'sgtca.definir_inscricao_antecipada(uuid,timestamptz)',
     'sgtca.buscar_alunos_vaga_garantida(uuid,text)', 'sgtca.inscrever_em_campanha(uuid,uuid,uuid)', 'sgtca.exportar_meus_dados()', 'sgtca.painel_excluir_conta(text,uuid,text)'])
     assert.equal(query(`SELECT has_function_privilege(${lit(r)},${lit(f)},'EXECUTE')`), r === 'sgtca_api' ? 't' : 'f', r + ' ' + f);
    for (const f of ['sgtca._abre_em_aluno_111(uuid,uuid,timestamptz,timestamptz)', 'sgtca._aluno_da_campanha_111(uuid,uuid)', 'sgtca._vagas_garantidas_json_111(uuid)',
     'sgtca._exportar_meus_dados_antes_111()', 'sgtca._painel_excluir_conta_antes_111(text,uuid,text)', 'sgtca._assistente_json_antes_111(uuid)',
     'sgtca._assistente_campanha_salvar_antes_111(uuid,jsonb)', 'sgtca._assistente_campanha_abrir_antes_111(uuid)'])
     assert.equal(query(`SELECT has_function_privilege(${lit(r)},${lit(f)},'EXECUTE')`), 'f', r + ' ' + f);
   }
   assert.equal(query(`SELECT array_to_string(proconfig,'|')||'|'||(position('pg_try_advisory_xact_lock' in prosrc)=0)||'|'||(position('sgtca:inscricao:oferta:' in prosrc)>0)
    FROM pg_proc WHERE oid='sgtca.inscrever_em_campanha(uuid,uuid,uuid)'::regprocedure`), 'search_path=pg_catalog, pg_temp|lock_timeout=1s|true|true');
   denied(api(mAF, 'SELECT count(*) FROM sgtca.vagas_garantidas'), /permission denied|permissão negada/);
  });

  await check('111: só a coordenação marca e define a data; marcar exige a data; a data fica antes da abertura; só aluno elegível; idempotente', () => {
   for (const who of [mAF, helena, null]) {
    denied(api(who, `SELECT sgtca.listar_vagas_garantidas(${camp})`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA|SGTCA_ATOR/);
    denied(api(who, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(mAF)},true)`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA|SGTCA_ATOR/);
    denied(api(who, `SELECT sgtca.definir_inscricao_antecipada(${camp},clock_timestamp())`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO_NEGADA|SGTCA_ATOR/);
   }
   denied(api(coord, `SELECT sgtca.marcar_vaga_garantida(NULL,${lit(mAF)},true)`), /SGTCA_CAMPANHA_INVALIDA/);
   denied(api(coord, `SELECT sgtca.marcar_vaga_garantida(${lit(randomUUID())},${lit(mAF)},true)`), /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
   denied(api(coord, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(mAF)},true)`), /VAGA_GARANTIDA_SEM_DATA/);
   denied(api(coord, `SELECT sgtca.definir_inscricao_antecipada(${camp},${lit(geral)}::timestamptz)`), /ANTECIPADA_DEPOIS_DA_ABERTURA/);
   denied(api(coord, `SELECT sgtca.definir_inscricao_antecipada(${camp},${lit(geral)}::timestamptz+interval '1 hour')`), /ANTECIPADA_DEPOIS_DA_ABERTURA/);
   const l0 = call(coord, `SELECT sgtca.listar_vagas_garantidas(${camp})`);
   assert.deepEqual([l0.alunos, l0.pode_marcar, l0.pode_definir_data, l0.inscricao_antecipada_em], [[], false, true, null]);
   const d = definir(coord, `clock_timestamp()+interval '1 hour'`);
   assert.ok(Date.parse(d.inscricao_antecipada_em) < Date.parse(d.abre_em)); assert.equal(d.pode_marcar, true);
   denied(api(coord, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(fora)},true)`), /VAGA_GARANTIDA_ALUNO_INVALIDO/);
   denied(api(coord, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(helena)},true)`), /VAGA_GARANTIDA_ALUNO_INVALIDO/);
   denied(api(coord, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(randomUUID())},true)`), /VAGA_GARANTIDA_ALUNO_INVALIDO/);
   denied(api(coord, `SELECT sgtca.marcar_vaga_garantida(${camp},NULL,true)`), /VAGA_GARANTIDA_INVALIDA/);
   for (const a of [mAF, mEM, mTarde, ...corridaM]) assert.equal(marcar(coord, a).alterou, true);
   const again = marcar(coord, mAF);
   assert.equal(again.alterou, false);
   assert.equal(eventos('campanha.vaga_garantida_marcada').length, 3 + RACE_M, 'marcar de novo não grava outro evento');
   const l = call(coord, `SELECT sgtca.listar_vagas_garantidas(${camp})`);
   assert.equal(l.alunos.length, 3 + RACE_M);
   const lv = l.alunos.find(a => a.id === mAF);
   assert.deepEqual([lv.nome, lv.turma, lv.etapa, lv.inscrito, lv.elegivel], ['Lívia Marcada AF', '9º A', 'Anos finais', false, true]);
   assert.ok(l.alunos.every(a => Object.keys(a).sort().join() === 'elegivel,etapa,id,inscrito,marcada_em,nome,turma'), 'nenhum campo de motivo');
   denied(api(coord, `SELECT sgtca.definir_inscricao_antecipada(${camp},NULL)`), /ANTECIPADA_OBRIGATORIA/);
   // busca do seletor: só elegíveis ainda sem marca
   const b = call(coord, `SELECT sgtca.buscar_alunos_vaga_garantida(${camp},'marca')`);
   assert.deepEqual(b.itens.map(i => i.rotulo).sort(), ['Davi Sem Marca EM', 'Nina Sem Marca AF', ...corridaN.map((_, i) => `Sem Marca Corrida ${i + 1}`)].sort().slice(0, 20));
   assert.equal(b.itens.find(i => i.rotulo === 'Nina Sem Marca AF').detalhe, '9º A · Anos finais');
   assert.equal(call(coord, `SELECT sgtca.buscar_alunos_vaga_garantida(${camp},'turma fora')`).itens.length, 0);
   denied(api(mAF, `SELECT sgtca.buscar_alunos_vaga_garantida(${camp},'nina')`), /SGTCA_ACESSO_NEGADO/);
  });

  await check('111: antes da janela antecipada, o marcado vê a data dele (sem explicação) e não se inscreve; o não marcado vê a abertura geral', () => {
   const cm = consultar(mAF), cn = consultar(nAF);
   assert.equal(cm.estado, 'agendada'); assert.equal(cn.estado, 'agendada');
   assert.ok(Date.parse(cm.abre_em) < Date.parse(cn.abre_em), 'a abertura do marcado é a antecipada');
   assert.equal(Date.parse(cn.abre_em), Date.parse(geral));
   assert.deepEqual(Object.keys(cm).sort(), Object.keys(cn).sort(), 'nenhum campo a mais para o marcado');
   denied(api(mAF, inscrever(mAF, ids.oHelena)), /SGTCA_CAMPANHA_FECHADA/);
   // a coordenação vê a abertura geral
   assert.equal(Date.parse(consultar(coord).abre_em), Date.parse(geral));
  });

  // Janela antecipada aberta: a data passa a ser "agora" (a coordenação pode fazer isso enquanto a campanha está agendada).
  definir(coord, `clock_timestamp()-interval '1 second'`);

  await check('111 (1, 2, 4): na janela antecipada o marcado se inscreve pela mesma função; o não marcado é recusado; a vaga conta na capacidade', () => {
   const r = call(mAF, inscrever(mAF, ids.oHelena));
   assert.equal(r.id_oferta, ids.oHelena); assert.equal(r.replay, false);
   assert.equal(ocupadas(ids.oHelena), 1);
   assert.equal(n(`SELECT count(*) FROM public.projetos_tca WHERE id_aluno=${lit(mAF)} AND status='inscrito'`), 1);
   denied(api(nAF, inscrever(nAF, ids.oHelena)), /SGTCA_CAMPANHA_FECHADA/);
   denied(api(nEM, inscrever(nEM, ids.oHelder)), /SGTCA_CAMPANHA_FECHADA/);
   assert.equal(ocupadas(ids.oHelena), 1);
   const cm = consultar(mAF), cn = consultar(nAF);
   assert.equal(cm.estado, 'aberta'); assert.equal(cn.estado, 'agendada'); assert.equal(cn.acoes.inscrever, false);
   assert.equal(cm.inscricao.estado, 'confirmada');
   // capacidade: quem não é marcado vê a vaga já ocupada (a leitura leve é a mesma)
   assert.equal(vagas(nAF).ofertas.find(o => o.id === ids.oHelena).vagas_restantes, 1);
   assert.equal(vagas(nAF).estado, 'agendada');
   assert.equal(lista(mTarde).estado, 'aberta'); assert.equal(lista(nAF).estado, 'agendada');
  });

  await check('111 (3): o marcado de outra etapa vê e usa só as ofertas da etapa dele', () => {
   const c = consultar(mEM);
   assert.deepEqual(c.ofertas.map(o => o.id), [ids.oHelder]);
   assert.equal(c.acoes.inscrever, true);
   denied(api(mEM, inscrever(mEM, ids.oHelena)), /SGTCA_OFERTA_INVALIDA|SGTCA_ALUNO_NAO_ELEGIVEL/);
   assert.equal(ocupadas(ids.oHelena), 1);
   assert.equal(call(mEM, inscrever(mEM, ids.oHelder)).id_oferta, ids.oHelder);
   assert.equal(ocupadas(ids.oHelder), 1);
  });

  await check(`111 (6): corrida na janela antecipada — ${RACE_M} marcados e ${RACE_N} não marcados pela última vaga: 1 sucesso, os marcados recebem esgotada, os outros fechada`, async () => {
   const todos = [...corridaM.map(a => ['m', a]), ...corridaN.map(a => ['n', a])];
   const res = await Promise.all(todos.map(([k, a], i) => launch(api(a, inscrever(a, ids.oOtavio)), 'f4p_corrida_' + i).then(r => ({k, r}))));
   const ok = res.filter(x => x.r.code === 0), esg = res.filter(x => /SGTCA_VAGAS_ESGOTADAS/.test(x.r.err)), fech = res.filter(x => /SGTCA_CAMPANHA_FECHADA/.test(x.r.err));
   const outros = res.filter(x => x.r.code !== 0 && !/SGTCA_VAGAS_ESGOTADAS|SGTCA_CAMPANHA_FECHADA/.test(x.r.err));
   report.raceEarly = {attempts: res.length, ok: ok.length, esgotadas: esg.length, fechada: fech.length, outros: outros.map(x => x.r.err.slice(0, 80))};
   assert.equal(ok.length, 1, JSON.stringify(report.raceEarly)); assert.equal(ok[0].k, 'm');
   assert.equal(esg.length, RACE_M - 1); assert.ok(esg.every(x => x.k === 'm'));
   assert.equal(fech.length, RACE_N); assert.ok(fech.every(x => x.k === 'n'));
   assert.equal(outros.length, 0, JSON.stringify(report.raceEarly));
   assert.equal(ocupadas(ids.oOtavio), 1);
   assert.equal(n(`SELECT count(*) FROM sgtca.inscricoes_campanhas WHERE id_oferta=${lit(ids.oOtavio)} AND estado='confirmada'`), 1);
  });

  await check('111 (7): a marca não aparece nas leituras do aluno nem do orientador; o marcado não recebe campo nenhum a mais', () => {
   const leituras = [
    ...[mAF, nAF, mEM, mTarde].flatMap(a => [`SELECT sgtca.listar_campanhas()`, `SELECT sgtca.consultar_campanha(${camp})`, `SELECT sgtca.consultar_vagas_campanha(${camp})`,
      `SELECT sgtca.meus_prazos()`, `SELECT COALESCE(json_agg(x),'[]') FROM sgtca.listar_projetos_proprios(50,NULL) x`].map(s => [a, s])),
    ...[helena, helder, otavio].flatMap(p => [`SELECT sgtca.listar_campanhas()`, `SELECT sgtca.meus_prazos()`, `SELECT sgtca.minha_devolucao_orientador()`,
      `SELECT COALESCE(json_agg(x),'[]') FROM sgtca.listar_projetos_orientados(50,NULL) x`].map(s => [p, s]))];
   for (const [who, sql] of leituras) {
    const out = last(query(api(who, sql)));
    assert.doesNotMatch(out, /garantid|antecipad/i, sql);
   }
   const keys = o => JSON.stringify(Object.keys(o).sort());
   assert.equal(keys(consultar(mTarde)), keys(consultar(nAF)));
   assert.equal(keys(vagas(mTarde)), keys(vagas(nAF)));
   assert.equal(keys(lista(mTarde)), keys(lista(nAF)));
   // o orientador não consulta a lista nem o relatório de inscrições
   denied(api(helena, `SELECT sgtca.relatorio_inscricoes_lista_campanha(${camp})`), /SGTCA_ACESSO_NEGADO/);
   denied(api(helena, `SELECT sgtca.consultar_abertura_campanha(${camp})`), /SGTCA_ACESSO_NEGADO/);
  });

  await check('111: abertura ao vivo com subtotais por etapa educacional e a data da janela antecipada; sem nenhum aluno identificado', () => {
   const r = call(coord, `SELECT sgtca.consultar_abertura_campanha(${camp})`);
   assert.deepEqual(Object.keys(r).sort(), ['abre_em', 'agora_servidor', 'codigo', 'encerra_em', 'estado', 'id', 'inscricao_antecipada_em', 'nome', 'ofertas', 'por_etapa', 'por_minuto', 'totais']);
   assert.equal(r.estado, 'agendada'); assert.ok(r.inscricao_antecipada_em);
   const pe = Object.fromEntries(r.por_etapa.map(e => [e.nome, [e.ofertas, e.capacidade, e.ocupadas, e.vagas_restantes, e.ofertas_esgotadas, e.elegiveis, e.sem_inscricao]]));
   const afEleg = afAlunos.length;
   assert.deepEqual(pe, {'Anos finais': [2, 3, 2, 1, 1, afEleg, afEleg - 2], 'Ensino médio': [1, 3, 1, 2, 0, 2, 1]});
   assert.equal(r.totais.vagas_restantes, 3); assert.equal(r.totais.inscritos, 3);
   const txt = JSON.stringify(r);
   for (const a of [mAF, mEM, nAF, ...corridaM]) assert.ok(!txt.includes(a), 'nenhum id de aluno');
   assert.doesNotMatch(txt, /Lívia|Caio Marcado|garantid/);
  });

  await check('111: relatório de inscrições traz "vaga garantida" por linha e o total, só para a coordenação', () => {
   const r = call(coord, `SELECT sgtca.relatorio_inscricoes_lista_campanha(${camp})`);
   assert.equal(r.vagas_garantidas, 3 + RACE_M); assert.deepEqual(Object.keys(r.resumo).sort(), ['canceladas', 'confirmadas', 'total']);
   const por = Object.fromEntries(r.inscricoes.map(i => [i.aluno, i.vaga_garantida]));
   assert.equal(por['Lívia Marcada AF'], true); assert.equal(por['Caio Marcado EM'], true);
   assert.ok(r.inscricoes.every(i => typeof i.vaga_garantida === 'boolean'));
   assert.ok(r.campanha.inscricao_antecipada_em);
  });

  // Abertura geral: a coordenação traz a abertura para agora (a campanha ainda está agendada para todos os outros).
  query(api(coord, `SELECT sgtca.configurar_campanha(${camp},'agendada',clock_timestamp(),clock_timestamp()+interval '1 day',NULL)`));

  await check('111 (5): na abertura geral todos se inscrevem, inclusive o marcado que perdeu a janela antecipada; marcar fecha, desmarcar continua', () => {
   assert.equal(consultar(nAF).estado, 'aberta');
   assert.equal(call(nEM, inscrever(nEM, ids.oHelder)).id_oferta, ids.oHelder);
   assert.equal(call(mTarde, inscrever(mTarde, ids.oHelena)).id_oferta, ids.oHelena);
   assert.equal(ocupadas(ids.oHelena), 2);
   denied(api(nAF, inscrever(nAF, ids.oHelena)), /SGTCA_VAGAS_ESGOTADAS/);
   denied(api(coord, `SELECT sgtca.marcar_vaga_garantida(${camp},${lit(nAF)},true)`), /VAGA_GARANTIDA_FORA_DO_PRAZO/);
   // 112 (M-3): depois da abertura geral a data só pode ser apagada ou recuada; adiar continua recusado.
   const ant = query(`SELECT inscricao_antecipada_em FROM sgtca.campanhas_academicas WHERE id=${camp}`);
   denied(api(coord, `SELECT sgtca.definir_inscricao_antecipada(${camp},${lit(ant)}::timestamptz+interval '1 second')`), /VAGA_GARANTIDA_FORA_DO_PRAZO/);
   const antes = eventos('campanha.vaga_garantida_desmarcada').length;
   assert.equal(marcar(coord, corridaM[RACE_M - 1], false).alterou, true);
   assert.equal(marcar(coord, corridaM[RACE_M - 1], false).alterou, false);
   assert.equal(eventos('campanha.vaga_garantida_desmarcada').length, antes + 1);
   // a abertura geral não pode ir para antes da janela antecipada (CHECK da tabela)
   denied(api(coord, `SELECT sgtca.configurar_campanha(${camp},'agendada',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day',NULL)`), /chk_campanha_antecipada_111|SGTCA_JUSTIFICATIVA_OBRIGATORIA/);
   denied(`UPDATE sgtca.campanhas_academicas SET abre_em=inscricao_antecipada_em-interval '1 minute' WHERE id=${camp}`, /chk_campanha_antecipada_111/);
  });

  await check(`111 (6): corrida na abertura geral — ${RACE_G} alunos pela última vaga: 1 sucesso, nenhum "ocupado"`, async () => {
   query(`UPDATE sgtca.ofertas_orientacao SET capacidade=capacidade+1 WHERE id=${lit(ids.oOtavio)}`);
   const res = await Promise.all(corridaG.map((a, i) => launch(api(a, inscrever(a, ids.oOtavio)), 'f4p_geral_' + i)));
   const ok = res.filter(r => r.code === 0), esg = res.filter(r => /SGTCA_VAGAS_ESGOTADAS/.test(r.err));
   report.raceGeneral = {attempts: res.length, ok: ok.length, esgotadas: esg.length, outros: res.filter(r => r.code !== 0 && !/SGTCA_VAGAS_ESGOTADAS/.test(r.err)).map(r => r.err.slice(0, 80))};
   assert.equal(ok.length, 1, JSON.stringify(report.raceGeneral)); assert.equal(esg.length, RACE_G - 1, JSON.stringify(report.raceGeneral));
   assert.equal(ocupadas(ids.oOtavio), 2);
  });

  await check('111 (9): auditoria de marcar, desmarcar e definir a data: recurso campanha, sem nome e sem id do aluno', () => {
   const todos = [...eventos('campanha.vaga_garantida_marcada'), ...eventos('campanha.vaga_garantida_desmarcada'), ...eventos('campanha.inscricao_antecipada_definida')];
   assert.ok(todos.length >= 3 + RACE_M + 1 + 2);
   const nomes = ['Lívia', 'Caio', 'Rui', 'Marcado', 'Corrida'];
   const alunos = [mAF, mEM, mTarde, ...corridaM];
   for (const e of todos) {
    assert.equal(e.recurso, 'campanha'); assert.equal(e.id_recurso, ids.camp); assert.equal(e.id_ator, coord);
    assert.ok(Object.keys(e.metadados).every(k => ['alunos_marcados', 'definida'].includes(k)), JSON.stringify(e.metadados));
    const t = JSON.stringify(e.metadados);
    for (const a of alunos) assert.ok(!t.includes(a));
    for (const nome of nomes) assert.ok(!t.includes(nome));
   }
   assert.deepEqual(eventos('campanha.inscricao_antecipada_definida').map(e => e.metadados.definida), [true, true]);
  });

  // 112 (M-5, decisão do dono de 23/11): a exportação "Meus dados" deixou de trazer a marca; a exclusão continua apagando.
  await check('111/112 (8): "Meus dados" NÃO traz a marca (112); cadeia de embrulhos 112 -> 111 -> 104 -> 088; excluir a conta apaga a marca (e só a dela)', () => {
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca.exportar_meus_dados()'::regprocedure`), /_exportar_meus_dados_antes_112\(\)/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._exportar_meus_dados_antes_112()'::regprocedure`), /_exportar_meus_dados_antes_111\(\)/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._exportar_meus_dados_antes_111()'::regprocedure`), /_exportar_meus_dados_antes_104\(\)/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._exportar_meus_dados_antes_104()'::regprocedure`), /_exportar_meus_dados_antes_088\(\)/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca.painel_excluir_conta(text,uuid,text)'::regprocedure`), /_painel_excluir_conta_antes_111\(/);
   assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._painel_excluir_conta_antes_111(text,uuid,text)'::regprocedure`), /_painel_excluir_conta_antes_104\(/);
   const d = call(mAF, 'SELECT sgtca.exportar_meus_dados()');
   assert.equal(d.vagas_garantidas, undefined);
   assert.doesNotMatch(JSON.stringify(d), /garantid|vagas_garantidas/i);
   assert.ok(d.conta && Array.isArray(d.projetos), 'o arquivo de antes continua inteiro');
   const sem = call(nAF, 'SELECT sgtca.exportar_meus_dados()');
   assert.equal(sem.vagas_garantidas, undefined); assert.doesNotMatch(sem.observacao, /vagas_garantidas/);
   assert.deepEqual(Object.keys(d).sort(), Object.keys(sem).sort()); assert.equal(d.observacao, sem.observacao, 'marcado e não marcado: mesmo formato');
   // exclusão pelo painel (o mesmo caminho da 104)
   const S = 'C'.repeat(43);
   query(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em,sessao_hash,ativada_em,risco_ate)
    VALUES(${lit(gestor)},${lit('0'.repeat(64))},now()+interval '1 hour',encode(sha256(convert_to(${lit(S)},'UTF8')),'hex'),now(),now()+interval '15 minutes')`);
   const outros = n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno<>${lit(mAF)}`);
   denied(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(mAF)},'excluir_conta')`), /PAINEL_CONFIRMACAO_MFA/);
   assert.equal(n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno=${lit(mAF)}`), 1, 'recusa não apaga');
   const r = j(query(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(mAF)},'excluir_conta')`, `SELECT set_config('sgtca.mfa_recente','1',true);`)));
   assert.equal(r.excluida, true);
   assert.equal(n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno=${lit(mAF)}`), 0);
   assert.equal(n(`SELECT count(*) FROM sgtca.vagas_garantidas WHERE id_aluno<>${lit(mAF)}`), outros);
  });

  await check('111: assistente — passo 4 guarda a data antecipada; data depois da abertura é recusada; abertura movida para antes vira pendência e trava o abrir', () => {
   const draft = call(coord, `SELECT sgtca.assistente_campanha_criar('Rascunho F4-P','RASC-${sfx}',2093,NULL,NULL)`);
   const save = data => call(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},${lit(JSON.stringify(data))}::jsonb)`);
   const abre = new Date(Date.now() + 10 * 86400e3).toISOString(), fecha = new Date(Date.now() + 20 * 86400e3).toISOString();
   const ant = new Date(Date.now() + 8 * 86400e3).toISOString();
   let s = save({abre_em: abre, encerra_em: fecha});
   assert.equal(s.inscricoes.inscricao_antecipada_em, null); assert.equal(s.inscricoes.vagas_garantidas, 0);
   denied(api(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},${lit(JSON.stringify({inscricao_antecipada_em: abre}))}::jsonb)`), /ASSISTENTE_ANTECIPADA_INVALIDA/);
   denied(api(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},${lit(JSON.stringify({inscricao_antecipada_em: 'amanhã'}))}::jsonb)`), /ASSISTENTE_DADOS_INVALIDOS/);
   denied(api(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},${lit(JSON.stringify({inscricao_antecipada_em: 5}))}::jsonb)`), /ASSISTENTE_DADOS_INVALIDOS/);
   s = save({inscricao_antecipada_em: ant, passo: 4});
   assert.equal(Date.parse(s.inscricoes.inscricao_antecipada_em), Date.parse(ant)); assert.equal(s.passo, 4);
   assert.ok(!s.pendencias.includes('antecipada'));
   // as duas na mesma chamada: confere com a abertura nova
   denied(api(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(draft.id)},${lit(JSON.stringify({abre_em: ant, inscricao_antecipada_em: ant}))}::jsonb)`), /ASSISTENTE_ANTECIPADA_INVALIDA/);
   s = save({abre_em: new Date(Date.parse(ant) - 3600e3).toISOString()});
   assert.ok(s.pendencias.includes('antecipada'));
   denied(api(coord, `SELECT sgtca.assistente_campanha_abrir(${lit(draft.id)})`), /ASSISTENTE_ANTECIPADA_INVALIDA/);
   s = save({inscricao_antecipada_em: null});
   assert.ok(!s.pendencias.includes('antecipada'));
   // rascunho continua invisível para aluno, com ou sem data
   denied(api(nAF, `SELECT sgtca.consultar_campanha(${lit(draft.id)})`), /SGTCA_ACESSO_NEGADO/);
  });

  report.ok = true;
 } finally {
  // O harness não apaga bancos (só CREATE DATABASE é aceito no banco "postgres"): o cluster descartável é apagado no fim.
 }
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length, version: report.version, raceEarly: report.raceEarly, raceGeneral: report.raceGeneral}));
}
main().catch(error => {console.error(error.stack || error.message); console.log(JSON.stringify({ok: false, stage: report.stage, checks: report.checks.length})); process.exitCode = 1;});
