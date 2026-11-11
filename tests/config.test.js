'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ConfigError, loadConfig } = require('../src/config');

const validEnv = {
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '3001',
    TRUST_PROXY: '0',
    SERVE_STATIC: 'true',
    CORS_ORIGIN: 'http://localhost:3000,https://sgtca.escola.test',
    SUPABASE_URL: 'https://supabase.escola.test',
    SUPABASE_INTERNAL_URL: 'http://127.0.0.1:8000',
    SUPABASE_ANON_KEY: 'anon-publica',
    SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor',
};

test('loadConfig valida e normaliza a configuração', () => {
    const config = loadConfig(validEnv);

    assert.equal(config.port, 3001);
    assert.equal(config.trustProxy, false);
    assert.equal(config.serveStatic, true);
    assert.deepEqual(config.corsOrigins, [
        'http://localhost:3000',
        'https://sgtca.escola.test',
    ]);
    assert.equal(config.supabaseUrl, 'https://supabase.escola.test');
    assert.equal(config.supabaseInternalUrl, 'http://127.0.0.1:8000');
    assert.equal(config.documentBucket, 'documentos-tca');
    assert.equal(config.maxUploadBytes, 15 * 1024 * 1024);
    assert.equal(config.postgres, null);
    assert.ok(Object.isFrozen(config));
});

test('PostgreSQL é opt-in, ignora variáveis PG herdadas e exige configuração completa', () => {
    const inherited = loadConfig({
        ...validEnv,
        PGHOST: 'atacante.test',
        PGUSER: 'postgres',
        PGPASSWORD: 'segredo-herdado',
    });
    assert.equal(inherited.postgres, null);

    assert.throws(
        () => loadConfig({ ...validEnv, SGTCA_DB_HOST: '127.0.0.1' }),
        (error) => error instanceof ConfigError
            && error.message.includes('Configuração PostgreSQL incompleta')
            && !error.message.includes('segredo'),
    );
});

test('configuração PostgreSQL preserva a senha e valida credencial, porta e TLS', () => {
    const databaseEnv = {
        ...validEnv,
        SGTCA_DB_HOST: 'db.escola.test',
        SGTCA_DB_PORT: '5432',
        SGTCA_DB_NAME: 'sgtca',
        SGTCA_DB_USER: 'sgtca_runtime',
        SGTCA_DB_PASSWORD: ' senha com espaços ',
        SGTCA_DB_SSL_MODE: 'verify-full',
    };
    const postgres = loadConfig(databaseEnv).postgres;
    assert.deepEqual(postgres, {
        host: 'db.escola.test',
        port: 5432,
        database: 'sgtca',
        user: 'sgtca_runtime',
        password: ' senha com espaços ',
        sslMode: 'verify-full',
    });
    assert.ok(Object.isFrozen(postgres));

    assert.throws(() => loadConfig({ ...databaseEnv, SGTCA_DB_PORT: '5432x' }), /SGTCA_DB_PORT/);
    assert.throws(() => loadConfig({ ...databaseEnv, SGTCA_DB_USER: 'sgtca_local' }), /credencial dedicada/);
    assert.throws(() => loadConfig({ ...databaseEnv, SGTCA_DB_SSL_MODE: 'no-verify' }), /SGTCA_DB_SSL_MODE/);
});

test('produção exige TLS verificável no PostgreSQL salvo loopback explícito', () => {
    const productionDatabase = {
        ...validEnv,
        NODE_ENV: 'production',
        CORS_ORIGIN: 'https://sgtca.escola.test',
        SGTCA_DB_HOST: 'db.escola.test',
        SGTCA_DB_PORT: '5432',
        SGTCA_DB_NAME: 'sgtca',
        SGTCA_DB_USER: 'sgtca_runtime',
        SGTCA_DB_PASSWORD: 'segredo',
        SGTCA_DB_SSL_MODE: 'disable',
    };
    assert.throws(() => loadConfig(productionDatabase), /verify-full.*produção/);
    assert.equal(loadConfig({ ...productionDatabase, SGTCA_DB_HOST: '127.0.0.1' }).postgres.sslMode, 'disable');
    assert.equal(loadConfig({ ...productionDatabase, SGTCA_DB_SSL_MODE: 'verify-full' }).postgres.sslMode, 'verify-full');
});

test('loadConfig falha cedo quando um segredo obrigatório não existe', () => {
    const env = { ...validEnv };
    delete env.SUPABASE_SERVICE_ROLE_KEY;

    assert.throws(
        () => loadConfig(env),
        (error) => error instanceof ConfigError && error.message.includes('SUPABASE_SERVICE_ROLE_KEY'),
    );
});

test('loadConfig aceita as chaves modernas do Supabase Cloud', () => {
    const env = {
        ...validEnv,
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste',
        SUPABASE_SECRET_KEY: 'sb_secret_teste',
    };
    delete env.SUPABASE_ANON_KEY;
    delete env.SUPABASE_SERVICE_ROLE_KEY;

    const config = loadConfig(env);
    assert.equal(config.supabaseAnonKey, 'sb_publishable_teste');
    assert.equal(config.supabaseServiceRoleKey, 'sb_secret_teste');
});

test('loadConfig rejeita origem CORS com caminho', () => {
    assert.throws(
        () => loadConfig({ ...validEnv, CORS_ORIGIN: 'https://escola.test/app' }),
        /somente a origem/,
    );
});

test('loadConfig rejeita porta fora do intervalo', () => {
    assert.throws(() => loadConfig({ ...validEnv, PORT: '70000' }), /PORT/);
});

test('loadConfig usa a URL pública internamente quando a URL privada é omitida', () => {
    const env = { ...validEnv };
    delete env.SUPABASE_INTERNAL_URL;
    assert.equal(loadConfig(env).supabaseInternalUrl, 'https://supabase.escola.test');
});

test('arquivos estáticos ficam desativados por padrão em produção', () => {
    const env = {
        ...validEnv,
        NODE_ENV: 'production',
        CORS_ORIGIN: 'https://sgtca.escola.test',
    };
    delete env.SERVE_STATIC;
    assert.equal(loadConfig(env).serveStatic, false);
});

test('loadConfig rejeita limite de upload excessivo', () => {
    assert.throws(
        () => loadConfig({ ...validEnv, MAX_UPLOAD_BYTES: String(26 * 1024 * 1024) }),
        /MAX_UPLOAD_BYTES/,
    );
});

test('defaults opcionais são usados somente para valores ausentes ou vazios', () => {
    const env = { ...validEnv };
    delete env.PORT;
    delete env.TRUST_PROXY;
    delete env.MAX_UPLOAD_BYTES;
    delete env.SERVE_STATIC;
    delete env.CORS_ORIGIN;

    const config = loadConfig(env);
    assert.equal(config.port, 3001);
    assert.equal(config.trustProxy, false);
    assert.equal(config.maxUploadBytes, 15 * 1024 * 1024);
    assert.equal(config.serveStatic, true);
    assert.deepEqual(config.corsOrigins, [
        'http://127.0.0.1:3001',
        'http://localhost:3001',
    ]);

    const explicitEmpty = loadConfig({
        ...validEnv,
        PORT: ' ',
        TRUST_PROXY: '',
        MAX_UPLOAD_BYTES: ' ',
        SERVE_STATIC: '',
        CORS_ORIGIN: ' ',
    });
    assert.equal(explicitEmpty.port, 3001);
    assert.equal(explicitEmpty.trustProxy, false);
    assert.equal(explicitEmpty.maxUploadBytes, 15 * 1024 * 1024);
    assert.equal(explicitEmpty.serveStatic, true);
});

test('números de configuração exigem a string inteira e rejeitam tipos não textuais', () => {
    for (const name of ['PORT', 'TRUST_PROXY', 'MAX_UPLOAD_BYTES']) {
        for (const value of ['12abc', '1.5', 'NaN', 'Infinity', [], {}, Number.NaN]) {
            assert.throws(
                () => loadConfig({ ...validEnv, [name]: value }),
                (error) => error instanceof ConfigError && error.message.includes(name),
                `${name} deveria rejeitar ${String(value)}`,
            );
        }
    }
});

test('limites numéricos são inclusivos no mínimo e no máximo permitido', () => {
    assert.equal(loadConfig({ ...validEnv, PORT: '1' }).port, 1);
    assert.equal(loadConfig({ ...validEnv, PORT: '65535' }).port, 65535);
    assert.equal(loadConfig({ ...validEnv, TRUST_PROXY: '1' }).trustProxy, 1);
    assert.equal(loadConfig({ ...validEnv, TRUST_PROXY: '10' }).trustProxy, 10);
    assert.equal(loadConfig({ ...validEnv, MAX_UPLOAD_BYTES: String(1024 * 1024) }).maxUploadBytes, 1024 * 1024);
    assert.equal(loadConfig({ ...validEnv, MAX_UPLOAD_BYTES: String(15 * 1024 * 1024) }).maxUploadBytes, 15 * 1024 * 1024);
    assert.throws(() => loadConfig({ ...validEnv, MAX_UPLOAD_BYTES: String(15 * 1024 * 1024 + 1) }), /15 MiB/);
});

test('SERVE_STATIC aceita apenas true ou false e não converte erro em false', () => {
    assert.equal(loadConfig({ ...validEnv, SERVE_STATIC: 'false' }).serveStatic, false);
    assert.throws(() => loadConfig({ ...validEnv, SERVE_STATIC: 'yes' }), /SERVE_STATIC/);
    assert.throws(() => loadConfig({ ...validEnv, SERVE_STATIC: [] }), /SERVE_STATIC/);
});

test('produção exige URLs públicas HTTPS e CORS explícito', () => {
    const production = {
        ...validEnv,
        NODE_ENV: 'production',
        CORS_ORIGIN: 'https://sgtca.escola.test',
    };
    assert.equal(loadConfig(production).corsOrigins[0], 'https://sgtca.escola.test');
    assert.throws(() => loadConfig({ ...production, SUPABASE_URL: 'http://supabase.escola.test' }), /SUPABASE_URL.*HTTPS/);
    assert.throws(() => loadConfig({ ...production, CORS_ORIGIN: undefined }), /CORS_ORIGIN.*explicitamente/);
    assert.throws(() => loadConfig({ ...production, CORS_ORIGIN: 'http://sgtca.escola.test' }), /CORS_ORIGIN.*HTTPS/);
});

test('URLs rejeitam credenciais, consulta, fragmento e caminho em origem CORS', () => {
    for (const value of [
        'https://user:pass@supabase.escola.test',
        'https://supabase.escola.test?token=secreto',
        'https://supabase.escola.test/#fragmento',
    ]) {
        assert.throws(() => loadConfig({ ...validEnv, SUPABASE_URL: value }), /SUPABASE_URL/);
    }
    for (const value of [
        'https://user:pass@escola.test',
        'https://escola.test/app',
        'https://escola.test?token=secreto',
        'https://escola.test/#fragmento',
    ]) {
        assert.throws(() => loadConfig({ ...validEnv, CORS_ORIGIN: value }), /CORS_ORIGIN/);
    }
});

test('erros de configuração não ecoam credenciais ou tokens', () => {
    const secret = 'senha-super-secreta-para-teste';
    assert.throws(
        () => loadConfig({ ...validEnv, SUPABASE_URL: `https://usuario:${secret}@supabase.escola.test` }),
        (error) => error instanceof ConfigError && !error.message.includes(secret),
    );
    assert.throws(
        () => loadConfig({ ...validEnv, CORS_ORIGIN: `https://escola.test/?token=${secret}` }),
        (error) => error instanceof ConfigError && !error.message.includes(secret),
    );
});

test('HTTP interno aceita loopback e IPv4 RFC1918 literal, mas rejeita DNS público e IPv6 ambíguo', () => {
    for (const value of [
        'http://127.0.0.1:8000',
        'http://localhost:8000',
        'http://[::1]:8000',
        'http://10.0.0.8:8000',
        'http://172.16.0.8:8000',
        'http://192.168.1.8:8000',
    ]) {
        assert.equal(loadConfig({ ...validEnv, SUPABASE_INTERNAL_URL: value }).supabaseInternalUrl, value);
    }
    for (const value of [
        'http://supabase.example:8000',
        'http://localhost.evil.com:8000',
        'http://8.8.8.8:8000',
        'http://[::ffff:127.0.0.1]:8000',
        'http://2130706433:8000',
    ]) {
        assert.throws(() => loadConfig({ ...validEnv, SUPABASE_INTERNAL_URL: value }), /SUPABASE_INTERNAL_URL/);
    }
    assert.equal(
        loadConfig({ ...validEnv, SUPABASE_INTERNAL_URL: 'https://internal.example/supabase' }).supabaseInternalUrl,
        'https://internal.example/supabase',
    );
});

test('HOST preserva topologias usuais e rejeita entradas ambíguas', () => {
    assert.equal(loadConfig({ ...validEnv, HOST: '0.0.0.0' }).host, '0.0.0.0');
    assert.equal(loadConfig({ ...validEnv, HOST: 'api-interno' }).host, 'api-interno');
    assert.equal(loadConfig({ ...validEnv, HOST: '::1' }).host, '::1');
    for (const value of ['api interno', 'http://host', 'host/path', [], {}]) {
        assert.throws(() => loadConfig({ ...validEnv, HOST: value }), /HOST/);
    }
});
