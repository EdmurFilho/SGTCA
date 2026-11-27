'use strict';

// PostgreSQL local isolado, com plataforma e cadastros sintéticos.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalTestClient } = require('./local-test-client.cjs');
const { ROLE_SETUP, IDENTITY_SQL } = require('./pg-client-helper.cjs');

const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const { raw, launchHeld } = createLocalTestClient({ database });
const root = path.resolve(__dirname, '../..');
const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
const query = (sql, db) => {
    const result = raw(sql, db);
    assert.equal(result.code, 0, result.err);
    return result.out;
};
const as = (actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api;
    SELECT set_config('sgtca.actor_id',${quote(actor)},true);
    SELECT set_config('sgtca.request_id',${quote(randomUUID())},true);
    ${sql}; COMMIT;`;
const action = (actor, sql) => JSON.parse(query(as(actor, sql)).split(/\r?\n/).at(-1));
const denied = (actor, sql, expected) => {
    const result = raw(as(actor, sql));
    assert.notEqual(result.code, 0);
    assert.match(result.err, expected);
};
function user(role, grant) {
    const id = randomUUID();
    query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo)
        VALUES(${quote(id)},'Pessoa sintética',${quote(id+'@example.test')},${quote(role)},true);
        ${grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao)
            VALUES(${quote(id)},${quote(grant)},'global','Concessão sintética de teste.');` : ''}`);
    return id;
}

assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|554\d\d$/);
query(ROLE_SETUP, 'postgres');
query('CREATE DATABASE ' + database + ';', 'postgres');
query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
const migrationDir = path.join(root, 'database/migrations');
const lastMigration = '202611270116_campaign_class_catalog.sql';
const unit = randomUUID(), stage = randomUUID(), existing = randomUUID(), schoolYear = randomUUID();
for (const file of fs.readdirSync(migrationDir).filter(name => /^\d{12}_.*\.sql$/.test(name) && name <= lastMigration).sort()) {
    if (file.endsWith('0114_catalogo_turmas.sql')) {
        query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES('${unit}','T114','Unidade sintética');
            INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES('${stage}','${unit}','E114','Etapa sintética');
            INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em)
                VALUES('${schoolYear}','C114','Ano sintético',date_trunc('year',now()),
                    date_trunc('year',now()) + INTERVAL '1 year - 1 day');
            INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome)
                VALUES('${existing}','${schoolYear}','${stage}','SERIE-9','Turma de teste anterior');`);
    }
    try { query(fs.readFileSync(path.join(migrationDir, file), 'utf8')); }
    catch (error) { throw new Error(file, { cause: error }); }
}

const secretary = user('admin', 'secretaria');
const outsider = user('professor');
const list = 'SELECT sgtca.turmas_listar_114()';
const rpc = (fn, ...args) => `SELECT sgtca.turmas_${fn}_114(${args.map(quote).join(',')})`;
const run = (fn, ...args) => action(secretary, rpc(fn, ...args));
denied(outsider, list, /SGTCA_.*(?:NEGADA|NEGADO|NAO_AUTORIZADO)/);
for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_api']) {
    assert.equal(query(`SELECT has_table_privilege('${role}','sgtca.series_academicas','SELECT,UPDATE');`), 'f');
    assert.equal(query(`SELECT has_function_privilege('${role}','sgtca.turmas_listar_114()','EXECUTE');`), role === 'sgtca_api' ? 't' : 'f');
}
const catalog = run('listar');
assert.equal(catalog.turmas.find(t => t.id === existing).serie_codigo, '9');
const year = catalog.ciclos.find(c => c.id === schoolYear).ano;
const create = (cycle, series) => run('criar', cycle, stage, series).id;
const nextYear = run('criar_ciclo', year + 1).id;
assert.equal(run('criar_ciclo', year + 1).id, nextYear);
denied(secretary, rpc('criar', schoolYear, stage, '9'), /TURMAS_CONFLITO/);

const a = user('aluno'), b = user('aluno'), c = user('aluno'), d = user('aluno');
const first = create(schoolYear, '8'), last = create(schoolYear, '3EM');
const advance = create(nextYear, '1EM'), repeat = create(nextYear, '9');
run('matricular', first, a);
denied(secretary, rpc('matricular', existing, a), /TURMAS_MATRICULA_EXISTENTE/);
denied(secretary, rpc('matricular', advance, a), /TURMAS_NAO_VIGENTE/);
denied(secretary, rpc('matricular', existing, outsider), /TURMAS_ALUNO_INVALIDO/);
run('trocar', first, a, existing);
run('matricular', existing, b);
run('matricular', existing, c);
run('matricular', last, d);
assert.equal(run('detalhar', existing).alunos.length, 3);
assert.ok(run('detalhar', existing).alunos.every(item => !Object.hasOwn(item, 'email')));
denied(secretary, rpc('arquivar', existing), /TURMAS_COM_ALUNOS/);

const choices = [
    { id_aluno: a, resultado: 'avanco', id_turma_destino: advance },
    { id_aluno: b, resultado: 'repetencia', id_turma_destino: repeat },
    { id_aluno: c, resultado: 'saida', id_turma_destino: null },
];
const order = choices.map(item => item.id_aluno).sort();
const incorrect = choices.map(item => item.id_aluno === order.at(-1)
    ? { ...item, resultado: 'conclusao', id_turma_destino: null } : item);
const rollover = (origin, items) => rpc('passagem', origin, nextYear, JSON.stringify(items));
denied(secretary, rollover(existing, incorrect), /TURMAS_DESTINO_INVALIDO/);
assert.equal(run('detalhar', existing).alunos.length, 3);
assert.equal(run('detalhar', advance).alunos.length, 0);
assert.equal(run('detalhar', repeat).alunos.length, 0);
assert.equal(query(`SELECT ativo FROM public.usuarios WHERE id='${c}'`), 't');
assert.equal(action(secretary, rollover(existing, choices)).total, 3);
denied(secretary, rollover(existing, choices), /TURMAS_MATRICULA_ALTERADA/);
assert.equal(action(secretary, rollover(last, [{ id_aluno: d, resultado: 'conclusao' }])).total, 1);
assert.equal(query(`SELECT count(*) FROM public.usuarios WHERE id IN ('${c}','${d}') AND ativo IS FALSE`), '2');
assert.equal(query(`SELECT count(*) FROM sgtca.vinculos_alunos_turmas
    WHERE id_turma IN ('${first}','${existing}','${last}') AND fim_em IS NOT NULL`), '5');
assert.deepEqual(run('detalhar', advance).alunos.map(item => item.id), [a]);
assert.deepEqual(run('detalhar', repeat).alunos.map(item => item.id), [b]);
assert.equal(action(secretary, `SELECT sgtca.detalhe_conta_091('${b}')`).turma, null,
    'a matrícula do próximo ano não é a turma vigente da conta');
assert.equal(run('arquivar', existing).ativa, false);
assert.equal(create(schoolYear, '9'), existing);
assert.equal(query("SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='estrutura.passagem_aluno'"), '4');

const registered = randomUUID();
const register = turma => `SELECT sgtca.registrar_conta_115('${registered}','Aluno sintético','${registered}@example.test','aluno','cadastro',${turma})`;
denied(secretary, register('NULL'), /CONTA_TURMA_OBRIGATORIA/);
denied(secretary, register(quote(advance)), /TURMAS_NAO_VIGENTE/);
const created = action(secretary, register(quote(existing)));
assert.equal(created.id_turma, existing);
const current = action(secretary, `SELECT sgtca.modelo_matricula_conta_115('${registered}')`);
denied(secretary, `SELECT sgtca.alterar_matricula_conta_115('${registered}','${first}',NULL)`, /TURMAS_MATRICULA_ALTERADA/);
action(secretary, `SELECT sgtca.alterar_matricula_conta_115('${registered}','${first}','${current.id_vinculo}')`);
assert.equal(action(secretary, `SELECT sgtca.detalhe_conta_091('${registered}')`).turma, '8º ano');

async function verifyConcurrentEnrollment() {
    const student = user('aluno');
    const concurrentSecretary = user('admin', 'secretaria');
    const held = launchHeld(`SET LOCAL ROLE sgtca_api;
        SELECT set_config('sgtca.actor_id',${quote(secretary)},true);
        ${rpc('matricular', first, student)};`, 'turmas_matricula_concorrente');
    try {
        await held.ready();
        denied(concurrentSecretary, rpc('matricular', existing, student), /SGTCA_AUTORIZACAO_OCUPADA/);
    } catch (error) {
        held.finish(false);
        await held.done;
        throw error;
    }
    held.finish(true);
    const result = await held.done;
    assert.equal(result.code, 0, result.err);
    denied(secretary, rpc('matricular', existing, student), /TURMAS_MATRICULA_EXISTENTE/);
    assert.equal(query(`SELECT count(*) FROM sgtca.vinculos_alunos_turmas WHERE id_aluno='${student}' AND fim_em IS NULL`), '1');
}

verifyConcurrentEnrollment().then(() => {
    console.log('PASS catálogo, permissões, unicidade, troca, rollback, passagem, desativação, histórico e concorrência em ' + database);
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
