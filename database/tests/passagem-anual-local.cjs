'use strict';
// R6-A (121): passagem de ano por turma e ano letivo (I-1) e mesma contagem de alunos no assistente e em "Abrir" (I-2).
// Aplica baseline + todas as migrações num banco temporário do PostgreSQL local (porta 554xx). Só dados fictícios.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { createLocalTestClient } = require('./local-test-client.cjs');
const { ROLE_SETUP, IDENTITY_SQL } = require('./pg-client-helper.cjs');

const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const { raw } = createLocalTestClient({ database });
const report = { database, checks: [] };
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) { const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out; }
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(id)},true);` +
    `SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);${sql};COMMIT;`;
const json = (id, sql) => JSON.parse(query(rt(id, sql)).split(/\r?\n/).filter(Boolean).at(-1));
function denied(id, sql, marker) { const r = raw(rt(id, sql)); assert.notEqual(r.code, 0, 'esperava ' + marker); assert.match(r.err, marker, r.err); }
const count = sql => Number(query(sql));
async function check(name, fn) { await fn(); report.checks.push(name); console.log('PASS ' + name); }
function person(nome, role, grant) {
    const id = randomUUID();
    query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit(nome)},${lit('p' + id.slice(0, 8) + '@escola.example')},${lit(role)},true);` +
        (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao,inicio_em)
            VALUES(${lit(id)},${lit(grant)},'global','Concessão sintética R6-A',clock_timestamp()-interval '1 day');` : ''));
    return id;
}

async function main() {
    assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|554\d\d$/);
    report.version = query('SHOW server_version;', 'postgres');
    query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
    query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
    query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
    query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
    const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
    assert.ok(migrations.includes('202611280121_passagem_anual_e_vagas.sql'), 'a 121 precisa estar entre as migrações (pode haver posteriores)');
    for (const file of migrations) { report.stage = file; query(fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8')); }
    delete report.stage;

    const unit = randomUUID(), AF = randomUUID(), EM = randomUUID();
    query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(unit)},'R6A','Colégio Sintético');
        INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(AF)},${lit(unit)},'R6A-AF','Anos finais'),
            (${lit(EM)},${lit(unit)},'R6A-EM','Ensino médio');`);
    const sec = person('Secretaria Sintética', 'admin', 'secretaria');
    const sec2 = person('Outra Secretaria', 'admin', 'secretaria');
    const outsider = person('Professor Sintético', 'professor', 'professor_orientador');
    const call = (actor, fn, ...args) => json(actor, `SELECT sgtca.${fn}(${args.map(lit).join(',')})`);
    const t = {};
    for (const [serie, etapa] of [['8', AF], ['9', AF], ['1EM', EM], ['2EM', EM], ['3EM', EM]]) t[serie] = call(sec, 'turmas_criar_117', etapa, serie).id;
    const student = (nome, serie) => { const id = person(nome, 'aluno', 'aluno'); call(sec, 'turmas_matricular_117', t[serie], id); return id; };
    const ana = student('Ana Oitavo', '8'), bruno = student('Bruno Nono', '9'), dora = student('Dora Nono Desativada', '9');
    const caio = student('Caio Primeiro', '1EM'), elis = student('Elis Segundo', '2EM'), fabio = student('Fábio Terceiro', '3EM');
    call(sec, 'alterar_situacao_conta', dora, 'false', 'Conta desativada no meio do ano (teste).');
    const arr = ids => `{${ids.join(',')}}`;
    const preview = (actor, ids) => call(actor, 'turmas_prever_passagem_117', arr(ids));
    const confirm = (actor, ids, rows, versao) => call(actor, 'turmas_confirmar_passagem_117', arr(ids), JSON.stringify(rows), versao);
    const confirmSql = (ids, rows, versao) => `SELECT sgtca.turmas_confirmar_passagem_117(${lit(arr(ids))},${lit(JSON.stringify(rows))},${lit(versao)})`;
    const defaults = p => p.alunos.map(a => ({ id_vinculo: a.id_vinculo, resultado: a.resultado }));
    const turmaDe = id => query(`SELECT COALESCE((SELECT p.serie_codigo FROM sgtca.matriculas_permanentes m JOIN sgtca.turmas_permanentes p ON p.id=m.id_turma
        WHERE m.id_aluno=${lit(id)} AND m.fim_em IS NULL),'-')`);
    const ativo = id => query(`SELECT ativo FROM public.usuarios WHERE id=${lit(id)}`) === 't';
    const funcaoAluno = id => count(`SELECT count(*) FROM sgtca.atribuicoes_funcoes WHERE id_usuario=${lit(id)} AND funcao_codigo='aluno'
        AND revogada_em IS NULL AND COALESCE(fim_em,'infinity')>clock_timestamp()`);
    const passagemId = serie => query(`SELECT id FROM sgtca.passagens_anuais WHERE id_turma=${lit(t[serie])} AND desfeita_em IS NULL`);

    await check('ano letivo da passagem, permissões e acesso só da secretaria', () => {
        assert.equal(query(`SELECT sgtca._ano_letivo_passagem_121('2026-12-10 10:00-03')`), '2026');
        assert.equal(query(`SELECT sgtca._ano_letivo_passagem_121('2027-02-05 10:00-03')`), '2026', 'fevereiro fecha o ano anterior');
        assert.equal(query(`SELECT sgtca._ano_letivo_passagem_121('2027-07-01 00:30-03')`), '2027');
        assert.equal(query(`SELECT sgtca._ano_letivo_passagem_121('2027-07-01 01:30+00')`), '2026', 'horário de Brasília');
        for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api', 'sgtca_document_worker']) {
            assert.equal(query(`SELECT has_table_privilege('${role}','sgtca.passagens_anuais','SELECT')`), 'f');
            assert.equal(query(`SELECT has_table_privilege('${role}','sgtca.passagens_anuais_alunos','SELECT')`), 'f');
            for (const fn of ['turmas_passagens_121()', 'turmas_desfazer_passagem_121(uuid)']) {
                assert.equal(query(`SELECT has_function_privilege('${role}','sgtca.${fn}','EXECUTE')`), role === 'sgtca_api' ? 't' : 'f', fn);
            }
            for (const fn of ['_passagem_turmas_121(uuid[],integer)', '_alunos_etapa_campanha_121(uuid,timestamptz)', '_ano_letivo_passagem_121(timestamptz)']) {
                assert.equal(query(`SELECT has_function_privilege('${role}','sgtca.${fn}','EXECUTE')`), 'f', fn);
            }
        }
        denied(outsider, 'SELECT sgtca.turmas_passagens_121()', /SGTCA_.*(NEGADA|NEGADO)/);
        denied(outsider, `SELECT sgtca.turmas_prever_passagem_117(${lit(arr([t['8']]))})`, /SGTCA_.*(NEGADA|NEGADO)/);
        assert.deepEqual(call(sec, 'turmas_passagens_121').passagens, []);
    });

    let p8, v8;
    await check('8º num dia e 9º no outro: quem veio do 8º aparece à parte e não avança de novo', () => {
        p8 = preview(sec, [t['8']]);
        assert.deepEqual(p8.alunos.map(a => a.id_aluno), [ana]); assert.deepEqual(p8.ja_avancaram, []);
        v8 = defaults(p8);
        assert.equal(confirm(sec, [t['8']], v8, p8.versao).total, 1);
        assert.equal(turmaDe(ana), '9');
        query(`UPDATE sgtca.passagens_anuais SET realizada_em=realizada_em-interval '1 day' WHERE id_turma=${lit(t['8'])}`); // "ontem"
        const p9 = preview(sec, [t['9']]);
        assert.deepEqual(p9.alunos.map(a => [a.id_aluno, a.resultado]), [[bruno, 'avanco'], [dora, 'saida']]);
        assert.equal(p9.ja_avancaram.length, 1);
        assert.equal(p9.ja_avancaram[0].id_aluno, ana); assert.equal(p9.ja_avancaram[0].id_turma_passagem, t['8']);
        assert.equal(p9.ja_avancaram[0].resultado_passagem, 'avanco');
        // Mesmo forjando a matrícula dela no pedido, ela não avança: a lista tem de ser a da prévia.
        const anaNoNono = query(`SELECT id FROM sgtca.matriculas_permanentes WHERE id_aluno=${lit(ana)} AND fim_em IS NULL`);
        denied(sec, confirmSql([t['9']], [...defaults(p9), { id_vinculo: anaNoNono, resultado: 'avanco' }], p9.versao), /TURMAS_MATRICULA_ALTERADA/);
        assert.equal(confirm(sec, [t['9']], defaults(p9), p9.versao).total, 2);
        assert.equal(turmaDe(ana), '9', 'Ana continua no 9º'); assert.equal(turmaDe(bruno), '1EM'); assert.equal(turmaDe(dora), '-');
        assert.equal(ativo(dora), false);
        assert.equal(query(`SELECT desativou FROM sgtca.passagens_anuais_alunos WHERE id_aluno=${lit(dora)}`), 'f', 'já estava desativada');
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.desativada' AND id_recurso=${lit(dora)}`), 1);
    });

    await check('passagem repetida: o mesmo pedido devolve o recibo; outro pedido ou prévia nova da mesma turma é recusado', () => {
        assert.equal(confirm(sec, [t['8']], v8, p8.versao).total, 1, 'idempotência do mesmo pedido');
        assert.equal(turmaDe(ana), '9');
        denied(sec2, confirmSql([t['8']], v8, p8.versao), /TURMAS_PASSAGEM_REPETIDA/);
        denied(sec, `SELECT sgtca.turmas_prever_passagem_117(${lit(arr([t['8']]))})`, /TURMAS_PASSAGEM_REPETIDA/);
        denied(sec, `SELECT sgtca.turmas_prever_passagem_117(${lit(arr([t['9'], t['1EM']]))})`, /TURMAS_PASSAGEM_REPETIDA/);
        const lista = call(sec, 'turmas_passagens_121');
        assert.deepEqual(lista.passagens.map(p => p.nome), ['8º ano', '9º ano']);
        assert.ok(lista.passagens.every(p => p.pode_desfazer === true && p.ator === 'Secretaria Sintética'));
    });

    let pEM;
    await check('prévia nova depois da confirmação: o ensino médio passa uma vez; ninguém avança duas vezes nem é desativado por engano', () => {
        pEM = preview(sec, [t['1EM'], t['2EM'], t['3EM']]);
        assert.deepEqual(pEM.alunos.map(a => [a.id_aluno, a.resultado]), [[caio, 'avanco'], [elis, 'avanco'], [fabio, 'conclusao']]);
        assert.deepEqual(pEM.ja_avancaram.map(a => a.id_aluno), [bruno], 'Bruno veio do 9º ontem');
        assert.equal(confirm(sec, [t['1EM'], t['2EM'], t['3EM']], defaults(pEM), pEM.versao).total, 3);
        assert.deepEqual([caio, elis, fabio, bruno].map(turmaDe), ['2EM', '3EM', '-', '1EM']);
        assert.equal(ativo(fabio), false);
        assert.equal(query(`SELECT metadados->>'motivo' FROM sgtca.eventos_auditoria WHERE acao='conta.desativada' AND id_recurso=${lit(fabio)}`), 'Finalizou o percurso na escola.');
        assert.equal(funcaoAluno(fabio), 0, 'a desativação (100) encerrou a função');
        // O cenário da R5: abrir de novo, marcar todos como aprovados e confirmar. Agora a prévia nem sai.
        denied(sec, `SELECT sgtca.turmas_prever_passagem_117(${lit(arr([t['1EM'], t['2EM'], t['3EM']]))})`, /TURMAS_PASSAGEM_REPETIDA/);
        const forged = query(`SELECT id FROM sgtca.matriculas_permanentes WHERE id_aluno=${lit(elis)} AND fim_em IS NULL`);
        denied(sec, confirmSql([t['3EM']], [{ id_vinculo: forged, resultado: 'conclusao' }], 'a'.repeat(64)), /TURMAS_PASSAGEM_REPETIDA/);
        assert.equal(ativo(elis), true); assert.equal(turmaDe(elis), '3EM');
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_turma_registrada'`), 5);
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_aluno'`), 6);
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_aluno' AND metadados->>'ano_letivo' IS NOT NULL`), 6);
    });

    await check('desfazer: a passagem recente de uma turma volta, a conta é reativada com a função de aluno, e a passagem pode ser refeita', () => {
        const id3 = passagemId('3EM');
        const r = call(sec, 'turmas_desfazer_passagem_121', id3);
        assert.deepEqual({ ...r, id: undefined }, { id: undefined, desfeita: true, total: 1, reativadas: 1, funcoes_a_revisar: 0, contas_a_revisar: 0, alunos_a_revisar: [] });
        assert.equal(turmaDe(fabio), '3EM'); assert.equal(ativo(fabio), true); assert.equal(funcaoAluno(fabio), 1);
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.reativada' AND id_recurso=${lit(fabio)}`), 1);
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='funcao.concedida' AND metadados->>'id_usuario'=${lit(fabio)}`), 1, 'função devolvida pelo caminho interno da 066 (origem criacao_conta no evento)');
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_desfeita' AND id_recurso=${lit(t['3EM'])}`), 1);
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_aluno_desfeita'`), 1);
        assert.equal(count(`SELECT count(*) FROM sgtca.matriculas_permanentes WHERE id_aluno=${lit(fabio)}`), 1, 'histórico sem a passagem desfeita');
        assert.deepEqual(call(sec, 'turmas_desfazer_passagem_121', id3).desfeita, true, 'repetir o pedido não faz nada de novo');
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_desfeita'`), 1);
        // O 3º de novo: Fábio decide de novo; Elis, que veio do 2º, aparece à parte.
        const p3 = preview(sec, [t['3EM']]);
        assert.deepEqual(p3.alunos.map(a => a.id_aluno), [fabio]); assert.deepEqual(p3.ja_avancaram.map(a => a.id_aluno), [elis]);
        assert.equal(confirm(sec, [t['3EM']], [{ id_vinculo: p3.alunos[0].id_vinculo, resultado: 'repetencia' }], p3.versao).total, 1);
        assert.equal(turmaDe(fabio), '3EM'); assert.equal(ativo(fabio), true);
        // Desfazer o 9º devolve Bruno (já passado pelo 1º? não: o 1º só o listou à parte) e reabre Dora, que segue desativada.
        const r9 = call(sec, 'turmas_desfazer_passagem_121', passagemId('9'));
        assert.equal(r9.reativadas, 0);
        assert.deepEqual([bruno, dora, ana].map(turmaDe), ['9', '9', '9']); assert.equal(ativo(dora), false);
        const p9 = preview(sec, [t['9']]);
        assert.deepEqual(p9.alunos.map(a => a.id_aluno), [bruno, dora]); assert.deepEqual(p9.ja_avancaram.map(a => a.id_aluno), [ana]);
        assert.equal(confirm(sec, [t['9']], defaults(p9), p9.versao).total, 2, 'sem o recibo antigo, a passagem refeita grava de verdade');
        assert.deepEqual([bruno, dora, ana].map(turmaDe), ['1EM', '-', '9']);
    });

    await check('desfazer é recusado quando um aluno já mudou de turma, depois de 7 dias e para quem não é da secretaria', () => {
        call(sec, 'turmas_trocar_117', t['2EM'], caio, t['3EM']);
        denied(sec, `SELECT sgtca.turmas_desfazer_passagem_121(${lit(passagemId('1EM'))})`, /TURMAS_PASSAGEM_ALTERADA/);
        assert.equal(turmaDe(caio), '3EM');
        query(`UPDATE sgtca.passagens_anuais SET realizada_em=clock_timestamp()-interval '8 days' WHERE id=${lit(passagemId('2EM'))}`);
        denied(sec, `SELECT sgtca.turmas_desfazer_passagem_121(${lit(passagemId('2EM'))})`, /TURMAS_PASSAGEM_PRAZO/);
        assert.equal(call(sec, 'turmas_passagens_121').passagens.find(p => p.nome === '2º Ensino Médio').pode_desfazer, false);
        denied(outsider, `SELECT sgtca.turmas_desfazer_passagem_121(${lit(passagemId('8'))})`, /SGTCA_.*(NEGADA|NEGADO)/);
        denied(sec, `SELECT sgtca.turmas_desfazer_passagem_121(${lit(randomUUID())})`, /TURMAS_PASSAGEM_NAO_ENCONTRADA/);
    });

    await check('ano letivo seguinte: a turma passa de novo; conta privilegiada continua protegida', () => {
        query(`UPDATE sgtca.passagens_anuais SET ano_letivo=ano_letivo-1; UPDATE sgtca.passagens_anuais_alunos SET ano_letivo=ano_letivo-1;`);
        // Virada de julho: passagens do ano letivo anterior ainda dentro dos 7 dias continuam na lista, com "Desfazer".
        const ano = Number(query(`SELECT sgtca._ano_letivo_passagem_121(clock_timestamp())`));
        const lista = call(sec, 'turmas_passagens_121');
        assert.equal(lista.ano_letivo, ano);
        assert.ok(lista.passagens.length >= 3 && lista.passagens.every(p => p.ano_letivo === ano - 1 && p.pode_desfazer === true), JSON.stringify(lista));
        assert.ok(lista.passagens.some(p => p.nome === '8º ano'));
        assert.ok(!lista.passagens.some(p => p.nome === '2º Ensino Médio'), 'a de 8 dias já passou do prazo e sai da lista');
        const p9 = preview(sec, [t['9']]);
        assert.deepEqual(p9.alunos.map(a => a.id_aluno), [ana]); assert.deepEqual(p9.ja_avancaram, []);
        query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES(${lit(ana)},'coordenacao','global','Concessão sintética R6-A')`);
        const p9b = preview(sec, [t['9']]);
        denied(sec, confirmSql([t['9']], defaults(p9b), p9b.versao), /CONTA_PRIVILEGIADA/);
        assert.equal(turmaDe(ana), '9'); assert.equal(count(`SELECT count(*) FROM sgtca.passagens_anuais WHERE id_turma=${lit(t['9'])} AND desfeita_em IS NULL AND ano_letivo=sgtca._ano_letivo_passagem_121(clock_timestamp())`), 0);
        query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(ana)} AND funcao_codigo='coordenacao'`);
        assert.equal(confirm(sec, [t['9']], defaults(p9b), p9b.versao).total, 1);
        assert.equal(turmaDe(ana), '1EM');
    });

    await check('R7 I-1: conta concluída, reativada e desativada de novo por outro motivo não é reativada pelo desfazer; o aluno fica "a revisar"', () => {
        const atual = serie => query(`SELECT id FROM sgtca.passagens_anuais WHERE id_turma=${lit(t[serie])} AND desfeita_em IS NULL
            AND ano_letivo=sgtca._ano_letivo_passagem_121(clock_timestamp())`);
        const p3 = preview(sec, [t['3EM']]);
        const ids = p3.alunos.map(a => a.id_aluno);
        assert.deepEqual([...ids].sort(), [caio, elis, fabio].sort());
        const rows = p3.alunos.map(a => ({ id_vinculo: a.id_vinculo, resultado: a.id_aluno === elis ? 'repetencia' : 'conclusao' }));
        assert.equal(confirm(sec, [t['3EM']], rows, p3.versao).total, 3);
        assert.deepEqual([fabio, caio, elis].map(ativo), [false, false, true]);
        assert.equal(count(`SELECT count(*) FROM sgtca.passagens_anuais_alunos WHERE NOT desfeita AND desativou AND desativada_em IS NOT NULL AND id_aluno IN (${lit(fabio)},${lit(caio)})`), 2);
        // Fábio: reativada e desativada de novo por outro motivo. Caio: só reativado (voltou a ser aluno ativo).
        call(sec, 'alterar_situacao_conta', fabio, 'true', 'Reativada para emitir declaração.');
        call(sec, 'alterar_situacao_conta', fabio, 'false', 'Desligamento por decisão da direção.');
        call(sec, 'alterar_situacao_conta', caio, 'true', 'Reativada para emitir declaração.');
        const reativacoes = () => count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='conta.reativada' AND id_recurso IN (${lit(fabio)},${lit(caio)})
            AND metadados->>'motivo'='Passagem de ano desfeita pela secretaria.'`);
        const antes = reativacoes();
        const r = call(sec, 'turmas_desfazer_passagem_121', atual('3EM'));
        assert.equal(r.desfeita, true); assert.equal(r.total, 3);
        assert.equal(r.reativadas, 0); assert.equal(r.contas_a_revisar, 2);
        assert.deepEqual([...r.alunos_a_revisar].sort(), ['Caio Primeiro', 'Fábio Terceiro']);
        assert.equal(ativo(fabio), false, 'continua desativada');
        assert.equal(funcaoAluno(fabio), 0, 'a função de aluno não volta');
        assert.equal(reativacoes(), antes, 'nenhuma reativação nova pelo desfazer');
        assert.equal(turmaDe(fabio), '-', 'matrícula também fica como está (concluída): reabri-la daria matrícula vigente em conta inativa');
        assert.equal(ativo(caio), true); assert.equal(turmaDe(caio), '-');
        assert.equal(turmaDe(elis), '3EM', 'quem não teve a conta mexida volta normalmente');
        assert.equal(count(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_aluno_desfeita'
            AND metadados->>'revertido'='false' AND metadados->>'motivo'='conta_alterada_depois'`), 2);
        assert.equal(query(`SELECT metadados->>'contas_a_revisar' FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_desfeita' ORDER BY ocorrido_em DESC LIMIT 1`), '2');
        assert.equal(call(sec, 'turmas_desfazer_passagem_121', atual('3EM') || query(`SELECT id FROM sgtca.passagens_anuais WHERE id_turma=${lit(t['3EM'])} ORDER BY desfeita_em DESC NULLS LAST LIMIT 1`)).desfeita, true);
    });

    await check('I-2: aluno desativado na turma não conta no assistente nem em "Abrir"; sem vagas, "Abrir" diz a etapa e quantas faltam', () => {
        const coord = person('Coordenação Sintética', 'professor', 'coordenacao');
        const helena = person('Helena Orientadora', 'professor', 'professor_orientador');
        const x = student('Xavier Oitavo', '8'), y = student('Yara Oitava', '8'), z = student('Zeca Oitavo', '8');
        call(sec, 'alterar_situacao_conta', z, 'false', 'Conta desativada no meio do ano (teste).');
        assert.equal(turmaDe(z), '8', 'a matrícula do desativado continua aberta');
        const datas = { abre_em: new Date(Date.now() + 3600e3).toISOString(), encerra_em: new Date(Date.now() + 86400e3 * 10).toISOString() };
        const save = (id, data) => json(coord, `SELECT sgtca.assistente_campanha_salvar(${lit(id)},${lit(JSON.stringify(data))}::jsonb)`);
        const draft = call(coord, 'assistente_campanha_criar', 'Campanha R6-A', 'R6A-2093', '2093', null, null);
        save(draft.id, { turmas: [t['8']] });
        let s = save(draft.id, { ...datas, orientadores: [{ id_professor: helena, vagas: { [AF]: 2 } }] });
        assert.equal(s.turmas.find(g => g.id === t['8']).alunos, 2);
        assert.deepEqual(s.por_etapa.map(e => [e.nome, e.alunos, e.vagas]), [['Anos finais', 2, 2]]);
        assert.equal(s.totais.alunos, 2); assert.deepEqual(s.pendencias, []);
        assert.equal(call(coord, 'assistente_campanha_abrir', draft.id).estado, 'agendada', 'na R5, aqui vinha ASSISTENTE_VAGAS_INSUFICIENTES');
        const abertura = call(coord, 'consultar_abertura_campanha', draft.id);
        assert.deepEqual(abertura.por_etapa.map(e => [e.nome, e.elegiveis, e.capacidade]), [['Anos finais', 2, 2]], 'a consulta de vagas por etapa bate');

        const second = call(coord, 'assistente_campanha_criar', 'Campanha R6-A curta', 'R6A-2093-B', '2093', null, null);
        save(second.id, { turmas: [t['8']] });
        s = save(second.id, { ...datas, orientadores: [{ id_professor: helena, vagas: { [AF]: 1 } }] });
        assert.deepEqual(s.pendencias, ['vagas']);
        const detail = query(rt(coord, `DO $$ DECLARE d text; BEGIN PERFORM sgtca.assistente_campanha_abrir(${lit(second.id)});
            EXCEPTION WHEN raise_exception THEN GET STACKED DIAGNOSTICS d = PG_EXCEPTION_DETAIL;
            PERFORM set_config('r6a.detalhe', COALESCE(SQLERRM,'') || '|' || COALESCE(d,''), true); END $$;
            SELECT current_setting('r6a.detalhe')`)).split(/\r?\n/).filter(Boolean).at(-1);
        const [marker, payload] = detail.split('|');
        assert.equal(marker, 'ASSISTENTE_VAGAS_INSUFICIENTES');
        assert.deepEqual(JSON.parse(payload), [{ etapa: 'Anos finais', alunos: 2, vagas: 1, faltam: 1 }]);
        assert.equal(query(`SELECT estado FROM sgtca.campanhas_academicas WHERE id=${lit(second.id)}`), 'rascunho');
        void x; void y;
    });
}

main().then(() => { report.ok = true; }).catch(e => { report.ok = false; report.error = e.message; process.exitCode = 1; console.error(e.stack || e.message); }).finally(() => {
    try { query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, 'postgres'); } catch { /* banco descartável */ }
    console.log(JSON.stringify({ database, ok: report.ok, checks: report.checks.length, stage: report.stage, version: report.version }));
});
