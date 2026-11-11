'use strict';

// Cliente supabase-js REAL (2.112.3) com fetch sintético: exercita o formato verdadeiro de erro do SDK
// (StorageApiError/StorageUnknownError) em remove()/exists(), sem rede. `objects` é o conjunto de chaves presentes.
const { createClient } = require('@supabase/supabase-js');

function json(status, body) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function realStorageClient({ objects = new Set(), headStatus, removeStatus } = {}) {
    const calls = [];
    const fetch = async (url, init = {}) => {
        const u = new URL(String(url));
        const method = (init.method || 'GET').toUpperCase();
        calls.push([method, decodeURIComponent(u.pathname)]);
        if (method === 'DELETE') {
            const keys = JSON.parse(init.body).prefixes;
            if (removeStatus) return json(removeStatus, { statusCode: String(removeStatus), error: 'x', message: 'x' });
            for (const k of keys) objects.delete(k);
            return json(200, keys.map(name => ({ name })));
        }
        if (method === 'HEAD') {
            if (headStatus) return new Response(null, { status: headStatus });
            const key = decodeURIComponent(u.pathname).replace(/^\/storage\/v1\/object\/(?:authenticated\/)?documentos-tca\//, '');
            return objects.has(key) ? new Response(null, { status: 200 }) : new Response(null, { status: 404 });
        }
        return json(500, { message: 'unexpected' });
    };
    const client = createClient('http://127.0.0.1:1', 'synthetic-key',
        { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch } });
    return { client, calls, objects };
}

module.exports = { realStorageClient };
