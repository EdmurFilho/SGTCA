'use strict';
// Laço do worker no modo container (implantação de teste, 11/11/2026). Roda o mesmo ciclo de
// scripts/process-document.cjs (uma tarefa por ciclo) em intervalo fixo, com espera maior após falha.
// Saída: uma linha JSON por ciclo, só com o estado (nunca dados de documentos ou credenciais).
const { createRuntime } = require('../src/document-worker-runtime');

function intervalSeconds(env, name, fallback, min, max) {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    if (!/^\d{1,5}$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new Error('intervalo_invalido');
    return Number(raw);
}

async function loop({ env = process.env, stdout = process.stdout, runtime, sleep = ms => new Promise(r => setTimeout(r, ms)),
    signal = { stopped: false }, maxCycles = Infinity } = {}) {
    const idle = intervalSeconds(env, 'DOCUMENT_WORKER_INTERVAL_SECONDS', 30, 5, 3600);
    const backoff = intervalSeconds(env, 'DOCUMENT_WORKER_BACKOFF_SECONDS', 300, 30, 3600);
    if (!runtime) {
        const { Pool } = require('pg');
        const { createClient } = require('@supabase/supabase-js');
        runtime = createRuntime({ Pool, createClient });
    }
    let cycles = 0;
    while (!signal.stopped && cycles < maxCycles) {
        cycles++;
        let status = 'indisponivel';
        try { status = (await runtime.run(env))?.status || 'indisponivel'; } catch { status = 'indisponivel'; }
        if (!['idle', 'limpo', 'rejeitado', 'falha_transitoria', 'indisponivel', 'bloqueado'].includes(status)) status = 'indisponivel';
        stdout.write(`${JSON.stringify({ status, at: new Date().toISOString() })}\n`);
        if (signal.stopped || cycles >= maxCycles) break;
        // Processou algo: segue logo para a próxima tarefa. Ocioso: espera o intervalo. Falha: espera mais.
        const wait = ['limpo', 'rejeitado'].includes(status) ? 1 : status === 'idle' ? idle : backoff;
        for (let i = 0; i < wait && !signal.stopped; i++) await sleep(1000);
    }
    return cycles;
}

if (require.main === module) {
    const signal = { stopped: false };
    for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { signal.stopped = true; });
    loop({ signal }).then(() => { process.exitCode = 0; }).catch(() => { process.stdout.write('{"status":"configuracao_invalida"}\n'); process.exitCode = 1; });
}
module.exports = { loop, intervalSeconds };
