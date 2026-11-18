'use strict';

const net = require('node:net');

class ConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ConfigError';
    }
}

function optionalString(env, name) {
    const value = env[name];
    if (value === undefined) return undefined;
    if (typeof value !== 'string') {
        throw new ConfigError(`${name} deve ser uma string.`);
    }
    const trimmed = value.trim();
    return trimmed || undefined;
}

function optionalSecret(env, name) {
    const value = env[name];
    if (value === undefined || value === '') return undefined;
    if (typeof value !== 'string') {
        throw new ConfigError(`${name} deve ser uma string.`);
    }
    return value;
}

function required(env, name) {
    const value = optionalString(env, name);
    if (!value) {
        throw new ConfigError(`Variável de ambiente obrigatória ausente: ${name}.`);
    }
    return value;
}

function requiredOne(env, names) {
    for (const name of names) {
        const value = optionalString(env, name);
        if (value) return value;
    }
    throw new ConfigError(`Defina uma destas variáveis obrigatórias: ${names.join(' ou ')}.`);
}

function parseUrl(value, name, { requireHttps = false, originOnly = false } = {}) {
    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocol');
        if (requireHttps && url.protocol !== 'https:') throw new Error('https');
        if (url.username || url.password || url.search || url.hash) throw new Error('unsafe-url');
        if (originOnly && url.pathname !== '/') throw new Error('path');
        return url.toString().replace(/\/$/, '');
    } catch {
        if (requireHttps) {
            throw new ConfigError(`${name} deve ser uma URL HTTPS válida, sem credenciais, consulta ou fragmento.`);
        }
        if (originOnly) {
            throw new ConfigError(`${name} deve conter somente a origem HTTP(S), sem credenciais, caminho, consulta ou fragmento.`);
        }
        throw new ConfigError(`${name} deve ser uma URL HTTP(S) válida, sem credenciais, consulta ou fragmento.`);
    }
}

function parsePort(value) {
    const text = value ?? '3001';
    if (!/^\d+$/.test(text)) {
        throw new ConfigError('PORT deve ser um inteiro entre 1 e 65535.');
    }
    const port = Number(text);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
        throw new ConfigError('PORT deve ser um inteiro entre 1 e 65535.');
    }
    return port;
}

function parseDatabasePort(value) {
    if (!/^\d+$/.test(value)) {
        throw new ConfigError('SGTCA_DB_PORT deve ser um inteiro entre 1 e 65535.');
    }
    const port = Number(value);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
        throw new ConfigError('SGTCA_DB_PORT deve ser um inteiro entre 1 e 65535.');
    }
    return port;
}

function parseTrustProxy(value) {
    const text = value ?? 'false';
    if (text === 'false' || text === '0') return false;
    if (text === 'true') return 1;
    if (!/^\d+$/.test(text)) {
        throw new ConfigError('TRUST_PROXY deve ser false, true ou um número entre 1 e 10.');
    }
    const hops = Number(text);
    if (!Number.isSafeInteger(hops) || hops < 1 || hops > 10) {
        throw new ConfigError('TRUST_PROXY deve ser false, true ou um número entre 1 e 10.');
    }
    return hops;
}

function parseUploadLimit(value) {
    const text = value ?? String(15 * 1024 * 1024);
    if (!/^\d+$/.test(text)) {
        throw new ConfigError('MAX_UPLOAD_BYTES deve ser um inteiro entre 1 MiB e 15 MiB.');
    }
    const bytes = Number(text);
    if (!Number.isSafeInteger(bytes) || bytes < 1024 * 1024) {
        throw new ConfigError('MAX_UPLOAD_BYTES deve ser um inteiro entre 1 MiB e 15 MiB.');
    }
    if (bytes > 15 * 1024 * 1024) {
        throw new ConfigError('MAX_UPLOAD_BYTES não pode exceder 15 MiB.');
    }
    return bytes;
}

// F1-M: teto do limite geral por endereço (requisições a cada 15 min). Padrão 15000: uma escola grande inteira
// atrás de um endereço só (conta no relatório F1-M). Mínimo 300 (o limite antigo); máximo 200000.
function parseRateLimitIpCeiling(value) {
    const text = value ?? '15000';
    const message = 'RATE_LIMIT_IP_CEILING deve ser um inteiro entre 300 e 200000.';
    if (!/^\d+$/.test(text)) throw new ConfigError(message);
    const limit = Number(text);
    if (!Number.isSafeInteger(limit) || limit < 300 || limit > 200000) throw new ConfigError(message);
    return limit;
}

function parseOrigins(value, { requireHttps = false } = {}) {
    const entries = value.split(',').map((origin) => origin.trim());
    if (entries.some((origin) => !origin)) {
        throw new ConfigError('CORS_ORIGIN deve conter origens HTTP(S) não vazias.');
    }
    const origins = entries.map((origin) => {
        const parsed = new URL(parseUrl(origin, 'CORS_ORIGIN', { requireHttps, originOnly: true }));
        return parsed.origin;
    });

    if (origins.length === 0) throw new ConfigError('CORS_ORIGIN não pode ser vazio.');
    return [...new Set(origins)];
}

function isCanonicalIpv4(value) {
    return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)
        && value.split('.').every((part) => Number(part) <= 255)
        && value.split('.').every((part) => part === '0' || !part.startsWith('0'));
}

function isPrivateHttpHost(url, rawValue) {
    const hostname = url.hostname.toLowerCase();
    if (hostname === 'localhost') return true;
    if (hostname === '[::1]') return true;
    if (hostname.startsWith('[') || net.isIP(hostname) === 6) return false;
    if (!isCanonicalIpv4(hostname)) return false;
    const rawAuthority = rawValue.slice(rawValue.indexOf('//') + 2).split(/[/?#]/, 1)[0];
    const rawHost = rawAuthority.includes(':') ? rawAuthority.slice(0, rawAuthority.lastIndexOf(':')) : rawAuthority;
    if (rawHost !== hostname) return false;
    const octets = hostname.split('.').map(Number);
    return octets[0] === 127
        || octets[0] === 10
        || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
        || (octets[0] === 192 && octets[1] === 168);
}

function parseInternalUrl(value) {
    const urlText = parseUrl(value, 'SUPABASE_INTERNAL_URL');
    const url = new URL(urlText);
    if (url.protocol === 'http:' && !isPrivateHttpHost(url, value)) {
        throw new ConfigError('SUPABASE_INTERNAL_URL HTTP deve usar loopback ou um IPv4 privado literal.');
    }
    return urlText;
}

function parseBoolean(value, name, defaultValue) {
    const text = value ?? defaultValue;
    if (text === 'true') return true;
    if (text === 'false') return false;
    throw new ConfigError(`${name} deve ser true ou false.`);
}

function parseHost(value, name = 'HOST') {
    const host = value ?? '127.0.0.1';
    if (host.length > 253 || /[\s/\\?#@]/.test(host)) {
        throw new ConfigError(`${name} deve ser um endereço ou nome de host válido.`);
    }
    if (net.isIP(host)) return host;
    const labels = host.endsWith('.') ? host.slice(0, -1).split('.') : host.split('.');
    if (!labels.length || labels.some((label) => !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))) {
        throw new ConfigError(`${name} deve ser um endereço ou nome de host válido.`);
    }
    return host;
}

function parseDatabaseIdentifier(value, name) {
    if (value.length > 63 || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new ConfigError(`${name} deve ser um identificador PostgreSQL válido de até 63 caracteres.`);
    }
    return value;
}

function parsePostgresConfig(env, nodeEnv) {
    const names = [
        'SGTCA_DB_HOST',
        'SGTCA_DB_PORT',
        'SGTCA_DB_NAME',
        'SGTCA_DB_USER',
        'SGTCA_DB_PASSWORD',
        'SGTCA_DB_SSL_MODE',
    ];
    const values = Object.fromEntries(names.map((name) => [
        name,
        name === 'SGTCA_DB_PASSWORD' ? optionalSecret(env, name) : optionalString(env, name),
    ]));
    const configured = names.filter((name) => values[name] !== undefined);
    if (configured.length === 0) return null;

    const missing = names.filter((name) => values[name] === undefined);
    if (missing.length > 0) {
        throw new ConfigError(`Configuração PostgreSQL incompleta. Defina: ${missing.join(', ')}.`);
    }

    const host = parseHost(values.SGTCA_DB_HOST, 'SGTCA_DB_HOST');
    const sslMode = values.SGTCA_DB_SSL_MODE;
    if (!['verify-full', 'disable'].includes(sslMode)) {
        throw new ConfigError('SGTCA_DB_SSL_MODE deve ser verify-full ou disable.');
    }
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (nodeEnv === 'production' && sslMode !== 'verify-full' && !loopback) {
        throw new ConfigError('SGTCA_DB_SSL_MODE deve ser verify-full em produção fora de loopback explícito.');
    }

    const user = parseDatabaseIdentifier(values.SGTCA_DB_USER, 'SGTCA_DB_USER');
    if (user.toLowerCase() === 'sgtca_local') {
        throw new ConfigError('SGTCA_DB_USER deve usar a credencial dedicada da aplicação, não sgtca_local.');
    }

    return Object.freeze({
        host,
        port: parseDatabasePort(values.SGTCA_DB_PORT),
        database: parseDatabaseIdentifier(values.SGTCA_DB_NAME, 'SGTCA_DB_NAME'),
        user,
        password: values.SGTCA_DB_PASSWORD,
        sslMode,
    });
}

function loadConfig(env = process.env) {
    const nodeEnv = optionalString(env, 'NODE_ENV') || 'development';
    if (!['development', 'test', 'production'].includes(nodeEnv)) {
        throw new ConfigError('NODE_ENV deve ser development, test ou production.');
    }

    const supabaseUrl = parseUrl(required(env, 'SUPABASE_URL'), 'SUPABASE_URL', {
        requireHttps: nodeEnv === 'production',
    });
    const internalUrl = optionalString(env, 'SUPABASE_INTERNAL_URL');
    const supabaseInternalUrl = internalUrl ? parseInternalUrl(internalUrl) : supabaseUrl;
    const port = parsePort(optionalString(env, 'PORT'));
    const serveStatic = parseBoolean(optionalString(env, 'SERVE_STATIC'), 'SERVE_STATIC', nodeEnv !== 'production' ? 'true' : 'false');
    const corsOrigin = optionalString(env, 'CORS_ORIGIN');
    if (nodeEnv === 'production' && !corsOrigin) {
        throw new ConfigError('CORS_ORIGIN deve ser definida explicitamente em produção com uma origem HTTPS.');
    }

    // Proxy do Auth (implantação de teste, 11/11/2026): o navegador fala só com a API, que encaminha a lista
    // fechada de /auth/v1 para o Supabase interno. Exige URL interna e SUPABASE_URL na mesma origem do site.
    const authProxyEnabled = parseBoolean(optionalString(env, 'AUTH_PROXY_ENABLED'), 'AUTH_PROXY_ENABLED', 'false');
    const corsOrigins = parseOrigins(corsOrigin || `http://127.0.0.1:${port},http://localhost:${port}`, {
        requireHttps: nodeEnv === 'production',
    });
    if (authProxyEnabled) {
        if (!internalUrl) throw new ConfigError('AUTH_PROXY_ENABLED exige SUPABASE_INTERNAL_URL.');
        if (!corsOrigins.includes(new URL(supabaseUrl).origin) || new URL(supabaseUrl).pathname.replace(/\/$/, '') !== '') {
            throw new ConfigError('Com AUTH_PROXY_ENABLED, SUPABASE_URL deve ser a própria origem pública do site (uma das CORS_ORIGIN).');
        }
    }

    return Object.freeze({
        nodeEnv,
        host: parseHost(optionalString(env, 'HOST')),
        port,
        serveStatic,
        trustProxy: parseTrustProxy(optionalString(env, 'TRUST_PROXY')),
        rateLimitIpCeiling: parseRateLimitIpCeiling(optionalString(env, 'RATE_LIMIT_IP_CEILING')),
        corsOrigins,
        authProxyEnabled,
        supabaseUrl,
        supabaseInternalUrl,
        supabaseAnonKey: requiredOne(env, ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY']),
        supabaseServiceRoleKey: requiredOne(env, ['SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY']),
        postgres: parsePostgresConfig(env, nodeEnv),
        documentBucket: optionalString(env, 'DOCUMENT_BUCKET') || 'documentos-tca',
        archiveBucket: optionalString(env, 'ARCHIVE_BUCKET') || 'acervo-tca',
        maxUploadBytes: parseUploadLimit(optionalString(env, 'MAX_UPLOAD_BYTES')),
        // Entrada de DOCX na preparação de documentos. Desligada por padrão; o banco também decide.
        docxPreparationEnabled: parseBoolean(optionalString(env, 'DOCX_PREPARATION_ENABLED'), 'DOCX_PREPARATION_ENABLED', 'false'),
    });
}

module.exports = { ConfigError, loadConfig };
