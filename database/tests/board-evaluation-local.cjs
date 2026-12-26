'use strict';
// Harness SQL sintético isolado para a migração 053 (J03/S1+S2: avaliação por membro de banca, janela e confirmação).
// Aplica baseline + todas as migrações em um banco temporário local. Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const report = {database, scope: 'synthetic-local-postgresql-board-evaluation', checks: [], migrations: [], limitations: [
 'Dados sintéticos; sem Auth/Storage remotos. Não cobre cálculo de nota final, resultado nem publicação (S3/S4, aguardam regras da escola).'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker);}
const api = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql}; COMMIT;`;
const val = (actor, sql) => query(api(actor, sql)).split(/\r?\n/).at(-1);
const json = v => lit(JSON.stringify(v)) + '::jsonb';
const j = s => JSON.parse(s);
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}

const sample = [{ordem: 1, nome: 'Clareza', peso: 2.5}, {ordem: 2, nome: 'Metodologia', descricao: 'Método utilizado', peso: 3.25}];
const definition = (extra = {}) => ({nome: 'Modelo sintético', criterios: [{nome: 'Clareza', nota_maxima: 10, peso: 2.5},
  {nome: 'Metodologia', descricao: 'Método utilizado', nota_maxima: 5, peso: 3.25}],
 equacao_avaliador: '(c1*2,5 + c2*2*3,25)/(2,5+3,25)', equacao_final: 'media(orientador;especialista;terceiro)',
 casas_decimais: 1, arredondamento: 'proximo', nota_maxima: 10, ...extra});
let modelId = null;
function fixture({model = true, publish = true, release = true, windowSql = ["clock_timestamp()-interval '1 hour'", "clock_timestamp()+interval '1 hour'"]} = {}) {
 const f = Object.fromEntries(['student', 'professor', 'specialist', 'third', 'coordinator', 'outsider', 'project', 'version'].map(k => [k, randomUUID()]));
 for (const [key, role, inst] of [['student', 'aluno', 'aluno'], ['professor', 'professor', 'professor_orientador'], ['specialist', 'avaliador', 'avaliador'],
   ['third', 'avaliador', 'avaliador'], ['coordinator', 'admin', 'coordenacao'], ['outsider', 'avaliador', 'avaliador']]) {
  query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(f[key])},'Pessoa sintética',${lit(f[key] + '@example.test')},${lit(role)});
   INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(f[key])},${lit(inst)},'Atribuição sintética para teste');`);
 }
 query(`SET session_replication_role=replica;INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Projeto sintético','em_producao');
  INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
  VALUES(${lit(f.version)},${lit(f.project)},1,'teste.pdf','application/pdf',32,'${'a'.repeat(64)}',${lit(f.project + '/' + f.version + '/original.pdf')},'quarentena',${lit(f.student)});
  UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(f.version)};`);
 query(api(f.coordinator, `SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)})`));
 f.board = query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`);
 query(api(f.professor, `SELECT id FROM sgtca.enviar_banca_com_versao(${lit(f.project)},${lit(f.version)})`));
 if (publish) {
  if (model) query(api(f.coordinator, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(f.board)},${lit(modelId)},0,'Aplicação sintética justificada')`));
  else query(api(f.coordinator, `SELECT estado FROM sgtca.configurar_rubrica_banca(${lit(f.board)},0,${json(sample)},'Configuração sintética justificada')`));
  query(api(f.coordinator, `SELECT estado FROM sgtca.publicar_rubrica_banca(${lit(f.board)},1,'Publicação sintética justificada')`));
 }
 if (release) query(api(f.coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,false,NULL,NULL,'Leitura sintética justificada')`));
 if (release) query(api(f.coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,true,${windowSql[0]},${windowSql[1]},'Avaliação sintética justificada')`));
 return f;
}
// Agenda da banca (sem passar pelas regras de agenda): null, futuro ou hoje (São Paulo).
const TODAY = "(date_trunc('day',clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')+interval '23 hours') AT TIME ZONE 'America/Sao_Paulo'";
const setDay = (f, when = TODAY) => query(`SET session_replication_role=replica; UPDATE sgtca.bancas_projeto SET agenda_versao=${when ? 1 : 0},agenda_inicio=${when || 'NULL'},agenda_fim=${when ? `(${when})+interval '1 hour'` : 'NULL'},agenda_local=${when ? "'Sala 1'" : 'NULL'},agenda_formato=${when ? "'presencial'" : 'NULL'} WHERE id=${lit(f.board)}`);
const notes = (n1 = 8, n2 = 4.5) => [{ordem: 1, nota: n1, comentario: 'Bom'}, {ordem: 2, nota: n2}];
const save = (f, who, ver, notas = notes(), req = randomUUID(), parecer = 'Parecer sintético') =>
 api(who, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(req)},${ver},${lit(parecer)},${json(notas)})`);
const confirm = (f, who, ver, req = randomUUID()) => api(who, `SELECT sgtca.confirmar_avaliacao_banca(${lit(f.board)},${lit(req)},${ver})`);
const mine = (f, who) => api(who, `SELECT sgtca.consultar_minha_avaliacao_banca(${lit(f.board)})`);
const progress = (f, who) => api(who, `SELECT sgtca.consultar_andamento_avaliacoes_banca(${lit(f.board)})`);
const control = (f, action, who = f.coordinator) => api(who, `SELECT sgtca.controlar_janela_avaliacao_banca(${lit(f.board)},${lit(action)},'Motivo sintético justificado')`);

async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611040053_board_evaluation_foundation.sql'));
 for (const file of migrations) {
  report.stage = file;
  if (file.startsWith('202610060038')) {
   // Mesma fixture legada exigida pela cadeia 038+ (campanha/etapa legadas) quando existirem usuários prévios não é necessária aqui.
  }
  const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");
 { const boot = randomUUID();
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(boot)},'Coordenação base',${lit(boot + '@example.test')},'admin');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(boot)},'coordenacao','Atribuição sintética para teste');`);
   modelId = j(val(boot, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition())},'Modelo base sintético justificado')`)).id; }

 await check('gate: sem escala, sem liberação e sem rubrica a avaliação é recusada em ordem previsível', () => {
  const f = fixture({publish: false, release: false});
  denied(mine(f, f.specialist), /BANCA_LEITURA_NAO_LIBERADA/);
  query(api(f.coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(f.board)},true,false,NULL,NULL,'Leitura sintética justificada')`));
  denied(mine(f, f.specialist), /BANCA_AVALIACAO_NAO_LIBERADA/);
  const g = fixture({model: false});
  denied(mine(g, g.specialist), /BANCA_MODELO_NAO_DEFINIDO/);
 });

 await check('modelo: teste sem salvar, validação de equação/escala, versões imutáveis e aplicação travada', () => {
  const test = (def, casos = []) => j(val(f0.coordinator, `SELECT sgtca.testar_modelo_avaliacao(${json(def)},${json(casos)})`));
  const f0 = fixture({publish: false, release: false});
  for (const [extra, code] of [[{equacao_avaliador: 'c1+c3'}, 'EQUACAO_VARIAVEL_DESCONHECIDA'], [{equacao_avaliador: 'c1+c2'}, 'MODELO_EQUACAO_AVALIADOR_FORA_DA_ESCALA'],
    [{equacao_avaliador: 'c1/c2'}, 'MODELO_EQUACAO_AVALIADOR_INDEFINIDA'], [{equacao_avaliador: '(c1*2'}, 'EQUACAO_INVALIDA_PARENTESES'],
    [{equacao_final: 'orientador+especialista'}, 'MODELO_EQUACAO_FINAL_AUSENCIA'], [{equacao_final: 'media(orientador;especialista;terceiro)*2'}, 'MODELO_EQUACAO_FINAL_FORA_DA_ESCALA'], [{casas_decimais: 3}, 'MODELO_ESCALA_INVALIDA'],
    [{criterios: [{nome: 'A', nota_maxima: 0}]}, 'MODELO_CRITERIOS_INVALIDOS'], [{arredondamento: 'banqueiro'}, 'MODELO_ESCALA_INVALIDA']]) {
   const r = test(definition(extra)); assert.equal(r.valido, false); assert.equal(r.erro.codigo, code);
  }
  const ok = test(definition(), [{orientador: {c1: 8, c2: 4}}, {orientador: {c1: 10, c2: 5}, especialista: {c1: 6, c2: 3}, terceiro: {c1: 7, c2: 2.5}},
   {orientador: {c1: 11, c2: 1}}]);
  assert.equal(ok.valido, true);
  assert.equal(ok.casos[0].avaliadores.orientador, 8); assert.equal(ok.casos[0].nota_final, null);
  assert.equal(ok.casos[1].nota_final, 7.3); assert.deepEqual(ok.casos[1].avaliadores, {orientador: 10, especialista: 6, terceiro: 5.9}); assert.equal(ok.casos[2].erro.codigo, 'MODELO_CASO_NOTA_INVALIDA');
  assert.equal(query('SELECT count(*) FROM sgtca.modelos_avaliacao'), '1', 'testar não salva');
  const cut = test(definition({arredondamento: 'baixo'}), [{orientador: {c1: 8, c2: 4.5}}, {orientador: {c1: 8, c2: 4.55}}]);
  assert.equal(cut.casos[0].avaliadores.orientador, 8.5, 'sem arredondamento corta a casa extra (8,565 -> 8,5)');
  assert.equal(ok.casos[0].avaliadores.orientador, 8);
  // Revisão independente 06/11: amostragem pega fora da escala e divisão por zero no meio da faixa; ausências no final.
  for (const [extra, code] of [[{equacao_avaliador: 'c1*(10-c1)/2'}, 'MODELO_EQUACAO_AVALIADOR_FORA_DA_ESCALA'],
    [{equacao_avaliador: 'c1*(c1-10)/10+c2'}, 'MODELO_EQUACAO_AVALIADOR_FORA_DA_ESCALA'],
    [{equacao_avaliador: '(c1-5)*(c1-5)/((c1-5)*(c1-5))*10+c2*0'}, 'MODELO_EQUACAO_AVALIADOR_INDEFINIDA'],
    [{equacao_final: '(orientador*2 + especialista + terceiro) / 4'}, 'MODELO_EQUACAO_FINAL_AUSENCIA'],
    [{equacao_final: 'media(orientador;especialista;terceiro)*(10-media(orientador;especialista;terceiro))/2'}, 'MODELO_EQUACAO_FINAL_FORA_DA_ESCALA'],
    [{equacao_final: 'mediap(orientador;2;especialista)'}, 'EQUACAO_INVALIDA_ARGUMENTOS']]) {
   const r = test(definition(extra)); assert.equal(r.valido, false, JSON.stringify(extra)); assert.equal(r.erro.codigo, code, JSON.stringify(extra));
  }
  // Truncamento sem perder um passo: 7/3+7/3+7/3 = 7,0 (não 6,9); pesos como variáveis p1..pN; mediap/mediana ignoram ausente.
  const exact = test(definition({arredondamento: 'baixo', equacao_avaliador: 'c1/3+c1/3+c1/3+c2*0',
   equacao_final: 'mediap(orientador;1;especialista;1;terceiro;1)'}), [{orientador: {c1: 7, c2: 3.5}, especialista: {c1: 7, c2: 3.5}, terceiro: {c1: 7, c2: 3.5}}]);
  assert.equal(exact.valido, true, JSON.stringify(exact.erro)); assert.equal(exact.casos[0].nota_final, 7); assert.equal(exact.casos[0].avaliadores.orientador, 7);
  const weighted = test(definition({equacao_avaliador: '(c1*p1 + c2*2*p2)/(p1+p2)'}), [{orientador: {c1: 10, c2: 0}}]);
  assert.equal(weighted.casos[0].avaliadores.orientador, 4.3, 'peso 2,5 e 3,25 vindos de p1/p2: 25/5,75 = 4,34 -> 4,3');
  for (const eq of ['mediap(orientador;2;especialista;1;terceiro;1)', 'mediana(orientador;especialista;terceiro)']) {
   const r = test(definition({equacao_final: eq}), [{orientador: {c1: 10, c2: 5}, especialista: {c1: 6, c2: 3}, terceiro: {c1: 7, c2: 2.5}}]);
   assert.equal(r.valido, true, eq);
  }
  // ponto não amostrado: o cálculo seguro devolve NULL (avaliador não confirma; resultado não quebra)
  const tricky = query(`SELECT sgtca._validar_definicao_modelo(${json(definition({casas_decimais: 2, equacao_avaliador: '(c1-4,37)/(c1-4,37)*5+c2*0'}))})`);
  assert.equal(query(`SELECT sgtca._nota_avaliador_segura(${lit(tricky)}::jsonb,'{"c1":4.37,"c2":1}'::jsonb) IS NULL`), 't');
  assert.equal(query(`SELECT sgtca._nota_avaliador_segura(${lit(tricky)}::jsonb,'{"c1":4.38,"c2":1}'::jsonb)=5`), 't');
  assert.equal(query(`SELECT sgtca._nota_final_segura(${lit(tricky)}::jsonb,'{"orientador":null,"especialista":null,"terceiro":null}'::jsonb) IS NULL`), 't');
  denied(api(f0.outsider, `SELECT sgtca.testar_modelo_avaliacao(${json(definition())},'[]'::jsonb)`), /SGTCA_ACESSO_NEGADO/);
  denied(api(f0.professor, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition())},'Motivo sintético justificado')`), /SGTCA_ACESSO_NEGADO/);
  denied(api(f0.coordinator, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition({equacao_avaliador: 'c1+c2'}))},'Motivo sintético justificado')`), /MODELO_EQUACAO_AVALIADOR_FORA_DA_ESCALA/);
  const v1 = j(val(f0.coordinator, `SELECT sgtca.salvar_modelo_avaliacao(NULL,NULL,${json(definition({nome: 'Modelo versionado'}))},'Motivo sintético justificado')`));
  denied(api(f0.coordinator, `SELECT sgtca.salvar_modelo_avaliacao(${lit(v1.id_familia)},2,${json(definition())},'Motivo sintético justificado')`), /MODELO_VERSAO_DIVERGENTE/);
  const v2 = j(val(f0.coordinator, `SELECT sgtca.salvar_modelo_avaliacao(${lit(v1.id_familia)},1,${json(definition({casas_decimais: 2}))},'Motivo sintético justificado')`));
  assert.equal(v2.versao, 2); assert.equal(v2.casas_decimais, 2);
  assert.equal(query(`SELECT string_agg(versao||':'||substituido,',' ORDER BY versao) FROM sgtca.modelos_avaliacao WHERE id_familia=${lit(v1.id_familia)}`), '1:true,2:false');
  denied(api(f0.coordinator, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(f0.board)},${lit(v1.id)},0,'Aplicação sintética justificada')`), /MODELO_NOT_FOUND|MODELO_NAO_ENCONTRADO/);
  denied(`UPDATE sgtca.modelos_avaliacao SET nome='Outro nome' WHERE id=${lit(v2.id)}`, /MODELO_IMUTAVEL/);
  denied(`DELETE FROM sgtca.modelos_avaliacao WHERE id=${lit(v1.id)}`, /MODELO_IMUTAVEL/);
  const list = j(val(f0.coordinator, `SELECT sgtca.listar_modelos_avaliacao(false)`));
  assert.ok(list.some(m => m.id === v2.id) && !list.some(m => m.id === v1.id));
  // aplicar, trocar a rubrica manualmente invalida a cópia; reaplicar volta a valer; publicar trava.
  query(api(f0.coordinator, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(f0.board)},${lit(v2.id)},0,'Aplicação sintética justificada')`));
  assert.equal(query(`SELECT string_agg(ordem||':'||nota_maxima,',' ORDER BY ordem) FROM sgtca.criterios_rubrica_banca WHERE id_banca=${lit(f0.board)}`), '1:10.00,2:5.00');
  assert.equal(query(`SELECT sgtca._modelo_efetivo_banca(${lit(f0.board)}) IS NOT NULL`), 't');
  query(api(f0.coordinator, `SELECT estado FROM sgtca.configurar_rubrica_banca(${lit(f0.board)},1,${json(sample)},'Configuração manual justificada')`));
  assert.equal(query(`SELECT sgtca._modelo_efetivo_banca(${lit(f0.board)}) IS NULL`), 't');
  query(api(f0.coordinator, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(f0.board)},${lit(modelId)},2,'Reaplicação sintética justificada')`));
  query(api(f0.coordinator, `SELECT estado FROM sgtca.publicar_rubrica_banca(${lit(f0.board)},3,'Publicação sintética justificada')`));
  denied(api(f0.coordinator, `SELECT sgtca.aplicar_modelo_avaliacao_banca(${lit(f0.board)},${lit(modelId)},3,'Aplicação sintética justificada')`), /BANCA_RUBRICA_IMUTAVEL/);
  denied(`UPDATE sgtca.calculo_avaliacao_banca SET casas_decimais=0 WHERE id_banca=${lit(f0.board)}`, /BANCA_MODELO_IMUTAVEL/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='banca.modelo_avaliacao_aplicado' AND id_recurso=${lit(f0.board)}`), '2');
 });

 await check('rascunho: salvar, reler, versão otimista, idempotência e conflito de requisição', () => {
  const f = fixture();
  const empty = j(val(f.specialist, `SELECT sgtca.consultar_minha_avaliacao_banca(${lit(f.board)})`));
  assert.equal(empty.estado, 'nao_iniciada'); assert.equal(empty.versao_controle, 0); assert.equal(empty.nota_maxima, 10); assert.equal(empty.criterios.length, 2);
  assert.deepEqual(empty.criterios.map(c => c.nota_maxima), [10, 5]); assert.equal(empty.nota_calculada, null);
  const req = randomUUID();
  const one = j(val(f.specialist, save(f, f.specialist, 0, notes(), req).replace(/^BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config\([^;]+; /, '').replace(/; COMMIT;$/, '')));
  assert.equal(one.estado, 'rascunho'); assert.equal(one.versao_controle, 1); assert.equal(one.nota_calculada, 8.6); assert.equal(one.notas.length, 2); assert.equal(one.parecer, 'Parecer sintético');
  // repetição idêntica devolve o mesmo resultado sem nova versão
  const again = j(val(f.specialist, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(req)},0,'Parecer sintético',${json(notes())})`));
  assert.equal(again.versao_controle, 1);
  // mesma chave com conteúdo diferente
  denied(save(f, f.specialist, 0, notes(9, 1), req), /AVALIACAO_REQUISICAO_CONFLITANTE/);
  // versão desatualizada
  denied(save(f, f.specialist, 0, notes(7, 3)), /AVALIACAO_VERSAO_DIVERGENTE/);
  const two = j(val(f.specialist, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(randomUUID())},1,NULL,${json(notes(7, 3))})`));
  assert.equal(two.versao_controle, 2); assert.equal(two.parecer, null); assert.equal(two.notas[0].nota, 7);
  assert.equal(query(`SELECT count(*) FROM sgtca.notas_avaliacao_banca WHERE id_banca=${lit(f.board)}`), '2');
 });

 await check('validação de notas: faixa, casas decimais, duplicadas, critério inexistente e campos extras', () => {
  const f = fixture();
  for (const bad of [
   [{ordem: 1, nota: 10.01}], [{ordem: 2, nota: 5.01}], [{ordem: 1, nota: -1}], [{ordem: 1, nota: 5.555}], [{ordem: 1, nota: 5}, {ordem: 1, nota: 6}],
   [{ordem: 3, nota: 5}], [{ordem: 1, nota: 5, extra: 1}], [{ordem: 1, nota: '5'}], [{ordem: 1.5, nota: 5}], [{nota: 5}]
  ]) denied(save(f, f.specialist, 0, bad), /AVALIACAO_NOTA_INVALIDA/);
  denied(api(f.specialist, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(randomUUID())},0,NULL,'{"a":1}'::jsonb)`), /AVALIACAO_ENTRADA_INVALIDA/);
  assert.equal(query(`SELECT count(*) FROM sgtca.avaliacoes_membro_banca WHERE id_banca=${lit(f.board)}`), '0');
  query(save(f, f.specialist, 0, notes(10, 5)));
 });

 await check('confirmação: exige notas de todos os critérios, é idempotente e torna a avaliação imutável', () => {
  const f = fixture();
  denied(confirm(f, f.specialist, 1), /AVALIACAO_NAO_ENCONTRADA/);
  query(save(f, f.specialist, 0, [{ordem: 1, nota: 8}]));
  denied(confirm(f, f.specialist, 1), /AVALIACAO_INCOMPLETA/);
  query(save(f, f.specialist, 1, notes()));
  denied(confirm(f, f.specialist, 1), /AVALIACAO_VERSAO_DIVERGENTE/);
  const req = randomUUID();
  const done = j(val(f.specialist, `SELECT sgtca.confirmar_avaliacao_banca(${lit(f.board)},${lit(req)},2)`));
  assert.equal(done.estado, 'confirmada'); assert.equal(done.versao_controle, 3); assert.ok(done.confirmada_em);
  assert.equal(j(val(f.specialist, `SELECT sgtca.confirmar_avaliacao_banca(${lit(f.board)},${lit(req)},2)`)).versao_controle, 3);
  denied(confirm(f, f.specialist, 3), /AVALIACAO_CONFIRMADA_IMUTAVEL/);
  denied(save(f, f.specialist, 3), /AVALIACAO_CONFIRMADA_IMUTAVEL/);
  denied(`UPDATE sgtca.notas_avaliacao_banca SET nota=1 WHERE id_banca=${lit(f.board)}`, /AVALIACAO_CONFIRMADA_IMUTAVEL/);
  denied(`DELETE FROM sgtca.notas_avaliacao_banca WHERE id_banca=${lit(f.board)}`, /AVALIACAO_CONFIRMADA_IMUTAVEL/);
  denied(`UPDATE sgtca.avaliacoes_membro_banca SET parecer='x' WHERE id_banca=${lit(f.board)}`, /AVALIACAO_CONFIRMADA_IMUTAVEL/);
  denied(`DELETE FROM sgtca.avaliacoes_membro_banca WHERE id_banca=${lit(f.board)}`, /AVALIACAO_IMUTAVEL/);
  denied(`TRUNCATE sgtca.avaliacoes_membro_banca CASCADE`, /AVALIACAO_IMUTAVEL/);
  denied(`UPDATE sgtca.operacoes_avaliacao_banca SET tipo='salvar'`, /AVALIACAO_OPERACAO_IMUTAVEL/);
 });

 await check('membros: orientador, especialista e terceiro avaliam; um não enxerga a avaliação do outro', () => {
  const f = fixture();
  for (const [who, pos, n] of [[f.professor, 'orientador', 9], [f.specialist, 'especialista', 6], [f.third, 'terceiro', 7]]) {
   const r = j(val(who, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(randomUUID())},0,${lit('Parecer ' + pos)},${json(notes(n, n / 2))})`));
   assert.equal(r.notas[0].nota, n);
   const again = j(val(who, `SELECT sgtca.consultar_minha_avaliacao_banca(${lit(f.board)})`));
   assert.equal(again.notas[0].nota, n); assert.equal(again.parecer, 'Parecer ' + pos);
   assert.ok(!JSON.stringify(again).match(/id_membro|id_usuario|posicao/));
  }
  assert.equal(query(`SELECT count(DISTINCT posicao) FROM sgtca.avaliacoes_membro_banca WHERE id_banca=${lit(f.board)}`), '3');
 });

 await check('negações: aluno, estranho, coordenação sem ser membro e papéis sem grant', () => {
  const f = fixture();
  for (const who of [f.student, f.outsider, f.coordinator]) {
   denied(mine(f, who), /BANCA_NAO_AUTORIZADA/);
   denied(save(f, who, 0), /BANCA_NAO_AUTORIZADA/);
  }
  denied(`SELECT sgtca.consultar_minha_avaliacao_banca(${lit(f.board)})`, /SGTCA_ACESSO_NEGADO|ator|permission/i);
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   denied(`SET ROLE ${role}; SELECT sgtca.consultar_minha_avaliacao_banca(${lit(f.board)})`, /permission denied/);
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.avaliacoes_membro_banca`, /permission denied/);
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.notas_avaliacao_banca`, /permission denied/);
  }
  denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT * FROM sgtca.avaliacoes_membro_banca`, /permission denied/);
  denied(api(f.specialist, `SELECT sgtca._autorizar_avaliacao_banca(${lit(f.board)})`), /permission denied/);
  // a mesma banca com o membro de outra banca
  const other = fixture();
  denied(mine(f, other.specialist), /BANCA_NAO_AUTORIZADA/);
  // bloqueio de permissão do projeto
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,criado_por,motivo)
   VALUES(${lit(f.specialist)},'banca.atribuida.acessar','projeto',${lit(f.project)},${lit(f.coordinator)},'Bloqueio sintético deste projeto')`);
  denied(mine(f, f.specialist), /BANCA_NAO_AUTORIZADA/);
  assert.match(val(f.third, `SELECT sgtca.consultar_minha_avaliacao_banca(${lit(f.board)})`), /nao_iniciada/);
 });

 await check('janela: relógio do servidor (antes/depois), suspensão, encerramento e reabertura com auditoria sem notas', () => {
  const future = fixture({windowSql: ["clock_timestamp()+interval '1 hour'", "clock_timestamp()+interval '2 hours'"]});
  denied(mine(future, future.specialist), /BANCA_AVALIACAO_NAO_LIBERADA/);
  const f = fixture();
  query(save(f, f.specialist, 0));
  query(control(f, 'suspender'));
  denied(mine(f, f.specialist), /BANCA_AVALIACAO_NAO_LIBERADA/);
  denied(save(f, f.specialist, 1), /BANCA_AVALIACAO_NAO_LIBERADA/);
  denied(control(f, 'suspender'), /BANCA_ESTADO_INVALIDO/);
  query(control(f, 'retomar'));
  denied(control(f, 'retomar'), /BANCA_ESTADO_INVALIDO/);
  query(save(f, f.specialist, 1, notes(5, 2.5)));
  query(control(f, 'encerrar'));
  denied(save(f, f.specialist, 2), /BANCA_AVALIACAO_NAO_LIBERADA/);
  denied(control(f, 'encerrar'), /BANCA_ESTADO_INVALIDO/);
  query(control(f, 'reabrir'));
  query(save(f, f.specialist, 2, notes(6, 3)));
  denied(control(f, 'reabrir'), /BANCA_ESTADO_INVALIDO/);
  denied(control(f, 'suspender', f.professor), /SGTCA_ACESSO_NEGADO/);
  denied(api(f.coordinator, `SELECT sgtca.controlar_janela_avaliacao_banca(${lit(f.board)},'suspender','curto')`), /AVALIACAO_ENTRADA_INVALIDA/);
  denied(api(f.coordinator, `SELECT sgtca.controlar_janela_avaliacao_banca(${lit(f.board)},'apagar','Motivo sintético justificado')`), /AVALIACAO_ENTRADA_INVALIDA/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.board)} AND acao='banca.janela_avaliacao_controlada'`), '4');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.board)} AND acao='banca.avaliacao_rascunho_salvo'`), '3');
  // auditoria jamais contém notas, comentários ou parecer
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.board)} AND (metadados::text ILIKE '%Parecer sint%' OR metadados::text ILIKE '%"nota"%' OR metadados::text ILIKE '%comentario%')`), '0');
 });

 await check('janela: expiração pelo relógio do servidor fecha salvar e confirmar', () => {
  const f = fixture();
  query(save(f, f.specialist, 0));
  query(`UPDATE sgtca.bancas_projeto SET avaliacao_fim=clock_timestamp()-interval '1 second' WHERE id=${lit(f.board)}`);
  denied(save(f, f.specialist, 1), /BANCA_AVALIACAO_NAO_LIBERADA/);
  denied(confirm(f, f.specialist, 1), /BANCA_AVALIACAO_NAO_LIBERADA/);
  denied(mine(f, f.specialist), /BANCA_AVALIACAO_NAO_LIBERADA/);
  const p = j(val(f.coordinator, `SELECT sgtca.consultar_andamento_avaliacoes_banca(${lit(f.board)})`));
  assert.equal(p.janela.aberta_agora, false);
 });

 await check('andamento da coordenação: estado por posição, nunca valores nem identificadores', () => {
  const f = fixture();
  query(save(f, f.specialist, 0, notes(9, 4.5), randomUUID(), 'Segredo sintético'));
  query(save(f, f.third, 0)); query(confirm(f, f.third, 1));
  const raw1 = val(f.coordinator, `SELECT sgtca.consultar_andamento_avaliacoes_banca(${lit(f.board)})`);
  const p = j(raw1);
  const by = Object.fromEntries(p.membros.map(m => [m.posicao, m.estado]));
  assert.deepEqual(by, {orientador: 'nao_iniciada', especialista: 'rascunho', terceiro: 'confirmada'});
  assert.equal(p.janela.aberta_agora, true); assert.equal(p.modelo_definido, true);
  assert.ok(!/Segredo|"nota"|comentario|parecer|id_usuario|id_membro|[0-9a-f]{8}-[0-9a-f]{4}-/.test(JSON.stringify(p.membros)));
  denied(progress(f, f.specialist), /SGTCA_ACESSO_NEGADO/);
  denied(progress(f, f.professor), /SGTCA_ACESSO_NEGADO/);
  denied(progress(f, f.student), /SGTCA_ACESSO_NEGADO/);
 });

 await check('concorrência: duas gravações com a mesma versão resultam em um vencedor e uma divergência', async () => {
  const f = fixture();
  query(save(f, f.specialist, 0));
  const {launch} = createLocalTestClient({database});
  const a = launch(api(f.specialist, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(randomUUID())},1,'A',${json(notes(1, 0.5))})`));
  const b = launch(api(f.specialist, `SELECT sgtca.salvar_avaliacao_banca(${lit(f.board)},${lit(randomUUID())},1,'B',${json(notes(2, 1))})`));
  const [ra, rb] = await Promise.all([a, b]);
  const codes = [ra.code, rb.code].sort();
  assert.deepEqual(codes, [0, 1]);
  assert.match([ra, rb].find(r => r.code !== 0).err, /AVALIACAO_VERSAO_DIVERGENTE/);
  assert.equal(query(`SELECT versao_controle FROM sgtca.avaliacoes_membro_banca WHERE id_banca=${lit(f.board)}`), '2');
 });

 await check('resultado: ausência sem substituto, nota fechada só a coordenação altera, visibilidade e liberação ao aluno', () => {
  const f = fixture();
  const rpc = (who, sql) => j(val(who, sql));
  const result = who => rpc(who, `SELECT sgtca.consultar_resultado_banca(${lit(f.board)})`);
  const manage = (acao, who = f.coordinator) => api(who, `SELECT sgtca.gerenciar_resultado_banca(${lit(f.board)},${lit(acao)},'Motivo sintético justificado')`);
  const absence = (pos, acao = 'registrar', who = f.coordinator) => api(who, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(f.board)},${lit(pos)},${lit(acao)},'impedido','Motivo sintético justificado')`);
  // orientador confirma; terceiro impedido; especialista confirma
  query(save(f, f.professor, 0, notes(9, 4.5))); query(confirm(f, f.professor, 1));
  denied(absence('orientador'), /AVALIACAO_CONFIRMADA_IMUTAVEL/);
  denied(absence('terceiro', 'registrar', f.professor), /SGTCA_ACESSO_NEGADO/);
  query(absence('terceiro'));
  denied(mine(f, f.third), /BANCA_MEMBRO_AUSENTE/);
  denied(save(f, f.third, 0), /BANCA_MEMBRO_AUSENTE/);
  let r = result(f.coordinator);
  assert.equal(r.completo, false); assert.equal(r.nota_final, null);
  denied(manage('liberar_aluno'), /RESULTADO_NAO_DISPONIVEL/);
  query(save(f, f.specialist, 0, notes(6, 3))); query(confirm(f, f.specialist, 1));
  r = result(f.coordinator);
  assert.equal(r.completo, true);
  assert.deepEqual(r.membros.map(m => [m.posicao, m.estado, m.nota]), [['orientador', 'confirmada', 9], ['especialista', 'confirmada', 6], ['terceiro', 'impedido', null]]);
  assert.equal(r.nota_final, 7.5, 'media() ignora o ausente: (9 + 6) / 2');
  assert.equal(r.membros[0].notas.length, 2);
  // orientador vê assim que entregue; especialista, terceiro e aluno não usam esta consulta
  // orientador: nada antes do dia agendado da banca; no dia, tudo (decisão 06/11)
  const agenda = when => query(`SET session_replication_role=replica; UPDATE sgtca.bancas_projeto SET agenda_versao=${when ? 1 : 0},agenda_inicio=${when || 'NULL'},agenda_fim=${when ? `(${when})+interval '1 hour'` : 'NULL'},agenda_local=${when ? "'Sala 1'" : 'NULL'},agenda_formato=${when ? "'presencial'" : 'NULL'} WHERE id=${lit(f.board)}`);
  agenda(null);
  assert.deepEqual(result(f.professor), {disponivel: false, data_banca: null, pode_gerenciar: false});
  agenda("clock_timestamp()+interval '2 days'");
  let early = result(f.professor); assert.equal(early.disponivel, false); assert.ok(!('membros' in early) && !('nota_final' in early));
  assert.equal(result(f.coordinator).nota_final, 7.5, 'coordenação vê antes do dia');
  agenda("(date_trunc('day',clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')+interval '23 hours') AT TIME ZONE 'America/Sao_Paulo'");
  assert.equal(result(f.professor).disponivel, true, 'no próprio dia, mesmo antes do horário');
  assert.equal(result(f.professor).nota_final, 7.5);
  assert.equal(result(f.professor).situacao_motivo, null);
  for (const who of [f.specialist, f.third, f.student, f.outsider]) denied(api(who, `SELECT sgtca.consultar_resultado_banca(${lit(f.board)})`), /BANCA_NAO_AUTORIZADA/);
  // aluno só após liberação
  const mineResult = () => rpc(f.student, `SELECT sgtca.consultar_meu_resultado_banca(${lit(f.project)})`);
  assert.deepEqual(mineResult(), {liberado: false});
  denied(api(f.specialist, `SELECT sgtca.consultar_meu_resultado_banca(${lit(f.project)})`), /BANCA_NAO_AUTORIZADA/);
  denied(manage('liberar_aluno', f.professor), /SGTCA_ACESSO_NEGADO/);
  query(manage('liberar_aluno'));
  let m = mineResult(); assert.equal(m.liberado, true); assert.equal(m.nota_final, 7.5); assert.equal(m.situacao, null);
  assert.ok(!JSON.stringify(m).match(/parecer|notas|orientador|especialista/));
  // nota confirmada: avaliador não reabre; coordenação altera com histórico
  denied(save(f, f.specialist, 2), /AVALIACAO_CONFIRMADA_IMUTAVEL/);
  const alter = (notas, who = f.coordinator) => api(who, `SELECT sgtca.alterar_avaliacao_confirmada_banca(${lit(f.board)},'especialista',${json(notas)},'Novo parecer','Correção sintética justificada')`);
  denied(alter(notes(6, 3), f.professor), /SGTCA_ACESSO_NEGADO/);
  // resultado liberado não muda por baixo: ocultar antes de alterar (revisão 06/11)
  denied(alter(notes(8, 4)), /RESULTADO_LIBERADO_OCULTE_ANTES/);
  denied(absence('terceiro', 'cancelar'), /RESULTADO_LIBERADO_OCULTE_ANTES/);
  query(manage('ocultar_aluno'));
  const commentsBefore = query(`SELECT string_agg(coalesce(n.comentario,'-'),'|' ORDER BY n.ordem) FROM sgtca.notas_avaliacao_banca n JOIN sgtca.avaliacoes_membro_banca a ON a.id=n.id_avaliacao JOIN sgtca.membros_banca m ON m.id_banca=a.id_banca AND m.id_usuario=a.id_membro WHERE a.id_banca=${lit(f.board)} AND m.posicao='especialista'`);
  denied(alter([{ordem: 1, nota: 6}]), /AVALIACAO_INCOMPLETA/);
  denied(alter(notes(6, 5.5)), /AVALIACAO_NOTA_INVALIDA/);
  denied(alter(notes(6.25, 3)), /AVALIACAO_NOTA_INVALIDA/);
  denied(api(f.coordinator, `SELECT sgtca.alterar_avaliacao_confirmada_banca(${lit(f.board)},'terceiro',${json(notes(1, 1))},NULL,'Correção sintética justificada')`), /AVALIACAO_NAO_ENCONTRADA/);
  query(alter([{ordem: 1, nota: 8}, {ordem: 2, nota: 4}]));
  assert.equal(query(`SELECT string_agg(coalesce(n.comentario,'-'),'|' ORDER BY n.ordem) FROM sgtca.notas_avaliacao_banca n JOIN sgtca.avaliacoes_membro_banca a ON a.id=n.id_avaliacao JOIN sgtca.membros_banca m ON m.id_banca=a.id_banca AND m.id_usuario=a.id_membro WHERE a.id_banca=${lit(f.board)} AND m.posicao='especialista'`), commentsBefore, 'alteração sem comentário mantém os comentários do avaliador');
  query(manage('liberar_aluno'));
  r = result(f.coordinator);
  assert.equal(r.membros[1].nota, 8); assert.equal(r.membros[1].alterada_pela_coordenacao, true); assert.equal(r.membros[1].parecer, 'Novo parecer');
  assert.equal(r.nota_final, 8.5);
  assert.equal(mineResult().nota_final, 8.5);
  assert.equal(query(`SELECT count(*) FROM sgtca.historico_avaliacao_banca h JOIN sgtca.avaliacoes_membro_banca a ON a.id=h.id_avaliacao WHERE a.id_banca=${lit(f.board)} AND (h.notas_anteriores->0->>'nota')::numeric=6`), '1');
  // situação registrada pela coordenação (processo externo)
  query(manage('registrar_reprovacao'));
  denied(manage('registrar_revogacao'), /BANCA_ESTADO_INVALIDO/);
  assert.equal(mineResult().situacao, 'reprovado');
  assert.equal(result(f.coordinator).situacao_motivo, 'Motivo sintético justificado');
  query(manage('cancelar_situacao')); query(manage('registrar_revogacao'));
  assert.equal(mineResult().situacao, 'revogado');
  query(manage('ocultar_aluno')); assert.deepEqual(mineResult(), {liberado: false});
  denied(api(f.coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(f.board)},'apagar','Motivo sintético justificado')`), /AVALIACAO_ENTRADA_INVALIDA/);
  // cancelar ausência devolve o acesso ao terceiro
  query(absence('terceiro', 'cancelar'));
  assert.match(val(f.third, `SELECT sgtca.consultar_minha_avaliacao_banca(${lit(f.board)})`), /nao_iniciada/);
  assert.equal(result(f.coordinator).completo, false);
  // auditoria geral sem notas; histórico sem acesso para runtime
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.board)} AND metadados::text ~ '"nota"'`), '0');
  for (const t of ['historico_avaliacao_banca', 'resultados_banca', 'ausencias_membro_banca'])
   denied(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT 1 FROM sgtca.${t}; COMMIT;`, /permission denied/);
  denied(`DELETE FROM sgtca.historico_avaliacao_banca`, /AVALIACAO_IMUTAVEL/);
 });

 await check('pós-banca (061): aprovação registrada pela coordenação, ajustes e versão final pelo orientador ou coordenação', () => {
  const manageOf = f => (acao, who = f.coordinator) => api(who, `SELECT sgtca.gerenciar_resultado_banca(${lit(f.board)},${lit(acao)},'Motivo sintético justificado')`);
  const approve = (f, who = f.coordinator, motivo = 'Aprovação sintética justificada') => api(who, `SELECT sgtca.registrar_aprovacao_banca(${lit(f.board)},${lit(motivo)})`);
  const finalize = (f, who, v) => api(who, `SELECT sgtca.confirmar_versao_final(${lit(f.project)},${lit(v)})`);
  const candidates = (f, who) => api(who, `SELECT sgtca.listar_candidatas_versao_final(${lit(f.project)})`);
  const status = f => query(`SELECT status FROM public.projetos_tca WHERE id=${lit(f.project)}`);
  const ready = f => {
   query(save(f, f.professor, 0, notes(9, 4.5))); query(confirm(f, f.professor, 1));
   query(save(f, f.specialist, 0, notes(6, 3))); query(confirm(f, f.specialist, 1));
   query(api(f.coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(f.board)},'terceiro','registrar','impedido','Motivo sintético justificado')`));
  };
  const addVersion = (f, n, estado) => { const v = randomUUID();
   query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
    VALUES(${lit(v)},${lit(f.project)},${n},'corrigida.pdf','application/pdf',32,'${'b'.repeat(64)}',${lit(f.project + '/' + v + '/original.pdf')},${lit(estado)},${lit(f.student)});
    ${estado === 'pronto' ? `UPDATE public.versoes_projeto SET inspecao_estado='aprovado' WHERE id=${lit(v)};` : ''}`); return v; };
  const f = fixture(); const manage = manageOf(f);
  ready(f);
  denied(approve(f), /CONCLUSAO_RESULTADO_NAO_LIBERADO/);
  denied(approve(f, f.professor), /SGTCA_ACESSO_NEGADO/);
  denied(approve(f, f.coordinator, 'curto'), /AVALIACAO_MOTIVO_OBRIGATORIO/);
  query(manage('liberar_aluno'));
  query(manage('registrar_reprovacao'));
  denied(approve(f), /CONCLUSAO_SITUACAO_REGISTRADA/);
  query(manage('cancelar_situacao'));
  denied(finalize(f, f.professor, f.version), /CONCLUSAO_ESTADO_INVALIDO/);
  // M1 (revisão): nada da fase pós-banca antes do dia agendado
  setDay(f, null); denied(approve(f), /CONCLUSAO_ANTES_DA_BANCA/);
  setDay(f, "clock_timestamp()+interval '2 days'"); denied(approve(f), /CONCLUSAO_ANTES_DA_BANCA/);
  denied(api(f.professor, `SELECT sgtca.listar_candidatas_versao_final(${lit(f.project)})`), /CONCLUSAO_ESTADO_INVALIDO/);
  denied(api(f.outsider, `SELECT sgtca.listar_candidatas_versao_final(${lit(f.project)})`), /CONCLUSAO_NAO_AUTORIZADA/);
  setDay(f);
  const after = j(val(f.coordinator, `SELECT sgtca.registrar_aprovacao_banca(${lit(f.board)},'Aprovação sintética justificada')`));
  assert.equal(after.estado_projeto, 'ajustes_requeridos'); assert.ok(after.aprovacao_registrada_em);
  assert.equal(status(f), 'ajustes_requeridos');
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE id_usuario=${lit(f.student)} AND chave_dedup=${lit('conclusao:' + f.project + ':aprovacao')} AND link='/project'`), '1');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='banca.aprovacao_registrada' AND id_recurso=${lit(f.board)}`), '1');
  // resultado fica fechado após a aprovação
  denied(approve(f), /BANCA_ESTADO_INVALIDO/);
  denied(manage('ocultar_aluno'), /BANCA_ESTADO_INVALIDO/);
  const r = j(val(f.coordinator, `SELECT sgtca.consultar_resultado_banca(${lit(f.board)})`));
  assert.equal(r.pode_gerenciar, false); assert.equal(r.conclusao.estado_projeto, 'ajustes_requeridos'); assert.equal(r.nota_final, 7.5);
  assert.equal(j(val(f.student, `SELECT sgtca.consultar_meu_resultado_banca(${lit(f.project)})`)).conclusao.estado_projeto, 'ajustes_requeridos');
  // versão final: só orientador do projeto ou coordenação
  for (const who of [f.student, f.specialist, f.third, f.outsider]) denied(finalize(f, who, f.version), /CONCLUSAO_NAO_AUTORIZADA/);
  const v2 = addVersion(f, 2, 'quarentena');
  let c = j(val(f.professor, `SELECT sgtca.listar_candidatas_versao_final(${lit(f.project)})`));
  assert.deepEqual(c.versoes.map(x => x.numero_versao), [1], 'versão em quarentena não é candidata');
  denied(finalize(f, f.professor, f.version), /CONCLUSAO_ENVIO_EM_ANDAMENTO/);
  query(`UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(v2)}`);
  c = j(val(f.coordinator, `SELECT sgtca.listar_candidatas_versao_final(${lit(f.project)})`));
  assert.deepEqual(c.versoes.map(x => [x.numero_versao, x.pos_banca]), [[2, true], [1, false]]);
  const other = fixture({publish: false, release: false});
  denied(finalize(f, f.professor, other.version), /CONCLUSAO_VERSAO_INVALIDA/);
  denied(finalize(f, f.professor, randomUUID()), /CONCLUSAO_VERSAO_INVALIDA/);
  const fin = j(val(f.professor, `SELECT sgtca.confirmar_versao_final(${lit(f.project)},${lit(v2)})`));
  assert.equal(fin.estado_projeto, 'aprovado'); assert.equal(fin.versao_final_numero, 2); assert.equal(fin.id_versao_final, v2);
  assert.equal(status(f), 'aprovado');
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE id_usuario=${lit(f.student)} AND chave_dedup=${lit('conclusao:' + f.project + ':final')}`), '1');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='projeto.versao_final_confirmada' AND id_recurso=${lit(f.project)}`), '1');
  denied(finalize(f, f.coordinator, f.version), /CONCLUSAO_ESTADO_INVALIDO/);
  denied(candidates(f, f.professor), /CONCLUSAO_ESTADO_INVALIDO/);
  // conclusão é imutável mesmo para o owner
  denied(`SET ROLE sgtca_owner; UPDATE sgtca.conclusoes_projeto SET id_versao_final=${lit(f.version)} WHERE id_projeto=${lit(f.project)}`, /CONCLUSAO_IMUTAVEL/);
  denied(`SET ROLE sgtca_owner; DELETE FROM sgtca.conclusoes_projeto WHERE id_projeto=${lit(f.project)}`, /CONCLUSAO_IMUTAVEL/);
  denied(`TRUNCATE sgtca.conclusoes_projeto CASCADE`, /CONCLUSAO_IMUTAVEL/);
  // sem acesso direto à tabela pela API
  denied(`SET ROLE sgtca_api; SELECT * FROM sgtca.conclusoes_projeto`, /permission denied/);
  // coordenação também confirma (segunda banca)
  const g = fixture(); ready(g); query(manageOf(g)('liberar_aluno')); setDay(g); query(approve(g));
  assert.equal(j(val(g.coordinator, `SELECT sgtca.confirmar_versao_final(${lit(g.project)},${lit(g.version)})`)).estado_projeto, 'aprovado');
 });

 await check('acervo (062): prontos para o acervo, preparar, copiar a versão final, publicar só com autorização vigente', () => {
  const approve = f => api(f.coordinator, `SELECT sgtca.registrar_aprovacao_banca(${lit(f.board)},'Aprovação sintética justificada')`);
  const f = fixture();
  query(save(f, f.professor, 0, notes(9, 4.5))); query(confirm(f, f.professor, 1));
  query(save(f, f.specialist, 0, notes(6, 3))); query(confirm(f, f.specialist, 1));
  query(api(f.coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(f.board)},'terceiro','registrar','impedido','Motivo sintético justificado')`));
  query(api(f.coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(f.board)},'liberar_aluno','Motivo sintético justificado')`));
  setDay(f); query(approve(f));
  const ready = (who = f.coordinator) => j(val(who, `SELECT sgtca.listar_prontos_acervo(1)`));
  const prepare = (who = f.coordinator) => api(who, `SELECT sgtca.preparar_item_acervo_projeto(${lit(f.project)})`);
  query(api(f.student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(f.project)},true,1)`));
  assert.ok(!ready().items.some(i => i.projectId === f.project), 'ajustes pós-banca ainda não é pronto');
  denied(prepare(), /SGTCA_ACERVO_PROJETO_NAO_PRONTO/);
  query(api(f.professor, `SELECT sgtca.confirmar_versao_final(${lit(f.project)},${lit(f.version)})`));
  const row = ready().items.find(i => i.projectId === f.project);
  assert.ok(row); assert.equal(row.finalVersion, 1); assert.equal(row.student, 'Pessoa sintética'); assert.equal(row.title, 'Projeto sintético');
  for (const who of [f.student, f.professor, f.specialist]) { denied(api(who, `SELECT sgtca.listar_prontos_acervo(1)`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO/); denied(prepare(who), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO/); }
  denied(api(f.coordinator, `SELECT sgtca.listar_prontos_acervo(0)`), /SGTCA_FILTRO_INVALIDO/);
  const item = j(val(f.coordinator, `SELECT sgtca.preparar_item_acervo_projeto(${lit(f.project)})`));
  assert.equal(item.origin, 'sgtca'); assert.equal(item.state, 'rascunho'); assert.equal(item.projectId, f.project); assert.equal(item.consent, 'autoriza');
  assert.deepEqual(item.authors, ['Pessoa sintética']); assert.equal(item.advisor, 'Pessoa sintética'); assert.equal(item.hasFile, false);
  assert.equal(item.originRef, 'SGTCA-' + item.id);
  denied(prepare(), /SGTCA_ACERVO_PROJETO_JA_PREPARADO/);
  assert.ok(!ready().items.some(i => i.projectId === f.project), 'preparado sai da lista');
  // cópia: chave/hash/tamanho do PDF oficial da versão final
  const copy = (it, who = f.coordinator) => api(who, `SELECT row_to_json(t) FROM sgtca.autorizar_copia_versao_final_acervo(${lit(it)}) t`);
  const c = j(val(f.coordinator, `SELECT row_to_json(t) FROM sgtca.autorizar_copia_versao_final_acervo(${lit(item.id)}) t`));
  assert.deepEqual(c, {chave: `${f.project}/${f.version}/original.pdf`, sha256: 'a'.repeat(64), tamanho: 32, nome: 'teste.pdf'});
  denied(copy(item.id, f.professor), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='acervo.copia_versao_final_autorizada' AND id_recurso=${lit(item.id)} AND metadados::text NOT LIKE '%original.pdf%'`), '1');
  const hist = j(val(f.coordinator, `SELECT sgtca.criar_rascunho_acervo('{"origin":"historico","originRef":"${randomUUID()}","title":"Histórico sintético","theme":"Tema","year":"2015"}'::jsonb)`));
  denied(copy(hist.id), /SGTCA_ACERVO_ESTADO_INVALIDO/);
  // fluxo normal de envio (a API faria download→upload) e inspeção limpa
  // M4 (revisão): item do sistema só aceita o conteúdo da versão final
  denied(api(f.coordinator, `SELECT sgtca.reservar_arquivo_acervo(${lit(item.id)},${lit(randomUUID())},'outro.pdf',32,${lit('c'.repeat(64))})`), /SGTCA_ACERVO_ARQUIVO_DIVERGENTE/);
  const req = randomUUID();
  const r = j(val(f.coordinator, `SELECT sgtca.reservar_arquivo_acervo(${lit(item.id)},${lit(req)},'teste.pdf',32,${lit('a'.repeat(64))})`));
  query(api(f.coordinator, `SELECT sgtca.concluir_recebimento_arquivo_acervo(${lit(item.id)},${lit(r.id)},${lit(req)})`));
  query(`UPDATE sgtca.tarefas_inspecao_acervo t SET estado='cancelada' FROM sgtca.arquivos_acervo a WHERE a.id=t.id_arquivo AND a.id_item<>${lit(item.id)} AND t.estado IN ('pendente','em_execucao')`);
  const claimed = j(query(`BEGIN; SET LOCAL ROLE sgtca_document_worker; SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_acervo() t; COMMIT;`).split(/\r?\n/).at(-1));
  query(`BEGIN; SET LOCAL ROLE sgtca_document_worker; SELECT sgtca.concluir_inspecao_acervo(${lit(claimed.id_tarefa)},${lit(claimed.posse)},'limpo',${lit('a'.repeat(64))},'sgtca-pdf-inspection','1.0','{"estrutura_pdf":true,"antimalware":"limpo"}'::jsonb); COMMIT;`);
  const publish = (who = f.coordinator) => api(who, `SELECT sgtca.publicar_item_acervo(${lit(item.id)},true,false,true,'Fundamento sintético justificado')`);
  // revogou antes da publicação: não publica nem copia; autorizar de novo libera
  query(api(f.student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(f.project)})`));
  denied(publish(), /SGTCA_ACERVO_SEM_AUTORIZACAO/);
  denied(copy(item.id), /SGTCA_ACERVO_PROJETO_NAO_PRONTO/);
  query(api(f.student, `SELECT sgtca.autorizar_acervo_depois(${lit(f.project)},1)`));
  const pub = j(val(f.coordinator, `SELECT sgtca.publicar_item_acervo(${lit(item.id)},true,false,true,'Fundamento sintético justificado')`));
  assert.equal(pub.state, 'publicado'); assert.equal(pub.showAuthors, true); assert.equal(pub.showAdvisor, false);
  // 064: nota final + pareceres + comentários por critério, só pela função, sem notas individuais nem nomes
  assert.equal(pub.showEvaluation, true);
  const ev = j(val(f.student, `SELECT sgtca.consultar_item_acervo(${lit(item.id)})`)).evaluation;
  assert.equal(ev.nota_final, 7.5); assert.equal(ev.nota_maxima, 10);
  assert.deepEqual(ev.membros.map(m => [m.funcao, m.parecer, m.comentarios.map(c => c.comentario)]),
   [['orientador', 'Parecer sintético', ['Bom']], ['especialista', 'Parecer sintético', ['Bom']]]);
  assert.ok(ev.membros.every(m => typeof m.comentarios[0].criterio === 'string'));
  const evText = JSON.stringify(ev.membros);
  assert.ok(!/"nota"|Pessoa sintética|[0-9a-f]{8}-[0-9a-f]{4}-/.test(evText), 'sem notas individuais, nomes ou ids');
  denied(api(f.coordinator, `SELECT sgtca.publicar_item_acervo(${lit(hist.id)},false,false,true,'Fundamento sintético justificado')`), /SGTCA_ACERVO_SEM_AVALIACAO/);
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='acervo.item_publicado' AND id_recurso=${lit(item.id)} AND metadados->>'origem'='sgtca'`), '1');
  // edição: retirado; origem e referência imutáveis
  query(api(f.coordinator, `SELECT sgtca.retirar_item_acervo(${lit(item.id)},'Retirada sintética justificada')`));
  const edit = d => api(f.coordinator, `SELECT sgtca.atualizar_rascunho_acervo(${lit(item.id)},${json(d)})`);
  const data = {origin: 'sgtca', originRef: item.originRef, title: 'Título revisado', theme: 'Tema revisado', year: '2026', abstract: 'Resumo sintético do trabalho.', keywords: ['síntese'], area: 'Educação', authors: ['Pessoa sintética']};
  const edited = j(val(f.coordinator, `SELECT sgtca.atualizar_rascunho_acervo(${lit(item.id)},${json({...data, authors: ['Outra Pessoa'], advisor: 'Outro Orientador'})})`));
  assert.equal(edited.title, 'Título revisado');
  assert.deepEqual([edited.authors, edited.advisor], [['Pessoa sintética'], 'Pessoa sintética'], 'autoria do item do sistema não é editável');
  denied(edit({...data, origin: 'historico'}), /SGTCA_ACERVO_REFERENCIA_IMUTAVEL/);
  denied(edit({...data, originRef: 'SGTCA-outro'}), /SGTCA_ACERVO_REFERENCIA_IMUTAVEL/);
  denied(`SET session_replication_role=origin; UPDATE sgtca.itens_acervo SET id_projeto=NULL,origem='historico' WHERE id=${lit(item.id)}`, /SGTCA_ACERVO_REFERENCIA_IMUTAVEL/);
  // pesquisa por origem
  const page = j(val(f.coordinator, `SELECT sgtca.pesquisar_itens_gestao_acervo('',1,'',NULL,NULL,'sgtca')`));
  assert.ok(page.items.every(i => i.origin === 'sgtca') && page.items.some(i => i.id === item.id));
  denied(api(f.coordinator, `SELECT sgtca.pesquisar_itens_gestao_acervo('',1,'',NULL,NULL,'outra')`), /SGTCA_FILTRO_INVALIDO/);
  // excluir de vez libera nova preparação
  query(api(f.coordinator, `SELECT sgtca.excluir_item_acervo(${lit(item.id)},'Exclusão sintética justificada','EXCLUIR')`));
  assert.ok(ready().items.some(i => i.projectId === f.project));
  assert.equal(j(val(f.coordinator, `SELECT sgtca.preparar_item_acervo_projeto(${lit(f.project)})`)).state, 'rascunho');
  // projeto sem autorização nunca aparece
  const g = fixture(); query(save(g, g.professor, 0, notes(9, 4.5))); query(confirm(g, g.professor, 1));
  query(save(g, g.specialist, 0, notes(6, 3))); query(confirm(g, g.specialist, 1));
  query(api(g.coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(g.board)},'terceiro','registrar','impedido','Motivo sintético justificado')`));
  query(api(g.coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(g.board)},'liberar_aluno','Motivo sintético justificado')`));
  setDay(g); query(approve(g)); query(api(g.student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(g.project)},false,1)`));
  query(api(g.coordinator, `SELECT sgtca.confirmar_versao_final(${lit(g.project)},${lit(g.version)})`));
  assert.ok(!ready().items.some(i => i.projectId === g.project));
  denied(api(g.coordinator, `SELECT sgtca.preparar_item_acervo_projeto(${lit(g.project)})`), /SGTCA_ACERVO_PROJETO_NAO_PRONTO/);
 });

 await check('acervo (063): pedido de retirada pelo aluno vale no dia seguinte, cancelável, oculta ao vencer e manutenção aplica', () => {
  const f = fixture();
  query(save(f, f.professor, 0, notes(9, 4.5))); query(confirm(f, f.professor, 1));
  query(save(f, f.specialist, 0, notes(6, 3))); query(confirm(f, f.specialist, 1));
  query(api(f.coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(f.board)},'terceiro','registrar','impedido','Motivo sintético justificado')`));
  query(api(f.coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(f.board)},'liberar_aluno','Motivo sintético justificado')`));
  setDay(f);
  query(api(f.coordinator, `SELECT sgtca.registrar_aprovacao_banca(${lit(f.board)},'Aprovação sintética justificada')`));
  query(api(f.student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(f.project)},true,1)`));
  query(api(f.professor, `SELECT sgtca.confirmar_versao_final(${lit(f.project)},${lit(f.version)})`));
  const item = j(val(f.coordinator, `SELECT sgtca.preparar_item_acervo_projeto(${lit(f.project)})`)).id;
  const req = randomUUID();
  const r = j(val(f.coordinator, `SELECT sgtca.reservar_arquivo_acervo(${lit(item)},${lit(req)},'teste.pdf',32,${lit('a'.repeat(64))})`));
  query(api(f.coordinator, `SELECT sgtca.concluir_recebimento_arquivo_acervo(${lit(item)},${lit(r.id)},${lit(req)})`));
  query(`UPDATE sgtca.tarefas_inspecao_acervo t SET estado='cancelada' FROM sgtca.arquivos_acervo a WHERE a.id=t.id_arquivo AND a.id_item<>${lit(item)} AND t.estado IN ('pendente','em_execucao')`);
  const claimed = j(query(`BEGIN; SET LOCAL ROLE sgtca_document_worker; SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_acervo() t; COMMIT;`).split(/\r?\n/).at(-1));
  query(`BEGIN; SET LOCAL ROLE sgtca_document_worker; SELECT sgtca.concluir_inspecao_acervo(${lit(claimed.id_tarefa)},${lit(claimed.posse)},'limpo',${lit('a'.repeat(64))},'sgtca-pdf-inspection','1.0','{"estrutura_pdf":true,"antimalware":"limpo"}'::jsonb); COMMIT;`);
  const publish = () => api(f.coordinator, `SELECT sgtca.publicar_item_acervo(${lit(item)},false,false,false,'Fundamento sintético justificado')`);
  query(publish());
  const visible = (who = f.coordinator) => j(val(who, `SELECT sgtca.pesquisar_acervo(NULL,1,NULL,NULL)`)).items.some(i => i.id === item);
  assert.equal(visible(), true);
  // revogação simples bloqueada enquanto publicado; "Meu TCA" sabe disso
  assert.equal(j(val(f.student, `SELECT sgtca.consultar_autorizacao_acervo(${lit(f.project)})`)).publicado_no_acervo, true);
  denied(api(f.student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(f.project)})`), /ACERVO_REVOGACAO_PELO_ACERVO/);
  // meus TCAs publicados
  const mine = () => j(val(f.student, `SELECT sgtca.listar_meus_tcas_acervo()`)).tcas;
  assert.deepEqual(mine().map(i => [i.id_projeto, i.item.id, i.item.estado, i.autorizacao, i.pedido]), [[f.project, item, 'publicado', 'autoriza', null]]);
  assert.deepEqual(j(val(f.professor, `SELECT sgtca.listar_meus_tcas_acervo()`)).tcas, [], 'professor não vê TCAs de alunos');
  const request = (who = f.student, conf = 'RETIRAR') => api(who, `SELECT sgtca.solicitar_retirada_acervo(${lit(item)},${lit(conf)})`);
  denied(request(f.student, 'sim'), /ACERVO_RETIRADA_CONFIRMACAO/);
  for (const who of [f.professor, f.coordinator, f.outsider]) denied(request(who), /ACERVO_RETIRADA_NAO_AUTORIZADA/);
  const p1 = j(val(f.student, `SELECT sgtca.solicitar_retirada_acervo(${lit(item)},'RETIRAR')`));
  assert.equal(p1.estado, 'pendente'); assert.equal(p1.pode_cancelar, true);
  assert.equal(query(`SELECT efetivo_em=((date_trunc('day',solicitado_em AT TIME ZONE 'America/Sao_Paulo')+interval '1 day') AT TIME ZONE 'America/Sao_Paulo') FROM sgtca.pedidos_retirada_acervo WHERE id=${lit(p1.id)}`), 't');
  denied(request(), /ACERVO_RETIRADA_JA_SOLICITADA/);
  assert.ok(Number(query(`SELECT count(*) FROM public.notificacoes WHERE chave_dedup=${lit('retirada:' + p1.id + ':pedido')} AND link='/archive-admin' AND id_usuario=${lit(f.coordinator)}`)) === 1);
  // M2 (revisão): com pedido pendente não dá para trocar o registro (excluir/preparar outro) nem republicar
  denied(api(f.coordinator, `SELECT sgtca.excluir_item_acervo(${lit(item)},'Exclusão sintética justificada','EXCLUIR')`), /SGTCA_ACERVO_RETIRADA_PENDENTE/);
  query(api(f.coordinator, `SELECT sgtca.retirar_item_acervo(${lit(item)},'Retirada sintética justificada')`));
  denied(publish(), /SGTCA_ACERVO_RETIRADA_PENDENTE/);
  query(`SET session_replication_role=replica; UPDATE sgtca.itens_acervo SET estado='publicado',retirado_em=NULL,retirado_por=NULL,motivo_retirada=NULL WHERE id=${lit(item)}`);
  const adm = j(val(f.coordinator, `SELECT sgtca.pesquisar_itens_gestao_acervo('',1,'',NULL,NULL,'sgtca')`)).items.find(i => i.id === item);
  assert.ok(adm.withdrawalRequestedFor);
  assert.equal(visible(), true, 'antes da data continua no acervo');
  const maintenance = () => query(`BEGIN; SET LOCAL ROLE sgtca_upload_maintenance; SELECT sgtca.aplicar_retiradas_acervo_vencidas(); COMMIT;`).split(/\r?\n/).at(-1);
  assert.equal(maintenance(), '0');
  // cancelar antes da data
  denied(api(f.professor, `SELECT sgtca.cancelar_retirada_acervo(${lit(p1.id)})`), /ACERVO_RETIRADA_NAO_AUTORIZADA/);
  assert.equal(j(val(f.student, `SELECT sgtca.cancelar_retirada_acervo(${lit(p1.id)})`)).estado, 'cancelado');
  denied(api(f.student, `SELECT sgtca.cancelar_retirada_acervo(${lit(p1.id)})`), /ACERVO_RETIRADA_ESTADO_INVALIDO/);
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE chave_dedup=${lit('retirada:' + p1.id + ':cancelado')}`) !== '0', true);
  // novo pedido vencido: some para os leitores na hora; não cancela mais; manutenção aplica
  const p2 = j(val(f.student, `SELECT sgtca.solicitar_retirada_acervo(${lit(item)},'RETIRAR')`));
  query(`SET session_replication_role=replica; UPDATE sgtca.pedidos_retirada_acervo SET solicitado_em=clock_timestamp()-interval '2 days',efetivo_em=clock_timestamp()-interval '1 minute' WHERE id=${lit(p2.id)}`);
  assert.equal(visible(), false); assert.equal(visible(f.student), false);
  denied(api(f.coordinator, `SELECT sgtca.consultar_item_acervo(${lit(item)})`), /SGTCA_ACERVO_NAO_ENCONTRADO/);
  denied(api(f.coordinator, `SELECT sgtca.consultar_acesso_arquivo_acervo(${lit(item)})`), /SGTCA_ACERVO_NAO_ENCONTRADO/);
  denied(api(f.coordinator, `SELECT * FROM sgtca.autorizar_arquivo_acervo(${lit(item)},'previa')`), /ARQUIVO_ACERVO_INDISPONIVEL/);
  denied(api(f.student, `SELECT sgtca.cancelar_retirada_acervo(${lit(p2.id)})`), /ACERVO_RETIRADA_JA_EFETIVA/);
  denied(api(f.coordinator, `SELECT sgtca.aplicar_retiradas_acervo_vencidas()`), /permission denied/);
  assert.equal(maintenance(), '1');
  assert.equal(query(`SELECT estado||'|'||(retirado_por IS NULL) FROM sgtca.itens_acervo WHERE id=${lit(item)}`), 'retirado|true');
  assert.equal(query(`SELECT decisao||'|'||origem FROM sgtca.autorizacoes_acervo_aluno WHERE id_projeto=${lit(f.project)} ORDER BY seq DESC LIMIT 1`), 'revoga|meu_tca');
  assert.equal(query(`SELECT estado FROM sgtca.pedidos_retirada_acervo WHERE id=${lit(p2.id)}`), 'aplicado');
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE id_usuario=${lit(f.student)} AND chave_dedup=${lit('retirada:' + p2.id + ':aplicada')} AND link='/my-published'`), '1');
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='acervo.retirada_aplicada' AND id_ator=${lit(f.student)} AND id_recurso=${lit(item)}`), '1');
  assert.equal(maintenance(), '0', 'idempotente');
  assert.deepEqual(mine().map(i => [i.item.estado, i.pedido.estado, i.autorizacao]), [['retirado', 'aplicado', 'revoga']]);
  denied(publish(), /SGTCA_ACERVO_SEM_AUTORIZACAO/);
  assert.equal(j(val(f.student, `SELECT sgtca.consultar_autorizacao_acervo(${lit(f.project)})`)).publicado_no_acervo, false);
  // pedidos são imutáveis
  denied(`SET session_replication_role=origin; UPDATE sgtca.pedidos_retirada_acervo SET estado='cancelado',cancelado_em=solicitado_em WHERE id=${lit(p2.id)}`, /ACERVO_RETIRADA_IMUTAVEL/);
  denied(`SET session_replication_role=origin; DELETE FROM sgtca.pedidos_retirada_acervo WHERE id=${lit(p2.id)}`, /ACERVO_RETIRADA_IMUTAVEL/);
  denied(`SET ROLE sgtca_api; SELECT * FROM sgtca.pedidos_retirada_acervo`, /permission denied/);
  // aluno pode autorizar de novo; a coordenação republica
  query(api(f.student, `SELECT sgtca.autorizar_acervo_depois(${lit(f.project)},1)`));
  assert.equal(j(val(f.coordinator, `SELECT sgtca.publicar_item_acervo(${lit(item)},false,false,false,'Republicação sintética justificada')`)).state, 'publicado');
  assert.equal(visible(), true);
  denied(api(f.student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(f.project)})`), /ACERVO_REVOGACAO_PELO_ACERVO/);
  // M3 (revisão): aluno que já saiu do ciclo (atribuição encerrada) ainda pede e cancela a retirada pela titularidade
  query(`SET session_replication_role=replica; UPDATE sgtca.atribuicoes_funcoes SET inicio_em=clock_timestamp()-interval '2 days',fim_em=clock_timestamp()-interval '1 minute' WHERE id_usuario=${lit(f.student)}`);
  denied(api(f.student, `SELECT sgtca.revogar_autorizacao_acervo(${lit(f.project)})`), /ACERVO_AUTORIZACAO_NAO_AUTORIZADA/);
  const p3 = j(val(f.student, `SELECT sgtca.solicitar_retirada_acervo(${lit(item)},'RETIRAR')`));
  assert.equal(p3.estado, 'pendente');
  assert.equal(j(val(f.student, `SELECT sgtca.cancelar_retirada_acervo(${lit(p3.id)})`)).estado, 'cancelado');
  denied(`TRUNCATE sgtca.pedidos_retirada_acervo`, /ACERVO_RETIRADA_IMUTAVEL/);
  denied(api(f.student, `SELECT sgtca.retirar_autorizacao_acervo_titular(${lit(f.project)})`), /ACERVO_REVOGACAO_PELO_ACERVO/);
  assert.equal(j(val(f.coordinator, `SELECT sgtca.consultar_item_acervo(${lit(item)})`)).evaluation, null, 'republicado sem avaliação');
 });

 await check('acervo (064): quem recusou no início permite a publicação por "Meus TCAs no acervo" (titularidade); retirar antes de publicar', () => {
  const g = fixture();
  query(save(g, g.professor, 0, notes(9, 4.5))); query(confirm(g, g.professor, 1));
  query(save(g, g.specialist, 0, notes(6, 3))); query(confirm(g, g.specialist, 1));
  query(api(g.coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(g.board)},'terceiro','registrar','impedido','Motivo sintético justificado')`));
  query(api(g.coordinator, `SELECT sgtca.alterar_avaliacao_confirmada_banca(${lit(g.board)},'especialista',${json(notes(6, 3))},'Parecer reescrito pela coordenação','Correção sintética justificada')`));
  query(api(g.coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(g.board)},'liberar_aluno','Motivo sintético justificado')`));
  query(api(g.student, `SELECT sgtca.registrar_autorizacao_acervo(${lit(g.project)},false,1)`));
  // M1: banca com um só membro presente não tem avaliação publicável
  const solo = fixture();
  query(save(solo, solo.professor, 0, notes(9, 4.5))); query(confirm(solo, solo.professor, 1));
  for (const pos of ['especialista', 'terceiro']) query(api(solo.coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(solo.board)},${lit(pos)},'registrar','impedido','Motivo sintético justificado')`));
  query(api(solo.coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(solo.board)},'liberar_aluno','Motivo sintético justificado')`));
  setDay(solo); query(api(solo.coordinator, `SELECT sgtca.registrar_aprovacao_banca(${lit(solo.board)},'Aprovação sintética justificada')`));
  assert.equal(query(`SELECT sgtca._avaliacao_publica_banca(${lit(solo.project)}) IS NULL`), 't');
  const allow = (who = g.student, v = 1) => api(who, `SELECT sgtca.permitir_publicacao_acervo(${lit(g.project)},${v})`);
  const revoke = (who = g.student) => api(who, `SELECT sgtca.retirar_autorizacao_acervo_titular(${lit(g.project)})`);
  const mine = () => j(val(g.student, `SELECT sgtca.listar_meus_tcas_acervo()`));
  assert.deepEqual(mine().tcas, [], 'só TCAs concluídos aparecem');
  denied(allow(), /ACERVO_RETIRADA_ESTADO_INVALIDO/);
  setDay(g); query(api(g.coordinator, `SELECT sgtca.registrar_aprovacao_banca(${lit(g.board)},'Aprovação sintética justificada')`));
  query(api(g.professor, `SELECT sgtca.confirmar_versao_final(${lit(g.project)},${lit(g.version)})`));
  const m = mine();
  assert.equal(m.termo.versao, 1);
  assert.deepEqual(m.tcas.map(t => [t.id_projeto, t.autorizacao, t.item, t.pedido]), [[g.project, 'nao_autoriza', null, null]]);
  const ready = () => j(val(g.coordinator, `SELECT sgtca.listar_prontos_acervo(1)`)).items.some(i => i.projectId === g.project);
  assert.equal(ready(), false);
  for (const who of [g.professor, g.coordinator, g.outsider]) denied(allow(who), /ACERVO_RETIRADA_NAO_AUTORIZADA/);
  denied(allow(g.student, 2), /ACERVO_TERMO_DESATUALIZADO/);
  denied(revoke(), /ACERVO_AUTORIZACAO_NAO_VIGENTE/);
  // aluno já fora do ciclo continua decidindo (titularidade)
  query(`SET session_replication_role=replica; UPDATE sgtca.atribuicoes_funcoes SET inicio_em=clock_timestamp()-interval '2 days',fim_em=clock_timestamp()-interval '1 minute' WHERE id_usuario=${lit(g.student)}`);
  assert.equal(j(val(g.student, `SELECT sgtca.permitir_publicacao_acervo(${lit(g.project)},1)`)).autorizacao, 'autoriza');
  assert.equal(mine().tcas[0].autorizacao, 'autoriza'); assert.equal(ready(), true);
  const seq = query(`SELECT max(seq) FROM sgtca.autorizacoes_acervo_aluno WHERE id_projeto=${lit(g.project)}`);
  const notices = () => query(`SELECT count(*) FROM public.notificacoes WHERE id_usuario=${lit(g.coordinator)} AND link='/archive-admin' AND chave_dedup=${lit('autorizacao:' + g.project + ':')}||to_char(clock_timestamp() AT TIME ZONE 'America/Sao_Paulo','YYYYMMDD')`);
  assert.equal(notices(), '1');
  assert.equal(query(`SELECT origem FROM sgtca.autorizacoes_acervo_aluno WHERE seq=${seq}`), 'meu_tca');
  denied(allow(), /ACERVO_AUTORIZACAO_JA_VIGENTE/);
  assert.equal(j(val(g.student, `SELECT sgtca.retirar_autorizacao_acervo_titular(${lit(g.project)})`)).autorizacao, 'revoga');
  assert.equal(ready(), false);
  query(allow());
  assert.equal(notices(), '1', 'alternar autorizar/retirar não gera novo aviso no mesmo dia');
  // M2 (revisão 064): texto alterado pela coordenação vem sinalizado; M1: precisa de 2+ membros presentes
  const snap = j(query(`SELECT sgtca._avaliacao_publica_banca(${lit(g.project)})`));
  assert.deepEqual(snap.membros.map(m => [m.funcao, m.alterado_pela_coordenacao, m.parecer]), [['orientador', false, 'Parecer sintético'], ['especialista', true, 'Parecer reescrito pela coordenação']]);
  // preparado (ainda não publicado): aparece com o item em preparo; revogar continua imediato
  const it = j(val(g.coordinator, `SELECT sgtca.preparar_item_acervo_projeto(${lit(g.project)})`));
  assert.equal(mine().tcas[0].item.estado, 'em_preparo'); assert.equal(mine().tcas[0].item.id, it.id);
  query(revoke());
  denied(api(g.coordinator, `SELECT sgtca.autorizar_copia_versao_final_acervo(${lit(it.id)})`), /SGTCA_ACERVO_PROJETO_NAO_PRONTO/);
  assert.deepEqual(j(val(g.professor, `SELECT sgtca.listar_meus_tcas_acervo()`)).tcas, []);
 });

 await check('relatórios (065): inscrições e vagas, bancas e notas, acervo — só coordenação, sem nota individual, auditados', () => {
  const ready = (f, approve = true) => {
   query(save(f, f.professor, 0, notes(9, 4.5))); query(confirm(f, f.professor, 1));
   query(save(f, f.specialist, 0, notes(6, 3))); query(confirm(f, f.specialist, 1));
   query(api(f.coordinator, `SELECT sgtca.registrar_ausencia_membro_banca(${lit(f.board)},'terceiro','registrar','impedido','Motivo sintético justificado')`));
   query(api(f.coordinator, `SELECT sgtca.gerenciar_resultado_banca(${lit(f.board)},'liberar_aluno','Motivo sintético justificado')`));
   if (approve) { setDay(f); query(api(f.coordinator, `SELECT sgtca.registrar_aprovacao_banca(${lit(f.board)},'Aprovação sintética justificada')`)); }
  };
  const f1 = fixture(), f2 = fixture();
  ready(f1);
  const ids = Object.fromEntries(['unit', 'stage', 'cycle', 'klass', 'campaign', 'offerA', 'offerB', 'e1', 'e2'].map(k => [k, randomUUID()]));
  const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
  const extra = [randomUUID(), randomUUID(), randomUUID()];
  query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(extra[0])},'Bruna Sem Inscrição',${lit(extra[0] + '@example.test')},'aluno',true),
    (${lit(extra[1])},'Carlos Inativo',${lit(extra[1] + '@example.test')},'aluno',false),(${lit(extra[2])},'Ana Cancelada',${lit(extra[2] + '@example.test')},'aluno',true);
   INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) SELECT x,'aluno','Atribuição sintética para teste' FROM unnest(ARRAY[${extra.map(lit).join(',')}]::uuid[]) x;
   INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(ids.unit)},${lit(code('REL'))},'Unidade relatório');
   INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(ids.stage)},${lit(ids.unit)},'E1','Etapa relatório');
   INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(ids.cycle)},${lit(code('REL'))},'Ciclo relatório','2026-01-01','2027-12-31');
   INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(ids.klass)},${lit(ids.cycle)},${lit(ids.stage)},'T1','Turma relatório');
   INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES(${lit(ids.campaign)},${lit(ids.cycle)},${lit(code('REL'))},'Campanha relatório','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
   INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
    (${lit(ids.offerA)},${lit(ids.campaign)},${lit(ids.stage)},${lit(f1.professor)},'Professor Um',3,1),(${lit(ids.offerB)},${lit(ids.campaign)},${lit(ids.stage)},${lit(f2.professor)},'Professor Dois',2,1);
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(ids.campaign)},${lit(ids.klass)});
   SET session_replication_role=replica;
   INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) SELECT x,${lit(ids.klass)},clock_timestamp()-interval '1 day' FROM unnest(ARRAY[${[f1.student, f2.student, ...extra].map(lit).join(',')}]::uuid[]) x;
   INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,estado,requisicao_id,id_ciclo,id_etapa,id_professor) VALUES
    (${lit(ids.e1)},${lit(ids.campaign)},${lit(ids.offerA)},${lit(f1.student)},'confirmada',${lit(randomUUID())},${lit(ids.cycle)},${lit(ids.stage)},${lit(f1.professor)}),
    (${lit(ids.e2)},${lit(ids.campaign)},${lit(ids.offerB)},${lit(f2.student)},'confirmada',${lit(randomUUID())},${lit(ids.cycle)},${lit(ids.stage)},${lit(f2.professor)});
   INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,estado,requisicao_id,cancelada_em,cancelada_por,motivo_cancelamento,id_ciclo,id_etapa,id_professor) VALUES
    (${lit(ids.campaign)},${lit(ids.offerB)},${lit(extra[2])},'cancelada',${lit(randomUUID())},clock_timestamp(),${lit(f1.coordinator)},'Cancelamento sintético',${lit(ids.cycle)},${lit(ids.stage)},${lit(f2.professor)});
   UPDATE public.projetos_tca SET id_inscricao_campanha=${lit(ids.e1)},id_ciclo=${lit(ids.cycle)},id_etapa=${lit(ids.stage)} WHERE id=${lit(f1.project)};
   UPDATE public.projetos_tca SET id_inscricao_campanha=${lit(ids.e2)},id_ciclo=${lit(ids.cycle)},id_etapa=${lit(ids.stage)} WHERE id=${lit(f2.project)};`);
  // inscrições e vagas
  const ins = j(val(f1.coordinator, `SELECT sgtca.relatorio_inscricoes_campanha(${lit(ids.campaign)})`));
  assert.deepEqual(ins.resumo, {elegiveis: 4, inscritos: 2, cancelados: 1, sem_inscricao: 2, vagas_garantidas: 0, vagas: 5, vagas_livres: 3});
  assert.deepEqual(ins.ofertas.map(o => [o.professor, o.capacidade, o.inscritos, o.livres]), [['Professor Dois', 2, 1, 1], ['Professor Um', 3, 1, 2]]);
  assert.deepEqual(ins.etapas, [{etapa: 'Etapa relatório', ofertas: 2, capacidade: 5, inscritos: 2, livres: 3, inscritos_ofertas_inativas: 0}]);
  assert.deepEqual(ins.sem_inscricao, [{aluno: 'Ana Cancelada', turma: 'Turma relatório'}, {aluno: 'Bruna Sem Inscrição', turma: 'Turma relatório'}], 'inativo fora; cancelada conta como sem inscrição');
  assert.equal(ins.sem_inscricao_truncado, false);
  // bancas e notas
  const b = j(val(f1.coordinator, `SELECT sgtca.relatorio_bancas_campanha(${lit(ids.campaign)})`));
  assert.equal(b.projetos.length, 2);
  const row1 = b.projetos.find(x => x.estado_projeto === 'ajustes_requeridos'), row2 = b.projetos.find(x => x !== row1);
  assert.deepEqual([row1.nota_final, row1.nota_maxima, row1.avaliacoes_confirmadas, row1.ausencias, row1.membros, row1.liberada, row1.orientador, row1.banca],
   [7.5, 10, 2, 1, 3, true, 'Professor Um', 'enviada']);
  assert.ok(row1.aprovacao_registrada_em && row1.data_banca);
  assert.deepEqual([row2.nota_final, row2.avaliacoes_confirmadas, row2.liberada], [null, 0, false]);
  assert.ok(!/"nota":|parecer|comentario|Parecer sintético/.test(JSON.stringify(b)), 'sem notas individuais nem pareceres');
  assert.deepEqual(b.resumo, {projetos: 2, restritos: 0, com_banca: 2, banca_enviada: 2, agendadas: 1, com_nota_final: 1, liberadas: 1, aprovacoes_registradas: 1,
   aprovados: 0, reprovados: 0, revogados: 0, nota_media: 7.5, nota_minima: 7.5, nota_maxima_obtida: 7.5});
  // acesso: professor/aluno/avaliador não; quem gerencia campanha sem banca.gerenciar não vê notas
  for (const who of [f1.professor, f1.student, f1.specialist]) {
   denied(api(who, `SELECT sgtca.relatorio_inscricoes_campanha(${lit(ids.campaign)})`), /SGTCA_ACESSO_NEGADO/);
   denied(api(who, `SELECT sgtca.relatorio_bancas_campanha(${lit(ids.campaign)})`), /SGTCA_ACESSO_NEGADO/);
   denied(api(who, `SELECT sgtca.relatorio_acervo(NULL)`), /SGTCA_ACESSO_NEGADO|SGTCA_PERMISSAO/);
  }
  // revisão 065: bloqueio de banca.gerenciar por projeto esconde só aquela linha (banca e nota)
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(f1.coordinator)},'banca.gerenciar','projeto',${lit(f1.project)},'Conflito de interesse sintético')`);
  const blocked = j(val(f1.coordinator, `SELECT sgtca.relatorio_bancas_campanha(${lit(ids.campaign)})`));
  const hidden = blocked.projetos.find(x => x.restrito === true);
  assert.ok(hidden); assert.deepEqual([hidden.nota_final, hidden.banca, hidden.data_banca, hidden.liberada, hidden.aprovacao_registrada_em, hidden.avaliacoes_confirmadas],
   [null, null, null, null, null, null]);
  assert.equal(blocked.resumo.restritos, 1); assert.equal(blocked.resumo.com_nota_final, 0); assert.equal(blocked.resumo.nota_media, null);
  denied(api(f1.coordinator, `SELECT sgtca.consultar_resultado_banca(${lit(f1.board)})`), /BANCA_NAO_AUTORIZADA/);
  // elegibilidade segue a regra da inscrição: turma desativada deixa de contar
  query(`UPDATE sgtca.turmas_academicas SET ativa=false WHERE id=${lit(ids.klass)}`);
  const off = j(val(f1.coordinator, `SELECT sgtca.relatorio_inscricoes_campanha(${lit(ids.campaign)})`));
  assert.deepEqual([off.resumo.elegiveis, off.resumo.sem_inscricao, off.sem_inscricao.length], [0, 0, 0]);
  query(`UPDATE sgtca.turmas_academicas SET ativa=true WHERE id=${lit(ids.klass)}`);
  // oferta inativa: livres 0 e fora das somas da etapa
  query(`UPDATE sgtca.ofertas_orientacao SET ativa=false WHERE id=${lit(ids.offerB)}`);
  const inact = j(val(f1.coordinator, `SELECT sgtca.relatorio_inscricoes_campanha(${lit(ids.campaign)})`));
  assert.deepEqual(inact.etapas, [{etapa: 'Etapa relatório', ofertas: 1, capacidade: 3, inscritos: 1, livres: 2, inscritos_ofertas_inativas: 1}]);
  assert.equal(inact.ofertas.find(o => o.professor === 'Professor Dois').livres, 0);
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,motivo) VALUES(${lit(f2.coordinator)},'banca.gerenciar','Bloqueio sintético para teste')`);
  assert.equal(j(val(f2.coordinator, `SELECT sgtca.relatorio_inscricoes_campanha(${lit(ids.campaign)})`)).resumo.inscritos, 2);
  denied(api(f2.coordinator, `SELECT sgtca.relatorio_bancas_campanha(${lit(ids.campaign)})`), /SGTCA_ACESSO_NEGADO/);
  denied(api(f1.coordinator, `SELECT sgtca.relatorio_inscricoes_campanha(${lit(randomUUID())})`), /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  // acervo
  const a = j(val(f1.coordinator, `SELECT sgtca.relatorio_acervo(NULL)`));
  for (const k of ['por_estado', 'publicados_por_ano', 'publicados_por_area', 'tcas_aprovados', 'retiradas_pendentes']) assert.ok(k in a, k);
  assert.ok(a.tcas_aprovados.total >= 1);
  denied(api(f1.coordinator, `SELECT sgtca.relatorio_acervo(1800)`), /SGTCA_FILTRO_INVALIDO/);
  // auditoria sem dados
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao IN ('relatorio.inscricoes_consultado','relatorio.bancas_consultado') AND id_recurso=${lit(ids.campaign)} AND metadados='{}'::jsonb`), '6');
  assert.ok(Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='relatorio.acervo_consultado'`)) >= 1);
  for (const fn of ['relatorio_inscricoes_campanha(uuid)', 'relatorio_bancas_campanha(uuid)', 'relatorio_acervo(integer)', '_elegiveis_campanha_065(uuid)'])
   for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
    assert.equal(query(`SELECT has_function_privilege(${lit(role)},'sgtca.${fn}','EXECUTE')`), role === 'sgtca_api' && !fn.startsWith('_') ? 't' : 'f', role + fn);
 });

 await check('053 não concede nada a service_role/anon/authenticated/PUBLIC e o inventário 050 continua vazio', () => {
  assert.equal(query(`SELECT count(*) FROM pg_proc p WHERE p.pronamespace IN('public'::regnamespace,'sgtca'::regnamespace) AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e') AND (p.proowner='service_role'::regrole OR has_function_privilege('service_role',p.oid,'EXECUTE'))`), '0');
  assert.equal(query(`SELECT count(*) FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace AND p.proname IN ('salvar_avaliacao_banca','confirmar_avaliacao_banca','consultar_minha_avaliacao_banca','aplicar_modelo_avaliacao_banca','controlar_janela_avaliacao_banca','consultar_andamento_avaliacoes_banca','registrar_ausencia_membro_banca','alterar_avaliacao_confirmada_banca','consultar_resultado_banca','consultar_meu_resultado_banca','gerenciar_resultado_banca','registrar_aprovacao_banca','listar_candidatas_versao_final','confirmar_versao_final','permitir_publicacao_acervo','retirar_autorizacao_acervo_titular','listar_meus_tcas_acervo','publicar_item_acervo') AND (NOT p.prosecdef OR p.proowner<>'sgtca_owner'::regrole OR has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE') OR NOT has_function_privilege('sgtca_api',p.oid,'EXECUTE') OR p.proconfig IS NULL)`), '0');
 });
 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'board-evaluation-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
