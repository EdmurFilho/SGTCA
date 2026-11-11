'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { resolve } = require('node:path');
const { createPostgresPool, closePostgresPool } = require('../../src/infra/postgres');
const { createPostgresGateway } = require('../../src/infra/postgres-gateway');
const { createPermissionsService } = require('../../src/services/permissions-service');

const projectRoot = resolve(__dirname, '../..');
const safeRole = (value) => {
    assert.match(value, /^[a-z][a-z0-9_]{0,62}$/);
    return `"${value}"`;
};

function isolatedEnvironmentProbe(config) {
    const source = `'use strict';
const assert=require('node:assert/strict');
const {createPostgresPool,closePostgresPool}=require('./src/infra/postgres');
let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>input+=c);
process.stdin.on('end',async()=>{const config=JSON.parse(input);const pool=createPostgresPool({config,max:1});
const client=new pool.Client(pool.options);const p=client.connectionParameters;
assert.equal(p.application_name,'sgtca-api');assert.equal(p.client_encoding,'UTF8');
assert.doesNotMatch(p.options,/role=|search_path/);assert.match(p.options,/statement_timeout=10000/);
await closePostgresPool(pool,{error(){}});process.stdout.write('OK');});`;
    const env = {
        ...process.env,
        PGOPTIONS: '-c role=sgtca_owner -c search_path=public',
        PGAPPNAME: 'contaminado',
        PGCLIENTENCODING: 'SQL_ASCII',
    };
    return new Promise((resolveProbe, reject) => {
        const child = spawn(process.execPath, ['-e', source], {
            cwd: projectRoot,
            env,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.once('error', reject);
        child.once('close', (code) => {
            if (code === 0 && stdout === 'OK') resolveProbe();
            else reject(new Error(`Probe isolado falhou (${code}): ${stderr.slice(0, 300)}`));
        });
        child.stdin.end(JSON.stringify(config));
    });
}

async function expectDatabaseError(action, predicate) {
    await assert.rejects(action, (error) => {
        assert.equal(predicate(error), true, `Erro inesperado: ${error?.code || error?.name}`);
        return true;
    });
}

/**
 * Contrato do runner:
 * - adminQuery(sql): executa SQL como administrador apenas na base sintética.
 * - database/host/port: destino isolado já migrado até 008.
 * - test(name, fn): registrador de cenários do runner.
 * - randomUUID opcional: gerador do runner para fixtures sintéticas.
 * O módulo não inicia, encerra ou remove cluster/base e nunca conecta o gateway
 * com a credencial administrativa.
 */
module.exports = async function postgresGatewayIntegration({
    adminQuery,
    database,
    host = '127.0.0.1',
    port = 55432,
    test,
    uuid = randomUUID,
}) {
    assert.equal(typeof adminQuery, 'function');
    assert.equal(typeof test, 'function');
    assert.match(database, /^sgtca_test_[a-z0-9_]+$/);

    const suffix = randomBytes(8).toString('hex');
    const login = `sgtca_gateway_${suffix}`;
    const extraRole = `sgtca_gateway_extra_${suffix}`;
    const password = randomBytes(36).toString('base64url');
    const actorA = uuid();
    const actorB = uuid();
    const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
    const loginSql = safeRole(login);
    const extraSql = safeRole(extraRole);
    let pool;

    adminQuery(`CREATE ROLE ${extraSql} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE ${loginSql} LOGIN PASSWORD ${quote(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT sgtca_api TO ${loginSql};
INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
(${quote(actorA)},'Gateway A',${quote(`${actorA}@example.test`)},'aluno',true),
(${quote(actorB)},'Gateway B',${quote(`${actorB}@example.test`)},'professor',true);`);

    const config = { host, port, database, user: login, password, sslMode: 'disable' };
    try {
        pool = createPostgresPool({ config, max: 1, logger: { error() {} } });
        const gateway = createPostgresGateway({ pool });
        const service = createPermissionsService({ gateway });

        await test('F02 gateway: configuração explícita ignora PG* contaminado em subprocesso', async () => {
            await isolatedEnvironmentProbe(config);
        });

        let backendPid;
        await test('F02 gateway: ator A/B usam o mesmo backend e contexto não vaza após commit', async () => {
            for (const [actor, requestId] of [[actorA, 'request.actor-a'], [actorB, 'request.actor-b']]) {
                const context = await gateway.withActor({ userId: actor, requestId }, async (tx) => {
                    const result = await tx.query(`SELECT pg_backend_pid() AS pid,
                        current_user AS role, current_setting('sgtca.actor_id', true) AS actor,
                        current_setting('sgtca.request_id', true) AS request_id,
                        sgtca.contexto_sessao() AS context`);
                    return result.rows[0];
                });
                backendPid ??= context.pid;
                assert.equal(context.pid, backendPid);
                assert.equal(context.role, 'sgtca_api');
                assert.equal(context.actor, actor);
                assert.equal(context.request_id, requestId);
                assert.equal(context.context.ator_id, actor);

                const idle = await pool.query(`SELECT pg_backend_pid() AS pid, current_user, session_user,
                    current_setting('sgtca.actor_id', true) AS actor,
                    current_setting('sgtca.request_id', true) AS request_id`);
                assert.equal(idle.rows[0].pid, backendPid);
                assert.equal(idle.rows[0].current_user, login);
                assert.equal(idle.rows[0].session_user, login);
                assert.equal(idle.rows[0].actor, '');
                assert.equal(idle.rows[0].request_id, '');
            }
        });

        await test('F02 gateway: rollback limpa ator, request e papel na mesma conexão', async () => {
            await assert.rejects(
                gateway.withActor({ userId: actorA, requestId: 'request.rollback' }, async (tx) => {
                    const pid = await tx.query('SELECT pg_backend_pid() AS pid');
                    assert.equal(pid.rows[0].pid, backendPid);
                    throw new Error('rollback sintético');
                }),
                /rollback sintético/,
            );
            const idle = await pool.query(`SELECT pg_backend_pid() AS pid, current_user,
                current_setting('sgtca.actor_id', true) AS actor,
                current_setting('sgtca.request_id', true) AS request_id`);
            assert.equal(idle.rows[0].pid, backendPid);
            assert.equal(idle.rows[0].current_user, login);
            assert.equal(idle.rows[0].actor, '');
            assert.equal(idle.rows[0].request_id, '');
        });

        await test('F02 gateway: pool esgotado retorna 503 sanitizado antes do domínio', async () => {
            const heldClient = await pool.connect();
            let invoked = false;
            try {
                await expectDatabaseError(
                    () => gateway.withActor({ userId: actorA, requestId: 'request.pool-timeout' }, async () => {
                        invoked = true;
                    }),
                    (error) => error.status === 503
                        && error.code === 'ACCESS_CONTEXT_UNAVAILABLE'
                        && !/timeout|host|password/.test(error.message),
                );
                assert.equal(invoked, false);
            } finally {
                heldClient.release();
            }
        });

        await test('F02 gateway: ator ausente ou inativo recebe resposta sanitizada', async () => {
            const absent = uuid();
            await expectDatabaseError(
                () => service.getAccessContext({ userId: absent, requestId: 'request.absent' }),
                (error) => error.status === 403 && error.code === 'PROFILE_FORBIDDEN' && !/SGTCA_/.test(error.message),
            );
            adminQuery(`UPDATE public.usuarios SET ativo=false WHERE id=${quote(actorA)};`);
            await expectDatabaseError(
                () => service.getAccessContext({ userId: actorA, requestId: 'request.inactive' }),
                (error) => error.status === 403 && error.code === 'PROFILE_FORBIDDEN' && !/SGTCA_/.test(error.message),
            );
            adminQuery(`UPDATE public.usuarios SET ativo=true WHERE id=${quote(actorA)};`);
        });

        await test('F02 gateway: runtime não executa DDL nem assume o papel proprietário', async () => {
            for (const sql of ['CREATE TABLE public.gateway_injecao(id integer)', 'SET LOCAL ROLE sgtca_owner']) {
                await expectDatabaseError(
                    () => gateway.withActor({ userId: actorA, requestId: 'request.denied' }, (tx) => tx.query(sql)),
                    (error) => error.code === '42501',
                );
            }
        });

        await test('F02 gateway: membership extra é recusada antes de BEGIN', async () => {
            adminQuery(`GRANT ${extraSql} TO ${loginSql};`);
            await expectDatabaseError(
                () => gateway.withActor({ userId: actorA, requestId: 'request.extra-role' }, async () => {
                    assert.fail('Callback de domínio não deveria executar.');
                }),
                (error) => error.status === 503 && error.code === 'DATABASE_PRINCIPAL_UNSAFE',
            );
            adminQuery(`REVOKE ${extraSql} FROM ${loginSql};`);
            const recovered = await service.getAccessContext({ userId: actorA, requestId: 'request.recovered' });
            assert.equal(recovered.ator_id, actorA);
        });
    } finally {
        await closePostgresPool(pool, { error() {} });
        // Preserva o papel para evidência, mas remove capacidade de login e senha.
        adminQuery(`REVOKE ${extraSql} FROM ${loginSql};
REVOKE sgtca_api FROM ${loginSql};
ALTER ROLE ${loginSql} NOLOGIN PASSWORD NULL;`);
    }
};
