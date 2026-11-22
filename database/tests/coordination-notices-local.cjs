'use strict';
// Ensaio SQL sintético e isolado da migração 088 (F2-G: lembrete a quem não se inscreveu e comunicado da coordenação).
// Aplica baseline + todas as migrações num banco temporário (sgtca_test_<16 hex>) de um PostgreSQL LOCAL descartável.
// Porta: SGTCA_LOCAL_PG_PORT (só 554xx; padrão 55432). Usuário sgtca_local por confiança local, via psql.
// Sem dotenv, sem serviço remoto, sem dados reais.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {ROLE_SETUP} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const port = process.env.SGTCA_LOCAL_PG_PORT || '55432';
if (!/^554\d\d$/.test(port)) throw new Error('SGTCA_LOCAL_PG_PORT precisa ser uma porta 554xx');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const report = {database, port, scope: 'synthetic-local-postgresql-coordination-notices', checks: [], migrations: [], limitations: [
 'Dados sintéticos; Auth simulado (sgtca.actor_id gerado aqui). A rota HTTP e as telas ficam nos testes Node.'
]};
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
const psqlArgs = db => ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', 'sgtca_local', '-d', db];
function raw(sql, db = database) {
 if (db !== 'postgres' && db !== database) throw new Error('BANCO_NEGADO');
 const r = spawnSync('psql', psqlArgs(db), {input: sql, encoding: 'utf8', env, maxBuffer: 32 * 1024 * 1024, timeout: 120000});
 return {code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim()};
}
function rawAsync(sql) {
 return new Promise(resolve => {
  const c = spawn('psql', psqlArgs(database), {env}); let out = '', err = '';
  c.stdout.on('data', b => out += b); c.stderr.on('data', b => err += b);
  c.on('close', code => resolve({code, out: out.trim(), err: err.trim()})); c.stdin.end(sql);
 });
}
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava erro ' + marker); assert.match(r.err, marker, r.err);}
const FRESH = `extract(epoch FROM clock_timestamp())::bigint::text`;
const api = (actor, sql, extra = '') => `BEGIN; SET LOCAL ROLE sgtca_api; ${actor === null ? '' : `SELECT set_config('sgtca.actor_id',${lit(actor)},true);`} SELECT set_config('sgtca.request_id',${lit(randomUUID())},true); SELECT set_config('sgtca.auth_time',${FRESH},true); SELECT set_config('sgtca.auth_aal','aal2',true); ${extra} ${sql}; COMMIT;`;
const last = s => s.split(/\r?\n/).filter(Boolean).at(-1);
const j = s => JSON.parse(last(s));
const call = (actor, sql) => j(query(api(actor, sql)));
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const count = sql => Number(query(sql));

function person(nome, tipo, funcao, escopo) {
 const id = randomUUID();
 query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(tipo)});` +
  (funcao ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(id)},${lit(funcao)},${lit(escopo ? escopo[0] : 'global')},${escopo ? lit(escopo[1]) : 'NULL'},'Atribuição sintética F2-G');` : ''));
 return id;
}

async function main() {
 report.version = query('SHOW server_version;', 'postgres');
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(migrations.includes('202611180088_coordination_notices.sql'));
 for (const file of migrations) {
  report.stage = file; let source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
  // 070: como no harness comum, a MFA de equipe fica desligada só neste banco descartável.
  if (source.includes('CREATE TABLE sgtca.configuracao_seguranca')) source += '\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;';
  query(source);
 }
 delete report.stage;

 // ------------------------------------------------------------ cenário sintético
 const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID(), turmaA = randomUUID(), turmaB = randomUUID();
 const campA = randomUUID(), campB = randomUUID(), campRasc = randomUUID(), offerA = randomUUID();
 const code = p => (p + '-' + randomUUID().slice(0, 6)).toUpperCase();
 const coord = person('Coordenação Geral', 'professor', 'coordenacao');
 const coordB = person('Coordenação Só B', 'professor', 'coordenacao', ['campanha', campB]);
 const helena = person('Helena Brandão', 'professor', 'professor_orientador');
 const otavio = person('Otávio Reis', 'professor', 'professor_orientador');
 const sec = person('Secretaria Sintética', 'admin', 'secretaria');
 const ana = person('Ana Júlia Prado', 'aluno', 'aluno'), bia = person('Beatriz Lima', 'aluno', 'aluno');
 const caio = person('Caio Nunes', 'aluno', 'aluno'), duda = person('Duda Torres', 'aluno', 'aluno');
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},${lit(code('F2G'))},'Unidade F2-G');
  INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(stage)},${lit(unit)},'E1','Etapa 1');
  INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(cycle)},${lit(code('CIC'))},'Ciclo 2026','2026-01-01','2027-12-31');
  INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(turmaA)},${lit(cycle)},${lit(stage)},'TA','3º A'),(${lit(turmaB)},${lit(cycle)},${lit(stage)},'TB','3º B');
  INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
   (${lit(campA)},${lit(cycle)},${lit(code('A'))},'Campanha Ágora','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '3 days'),
   (${lit(campB)},${lit(cycle)},${lit(code('B'))},'Campanha Bosque','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '3 days'),
   (${lit(campRasc)},${lit(cycle)},${lit(code('R'))},'Campanha Rascunho','rascunho',NULL,NULL);
  INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES
   (${lit(offerA)},${lit(campA)},${lit(stage)},${lit(helena)},'Profa. Helena',10,0);
  INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(campA)},${lit(turmaA)}),(${lit(campB)},${lit(turmaB)}),(${lit(campRasc)},${lit(turmaA)});`);
 for (const [s, t] of [[ana, turmaA], [bia, turmaA], [caio, turmaA], [duda, turmaB]])
  query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(s)},${lit(t)},clock_timestamp()-interval '2 days')`);
 // Ana se inscreve: não recebe lembrete.
 call(ana, `SELECT sgtca.inscrever_em_campanha(${lit(campA)},${lit(offerA)},${lit(randomUUID())})`);
 const avisos = (who, campanha) => count(`SELECT count(*) FROM public.notificacoes WHERE id_usuario=${lit(who)} AND chave_dedup LIKE ${lit('lembrete_inscricao:' + campanha + ':%')}`);
 const eventos = (acao, recurso) => count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao=${lit(acao)}${recurso ? ` AND id_recurso=${lit(recurso)}` : ''}`);
 const lembrar = (who, camp, frase = null) => call(who, `SELECT sgtca.enviar_lembrete_inscricao(${lit(camp)},${lit(frase)})`);
 const lembrarSql = (camp, frase = null) => `SELECT sgtca.enviar_lembrete_inscricao(${lit(camp)},${lit(frase)})`;
 const hoje = query(`SELECT to_char((clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date,'YYYY-MM-DD')`);
 const dia = n => query(`SELECT to_char((clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date + ${Number(n)},'YYYY-MM-DD')`);
 const publicarSql = (o) => `SELECT sgtca.publicar_comunicado(${lit(o.chave || randomUUID())},${lit(o.texto)},${lit(o.publico)},${lit(o.recorte)},${lit(o.campanha)},${lit(o.turma)},${lit(o.ate || dia(7))}::date)`;
 const publicar = (who, o) => call(who, publicarSql(o));
 const meus = who => call(who, 'SELECT sgtca.meus_comunicados()').itens;

 await check('grants: só sgtca_api executa as RPCs novas; tabelas fechadas; internas e renomeadas fora do alcance', () => {
  const rpcs = ['sgtca.situacao_lembrete_inscricao(uuid)', 'sgtca.enviar_lembrete_inscricao(uuid,text)', 'sgtca.publicar_comunicado(uuid,text,text,text,uuid,uuid,date)',
   'sgtca.encerrar_comunicado(uuid)', 'sgtca.listar_comunicados_coordenacao()', 'sgtca.meus_comunicados()', 'sgtca.exportar_meus_dados()', 'sgtca.painel_excluir_conta(text,uuid,text)'];
  const internas = ['sgtca._exportar_meus_dados_antes_088()', 'sgtca._painel_excluir_conta_antes_088(text,uuid,text)', 'sgtca._linha_088(text,integer,text)',
   'sgtca._exigir_alcance_comunicado_088(text,uuid,uuid)', 'sgtca._hoje_088()'];
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance']) {
   for (const f of rpcs) assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', role + ' ' + f);
   for (const f of internas) assert.equal(query(`SELECT has_function_privilege(${lit(role)},${lit(f)},'EXECUTE')`), 'f', role + ' ' + f);
   for (const t of ['sgtca.lembretes_inscricao', 'sgtca.comunicados_coordenacao'])
    assert.equal(query(`SELECT has_table_privilege(${lit(role)},${lit(t)},'SELECT,INSERT,UPDATE,DELETE')`), 'f', role + ' ' + t);
  }
  // Cadeia de embrulhos: a vigente chama a renomeada, que chama a da 080 (_exportar_meus_dados_079 … 069).
  assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca.exportar_meus_dados()'::regprocedure`), /_exportar_meus_dados_antes_088\(\)/);
  assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._exportar_meus_dados_antes_088()'::regprocedure`), /_exportar_meus_dados_079\(\)/);
  assert.match(query(`SELECT prosrc FROM pg_proc WHERE oid='sgtca._painel_excluir_conta_antes_088(text,uuid,text)'::regprocedure`), /_painel_excluir_conta_074\(/);
 });

 await check('lembrete: situação mostra campanha aberta e 2 sem inscrição; só a coordenação com campanhas.gerenciar consulta', () => {
  const s = call(coord, `SELECT sgtca.situacao_lembrete_inscricao(${lit(campA)})`);
  assert.equal(s.aberta, true); assert.equal(s.sem_inscricao, 2); assert.equal(s.enviado_hoje, null); assert.equal(s.limite_conta_dia, 10);
  for (const who of [ana, helena, sec, coordB]) denied(api(who, `SELECT sgtca.situacao_lembrete_inscricao(${lit(campA)})`), /SGTCA_ACESSO_NEGADO/);
  denied(api(null, `SELECT sgtca.situacao_lembrete_inscricao(${lit(campA)})`), /SGTCA_ATOR|ator/i);
 });

 await check('lembrete: negado a aluno, orientador, secretaria, coordenação de outra campanha e sem ator; nada é criado', () => {
  for (const who of [bia, helena, sec, coordB]) denied(api(who, lembrarSql(campA)), /SGTCA_ACESSO_NEGADO/);
  denied(api(null, lembrarSql(campA)), /SGTCA_ATOR|ator/i);
  assert.equal(count(`SELECT count(*) FROM sgtca.lembretes_inscricao`), 0);
  assert.equal(avisos(bia, campA), 0);
 });

 await check('lembrete: frase com mais de uma frase ou com mais de 160 caracteres é recusada; campanha em rascunho recusa', () => {
  denied(api(coord, lembrarSql(campA, 'Primeira frase. Segunda frase.')), /LEMBRETE_FRASE_INVALIDA/);
  denied(api(coord, lembrarSql(campA, 'x'.repeat(161))), /LEMBRETE_FRASE_INVALIDA/);
  denied(api(coord, lembrarSql(campRasc)), /LEMBRETE_CAMPANHA_FECHADA/);
  assert.equal(count(`SELECT count(*) FROM sgtca.lembretes_inscricao`), 0);
 });

 await check('lembrete: um aviso por aluno elegível sem inscrição, texto fixo + uma frase; auditoria sem o texto', () => {
  const r = lembrar(coord, campA, 'Procurem a secretaria se tiverem dúvida!');
  assert.equal(r.ja_enviado, false); assert.equal(r.destinatarios, 2);
  assert.equal(avisos(bia, campA), 1); assert.equal(avisos(caio, campA), 1);
  assert.equal(avisos(ana, campA), 0, 'quem já se inscreveu não recebe');
  assert.equal(avisos(duda, campA), 0, 'aluno de turma não elegível não recebe');
  const n = JSON.parse(query(`SELECT row_to_json(n) FROM public.notificacoes n WHERE id_usuario=${lit(bia)} AND chave_dedup LIKE 'lembrete_inscricao:%'`));
  assert.equal(n.titulo, 'Falta a sua inscrição'); assert.equal(n.link, '/campaigns'); assert.equal(n.tipo, 'sistema');
  assert.match(n.corpo, /Campanha Ágora/); assert.match(n.corpo, /Recado da coordenação: Procurem a secretaria se tiverem dúvida!$/);
  assert.equal(eventos('lembrete_inscricao.enviado', campA), 1);
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE metadados::text LIKE '%secretaria se tiverem%'`), 0);
 });

 await check('lembrete idempotente: o segundo clique no mesmo dia devolve o envio feito, sem aviso nem evento novo', () => {
  const r = lembrar(coord, campA, 'Outra frase qualquer');
  assert.equal(r.ja_enviado, true); assert.equal(r.destinatarios, 2);
  assert.equal(avisos(bia, campA), 1); assert.equal(eventos('lembrete_inscricao.enviado', campA), 1);
  assert.equal(count(`SELECT count(*) FROM sgtca.lembretes_inscricao WHERE id_campanha=${lit(campA)}`), 1);
  const s = call(coord, `SELECT sgtca.situacao_lembrete_inscricao(${lit(campA)})`);
  assert.equal(s.enviado_hoje.destinatarios, 2); assert.equal(s.enviado_hoje.por_voce, true); assert.equal(s.enviados_pela_conta_hoje, 1);
 });

 await check('lembrete: dois cliques ao mesmo tempo (duas transações) geram um envio só', async () => {
  const [a, b] = await Promise.all([rawAsync(api(coordB, lembrarSql(campB))), rawAsync(api(coordB, lembrarSql(campB)))]);
  assert.equal(a.code, 0, a.err); assert.equal(b.code, 0, b.err);
  const flags = [j(a.out).ja_enviado, j(b.out).ja_enviado].sort();
  assert.deepEqual(flags, [false, true]);
  assert.equal(count(`SELECT count(*) FROM sgtca.lembretes_inscricao WHERE id_campanha=${lit(campB)}`), 1);
  assert.equal(avisos(duda, campB), 1); assert.equal(eventos('lembrete_inscricao.enviado', campB), 1);
 });

 await check('lembrete: limite de 10 envios por conta por dia', () => {
  const coord3 = person('Coordenação Três', 'professor', 'coordenacao');
  for (let i = 0; i < 10; i++) {
   const c = randomUUID();
   query(`INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES(${lit(c)},${lit(cycle)},${lit(code('L' + i))},'Campanha Limite ${i}','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
    INSERT INTO sgtca.lembretes_inscricao(id_campanha,dia,destinatarios,enviado_por) VALUES(${lit(c)},(clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date,1,${lit(coord3)})`);
  }
  const c = randomUUID();
  query(`INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES(${lit(c)},${lit(cycle)},${lit(code('LX'))},'Campanha Além','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(c)},${lit(turmaA)})`);
  denied(api(coord3, lembrarSql(c)), /AVISOS_COORDENACAO_LIMITE/);
  assert.equal(lembrar(coord, c).ja_enviado, false, 'outra conta não é afetada');
 });

 let geral, turma, camp;
 await check('comunicado: publicar (escola, campanha, turma) só com campanhas.gerenciar no alcance; auditoria sem o texto', () => {
  geral = publicar(coord, {texto: 'Reunião geral de orientadores na sexta, 14h, no auditório.', publico: 'orientadores', recorte: 'geral'});
  assert.equal(geral.ja_existia, false); assert.equal(geral.situacao, 'em_exibicao'); assert.equal(geral.escrito_por_voce, true);
  turma = publicar(coord, {texto: 'Turma 3º A: entreguem o termo assinado até dia 25.', publico: 'alunos', recorte: 'turma', turma: turmaA});
  camp = publicar(coordB, {texto: 'Campanha Bosque: as vagas da Profa. Lúcia foram ampliadas.', publico: 'todos', recorte: 'campanha', campanha: campB});
  assert.equal(camp.campanha.nome, 'Campanha Bosque');
  for (const who of [ana, helena, sec]) denied(api(who, publicarSql({texto: 'Teste', publico: 'alunos', recorte: 'geral'})), /SGTCA_ACESSO_NEGADO/);
  denied(api(coordB, publicarSql({texto: 'Teste', publico: 'alunos', recorte: 'geral'})), /SGTCA_ACESSO_NEGADO/);
  denied(api(coordB, publicarSql({texto: 'Teste', publico: 'alunos', recorte: 'campanha', campanha: campA})), /SGTCA_ACESSO_NEGADO/);
  denied(api(coordB, publicarSql({texto: 'Teste', publico: 'alunos', recorte: 'turma', turma: turmaA})), /SGTCA_ACESSO_NEGADO/);
  denied(api(null, publicarSql({texto: 'Teste', publico: 'alunos', recorte: 'geral'})), /SGTCA_ATOR|ator/i);
  assert.equal(eventos('comunicado.publicado'), 3);
  assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE metadados::text LIKE '%auditório%'`), 0);
 });

 await check('comunicado: entrada inválida recusada (texto vazio/281, validade passada ou > 60 dias, alcance incoerente)', () => {
  denied(api(coord, publicarSql({texto: '   ', publico: 'alunos', recorte: 'geral'})), /COMUNICADO_TEXTO_INVALIDO/);
  denied(api(coord, publicarSql({texto: 'x'.repeat(281), publico: 'alunos', recorte: 'geral'})), /COMUNICADO_TEXTO_INVALIDO/);
  denied(api(coord, publicarSql({texto: 'Ok', publico: 'alunos', recorte: 'geral', ate: dia(61)})), /COMUNICADO_VALIDADE_INVALIDA/);
  denied(api(coord, publicarSql({texto: 'Ok', publico: 'alunos', recorte: 'geral', ate: dia(-1)})), /COMUNICADO_VALIDADE_INVALIDA/);
  denied(api(coord, publicarSql({texto: 'Ok', publico: 'pais', recorte: 'geral'})), /COMUNICADO_INVALIDO/);
  denied(api(coord, publicarSql({texto: 'Ok', publico: 'alunos', recorte: 'geral', campanha: campA})), /COMUNICADO_INVALIDO/);
  denied(api(coord, publicarSql({texto: 'Ok', publico: 'alunos', recorte: 'turma', turma: randomUUID()})), /COMUNICADO_TURMA_NAO_ENCONTRADA/);
  const r = publicar(coord, {texto: '  Linha um\r\n  linha   dois ', publico: 'alunos', recorte: 'geral', ate: hoje});
  assert.equal(r.texto, 'Linha um linha dois');
  query(`UPDATE sgtca.comunicados_coordenacao SET encerrado_em=clock_timestamp(), encerrado_por=${lit(coord)}, motivo_encerramento='coordenacao' WHERE id=${lit(r.id)}`);
 });

 await check('comunicado idempotente: a mesma chave devolve o criado; com outro conteúdo, recusa; nada duplica', () => {
  const chave = randomUUID();
  const a = publicar(coord, {chave, texto: 'Aviso com chave.', publico: 'alunos', recorte: 'turma', turma: turmaB});
  const b = publicar(coord, {chave, texto: 'Aviso com chave.', publico: 'alunos', recorte: 'turma', turma: turmaB});
  assert.equal(a.ja_existia, false); assert.equal(b.ja_existia, true); assert.equal(a.id, b.id);
  denied(api(coord, publicarSql({chave, texto: 'Outro texto.', publico: 'alunos', recorte: 'turma', turma: turmaB})), /COMUNICADO_CHAVE_REUTILIZADA/);
  assert.equal(count(`SELECT count(*) FROM sgtca.comunicados_coordenacao WHERE chave_cliente=${lit(chave)}`), 1);
  assert.equal(eventos('comunicado.publicado', a.id), 1);
 });

 await check('comunicado: o público certo vê no Início (aluno da turma, orientador, campanha); os outros não', () => {
  const textos = who => meus(who).map(i => i.texto);
  assert.ok(textos(ana).includes(turma.texto)); assert.ok(textos(bia).includes(turma.texto));
  assert.ok(!textos(duda).includes(turma.texto), 'outra turma não vê');
  assert.ok(textos(duda).includes(camp.texto), 'aluno elegível da campanha B vê');
  assert.ok(!textos(ana).includes(camp.texto), 'aluno fora da campanha B não vê');
  assert.ok(textos(helena).includes(geral.texto)); assert.ok(textos(otavio).includes(geral.texto));
  assert.ok(!textos(ana).includes(geral.texto), 'aluno não vê o de orientadores');
  assert.ok(!textos(otavio).includes(turma.texto));
  assert.ok(textos(sec).length === 0, 'conta administrativa não é aluno nem orientador');
  const item = meus(ana)[0];
  assert.deepEqual(Object.keys(item).sort(), ['exibir_ate', 'id', 'publicado_em', 'texto'], 'sem autor nem alcance');
 });

 await check('comunicado: encerrar some do Início na hora; fora do alcance responde "não encontrado"; repetir não duplica evento', () => {
  denied(api(coordB, `SELECT sgtca.encerrar_comunicado(${lit(turma.id)})`), /COMUNICADO_NAO_ENCONTRADO/);
  denied(api(ana, `SELECT sgtca.encerrar_comunicado(${lit(turma.id)})`), /COMUNICADO_NAO_ENCONTRADO/);
  denied(api(coord, `SELECT sgtca.encerrar_comunicado(${lit(randomUUID())})`), /COMUNICADO_NAO_ENCONTRADO/);
  const r = call(coord, `SELECT sgtca.encerrar_comunicado(${lit(turma.id)})`);
  assert.equal(r.ja_encerrado, false); assert.equal(r.situacao, 'encerrado');
  assert.ok(!meus(ana).some(i => i.id === turma.id));
  assert.equal(call(coord, `SELECT sgtca.encerrar_comunicado(${lit(turma.id)})`).ja_encerrado, true);
  assert.equal(eventos('comunicado.encerrado', turma.id), 1);
  // A coordenação global encerra também o de campanha escrito por outra pessoa.
  assert.equal(call(coord, `SELECT sgtca.encerrar_comunicado(${lit(camp.id)})`).ja_encerrado, false);
 });

 await check('comunicado: lista da coordenação respeita o alcance; aluno e secretaria não listam', () => {
  const todos = call(coord, 'SELECT sgtca.listar_comunicados_coordenacao()');
  assert.equal(todos.pode_geral, true); assert.ok(todos.itens.length >= 4);
  const soB = call(coordB, 'SELECT sgtca.listar_comunicados_coordenacao()');
  assert.equal(soB.pode_geral, false);
  assert.deepEqual(soB.itens.map(i => i.id), [camp.id]);
  assert.equal(soB.itens[0].escrito_por_voce, true);
  for (const who of [ana, helena, sec]) denied(api(who, 'SELECT sgtca.listar_comunicados_coordenacao()'), /SGTCA_ACESSO_NEGADO/);
 });

 await check('comunicado: limite de 10 publicações por conta por dia (a repetição idempotente não conta)', () => {
  const c4 = person('Coordenação Quatro', 'professor', 'coordenacao');
  const chave = randomUUID();
  for (let i = 0; i < 10; i++) publicar(c4, {chave: i === 0 ? chave : undefined, texto: `Comunicado ${i}`, publico: 'alunos', recorte: 'geral'});
  assert.equal(publicar(c4, {chave, texto: 'Comunicado 0', publico: 'alunos', recorte: 'geral'}).ja_existia, true);
  denied(api(c4, publicarSql({texto: 'Comunicado 11', publico: 'alunos', recorte: 'geral'})), /AVISOS_COORDENACAO_LIMITE/);
  assert.equal(meus(ana).length, 3, 'o Início mostra no máximo 3');
  query(`UPDATE sgtca.comunicados_coordenacao SET encerrado_em=clock_timestamp(), encerrado_por=${lit(c4)}, motivo_encerramento='coordenacao' WHERE criado_por=${lit(c4)}`);
 });

 await check('LGPD: "Meus dados" traz lembretes e comunicados da coordenação; o aluno recebe o lembrete nos avisos; nada para quem não escreveu', () => {
  const d = call(coord, 'SELECT sgtca.exportar_meus_dados()');
  assert.ok(d.conta && Array.isArray(d.projetos), 'o arquivo anterior continua inteiro');
  assert.match(d.observacao, /avisos_da_coordenacao/);
  assert.ok(d.avisos_da_coordenacao.lembretes_de_inscricao_enviados.some(l => l.campanha === 'Campanha Ágora' && l.frase === 'Procurem a secretaria se tiverem dúvida!'));
  assert.ok(d.avisos_da_coordenacao.comunicados.some(c => c.texto === geral.texto && c.escrito_por_voce === true));
  assert.ok(d.avisos_da_coordenacao.comunicados.some(c => c.texto === camp.texto && c.escrito_por_voce === false && c.encerrado_por_voce === true));
  assert.equal(JSON.stringify(d.avisos_da_coordenacao).includes(coordB), false, 'sem id de outra pessoa');
  const a = call(bia, 'SELECT sgtca.exportar_meus_dados()');
  assert.equal(a.avisos_da_coordenacao, undefined);
  assert.ok(a.avisos_recebidos.some(n => n.titulo === 'Falta a sua inscrição'));
  assert.equal(eventos('lgpd.dados_exportados'), 2, 'a exportação continua auditada uma vez por pedido');
 });

 await check('LGPD: excluir a conta encerra os comunicados em exibição dela (motivo conta_excluida) e mantém o registro', () => {
  const vivo = publicar(coordB, {texto: 'Comunicado de quem vai sair.', publico: 'alunos', recorte: 'campanha', campanha: campB});
  const outro = publicar(coord, {texto: 'Comunicado de quem fica.', publico: 'alunos', recorte: 'campanha', campanha: campB});
  assert.ok(meus(duda).some(i => i.id === vivo.id));
  const gestor = person('Gestor Sintético', 'admin', 'gestor_permissoes'), S = 'C'.repeat(43);
  query(`INSERT INTO sgtca.painel_liberacoes(id_usuario,codigo_hash,expira_em,sessao_hash,ativada_em,risco_ate)
   VALUES(${lit(gestor)},${lit('0'.repeat(64))},now()+interval '1 hour',encode(sha256(convert_to(${lit(S)},'UTF8')),'hex'),now(),now()+interval '15 minutes')`);
  denied(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(coordB)},'excluir_conta')`), /PAINEL_CONFIRMACAO_MFA/);
  assert.ok(meus(duda).some(i => i.id === vivo.id), 'recusa do painel não muda nada');
  const r = j(query(api(gestor, `SELECT sgtca.painel_excluir_conta(${lit(S)},${lit(coordB)},'excluir_conta')`, `SELECT set_config('sgtca.mfa_recente','1',true);`)));
  assert.equal(r.excluida, true);
  assert.equal(query(`SELECT motivo_encerramento FROM sgtca.comunicados_coordenacao WHERE id=${lit(vivo.id)}`), 'conta_excluida');
  assert.equal(query(`SELECT encerrado_em IS NULL FROM sgtca.comunicados_coordenacao WHERE id=${lit(outro.id)}`), 't');
  assert.equal(count(`SELECT count(*) FROM sgtca.lembretes_inscricao WHERE enviado_por=${lit(coordB)}`), 1, 'registro do lembrete fica');
  assert.ok(!meus(duda).some(i => i.id === vivo.id)); assert.ok(meus(duda).some(i => i.id === outro.id));
 });
 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres');
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'coordination-notices-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
