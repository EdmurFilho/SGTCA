'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID: cryptoRandomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { createPostgresPool, closePostgresPool } = require('../../src/infra/postgres');
const { createPostgresGateway } = require('../../src/infra/postgres-gateway');

const ATTEMPTS = 200;
const CAPACITY = 5;

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const safeRole = (value) => {
    assert.match(value, /^[a-z][a-z0-9_]{0,62}$/);
    return `"${value}"`;
};

function percentile(sorted, fraction) {
    assert.ok(sorted.length > 0);
    return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

function errorCategory(error) {
    const text = `${error?.message || ''} ${error?.detail || ''}`;
    if (/SGTCA_VAGAS_ESGOTADAS|\bVAGAS_ESGOTADAS\b/.test(text)) return 'VAGAS_ESGOTADAS';
    if (/SGTCA_AUTORIZACAO_OCUPADA|\bAUTORIZACAO_OCUPADA\b/.test(text)) return 'AUTORIZACAO_OCUPADA';
    return 'INESPERADO';
}

/**
 * Ensaio local P1. O coordenador fornece uma base sintética já migrada.
 * Este módulo não inicia/encerra PostgreSQL, não altera migrações e não repete
 * automaticamente chamadas que falham.
 */
module.exports = async function campaignLoad({
    adminQuery,
    database,
    host = '127.0.0.1',
    port = 55432,
    test,
    randomUUID = cryptoRandomUUID,
}) {
    assert.equal(typeof adminQuery, 'function');
    assert.equal(typeof test, 'function');
    assert.equal(typeof randomUUID, 'function');
    assert.match(database, /^sgtca_test_[a-z0-9_]+$/);

    const suffix = randomBytes(8).toString('hex');
    const login = `sgtca_campaign_load_${suffix}`;
    const password = randomBytes(36).toString('base64url');
    const loginSql = safeRole(login);
    const ids = Object.fromEntries([
        'teacher', 'cycle', 'unit', 'stage', 'classroom', 'campaign', 'offer',
    ].map((name) => [name, randomUUID()]));
    const students = Array.from({ length: ATTEMPTS }, () => randomUUID());
    const requests = Array.from({ length: ATTEMPTS }, () => randomUUID());
    const studentRows = students.map((id, index) =>
        `(${quote(id)},${quote(`Aluno carga ${String(index + 1).padStart(3, '0')}`)},${quote(`${id}@example.test`)},'aluno',true)`,
    ).join(',\n');
    const assignments = students.map((id) =>
        `(${quote(id)},'aluno','global','Ensaio sintético local de carga P1.')`,
    ).join(',\n');
    const links = students.map((id) =>
        `(${quote(id)},${quote(ids.classroom)},clock_timestamp()-interval '1 day')`,
    ).join(',\n');
    let pool;
    let report;

    await Promise.resolve(adminQuery(`
BEGIN;
DO $$ BEGIN
  IF to_regclass('sgtca.inscricoes_campanhas') IS NULL
     OR to_regprocedure('sgtca.inscrever_em_campanha(uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'BASELINE_009_AUSENTE';
  END IF;
END $$;
CREATE ROLE ${loginSql} LOGIN PASSWORD ${quote(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT sgtca_api TO ${loginSql};
INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
(${quote(ids.teacher)},'Orientador carga',${quote(`${ids.teacher}@example.test`)},'professor',true),
${studentRows};
INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
(${quote(ids.teacher)},'professor_orientador','global','Ensaio sintético local de carga P1.'),
${assignments};
INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em)
VALUES(${quote(ids.cycle)},${quote(`LOAD-${suffix.toUpperCase()}`)},'Ciclo sintético de carga',current_date-1,current_date+1);
INSERT INTO sgtca.unidades_academicas(id,codigo,nome)
VALUES(${quote(ids.unit)},${quote(`U-${suffix.toUpperCase()}`)},'Unidade sintética de carga');
INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome)
VALUES(${quote(ids.stage)},${quote(ids.unit)},'E-CARGA','Etapa sintética de carga');
INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome)
VALUES(${quote(ids.classroom)},${quote(ids.cycle)},${quote(ids.stage)},'T-CARGA','Turma sintética de carga');
INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES ${links};
INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)
VALUES(${quote(ids.campaign)},${quote(ids.cycle)},'CARGA-P1','Campanha sintética de carga','aberta',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour');
INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma)
VALUES(${quote(ids.campaign)},${quote(ids.classroom)});
INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)
VALUES(${quote(ids.offer)},${quote(ids.campaign)},${quote(ids.stage)},${quote(ids.teacher)},'Orientador carga',${CAPACITY},0);
COMMIT;
`));

    const config = { host, port, database, user: login, password, sslMode: 'disable' };
    try {
        pool = createPostgresPool({ config, max: 10, logger: { error() {} } });
        const gateway = createPostgresGateway({ pool });

        await test('P1 carga local: 200 alunos disputam cinco vagas pela RPC real', async () => {
            const calls = students.map((studentId, index) => {
                const started = performance.now();
                return gateway.withActor({ userId: studentId, requestId: `load.${index + 1}` }, (tx) =>
                    tx.query('SELECT sgtca.inscrever_em_campanha($1,$2,$3) AS resultado', [
                        ids.campaign, ids.offer, requests[index],
                    ]),
                ).then(
                    (result) => ({ status: 'fulfilled', studentId, ms: performance.now() - started, result: result.rows[0]?.resultado }),
                    (error) => ({ status: 'rejected', studentId, ms: performance.now() - started, category: errorCategory(error), sqlState: error?.code || null }),
                );
            });
            const settled = await Promise.allSettled(calls);
            const outcomes = settled.map((item) => {
                assert.equal(item.status, 'fulfilled', 'A medição interna deve converter cada desfecho em dado sanitizado.');
                return item.value;
            });
            const successful = outcomes.filter((item) => item.status === 'fulfilled');
            const exhausted = outcomes.filter((item) => item.category === 'VAGAS_ESGOTADAS');
            const authorizationBusy = outcomes.filter((item) => item.category === 'AUTORIZACAO_OCUPADA');
            const unexpected = outcomes.filter((item) => item.category === 'INESPERADO');
            const latencies = outcomes.map((item) => item.ms).sort((a, b) => a - b);

            const evidence = JSON.parse(await Promise.resolve(adminQuery(`SELECT json_build_object(
              'capacity',o.capacidade,
              'occupied',o.ocupadas,
              'confirmed',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=${quote(ids.campaign)} AND i.id_oferta=o.id AND i.estado='confirmada'),
              'distinct_students',(SELECT count(DISTINCT i.id_aluno) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=${quote(ids.campaign)} AND i.estado='confirmada'),
              'duplicates',(SELECT count(*) FROM (SELECT id_aluno FROM sgtca.inscricoes_campanhas WHERE id_campanha=${quote(ids.campaign)} GROUP BY id_aluno HAVING count(*)>1) d),
              'audit_confirmations',(SELECT count(*) FROM sgtca.eventos_auditoria e WHERE e.acao='campanha.inscricao_confirmada' AND e.metadados->>'id_campanha'=${quote(ids.campaign)}),
              'audit_distinct_actors',(SELECT count(DISTINCT e.id_ator) FROM sgtca.eventos_auditoria e WHERE e.acao='campanha.inscricao_confirmada' AND e.metadados->>'id_campanha'=${quote(ids.campaign)})
            ) FROM sgtca.ofertas_orientacao o WHERE o.id=${quote(ids.offer)};`)));

            const clients = await Promise.all(Array.from({ length: 10 }, () => pool.connect()));
            let identityIsolated = false;
            try {
                const idle = await Promise.all(clients.map((client) => client.query(`SELECT
                  current_user=session_user AS original_role,
                  current_setting('sgtca.actor_id',true) AS actor,
                  current_setting('sgtca.request_id',true) AS request_id`)));
                identityIsolated = idle.every(({ rows }) => rows[0]?.original_role === true
                    && rows[0]?.actor === '' && rows[0]?.request_id === '');
            } finally {
                clients.forEach((client) => client.release());
            }

            assert.equal(outcomes.length, ATTEMPTS);
            assert.equal(successful.length, CAPACITY);
            assert.equal(unexpected.length, 0);
            assert.equal(evidence.confirmed, successful.length);
            assert.equal(evidence.occupied, evidence.confirmed);
            assert.ok(evidence.occupied <= evidence.capacity);
            assert.equal(evidence.distinct_students, evidence.confirmed);
            assert.equal(evidence.duplicates, 0);
            assert.equal(evidence.audit_confirmations, successful.length);
            assert.equal(evidence.audit_distinct_actors, successful.length);
            assert.equal(identityIsolated, true);

            report = Object.freeze({
                status: 'EXECUTADO_LOCALMENTE', attempts: ATTEMPTS, poolMax: 10,
                capacity: evidence.capacity, successes: successful.length,
                conflicts: Object.freeze({
                    vagasEsgotadas: exhausted.length,
                    autorizacaoOcupada: authorizationBusy.length,
                }),
                unexpectedErrors: unexpected.map(({ sqlState }) => ({ sqlState })),
                latencyMs: Object.freeze({
                    p50: Number(percentile(latencies, 0.50).toFixed(2)),
                    p95: Number(percentile(latencies, 0.95).toFixed(2)),
                    p99: Number(percentile(latencies, 0.99).toFixed(2)),
                    max: Number(latencies.at(-1).toFixed(2)),
                }),
                invariants: Object.freeze({
                    confirmedEqualsOccupied: evidence.confirmed === evidence.occupied,
                    occupiedWithinCapacity: evidence.occupied <= evidence.capacity,
                    noDuplicateStudents: evidence.duplicates === 0,
                    auditConfirmationsEqualSuccesses: evidence.audit_confirmations === successful.length,
                    identityIsolated,
                }),
            });
        });
        return report;
    } finally {
        await closePostgresPool(pool, { error() {} });
        await Promise.resolve(adminQuery(`REVOKE sgtca_api FROM ${loginSql}; ALTER ROLE ${loginSql} NOLOGIN PASSWORD NULL;`));
    }
};

