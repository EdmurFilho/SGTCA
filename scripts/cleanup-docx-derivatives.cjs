'use strict';
// Manutenção: remove derivados PDF de conversões DOCX abandonadas/não promovidas.
// Papel sgtca_upload_maintenance via login dedicado; remove apenas a chave exata reivindicada,
// confirma a ausência e só então conclui. Saída: contagens e estado, nunca chaves ou erros brutos.
const { cleanupOneDocxDerivative, createDocxDerivativeCleanupStorage, loadDocxCleanupConfig } = require('../src/docx-derivative-cleanup');
const { createDocxDerivativeCleanupPostgresQueue } = require('../src/infra/docx-derivative-cleanup-postgres');
const { createStorageUploadFetch } = require('../src/infra/storage-upload-fetch');

const MAX_PER_RUN = 25;
const MAX_CONSECUTIVE_FAILURES = 3;

async function main({ env = process.env, stdout = process.stdout, Pool, createClient, loadConfig = loadDocxCleanupConfig,
    max = MAX_PER_RUN } = {}) {
    let pool, removed = 0, failed = 0, status = 'indisponivel';
    try {
        if (!Pool) ({ Pool } = require('pg'));
        if (!createClient) ({ createClient } = require('@supabase/supabase-js'));
        const config = await loadConfig(env);
        pool = new Pool({ connectionString: config.databaseUrl, max: 2, connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000 });
        pool.on('error', () => {});
        const client = createClient(config.storageUrl, config.storageKey,
            { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
                global: { fetch: createStorageUploadFetch({ supabaseInternalUrl: config.storageUrl }) } });
        const queue = createDocxDerivativeCleanupPostgresQueue({ pool });
        const storage = createDocxDerivativeCleanupStorage(client);
        status = 'idle';
        // Fail-closed por item: uma falha não conclui aquele item (a posse expira), mas os demais continuam.
        // Falhas consecutivas encerram a execução (dependência indisponível); qualquer falha torna a saída != 0.
        let consecutive = 0;
        for (let attempts = 0; attempts < max && consecutive < MAX_CONSECUTIVE_FAILURES; attempts++) {
            let outcome;
            try { outcome = await cleanupOneDocxDerivative({ queue, storage }); }
            catch { failed++; consecutive++; continue; }
            consecutive = 0;
            if (outcome.status === 'idle') break;
            removed++;
            if (!failed) status = 'removed';
        }
        if (failed) status = 'indisponivel';
    } catch { status = 'indisponivel'; }
    finally { try { if (pool) await pool.end(); } catch { status = 'indisponivel'; } }
    stdout.write(`${JSON.stringify({ status, removed, failed })}\n`);
    return status === 'indisponivel' ? 1 : 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; }).catch(() => { process.exitCode = 1; });
module.exports = { main };
