'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { createLocalTestClient } = require('./local-test-client.cjs');
const { IDENTITY_SQL, ROLE_SETUP } = require('./pg-client-helper.cjs');

const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const { raw } = createLocalTestClient({ database });
const root = join(__dirname, '../..');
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
const call = (actor, sql) => JSON.parse(query(as(actor, sql)).split(/\r?\n/).at(-1));
function person(name, role, grant, scope = 'global', scopeId = null) {
    const id = randomUUID();
    query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
        ('${id}',${quote(name)},'${id}@example.test',${quote(role)},true);
        INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao)
            VALUES('${id}',${quote(grant)},${quote(scope)},${scopeId ? quote(scopeId) : 'NULL'},'Concessão sintética.');`);
    return id;
}

assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|554\d\d$/);
query(ROLE_SETUP, 'postgres');
query('CREATE DATABASE ' + database + ';', 'postgres');
function run() {
    query(readFileSync(join(__dirname, 'local-platform.sql'), 'utf8'));
    query("SET sgtca.allow_destructive_bootstrap='yes';\n" + readFileSync(join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
    query(readFileSync(join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
    const migrations = join(root, 'database/migrations');
    for (const name of readdirSync(migrations).filter(file => /^\d{12}_.*\.sql$/.test(file)).sort()) {
        try { query(readFileSync(join(migrations, name), 'utf8')); }
        catch (error) { throw new Error(name, { cause: error }); }
    }

    const unit = randomUUID(), stage = randomUUID(), cycle = randomUUID();
    const tA = randomUUID(), tB = randomUUID(), campA = randomUUID(), campB = randomUUID(), offer = randomUUID();
    const coordinator = person('Coordenação', 'professor', 'coordenacao');
    const secretary = person('Secretaria', 'admin', 'secretaria');
    const advisor = person('Orientador', 'professor', 'professor_orientador');
    const previous = person('Aluna inscrita', 'aluno', 'aluno');
    const transfer = person('Aluno ainda sem inscrição', 'aluno', 'aluno');
    const remaining = person('Aluna que permanece', 'aluno', 'aluno');
    query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES('${unit}','U120','Unidade');
        INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES('${stage}','${unit}','E120','Etapa');
        INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em)
          VALUES('${cycle}','C120','Ciclo',current_date-10,current_date+365);`);
    const permanentA = call(secretary, `SELECT sgtca.turmas_criar_117('${stage}','8')`).id;
    const permanentB = call(secretary, `SELECT sgtca.turmas_criar_117('${stage}','9')`).id;
    query(`INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome,serie_codigo,id_turma_permanente) VALUES
          ('${tA}','${cycle}','${stage}','SERIE-8','8º ano','8','${permanentA}'),
          ('${tB}','${cycle}','${stage}','SERIE-9','9º ano','9','${permanentB}');
        INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES
          ('${campA}','${cycle}','A120','Campanha A','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '3 days'),
          ('${campB}','${cycle}','B120','Campanha B','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '3 days');
        INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)
          VALUES('${offer}','${campA}','${stage}','${advisor}','Orientador',10,0);
        INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES('${campA}','${tA}'),('${campB}','${tB}');
        INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES
          ('${previous}','${tA}',clock_timestamp()-interval '2 days'),
          ('${transfer}','${tA}',clock_timestamp()-interval '2 days'),
          ('${remaining}','${tA}',clock_timestamp()-interval '2 days');`);
    const scoped = person('Coordenação restrita à turma de origem', 'professor', 'coordenacao', 'turma', tA);
    for (const student of [previous, transfer, remaining]) {
        call(secretary, `SELECT sgtca.turmas_matricular_117('${permanentA}','${student}')`);
    }
    const project = call(previous, `SELECT sgtca.inscrever_em_campanha('${campA}','${offer}','${randomUUID()}')`).id_projeto;
    const day = "(clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date+7";
    const publish = (scope, camp, klass) => `SELECT sgtca.publicar_comunicado('${randomUUID()}','Comunicado sintético','todos',
        ${quote(scope)},${camp ? quote(camp) : 'NULL'},${klass ? quote(klass) : 'NULL'},${day})`;
    const oldClass = call(scoped, publish('turma', null, tA)).id;
    const newClass = call(coordinator, publish('turma', null, tB)).id;
    const oldCampaign = call(coordinator, publish('campanha', campA, null)).id;
    const newCampaign = call(coordinator, publish('campanha', campB, null)).id;
    const sees = actor => new Set(call(actor, 'SELECT sgtca.meus_comunicados()').itens.map(item => item.id));
    assert.deepEqual(sees(transfer), new Set([oldClass, oldCampaign]));
    assert.equal(sees(advisor).has(oldClass), true);
    const denied = raw(as(scoped, publish('turma', null, tB)));
    assert.notEqual(denied.code, 0);
    assert.match(denied.err, /SGTCA_ACESSO_NEGADO/);

    for (const student of [previous, transfer]) {
        call(secretary, `SELECT sgtca.turmas_trocar_117('${permanentA}','${student}','${permanentB}')`);
    }
    assert.deepEqual(sees(transfer), new Set([newClass, newCampaign]));
    assert.deepEqual(sees(remaining), new Set([oldClass, oldCampaign]));
    assert.deepEqual(sees(previous), new Set([newClass, newCampaign, oldCampaign]));
    assert.equal(sees(advisor).has(oldClass), false);
    assert.equal(sees(advisor).has(newClass), true);
    assert.equal(sees(secretary).size, 0);

    const deadline = call(coordinator, `SELECT sgtca.criar_prazo('${campA}','informativo','Prazo sintético',NULL,clock_timestamp()+interval '5 days')`).id;
    const panorama = call(coordinator, `SELECT sgtca.panorama_prazo('${deadline}')`);
    assert.deepEqual(panorama.projetos.map(row => [row.id_projeto, row.turma]), [[project, 'SERIE-8']]);
    const blocked = raw(as(previous, `SELECT sgtca.panorama_prazo('${deadline}')`));
    assert.notEqual(blocked.code, 0);
    assert.match(blocked.err, /SGTCA_ACESSO_NEGADO/);
    console.log('PASS 120: avisos acompanham mudança de turma, preservam inscrição e respeitam escopo; prazo mantém a turma histórica');
}

console.log('Banco sintético:', database);
run();
