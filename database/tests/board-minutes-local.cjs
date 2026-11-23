'use strict';
// Harness SQL sintético isolado para a migração 103 (F4-C: ata da banca sob demanda, em Relatórios).
// Aplica baseline + todas as migrações em um banco temporário de um PostgreSQL 16 DESCARTÁVEL. Sem dotenv, sem serviço
// remoto, sem dados reais. Conexão por psql: F4C_PG_HOST (padrão 127.0.0.1), F4C_PG_PORT (padrão 55403), F4C_PG_USER
// (padrão sgtca_local). O banco criado tem nome sgtca_test_<hex> e é apagado ao final.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID, randomBytes} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const host = process.env.F4C_PG_HOST || '127.0.0.1', port = process.env.F4C_PG_PORT || '55403', user = process.env.F4C_PG_USER || 'sgtca_local';
if (!/^554\d\d$/.test(port)) throw new Error('Use uma porta 554xx de um PostgreSQL descartável.');
const MIGRATION = '202611220103_board_minutes.sql';
const report = {database, checks: []};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const json = v => lit(JSON.stringify(v)) + '::jsonb';
function raw(sql, db = database) {
 const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
 const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-U', user, '-d', db],
  {input: sql, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, timeout: 120000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql}; COMMIT;`;
const val = (actor, sql) => query(api(actor, sql)).split(/\r?\n/).at(-1);
const j = s => JSON.parse(s);
function denied(actor, sql, marker = /SGTCA_ACESSO_NEGADO/) {
 const r = raw(api(actor, sql)); assert.notEqual(r.code, 0, 'esperava erro em: ' + sql); assert.match(r.err, marker, r.err);
}
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const applyMigration = file => {
 const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
 // 070: os ensaios antigos usam contas de equipe sem sessão aal2 (mesma regra do local-test-client).
 query(source.includes('CREATE TABLE sgtca.configuracao_seguranca') ? source + '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;' : source);
};
function person(nome, role, inst, escopo = null) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)});` +
  (inst ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao)
   VALUES(${lit(id)},${lit(inst)},${lit(escopo ? escopo[0] : 'global')},${escopo ? lit(escopo[1]) : 'NULL'},'Atribuição sintética F4-C');` : ''));
 return id;
}
const definition = {nome: 'Modelo sintético F4-C', criterios: [{nome: 'Clareza', nota_maxima: 10, peso: 1}, {nome: 'Método', nota_maxima: 10, peso: 1}],
 equacao_avaliador: '(c1 + c2) / 2', equacao_final: 'media(orientador;especialista;terceiro)', casas_decimais: 1, arredondamento: 'proximo', nota_maxima: 10};

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 try {
  query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
  query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
  query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
  const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(migrations.includes(MIGRATION));
  for (const file of migrations) applyMigration(file);

  // Estrutura sintética: ciclo 1 com campanhas A e B. Uma turma.
  const unit = randomUUID(), stage = randomUUID(), cy1 = randomUUID(), t1 = randomUUID(), cA = randomUUID(), cB = randomUUID();
  const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
  query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F4C'))},'Unidade F4-C');
   INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
   INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cy1)},${lit(code('C1'))},'Ciclo F4-C','2026-01-01','2027-12-31');
   INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(t1)},${lit(cy1)},${lit(stage)},'T1','3º A');
   INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
    (${lit(cA)},${lit(cy1)},${lit(code('A'))},'Campanha A','aberta',clock_timestamp()-interval '30 days',clock_timestamp()+interval '30 days'),
    (${lit(cB)},${lit(cy1)},${lit(code('B'))},'Campanha B','aberta',clock_timestamp()-interval '30 days',clock_timestamp()+interval '30 days');`);
  const coordGlobal = person('Coordenação Geral', 'admin', 'coordenacao');
  const coordA = person('Coordenação da Campanha A', 'professor', 'coordenacao', ['campanha', cA]);
  const coordB = person('Coordenação da Campanha B', 'professor', 'coordenacao', ['campanha', cB]);
  const secretaria = person('Secretaria Fictícia', 'admin', 'secretaria');
  const orient = person('Orientadora Fictícia', 'professor', 'professor_orientador');
  const esp = person('Especialista Fictícia', 'avaliador', 'avaliador'), ter = person('Terceiro Fictício', 'avaliador', 'avaliador');
  const modelId = j(val(coordGlobal, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition)},'Modelo base sintético justificado')`)).id;
  const offer = {[cA]: randomUUID(), [cB]: randomUUID()};
  for (const camp of [cA, cB]) query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas,area_interesse)
    VALUES(${lit(offer[camp])},${lit(camp)},${lit(stage)},${lit(orient)},'Orientadora Fictícia',9,0,'História');
    INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(camp)},${lit(t1)});`);
  function enroll(nome, camp, tema) {
   const student = person(nome, 'aluno', 'aluno');
   query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(student)},${lit(t1)},clock_timestamp()-interval '90 days')`);
   const project = j(val(student, `SELECT sgtca.inscrever_em_campanha(${lit(camp)},${lit(offer[camp])},${lit(randomUUID())})`)).id_projeto;
   query(`SET session_replication_role=replica; UPDATE public.projetos_tca SET status='em_producao',tema_proposto=${lit(tema)} WHERE id=${lit(project)};`);
   return {student, project};
  }
  function board(f, {send = true} = {}) {
   query(api(coordGlobal, `SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(esp)},${lit(ter)})`));
   f.board = query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`);
   query(`SET session_replication_role=replica; UPDATE sgtca.bancas_projeto SET agenda_versao=1,agenda_inicio=timestamptz '2026-11-20 14:00-03',
    agenda_fim=timestamptz '2026-11-20 15:00-03',agenda_local='Sala 3',agenda_formato='presencial' WHERE id=${lit(f.board)}`);
   if (!send) return;
   const version = randomUUID();
   query(`SET session_replication_role=replica; INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
    VALUES(${lit(version)},${lit(f.project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(f.project + '/' + version + '/original.pdf')},'quarentena',${lit(f.student)});
    UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(version)};`);
   query(api(orient, `SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(version)})`));
   query(api(coordGlobal, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(f.board)},${lit(modelId)},0,'Aplicação sintética justificada')`));
   query(api(coordGlobal, `SELECT estado FROM sgtca.publicar_rubrica_banca(${lit(f.board)},1,'Publicação sintética justificada')`));
   query(api(coordGlobal, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,false,NULL,NULL,'Leitura sintética justificada')`));
   query(api(coordGlobal, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,true,clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour','Avaliação sintética justificada')`));
  }
  const evaluate = (f, who, n1, n2) => {
   query(api(who, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(randomUUID())},0,'Parecer sintético SEGREDO',${json([{ordem: 1, nota: n1, comentario: 'Comentário SEGREDO'}, {ordem: 2, nota: n2}])})`));
   query(api(who, `SELECT sgtca.confirmar_avaliacao_banca(${lit(f.board)},${lit(randomUUID())},1)`));
  };
  const ata = (who, camp, project) => j(val(who, `SELECT sgtca.gerar_ata_banca(${lit(camp)},${lit(project)})`));
  const search = (who, camp, q) => j(val(who, `SELECT sgtca.buscar_atas_banca(${lit(camp)},${lit(q)})`));
  const events = () => Number(query("SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='relatorio.ata_banca_gerada'"));

  const pronta = enroll('Beatriz Pronta', cA, 'Tema sintético sobre a água do rio');
  const pendente = enroll('Caio Pendente', cA, 'Tema sintético sobre feiras livres');
  const semBanca = enroll('Diana Sem Banca', cA, 'Tema sintético sobre bibliotecas');
  const preparada = enroll('Eduardo Preparada', cA, 'Tema sintético sobre o bairro');
  const outra = enroll('Fábio Outra Campanha', cB, 'Tema sintético de outra campanha');
  board(pronta); board(pendente); board(preparada, {send: false}); board(outra);
  evaluate(pronta, orient, 8, 6); evaluate(pronta, esp, 9, 9);
  query(api(coordGlobal, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(pronta.board)},'terceiro','registrar','impedido','Impedimento sintético justificado')`));
  evaluate(pendente, orient, 7, 7);
  evaluate(outra, orient, 10, 10); evaluate(outra, esp, 10, 10); evaluate(outra, ter, 10, 10);

  await check('grants: só sgtca_api executa as RPCs; auxiliar sem grant; dono sgtca_owner; search_path fixo', () => {
   for (const f of ['sgtca.buscar_atas_banca(uuid,text)', 'sgtca.gerar_ata_banca(uuid,uuid)', 'sgtca._ata_banca_falta_103(uuid,text,jsonb)']) {
    for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
     assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' && !f.includes('_103') ? 't' : 'f', role + ' ' + f);
    assert.match(query(`SELECT pg_get_userbyid(proowner)||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${lit(f)}::regprocedure`), /^sgtca_owner\|search_path=pg_catalog, pg_temp$/);
   }
  });

  await check('ata pronta: dados da agenda, aluno, tema, orientador, três membros com nota/ausência, nota final, situação; sem critérios nem pareceres', () => {
   const before = events();
   const a = ata(coordGlobal, cA, pronta.project);
   assert.equal(a.pronta, true);
   assert.equal(a.aluno, 'Beatriz Pronta'); assert.equal(a.tema, 'Tema sintético sobre a água do rio'); assert.equal(a.orientador, 'Orientadora Fictícia');
   assert.equal(a.agenda.local, 'Sala 3'); assert.equal(a.agenda.formato, 'presencial'); assert.equal(new Date(a.agenda.inicio).toISOString(), '2026-11-20T17:00:00.000Z');
   assert.deepEqual(a.membros.map(m => [m.posicao, m.nome, m.estado, m.nota]),
    [['orientador', 'Orientadora Fictícia', 'confirmada', 7], ['especialista', 'Especialista Fictícia', 'confirmada', 9], ['terceiro', 'Terceiro Fictício', 'impedido', null]]);
   assert.equal(a.nota_final, 8); assert.equal(a.nota_maxima, 10); assert.equal(a.casas_decimais, 1);
   assert.equal(a.situacao, 'nao_registrada'); assert.equal(a.campanha.nome, 'Campanha A');
   const text = JSON.stringify(a);
   assert.doesNotMatch(text, /SEGREDO|parecer|comentario|criterios|"notas"/);
   assert.equal(events(), before + 1);
   const ev = j(query(`SELECT jsonb_build_object('recurso',recurso,'id',id_recurso,'ator',id_ator,'meta',metadados) FROM sgtca.eventos_auditoria WHERE acao='relatorio.ata_banca_gerada' ORDER BY ocorrido_em DESC LIMIT 1`));
   assert.deepEqual(ev, {recurso: 'banca', id: pronta.board, ator: coordGlobal, meta: {}});
  });

  await check('situação: aprovação registrada aparece como "aprovado"; reprovação aparece como "reprovado"', () => {
   query(`SET session_replication_role=replica; INSERT INTO sgtca.conclusoes_projeto(id_projeto,id_banca,aprovacao_registrada_em,aprovacao_registrada_por,motivo_aprovacao)
    VALUES(${lit(pronta.project)},${lit(pronta.board)},clock_timestamp(),${lit(coordGlobal)},'Aprovação sintética justificada')`);
   assert.equal(ata(coordGlobal, cA, pronta.project).situacao, 'aprovado');
   query(`SET session_replication_role=replica; DELETE FROM sgtca.conclusoes_projeto WHERE id_projeto=${lit(pronta.project)};
    INSERT INTO sgtca.resultados_banca(id_banca,situacao,situacao_motivo,situacao_em,situacao_por) VALUES(${lit(outra.board)},'reprovado','Motivo sintético justificado',clock_timestamp(),${lit(coordGlobal)})
    ON CONFLICT (id_banca) DO UPDATE SET situacao='reprovado',situacao_motivo='Motivo sintético justificado',situacao_em=clock_timestamp()`);
   assert.equal(ata(coordGlobal, cB, outra.project).situacao, 'reprovado');
  });

  await check('sem resultado: diz o que falta, com contagens e sem nomes, e não grava evento', () => {
   const before = events();
   assert.deepEqual(ata(coordGlobal, cA, pendente.project), {pronta: false, falta: 'avaliacoes_pendentes', presentes: 3, confirmadas: 1});
   assert.deepEqual(ata(coordGlobal, cA, semBanca.project), {pronta: false, falta: 'sem_banca', presentes: null, confirmadas: null});
   assert.deepEqual(ata(coordGlobal, cA, preparada.project), {pronta: false, falta: 'banca_nao_enviada', presentes: null, confirmadas: null});
   assert.equal(events(), before);
  });

  await check('escopo: coordenação da campanha A gera da A; não gera da B nem pede projeto da B pela A; secretaria e orientadora recusadas', () => {
   assert.equal(ata(coordA, cA, pronta.project).pronta, true);
   denied(coordA, `SELECT sgtca.gerar_ata_banca(${lit(cB)},${lit(outra.project)})`);
   denied(coordA, `SELECT sgtca.gerar_ata_banca(${lit(cA)},${lit(outra.project)})`, /ATA_PROJETO_NAO_ENCONTRADO/);
   denied(coordB, `SELECT sgtca.gerar_ata_banca(${lit(cA)},${lit(pronta.project)})`);
   assert.equal(ata(coordB, cB, outra.project).pronta, true);
   denied(secretaria, `SELECT sgtca.gerar_ata_banca(${lit(cA)},${lit(pronta.project)})`);
   denied(orient, `SELECT sgtca.gerar_ata_banca(${lit(cA)},${lit(pronta.project)})`);
   denied(esp, `SELECT sgtca.buscar_atas_banca(${lit(cA)},'beatriz')`);
   denied(coordGlobal, `SELECT sgtca.gerar_ata_banca(${lit(cA)},NULL)`, /ATA_ENTRADA_INVALIDA/);
  });

  await check('bloqueio de banca.gerenciar na banca vale para a ata e some da busca', () => {
   query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo,criado_por)
    VALUES(${lit(coordA)},'banca.gerenciar','banca',${lit(pronta.board)},'Bloqueio sintético justificado',${lit(coordGlobal)})`);
   denied(coordA, `SELECT sgtca.gerar_ata_banca(${lit(cA)},${lit(pronta.project)})`);
   assert.deepEqual(search(coordA, cA, 'beatriz').itens, []);
   assert.equal(search(coordGlobal, cA, 'beatriz').itens.length, 1);
  });

  await check('busca: nome ou tema, sem acento, só da campanha pedida, detalhe com o estado; texto curto recusado; nada gravado', () => {
   const before = Number(query('SELECT count(*) FROM sgtca.eventos_auditoria'));
   const r = search(coordGlobal, cA, 'tema sintetico');
   assert.deepEqual(r.itens.map(i => i.rotulo), ['Beatriz Pronta', 'Caio Pendente', 'Diana Sem Banca', 'Eduardo Preparada']);
   assert.deepEqual(r.itens.map(i => i.detalhe.split(' · ').at(-1)), ['ata disponível', 'resultado pendente', 'sem banca', 'banca ainda não enviada']);
   assert.equal(r.itens[0].id, pronta.project); assert.equal(r.mais, false);
   assert.deepEqual(search(coordGlobal, cA, 'FABIO').itens, []);
   assert.deepEqual(search(coordGlobal, cB, 'fabio').itens.map(i => i.rotulo), ['Fábio Outra Campanha']);
   denied(coordGlobal, `SELECT sgtca.buscar_atas_banca(${lit(cA)},'a')`, /BUSCA_TEXTO_INVALIDO/);
   assert.equal(Number(query('SELECT count(*) FROM sgtca.eventos_auditoria')), before);
  });
  await check('F4-R2 (109, M-3): trabalho sem tema: a busca mostra o estado (sem detalhe NULL) e a ata sai com tema vazio', () => {
   const semTema = enroll('Gil Sem Tema', cA, null);
   assert.deepEqual(search(coordGlobal, cA, 'gil sem').itens.map(i => [i.rotulo, i.detalhe]), [['Gil Sem Tema', 'sem banca']]);
   board(semTema); evaluate(semTema, orient, 7, 8); evaluate(semTema, esp, 8, 8); evaluate(semTema, ter, 9, 9);
   assert.deepEqual(search(coordGlobal, cA, 'gil sem').itens.map(i => i.detalhe), ['ata disponível']);
   const before = events();
   const a = ata(coordGlobal, cA, semTema.project);
   assert.equal(a.pronta, true); assert.equal(a.tema, null); assert.equal(a.aluno, 'Gil Sem Tema');
   assert.equal(events(), before + 1);
  });
  console.log(JSON.stringify({...report, ok: true}, null, 1));
 } finally {
  query('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE);', 'postgres');
 }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
