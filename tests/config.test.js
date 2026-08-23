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
    assert.ok(Object.isFrozen(config));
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
    const env = { ...validEnv, NODE_ENV: 'production' };
    delete env.SERVE_STATIC;
    assert.equal(loadConfig(env).serveStatic, false);
});
