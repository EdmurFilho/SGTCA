'use strict';
// Harness SQL sintético isolado para a migração 083 (F2-D: visão geral da coordenação e radar "Precisa de atenção").
// Aplica baseline + todas as migrações em banco temporário local. Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-coordination-overview', checks: [], migrations: [], limitations: [
 'Dados sintéticos; estados de projeto, versões, bancas e prazos vencidos são fixtures (session_replication_role=replica).'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(id)},true);SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const value = (id, sql) => query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1);
const json = (id, sql) => JSON.parse(value(id, sql));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
function person(role, grant, nome) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome || 'Pessoa ' + id.slice(0, 6))},${lit(id + '@example.test')},${lit(role)});` +
  (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(grant)},'Concessão sintética F2-D');` : ''));
 return id;
}
const FN = 'sgtca.visao_geral_coordenacao';
const visao = (who, campaign = null, dias = null) => json(who, `SELECT ${FN}(${campaign ? lit(campaign) + '::uuid' : 'NULL'}${dias == null ? '' : ',' + dias})`);
const at = days => `clock_timestamp()+interval '${days} days'`;

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|\d+$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611180083_coordination_overview.sql'));
 for (const file of migrations) {
  report.stage = file; const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 // banca.gerenciar não vem com nenhuma função (024): a escola concede à coordenação, como nos ensaios de banca.
 query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");

 const coord = person('professor', 'coordenacao', 'Coordenação Fictícia');
 const coordBloqueada = person('professor', 'coordenacao', 'Coordenação Bloqueada');
 const coordSemPrazos = person('professor', 'coordenacao', 'Coordenação Sem Prazos');
 const coordInativa = person('professor', 'coordenacao', 'Coordenação Inativa');
 const coordConflito = person('professor', 'coordenacao', 'Coordenação Conflito');
 const A = person('professor', 'professor_orientador', 'Renato Vasques'), B = person('professor', 'professor_orientador', 'Helena Brandão');
 const especialista = person('professor', 'professor_orientador', 'Otávio Siqueira'), terceiro = person('professor', 'professor_orientador', 'Darlene Couto');
 const sec = person('admin', 'secretaria');
 const nomes = ['Heitor Sampaio', 'Bianca Rezende', 'Davi Nogueira', 'Íris Cavalcanti', 'Tales Moreira', 'Yasmin Prado', 'Caio Müller', 'Érica Gonçalves', 'Fábio Ítalo', 'Gael Simões'];
 const s = nomes.map(n => person('aluno', 'aluno', n));
 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), klass = randomUUID();
 const campaign = randomUUID(), empty = randomUUID(), draft = randomUUID();
 const offerA = randomUUID(), offerB = randomUUID();
 const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F2D'))},'Unidade F2-D');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(code('F2D'))},'Ciclo F2-D','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'T1','3º A');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
   (${lit(campaign)},${lit(cycle)},${lit(code('TCA'))},'Campanha TCA 2026','aberta',clock_timestamp()-interval '60 days',clock_timestamp()+interval '1 day'),
   (${lit(empty)},${lit(cycle)},${lit(code('VAZIA'))},'Campanha vazia','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado) VALUES(${lit(draft)},${lit(cycle)},${lit(code('RASC'))},'Campanha rascunho','rascunho');
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas,area_interesse) VALUES
   (${lit(offerA)},${lit(campaign)},${lit(stage)},${lit(A)},'Renato Vasques',10,0,'História'),(${lit(offerB)},${lit(campaign)},${lit(stage)},${lit(B)},'Helena Brandão',8,0,'Biologia');
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campaign)},${lit(klass)}),(${lit(empty)},${lit(klass)})`);
 for (const x of s) query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(x)},${lit(klass)},clock_timestamp()-interval '90 days')`);
 // s0..s3 com A; s4..s8 com B; s9 elegível sem inscrição. s8 se inscreve e é cancelado (não conta como trabalho).
 const e = s.slice(0, 9).map((x, i) => json(x, `SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(i < 4 ? offerA : offerB)},${lit(randomUUID())})`));
 const p = e.map(x => x.id_projeto);
 query(`SET session_replication_role=replica;UPDATE sgtca.inscricoes_campanhas SET estado='cancelada',cancelada_em=clock_timestamp(),cancelada_por=${lit(coord)},
   motivo_cancelamento='Cancelamento sintético F2-D' WHERE id=${lit(e[8].id_inscricao)};UPDATE public.projetos_tca SET arquivado_em=clock_timestamp() WHERE id=${lit(p[8])}`);
 const status = (id, st, criado = 0) => query(`SET session_replication_role=replica;UPDATE public.projetos_tca SET status=${lit(st)},tema_proposto='Tema sintético do trabalho',criado_em=${at(criado)} WHERE id=${lit(id)}`);
 const version = (project, student, n, days, estado = 'pronto') => {
  const v = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   VALUES(${lit(v)},${lit(project)},${n},'teste.pdf','application/pdf',32,'${createHash('sha256').update(v).digest('hex')}',${lit(project + '/' + v + '/original.pdf')},'quarentena',${lit(student)});
   UPDATE public.versoes_projeto SET estado=${lit(estado)},inspecao_estado=${lit(estado === 'rejeitado' ? 'rejeitado' : 'aprovado')},criado_em=${at(days)} WHERE id=${lit(v)};`);
  return v;
 };
 const banca = (project, {estado = 'preparada', membros = [], agenda = null, versao = null, liberado = false}) => {
  const b = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO sgtca.bancas_projeto(id,id_projeto,preparada_por,estado,id_versao_congelada,enviada_por,enviada_em,agenda_versao,agenda_inicio,agenda_fim,agenda_local,agenda_formato)
   VALUES(${lit(b)},${lit(project)},${lit(coord)},${lit(estado)},${estado === 'enviada' ? lit(versao) : 'NULL'},${estado === 'enviada' ? lit(coord) : 'NULL'},${estado === 'enviada' ? 'clock_timestamp()' : 'NULL'},
    ${agenda == null ? 0 : 1},${agenda == null ? 'NULL' : at(agenda)},${agenda == null ? 'NULL' : at(agenda + 0.05)},${agenda == null ? 'NULL' : "'Sala 12'"},${agenda == null ? 'NULL' : "'presencial'"});` +
   membros.map(([pos, id]) => `INSERT INTO sgtca.membros_banca(id_banca,posicao,id_usuario) VALUES(${lit(b)},${lit(pos)},${lit(id)});`).join('') +
   (liberado ? `INSERT INTO sgtca.resultados_banca(id_banca,liberado_aluno,liberado_em,liberado_por) VALUES(${lit(b)},true,clock_timestamp(),${lit(coord)});` : ''));
  return b;
 };
 const tres = prof => [['orientador', prof], ['especialista', especialista], ['terceiro', terceiro]];
 // p0: produção, última versão há 20 dias, sem parecer (sem envio; parecer à espera de A).
 status(p[0], 'em_producao', -40); version(p[0], s[0], 1, -20);
 // p1: produção, versão há 2 dias com parecer concluído 1 dia depois (devolução de A ≈ 1 dia).
 status(p[1], 'em_producao', -40); const v1 = version(p[1], s[1], 1, -2);
 query(`SET session_replication_role=replica;INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,corrigida_em,publicada_em,numero_revisao,versao_controle)
  VALUES(${lit(randomUUID())},${lit(v1)},${lit(A)},'Parecer sintético concluído',true,${at(-1)},${at(-1)},1,1)`);
 // p2: produção sem nenhuma versão, projeto de 30 dias atrás (sem envio).
 status(p[2], 'em_producao', -30);
 // p3: produção, só uma versão REJEITADA (não conta), projeto de 5 dias (não entra em "sem envio").
 status(p[3], 'em_producao', -5); version(p[3], s[3], 1, -30, 'rejeitado');
 // p4: inscrito (Tema).
 status(p[4], 'inscrito', -40);
 // p5: enviado à banca, banca completa e enviada daqui a 2 dias (Banca, com data; "pronta").
 status(p[5], 'enviado_banca', -40); const v5 = version(p[5], s[5], 1, -10);
 banca(p[5], {estado: 'enviada', versao: v5, membros: tres(B), agenda: 2});
 // p6: produção, versão de ontem (parecer à espera de B); banca preparada com 2 membros amanhã (radar e semana).
 status(p[6], 'em_producao', -40); version(p[6], s[6], 1, -1);
 banca(p[6], {membros: tres(B).slice(0, 2), agenda: 1});
 // p7: enviado à banca com resultado liberado (Resultado); banca com 2 membros não entra no radar; agenda passada.
 status(p[7], 'enviado_banca', -40); const v7 = version(p[7], s[7], 1, -15);
 banca(p[7], {estado: 'enviada', versao: v7, membros: tres(B).slice(0, 2), agenda: -3, liberado: true});
 // 108 (F4-H): devolução = dias corridos entre o envio da versão e a PRIMEIRA publicação do parecer, na campanha inteira.
 const parecer = (versao, prof, publicada, {numero = 1, concluida = true, anterior = null} = {}) => {
  const id = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,corrigida_em,publicada_em,numero_revisao,versao_controle,justificativa_correcao,id_revisao_anterior)
   VALUES(${lit(id)},${lit(versao)},${lit(prof)},'Parecer sintético F4-H',${concluida},${concluida ? at(publicada) : 'NULL'},${concluida ? at(publicada) : 'NULL'},${numero},${numero},
    ${numero > 1 ? "'Correção sintética do parecer F4-H'" : 'NULL'},${anterior ? lit(anterior) : 'NULL'})`);
  return id;
 };
 // A: a correção de hoje do parecer de v1 (numero_revisao 2) não muda a conta (segue 1 dia, 1 versão).
 const r1 = query(`SELECT id FROM public.revisoes_versao WHERE id_versao=${lit(v1)}`);
 parecer(v1, A, 0, {numero: 2, anterior: r1});
 // B: v7 (enviada há 15 dias, parecer 1 dia depois) e uma versão antiga de p4, de 60 dias, com parecer 10 dias depois
 // (fora das antigas "4 semanas": agora conta). Rascunho de B na versão de p6 não entra (e p6 segue à espera).
 parecer(v7, B, -14);
 const v4 = version(p[4], s[4], 1, -60); parecer(v4, B, -50);
 const v6 = query(`SELECT id FROM public.versoes_projeto WHERE id_projeto=${lit(p[6])}`);
 parecer(v6, B, 0, {concluida: false});

 // Prazos: PZ0 venceu há 5 dias; PZ1 vence em 24 h; PZ2 informativo em 10 dias; PZ3 cancelado em 2 dias; PZ4 entrega em 20 dias.
 const prazo = (tipo, titulo, abre, vence, cancelado = false) => {
  const id = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO sgtca.prazos_campanha(id,id_campanha,tipo,titulo,abre_em,vence_em,criado_por,cancelado_em)
   VALUES(${lit(id)},${lit(campaign)},${lit(tipo)},${lit(titulo)},${abre == null ? 'NULL' : at(abre)},${at(vence)},${lit(coord)},${cancelado ? 'clock_timestamp()' : 'NULL'})`);
  return id;
 };
 const PZ0 = prazo('entrega_versao', 'Entrega da versão 1', -40, -5);
 prazo('entrega_versao', 'Entrega da versão 2', -3, 1);
 prazo('informativo', 'Semana de bancas', null, 10);
 prazo('entrega_versao', 'Prazo cancelado', null, 2, true);
 prazo('entrega_versao', 'Entrega da versão 3', 2, 20);
 // p4 tem prorrogação do PZ0 para daqui a 30 dias: não está atrasado.
 query(`SET session_replication_role=replica;INSERT INTO sgtca.prorrogacoes_prazo(id_prazo,id_projeto,nova_data,motivo,id_lote,concedida_por)
  VALUES(${lit(PZ0)},${lit(p[4])},${at(30)},'Motivo sintético de prorrogação',${lit(randomUUID())},${lit(coord)})`);
 query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(coordBloqueada)},'campanhas.gerenciar','campanha',${lit(campaign)},'Bloqueio sintético F2-D');
  INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(coordSemPrazos)},'prazos.gerenciar','campanha',${lit(campaign)},'Bloqueio sintético F2-D');
  INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(coordSemPrazos)},'banca.gerenciar','campanha',${lit(campaign)},'Bloqueio sintético F2-D');
  INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(coordConflito)},'banca.gerenciar','projeto',${lit(p[6])},'Conflito sintético F2-D');
  UPDATE public.usuarios SET ativo=false WHERE id=${lit(coordInativa)}`);
 const eventos = () => query('SELECT count(*) FROM sgtca.eventos_auditoria');

 let d;
 await check('083: só a API executa; a função interna não é executável; SECURITY DEFINER com search_path fixo', () => {
  for (const role of ['PUBLIC', 'anon', 'authenticated', 'service_role', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   assert.equal(query(`SELECT has_function_privilege(${role === 'PUBLIC' ? "'public'" : lit(role)},'${FN}(uuid,integer)','EXECUTE')`), 'f', role);
  }
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api']) assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._visao_projetos_083(uuid)','EXECUTE')`), 'f', role);
  assert.equal(query(`SELECT has_function_privilege('sgtca_api','${FN}(uuid,integer)','EXECUTE')`), 't');
  for (const role of ['authenticated', 'anon']) denied(`BEGIN;SET LOCAL ROLE ${role};SELECT ${FN}(NULL);COMMIT;`, /permission denied/);
  denied(rt(coord, `SELECT sgtca._visao_projetos_083(${lit(campaign)})`), /permission denied/);
 });

 await check('083: negados — aluno, orientador, secretaria, conta inativa, sem ator, coordenação bloqueada, campanha alheia ou inexistente', () => {
  for (const who of [s[0], A, sec, coordInativa]) denied(rt(who, `SELECT ${FN}(NULL)`), /SGTCA_/);
  denied(rt(s[0], `SELECT ${FN}(NULL)`), /SGTCA_ACESSO_NEGADO/);
  denied(rt(A, `SELECT ${FN}(${lit(campaign)})`), /SGTCA_ACESSO_NEGADO/);
  denied(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT ${FN}(NULL);COMMIT;`, /SGTCA_ATOR/);
  denied(rt(coordBloqueada, `SELECT ${FN}(${lit(campaign)})`), /SGTCA_ACESSO_NEGADO/);
  denied(rt(coord, `SELECT ${FN}(${lit(randomUUID())})`), /SGTCA_ACESSO_NEGADO/);
  denied(rt(coord, `SELECT ${FN}(${lit(draft)})`), /SGTCA_ACESSO_NEGADO/);
  denied(rt(coord, `SELECT ${FN}(NULL,2)`), /SGTCA_FILTRO_INVALIDO/);
  denied(rt(coord, `SELECT ${FN}(NULL,91)`), /SGTCA_FILTRO_INVALIDO/);
  // Bloqueada nesta campanha, a coordenação ainda vê a outra (padrão = a que gerencia).
  assert.equal(visao(coordBloqueada).campanha.id, empty);
 });

 await check('083: campanha padrão (aberta e com trabalhos), lista sem rascunho, sem auditoria e sem e-mail ou id de pessoa', () => {
  const antes = eventos();
  d = visao(coord);
  assert.equal(eventos(), antes, 'a visão geral não grava evento');
  assert.equal(d.campanha.id, campaign);
  assert.deepEqual(d.campanhas.map(c => c.id), [campaign, empty]);
  assert.deepEqual(d.acesso, {bancas: true, prazos: true});
  assert.equal(d.dias_sem_envio, 14);
  const texto = JSON.stringify(d);
  assert.ok(!/@example\.test/.test(texto), 'sem e-mail');
  for (const id of [...s, A, B, coord, ...p]) assert.ok(!texto.includes(id), 'sem id de pessoa ou de projeto');
  assert.ok(!texto.includes('Motivo sintético'), 'sem motivo de prorrogação');
 });

 await check('083: trabalhos por etapa (cancelado fora; rejeitada não conta; resultado liberado; elegível sem inscrição)', () => {
  assert.deepEqual(d.etapas, {inscricao: 2, tema: 1, producao: 5, banca: 1, resultado: 1, acervo: 0, banca_com_data: 1, total: 8});
 });

 await check('083: radar — sem envio há mais de N dias, do mais antigo; N vem do parâmetro', () => {
  assert.equal(d.atencao.sem_envio.n, 2);
  assert.deepEqual(d.atencao.sem_envio.nomes, ['Davi Nogueira', 'Heitor Sampaio']);
  assert.equal(visao(coord, null, 25).atencao.sem_envio.n, 1);
 });

 await check('083: radar — bancas sem os três avaliadores (liberada fora), a mais próxima no detalhe', () => {
  const b = d.atencao.bancas_incompletas;
  assert.equal(b.n, 1); assert.deepEqual(b.nomes, ['Caio Müller']); assert.equal(b.sem_data, 0);
  assert.equal(b.proxima_aluno, 'Caio Müller'); assert.ok(Date.parse(b.proxima_em) > Date.now());
 });

 await check('083: radar — entregas em 48 h e atrasos pela regra da 067 (prorrogação vale; cancelado e banca fora)', () => {
  const r = d.atencao.entregas_48h;
  assert.equal(r.n, 4); assert.equal(r.titulo, 'Entrega da versão 2');
  assert.deepEqual([...r.nomes].sort(), ['Davi Nogueira', 'Heitor Sampaio', 'Tales Moreira', 'Íris Cavalcanti'].sort());
  assert.equal(d.atencao.atrasados.n, 2, 'p2 e p3; p4 tem prorrogação; p1 e p6 cumpriram com atraso');
  assert.deepEqual([...d.atencao.atrasados.nomes].sort(), ['Davi Nogueira', 'Íris Cavalcanti'].sort());
 });

 await check('083: bancas dos próximos 7 dias em ordem, com estado; próximos 3 prazos com pendentes', () => {
  assert.equal(d.bancas_semana.n, 2);
  assert.deepEqual(d.bancas_semana.itens.map(b => [b.aluno, b.orientador, b.local, b.estado]),
   [['Caio Müller', 'Helena Brandão', 'Sala 12', 'falta_avaliador'], ['Yasmin Prado', 'Helena Brandão', 'Sala 12', 'pronta']]);
  assert.deepEqual(d.prazos.map(z => [z.titulo, z.pendentes]), [['Entrega da versão 2', 4], ['Semana de bancas', null], ['Entrega da versão 3', 6]]);
 });

 await check('083/108: orientadores — vagas ocupadas, pareceres à espera e devolução média na campanha', () => {
  assert.equal(d.orientadores.n, 2); assert.equal(d.orientadores.pareceres, 2);
  const [a, b] = ['Renato Vasques', 'Helena Brandão'].map(n => d.orientadores.itens.find(o => o.nome === n));
  assert.deepEqual([a.vagas, a.ocupadas, a.pareceres, a.area, a.devolvidos], [10, 4, 1, 'História', 1]);
  assert.equal(a.devolucao_dias, 1, 'a correção do parecer não entra');
  assert.deepEqual([b.vagas, b.ocupadas, b.pareceres, b.devolucao_dias, b.devolvidos], [8, 4, 1, 5.5, 2], 'versão de 60 dias conta; rascunho não');
  assert.deepEqual(d.orientadores.devolucao, {dias: 4, versoes: 3}, 'média por versão: (1 + 1 + 10) / 3');
  assert.equal(d.orientadores.itens[0].nome, 'Renato Vasques', 'parecer mais antigo primeiro no empate');
 });

 await check('083: sem prazos.gerenciar e banca.gerenciar, esses blocos saem null e o resto continua', () => {
  const x = visao(coordSemPrazos, campaign);
  assert.deepEqual(x.acesso, {bancas: false, prazos: false});
  assert.equal(x.prazos, null); assert.equal(x.atencao.entregas_48h, null); assert.equal(x.atencao.atrasados, null);
  assert.equal(x.atencao.bancas_incompletas, null); assert.equal(x.bancas_semana, null);
  assert.equal(x.etapas.total, 8); assert.equal(x.atencao.sem_envio.n, 2); assert.equal(x.orientadores.n, 2);
 });

 await check('083: bloqueio de banca.gerenciar num projeto (conflito) esconde só aquela banca', () => {
  const x = visao(coordConflito, campaign);
  assert.equal(x.acesso.bancas, true);
  assert.equal(x.atencao.bancas_incompletas.n, 0);
  assert.deepEqual(x.bancas_semana.itens.map(b => b.aluno), ['Yasmin Prado']);
 });

 await check('083: campanha sem trabalhos — tudo zerado, listas vazias', () => {
  const x = visao(coord, empty);
  assert.equal(x.etapas.total, 0); assert.equal(x.atencao.sem_envio.n, 0); assert.deepEqual(x.atencao.sem_envio.nomes, []);
  assert.equal(x.bancas_semana.n, 0); assert.deepEqual(x.prazos, []); assert.equal(x.orientadores.n, 0);
  assert.deepEqual(x.orientadores.devolucao, {dias: null, versoes: 0});
 });

 // ───── 108: o Início do orientador ─────
 const MEU = 'sgtca.minha_devolucao_orientador';
 const meu = who => json(who, `SELECT ${MEU}()`);
 await check('108: só a API executa minha_devolucao_orientador; a interna não é executável', () => {
  for (const role of ['public', 'anon', 'authenticated', 'service_role', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'${MEU}()','EXECUTE')`), 'f', role);
  }
  assert.equal(query(`SELECT has_function_privilege('sgtca_api','${MEU}()','EXECUTE')`), 't');
  for (const role of ['public', 'anon', 'authenticated', 'service_role', 'sgtca_api']) {
   assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca._devolucao_campanha_108(uuid)','EXECUTE')`), 'f', role);
  }
  denied(rt(A, `SELECT * FROM sgtca._devolucao_campanha_108(${lit(campaign)})`), /permission denied/);
  for (const role of ['authenticated', 'anon']) denied(`BEGIN;SET LOCAL ROLE ${role};SELECT ${MEU}();COMMIT;`, /permission denied/);
 });

 await check('108: negados — aluno, secretaria, conta inativa e chamada sem ator', () => {
  denied(rt(s[0], `SELECT ${MEU}()`), /SGTCA_ACESSO_NEGADO/);
  denied(rt(sec, `SELECT ${MEU}()`), /SGTCA_ACESSO_NEGADO/);
  denied(rt(coordInativa, `SELECT ${MEU}()`), /SGTCA_/);
  denied(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT ${MEU}();COMMIT;`, /SGTCA_ATOR/);
 });

 await check('108: o orientador vê só o próprio número; nada de média geral, nomes, ids ou e-mails', () => {
  const antes = eventos();
  const a = meu(A), b = meu(B);
  assert.equal(eventos(), antes, 'a consulta não grava evento');
  assert.deepEqual(a, {campanha: {nome: 'Campanha TCA 2026', estado: 'aberta'}, dias: 1, versoes: 1});
  assert.deepEqual(b, {campanha: {nome: 'Campanha TCA 2026', estado: 'aberta'}, dias: 5.5, versoes: 2}, 'versão de 60 dias conta; rascunho não');
  for (const [quem, x] of [[A, a], [B, b]]) {
   const texto = JSON.stringify(x);
   assert.doesNotMatch(texto, /[0-9a-f]{8}-[0-9a-f]{4}-/i, 'sem id'); assert.doesNotMatch(texto, /@/, 'sem e-mail');
   for (const nome of ['Renato', 'Helena', 'Otávio', 'Darlene']) assert.ok(!texto.includes(nome), quem + ': ' + nome);
  }
 });

 await check('108: o parecer de um terceiro muda a média geral da coordenação e não muda o número de A nem de B', () => {
  parecer(v5, especialista, -7); // 3 dias
  assert.deepEqual([meu(A).dias, meu(A).versoes, meu(B).dias, meu(B).versoes], [1, 1, 5.5, 2]);
  assert.deepEqual(visao(coord, campaign).orientadores.devolucao, {dias: 3.8, versoes: 4}, '(1 + 1 + 10 + 3) / 4 = 3,75');
  // Quem publicou sem oferta nem orientando na campanha não tem campanha corrente.
  assert.deepEqual(meu(especialista), {campanha: null});
 });

 await check('108: professor sem campanha recebe campanha nula; orientador sem parecer publicado recebe 0 versões', () => {
  const novo = person('professor', 'professor_orientador', 'Professor Novo');
  assert.deepEqual(meu(novo), {campanha: null});
  query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas,area_interesse)
   VALUES(${lit(randomUUID())},${lit(empty)},${lit(stage)},${lit(novo)},'Professor Novo',5,0,'Física')`);
  assert.deepEqual(meu(novo), {campanha: {nome: 'Campanha vazia', estado: 'aberta'}, dias: null, versoes: 0});
 });

 await check('108: custo — uma consulta barata (campanha com 400 versões com parecer)', () => {
  // Carga sintética: 400 versões com parecer publicado de A em p1 (numeradas a partir de 100), só para medir.
  query(`SET session_replication_role=replica;
   INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
   SELECT g.id,${lit(p[1])},100+g.n,'carga.pdf','application/pdf',32,encode(sha256(g.id::text::bytea),'hex'),${lit(p[1])}||'/'||g.id||'/original.pdf','quarentena',${lit(s[1])}
   FROM (SELECT gen_random_uuid() AS id, n FROM generate_series(1,400) n) g;
   UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado',criado_em=clock_timestamp()-interval '90 days' WHERE id_projeto=${lit(p[1])} AND numero_versao>100;
   INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,corrigida_em,publicada_em,numero_revisao,versao_controle)
   SELECT gen_random_uuid(),v.id,${lit(A)},'Parecer de carga',true,v.criado_em+interval '2 days',v.criado_em+interval '2 days',1,1
   FROM public.versoes_projeto v WHERE v.id_projeto=${lit(p[1])} AND v.numero_versao>100;`);
  const tempo = sql => Number(value(A, `SELECT set_config('f4h.t0',clock_timestamp()::text,true);${sql};SELECT round(extract(epoch FROM clock_timestamp()-current_setting('f4h.t0')::timestamptz)*1000,1)`));
  tempo(`SELECT ${MEU}()`); // a primeira chamada da conexão inclui o planejamento
  const msOrientador = tempo(`SELECT ${MEU}()`);
  const msVisao = Number(value(coord, `SELECT set_config('f4h.t0',clock_timestamp()::text,true);SELECT ${FN}(${lit(campaign)});SELECT round(extract(epoch FROM clock_timestamp()-current_setting('f4h.t0')::timestamptz)*1000,1)`));
  report.custo = {versoes_com_parecer: 404, do_orientador: 401, ms_minha_devolucao: msOrientador, ms_visao_geral: msVisao};
  console.log('custo', JSON.stringify(report.custo));
  assert.ok(msOrientador < 500, String(msOrientador));
  assert.equal(meu(A).versoes, 401);
  assert.equal(visao(coord, campaign).orientadores.devolucao.versoes, 404);
 });

 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'coordination-overview-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
