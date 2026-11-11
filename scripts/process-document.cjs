'use strict';

const { createRuntime } = require('../src/document-worker-runtime');

async function main({ env = process.env, stdout = process.stdout, runtime } = {}) {
    let result;
    try {
        if (!runtime) {
            const { Pool } = require('pg');
            const { createClient } = require('@supabase/supabase-js');
            runtime = createRuntime({ Pool, createClient });
        }
        result = await runtime.run(env);
        if (!['idle', 'limpo', 'rejeitado', 'falha_transitoria', 'indisponivel', 'bloqueado'].includes(result?.status)) throw Error();
    } catch { result = { status: 'indisponivel' }; }
    stdout.write(`${JSON.stringify({ status: result.status })}\n`);
    return ['indisponivel', 'falha_transitoria', 'bloqueado'].includes(result.status) ? 1 : 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; }).catch(() => { process.exitCode = 1; });
module.exports = { main, createRuntime };
