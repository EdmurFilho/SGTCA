'use strict';

const { Pool } = require('pg');

function createPostgresPool({ config, logger = console, PoolClass = Pool, max = 10 }) {
    if (!config) throw new TypeError('Configuração PostgreSQL é obrigatória.');
    if (typeof PoolClass !== 'function') throw new TypeError('Implementação de pool PostgreSQL inválida.');
    // F2-0: o tamanho vem de PG_POOL_MAX (config.js, 2 a 100, padrão 10). Aqui só a guarda de tipo e faixa.
    if (!Number.isInteger(max) || max < 1 || max > 100) {
        throw new TypeError('Limite do pool PostgreSQL deve ser um inteiro entre 1 e 100.');
    }

    const pool = new PoolClass({
        host: config.host,
        port: config.port,
        database: config.database,
        user: config.user,
        password: config.password,
        ssl: config.sslMode === 'verify-full' ? { rejectUnauthorized: true } : false,
        max,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
        application_name: 'sgtca-api',
        client_encoding: 'UTF8',
        options: '-c statement_timeout=10000 -c lock_timeout=5000 -c idle_in_transaction_session_timeout=15000 -c timezone=UTC',
    });

    pool.on('error', () => {
        logger.error(JSON.stringify({
            level: 'error',
            event: 'postgres_idle_client_error',
            message: 'Uma conexão PostgreSQL ociosa falhou e foi removida do pool.',
        }));
    });

    return pool;
}

async function closePostgresPool(pool, logger = console) {
    if (!pool) return;
    try {
        await pool.end();
    } catch {
        logger.error(JSON.stringify({
            level: 'error',
            event: 'postgres_pool_close_failed',
            message: 'Não foi possível encerrar o pool PostgreSQL normalmente.',
        }));
    }
}

module.exports = { closePostgresPool, createPostgresPool };
