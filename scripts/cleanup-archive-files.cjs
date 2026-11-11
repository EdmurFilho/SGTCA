'use strict';
// Manutenção (J04): aplica os pedidos de retirada do acervo já vencidos (063) e remove do bucket do acervo arquivos
// nunca aprovados (descartado, reprovado, falhou, expirado).
// Papel sgtca_upload_maintenance via login dedicado; remove apenas a chave exata reivindicada,
// confirma a ausência e só então conclui. Saída: contagens e estado, nunca chaves ou erros brutos.
const { cleanupOneArchiveFile, createArchiveFileCleanupStorage, loadArchiveCleanupConfig } = require('../src/archive-file-cleanup');
const { createArchiveFileCleanupPostgresQueue } = require('../src/infra/archive-file-cleanup-postgres');
const { createStorageUploadFetch } = require('../src/infra/storage-upload-fetch');

const MAX_PER_RUN = 25;
const MAX_CONSECUTIVE_FAILURES = 3;

async function main({ env = process.env, stdout = process.stdout, Pool, createClient, loadConfig = loadArchiveCleanupConfig,
    max = MAX_PER_RUN } = {}) {
    let pool, removed = 0, failed = 0, withdrawn = 0, status = 'indisponivel';
    try {
        if (!Pool) ({ Pool } = require('pg'));
        if (!createClient) ({ createClient } = require('@supabase/supabase-js'));
        const config = await loadConfig(env);
        pool = new Pool({ connectionString: config.databaseUrl, max: 2, connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000 });
        pool.on('error', () => {});
        const client = createClient(config.storageUrl, config.storageKey,
            { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
                global: { fetch: createStorageUploadFetch({ supabaseInternalUrl: config.storageUrl }) } });
        const queue = createArchiveFileCleanupPostgresQueue({ pool });
        // Retiradas primeiro: não dependem do Storage. Falha aqui torna a saída != 0, mas a limpeza continua.
        let withdrawalFailed = false;
        try { withdrawn = await queue.applyDueWithdrawals(); } catch { withdrawalFailed = true; }
        const storage = createArchiveFileCleanupStorage(client, config.bucket);
        status = 'idle';
        // Fail-closed por item: uma falha não conclui aquele item (a posse expira), mas os demais continuam.
        // Falhas consecutivas encerram a execução (dependência indisponível); qualquer falha torna a saída != 0.
        let consecutive = 0;
        for (let attempts = 0; attempts < max && consecutive < MAX_CONSECUTIVE_FAILURES; attempts++) {
            let outcome;
            try { outcome = await cleanupOneArchiveFile({ queue, storage }); }
            catch { failed++; consecutive++; continue; }
            consecutive = 0;
            if (outcome.status === 'idle') break;
            removed++;
            if (!failed) status = 'removed';
        }
        if (failed || withdrawalFailed) status = 'indisponivel';
    } catch { status = 'indisponivel'; }
    finally { try { if (pool) await pool.end(); } catch { status = 'indisponivel'; } }
    stdout.write(`${JSON.stringify({ status, removed, failed, withdrawn })}\n`);
    return status === 'indisponivel' ? 1 : 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; }).catch(() => { process.exitCode = 1; });
module.exports = { main };
