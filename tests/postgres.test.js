'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { closePostgresPool, createPostgresPool } = require('../src/infra/postgres');

const config = {
    host: 'db.escola.test',
    port: 5432,
    database: 'sgtca',
    user: 'sgtca_runtime',
    password: 'segredo-de-teste',
    sslMode: 'verify-full',
};

test('pool usa configuração explícita, TLS verificável e limites fixos', () => {
    let options;
    class FakePool {
        constructor(input) { options = input; }
        on() {}
    }
    createPostgresPool({ config, PoolClass: FakePool });
    assert.deepEqual(options, {
        host: 'db.escola.test',
        port: 5432,
        database: 'sgtca',
        user: 'sgtca_runtime',
        password: 'segredo-de-teste',
        ssl: { rejectUnauthorized: true },
        max: 10,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
        application_name: 'sgtca-api',
        client_encoding: 'UTF8',
        options: '-c statement_timeout=10000 -c lock_timeout=5000 -c idle_in_transaction_session_timeout=15000 -c timezone=UTC',
    });
});

test('pool neutraliza defaults PostgreSQL herdados sem alterar o ambiente do processo', () => {
    const inherited = {
        PGOPTIONS: process.env.PGOPTIONS,
        PGAPPNAME: process.env.PGAPPNAME,
        PGCLIENTENCODING: process.env.PGCLIENTENCODING,
    };
    let options;
    class FakePool {
        constructor(input) { options = input; }
        on() {}
    }

    process.env.PGOPTIONS = '-c role=sgtca_owner';
    process.env.PGAPPNAME = 'aplicacao-nao-confiavel';
    process.env.PGCLIENTENCODING = 'SQL_ASCII';
    try {
        createPostgresPool({ config, PoolClass: FakePool });
        assert.equal(options.application_name, 'sgtca-api');
        assert.equal(options.client_encoding, 'UTF8');
        assert.doesNotMatch(options.options, /role/);
        assert.equal(process.env.PGOPTIONS, '-c role=sgtca_owner');
        assert.equal(process.env.PGAPPNAME, 'aplicacao-nao-confiavel');
        assert.equal(process.env.PGCLIENTENCODING, 'SQL_ASCII');
    } finally {
        for (const [name, value] of Object.entries(inherited)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
});

test('pool desabilita TLS somente quando a configuração já autorizou esse modo', () => {
    let options;
    class FakePool {
        constructor(input) { options = input; }
        on() {}
    }
    createPostgresPool({ config: { ...config, sslMode: 'disable' }, PoolClass: FakePool });
    assert.equal(options.ssl, false);
    assert.notEqual(options.ssl?.rejectUnauthorized, false);
});

test('pool: padrão 10, tamanho vindo da configuração (F2-0) e guarda de faixa 1 a 100', () => {
    let options;
    class FakePool {
        constructor(input) { options = input; }
        on() {}
    }
    createPostgresPool({ config, PoolClass: FakePool });
    assert.equal(options.max, 10);
    for (const max of [1, 11, 40, 100]) {
        createPostgresPool({ config, PoolClass: FakePool, max });
        assert.equal(options.max, max);
    }
    for (const max of [0, 101, 1.5, '1']) {
        assert.throws(() => createPostgresPool({ config, PoolClass: FakePool, max }), /entre 1 e 100/);
    }
});

test('erro de conexão ociosa e falha de fechamento são registrados sem detalhes sensíveis', async () => {
    const messages = [];
    let errorListener;
    class FakePool {
        on(event, listener) { if (event === 'error') errorListener = listener; }
        async end() { throw new Error('password=segredo-de-teste'); }
    }
    const logger = { error(message) { messages.push(message); } };
    const pool = createPostgresPool({ config, logger, PoolClass: FakePool });
    errorListener(new Error('host=db.escola.test password=segredo-de-teste'));
    await closePostgresPool(pool, logger);
    assert.equal(messages.length, 2);
    assert.ok(messages.every((message) => !message.includes('segredo-de-teste')));
    assert.ok(messages.every((message) => !message.includes('db.escola.test')));
});

test('fechamento encerra o pool configurado', async () => {
    let ended = 0;
    await closePostgresPool({ async end() { ended += 1; } });
    assert.equal(ended, 1);
});
