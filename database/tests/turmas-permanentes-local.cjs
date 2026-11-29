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
const lastMigration = '202611280117_turmas_permanentes.sql';
const unit = randomUUID(), stage = randomUUID(), existing = randomUUID(), schoolYear = randomUUID();
const migratedStudent = randomUUID();
for (const file of fs.readdirSync(migrationDir).filter(name => /^\d{12}_.*\.sql$/.test(name)).sort()) {
    if (file.endsWith('0114_catalogo_turmas.sql')) {
        query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES('${unit}','T114','Unidade sintética');
            INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES('${stage}','${unit}','E114','Etapa sintética');
            INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em)
                VALUES('${schoolYear}','C114','Ano sintético',DATE '2020-01-01',
                    DATE '2020-12-31');
            INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome)
                VALUES('${existing}','${schoolYear}','${stage}','SERIE-9','Turma de teste anterior');`);
    }
    if (file === lastMigration) {
        query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo)
            VALUES('${migratedStudent}','Pessoa migrada','${migratedStudent}@example.test','aluno',true);
            INSERT INTO sgtca.vinculos_alunos_turmas(id_turma,id_aluno)
            VALUES('${existing}','${migratedStudent}');
            INSERT INTO sgtca.ciclos_academicos(codigo,nome,inicia_em,termina_em)
            VALUES('C114-ARCH','Ciclo arquivado',DATE '2021-01-01',DATE '2021-12-31');
            INSERT INTO sgtca.turmas_academicas(id_ciclo,id_etapa,codigo,nome,serie_codigo,ativa)
            VALUES('${schoolYear}','${stage}','SERIE-2EM','Turma antiga','2EM',true),
                  ((SELECT id FROM sgtca.ciclos_academicos WHERE codigo='C114-ARCH'),
                   '${stage}','SERIE-2EM','Turma arquivada','2EM',false);`);
    }
    try { query(fs.readFileSync(path.join(migrationDir, file), 'utf8')); }
    catch (error) { throw new Error(file, { cause: error }); }
}


const secretary = user('admin', 'secretaria');
const outsider = user('professor');
const rpc = (fn, ...args) => `SELECT sgtca.turmas_${fn}_117(${args.map(quote).join(',')})`;
const run = (fn, ...args) => action(secretary, rpc(fn, ...args));
const create = grade => run('criar',stage,grade).id;
denied(outsider,rpc('listar'),/SGTCA_.*(?:NEGADA|NEGADO|NAO_AUTORIZADO)/);
denied(secretary,'SELECT sgtca.turmas_listar_114()',/permission denied/i);
for (const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker']) {
    assert.equal(query(`SELECT has_table_privilege('${role}','sgtca.matriculas_permanentes','SELECT,UPDATE');`),'f');
    assert.equal(query(`SELECT has_function_privilege('${role}','sgtca.turmas_confirmar_passagem_117(uuid[],jsonb,text)','EXECUTE');`),
        role === 'sgtca_api' ? 't' : 'f');
}

const catalog = run('listar');
assert.equal(catalog.turmas.find(t => t.serie_codigo === '2EM').ativa,false);
const ninth = catalog.turmas.find(t => t.serie_codigo === '9').id;
assert.notEqual(ninth,existing);
assert.equal(run('detalhar',ninth).alunos[0].id,migratedStudent);
assert.equal(query(`SELECT count(*) FROM sgtca.vinculos_alunos_turmas WHERE id_turma='${existing}';`),'1');
const eighth = create('8'), tenth = create('1EM'), last = create('3EM');
denied(secretary,rpc('criar',stage,'8'),/TURMAS_CONFLITO/);

const freshman = user('aluno'), dropout = user('aluno'), senior = user('aluno'), heldBack = user('aluno');
run('matricular',eighth,freshman);
run('matricular',ninth,dropout);
run('matricular',ninth,heldBack);
run('matricular',last,senior);
denied(secretary,rpc('matricular',ninth,freshman),/TURMAS_MATRICULA_ALTERADA/);
denied(secretary,rpc('arquivar',ninth),/TURMAS_COM_ALUNOS/);
denied(secretary,rpc('matricular',eighth,outsider),/TURMAS_ALUNO_INVALIDO/);

const sources = `{${eighth},${ninth},${last}}`;
const preview = run('prever_passagem',sources);
const decisions = preview.alunos.map(row => ({
    id_vinculo: row.id_vinculo,
    resultado: row.id_aluno === dropout ? 'saida' : row.id_aluno === heldBack ? 'repetencia' : row.resultado,
}));
const confirm = (rows, version = preview.versao) => rpc('confirmar_passagem',sources,JSON.stringify(rows),version);
denied(secretary,confirm(decisions.slice(1)),/TURMAS_MATRICULA_ALTERADA/);
denied(secretary,confirm(decisions.map(row => ({ ...row, resultado:'conclusao' }))),/TURMAS_DESTINO_INVALIDO/);
assert.equal(run('detalhar',ninth).alunos.length,3);
assert.equal(run('detalhar',eighth).historico.length,0);
assert.equal(action(secretary,confirm(decisions)).total,5);
assert.equal(action(secretary,confirm(decisions.toReversed())).total,5);
denied(secretary,confirm(decisions.map(row => ({ ...row, resultado:'saida' }))),/TURMAS_MATRICULA_ALTERADA/);
assert.deepEqual(new Set(run('detalhar',ninth).alunos.map(a => a.id)),new Set([freshman,heldBack]));
assert.deepEqual(run('detalhar',tenth).alunos.map(a => a.id),[migratedStudent]);
assert.equal(run('detalhar',eighth).historico[0].id,freshman);
const exportacao = action(freshman,'SELECT sgtca.exportar_meus_dados();');
assert.deepEqual(exportacao.turmas_permanentes.map(m => m.turma),['SERIE-8','SERIE-9']);
assert.equal(query(`SELECT count(*) FROM public.usuarios WHERE id IN ('${dropout}','${senior}') AND ativo IS FALSE;`),'2');
assert.equal(query(`SELECT metadados->>'motivo' FROM sgtca.eventos_auditoria WHERE acao='conta.desativada' AND id_recurso='${senior}';`),'Finalizou o percurso na escola.');
assert.equal(run('arquivar',eighth).ativa,false);

const registered = randomUUID();
const register = turma => `SELECT sgtca.registrar_conta_115('${registered}','Conta sintética','${registered}@example.test','aluno','cadastro',${turma});`;
denied(secretary,register('NULL'),/CONTA_TURMA_OBRIGATORIA/);
denied(secretary,register(quote(eighth)),/TURMAS_NAO_VIGENTE/);
assert.equal(action(secretary,register(quote(ninth))).id_turma,ninth);
const enrollment = action(secretary,`SELECT sgtca.modelo_matricula_conta_115('${registered}');`);
assert.equal(enrollment.id_turma,ninth);
assert.equal(action(secretary,`SELECT sgtca.detalhe_conta_091('${registered}');`).turma,'9º ano');
assert.equal(action(secretary,`SELECT sgtca.listar_turmas_cadastro_115();`).turmas.length,3);
assert.equal(action(secretary,`SELECT sgtca.ensaiar_importacao_contas_115('{}'::text[],ARRAY['SERIE-9']);`).turmas[0].id,ninth);
assert.equal(create('8'),eighth);
denied(secretary,`SELECT sgtca.alterar_matricula_conta_115('${registered}','${eighth}',NULL);`,/TURMAS_MATRICULA_ALTERADA/);
run('trocar',ninth,registered,eighth);
assert.equal(action(secretary,`SELECT sgtca.detalhe_conta_091('${registered}');`).turma,'8º ano');

// 121: cada turma passa uma vez por ano letivo; a 8ª e a 9ª já passaram acima (TURMAS_PASSAGEM_REPETIDA).
denied(secretary,rpc('prever_passagem',`{${eighth}}`),/TURMAS_PASSAGEM_REPETIDA/);
// Prévia velha numa turma que ainda não passou (2º EM, nova): uma matrícula depois da prévia invalida o pedido.
const second = create('2EM'), early = user('aluno'), late = user('aluno');
run('matricular',second,early);
const stale = run('prever_passagem',`{${second}}`);
assert.equal(stale.alunos.length,1);
run('matricular',second,late);
denied(secretary,rpc('confirmar_passagem',`{${second}}`,
    JSON.stringify(stale.alunos.map(a => ({ id_vinculo:a.id_vinculo,resultado:a.resultado }))),stale.versao),
    /TURMAS_MATRICULA_ALTERADA/);
run('trocar',eighth,registered,ninth);

async function concurrency() {
    const anotherSecretary = user('admin','secretaria');
    const student = user('aluno');
    const held = launchHeld(`SET LOCAL ROLE sgtca_api;
        SELECT set_config('sgtca.actor_id',${quote(secretary)},true);
        ${rpc('matricular',eighth,student)};`,'turmas_permanentes_concorrencia');
    try {
        await held.ready();
        denied(anotherSecretary,rpc('matricular',ninth,student),/SGTCA_AUTORIZACAO_OCUPADA/);
    } finally {
        held.finish(true);
        await held.done;
    }
    assert.equal(run('detalhar',eighth).alunos[0].id,student);
}

concurrency().then(() => {
    console.log('Turmas permanentes: migração, API-only, histórico, passagem em lote, repetição e concorrência verificadas.');
    console.log('Banco sintético preservado para inspeção:', database);
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
