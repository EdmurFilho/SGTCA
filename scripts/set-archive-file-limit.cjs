'use strict';
// Limite de tamanho por arquivo do acervo (decisão 04/11/2026: 15 MB inicial, configurável).
// Uso: node scripts/set-archive-file-limit.cjs --mb 10 [--motivo "texto"] [--aplicar]. Sem --aplicar só simula.
// Acima de 15 MB é recusado (LIMITE_ACIMA_DO_INSPETOR): a API e o inspetor do worker leem no máximo 15 MiB hoje;
// ampliar exige primeiro mudar e testar esses limites. A mudança e o evento de auditoria ocorrem na mesma transação.
// Nunca imprime URL, credenciais ou erros brutos.
const MIB = 1048576;
const MAX_MB = 15;

function parseArgs(argv) {
    const o = { mb: null, motivo: null, aplicar: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--aplicar') o.aplicar = true;
        else if (a === '--mb') o.mb = argv[++i];
        else if (a === '--motivo') o.motivo = argv[++i];
        else throw new Error('ARGUMENTO_INVALIDO');
    }
    if (typeof o.mb !== 'string' || !/^[1-9][0-9]{0,2}$/.test(o.mb)) throw new Error('MB_INVALIDO');
    o.mb = Number(o.mb);
    if (o.mb > MAX_MB) throw new Error('LIMITE_ACIMA_DO_INSPETOR');
    if (o.aplicar && (typeof o.motivo !== 'string' || o.motivo.trim().length < 10 || o.motivo.trim().length > 500)) throw new Error('MOTIVO_OBRIGATORIO');
    return o;
}

async function main({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout, Pool } = {}) {
    let pool, code = 1;
    try {
        const o = parseArgs(argv);
        const alvo = o.mb * MIB;
        if (!o.aplicar) { stdout.write(JSON.stringify({ status: 'simulacao', limite_bytes: alvo }) + '\n'); return 0; }
        const url = env.SGTCA_ADMIN_DATABASE_URL;
        if (!url) throw new Error('SGTCA_ADMIN_DATABASE_URL_AUSENTE');
        if (!Pool) ({ Pool } = require('pg'));
        pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10000 });
        pool.on('error', () => {});
        const c = await pool.connect();
        try {
            await c.query('BEGIN');
            const prev = await c.query('SELECT limite_bytes FROM sgtca.configuracao_arquivo_acervo FOR UPDATE');
            if (prev.rows.length !== 1) throw new Error('CONFIGURACAO_INVALIDA');
            const antes = Number(prev.rows[0].limite_bytes);
            if (antes !== alvo) {
                await c.query('UPDATE sgtca.configuracao_arquivo_acervo SET limite_bytes=$1,atualizada_em=clock_timestamp()', [alvo]);
                await c.query(`INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,metadados)
                  VALUES('migracao',current_user,'acervo.limite_arquivo_alterado','configuracao_arquivo_acervo',$1::jsonb)`,
                    [JSON.stringify({ antes, depois: alvo, motivo: o.motivo.trim() })]);
            }
            await c.query('COMMIT');
            stdout.write(JSON.stringify({ status: antes === alvo ? 'sem_mudanca' : 'aplicado', limite_bytes: alvo }) + '\n');
            code = 0;
        } catch (e) { try { await c.query('ROLLBACK'); } catch {} throw e; } finally { c.release(); }
    } catch (e) {
        stdout.write(JSON.stringify({ status: 'recusado', motivo: /^[A-Z0-9_]+$/.test(e?.message || '') ? e.message : 'INDISPONIVEL' }) + '\n');
        code = 1;
    } finally { if (pool) await pool.end().catch(() => {}); }
    return code;
}

if (require.main === module) main().then(c => { process.exitCode = c; });
module.exports = { main, parseArgs };
