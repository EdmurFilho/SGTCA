'use strict';

class ConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ConfigError';
    }
}

function required(env, name) {
    const value = env[name]?.trim();
    if (!value) {
        throw new ConfigError(`Variável de ambiente obrigatória ausente: ${name}.`);
    }
    return value;
}

function requiredOne(env, names) {
    for (const name of names) {
        const value = env[name]?.trim();
        if (value) return value;
    }
    throw new ConfigError(`Defina uma destas variáveis obrigatórias: ${names.join(' ou ')}.`);
}

function parseUrl(value, name) {
    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocol');
        return url.toString().replace(/\/$/, '');
    } catch {
        throw new ConfigError(`${name} deve ser uma URL HTTP(S) válida.`);
    }
}

function parsePort(value) {
    const port = Number.parseInt(value || '3001', 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new ConfigError('PORT deve ser um inteiro entre 1 e 65535.');
    }
    return port;
}

function parseTrustProxy(value) {
    if (value === undefined || value === '' || value === '0' || value === 'false') return false;
    if (value === 'true') return 1;

    const hops = Number.parseInt(value, 10);
    if (!Number.isInteger(hops) || hops < 1 || hops > 10) {
        throw new ConfigError('TRUST_PROXY deve ser false, true ou um número entre 1 e 10.');
    }
    return hops;
}

function parseOrigins(value) {
    const origins = value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
        .map((origin) => {
            const url = new URL(parseUrl(origin, 'CORS_ORIGIN'));
            if (url.pathname !== '/' || url.search || url.hash) {
                throw new ConfigError('CORS_ORIGIN deve conter somente a origem, sem caminho, consulta ou fragmento.');
            }
            return url.origin;
        });

    if (origins.length === 0) throw new ConfigError('CORS_ORIGIN não pode ser vazio.');
    return [...new Set(origins)];
}

function loadConfig(env = process.env) {
    const nodeEnv = env.NODE_ENV?.trim() || 'development';
    if (!['development', 'test', 'production'].includes(nodeEnv)) {
        throw new ConfigError('NODE_ENV deve ser development, test ou production.');
    }

    const supabaseUrl = parseUrl(required(env, 'SUPABASE_URL'), 'SUPABASE_URL');
    const supabaseInternalUrl = env.SUPABASE_INTERNAL_URL?.trim()
        ? parseUrl(env.SUPABASE_INTERNAL_URL.trim(), 'SUPABASE_INTERNAL_URL')
        : supabaseUrl;
    const port = parsePort(env.PORT);
    const serveStatic = env.SERVE_STATIC === undefined
        ? nodeEnv !== 'production'
        : env.SERVE_STATIC.trim().toLowerCase() === 'true';

    return Object.freeze({
        nodeEnv,
        host: env.HOST?.trim() || '127.0.0.1',
        port,
        serveStatic,
        trustProxy: parseTrustProxy(env.TRUST_PROXY),
        corsOrigins: parseOrigins(env.CORS_ORIGIN || `http://127.0.0.1:${port},http://localhost:${port}`),
        supabaseUrl,
        supabaseInternalUrl,
        supabaseAnonKey: requiredOne(env, ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY']),
        supabaseServiceRoleKey: requiredOne(env, ['SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY']),
    });
}

module.exports = { ConfigError, loadConfig };
