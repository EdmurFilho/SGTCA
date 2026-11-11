'use strict';
// Habilitação auditada do DOCX (decisão 03/11/2026). Liga/desliga docx_habilitado no banco E exige a confirmação de que
// DOCX_PREPARATION_ENABLED terá o mesmo valor no ambiente da API (--env-file é conferido). Sem --aplicar só simula.
// Para LIGAR exige relatório JSON dos testes com imagens oficiais (ok:true, officialImages:true, digests do conversor e do
// inspetor). A mudança e o evento de auditoria ocorrem na mesma transação. Nunca imprime URL, credenciais ou erros brutos.
const fs = require('node:fs');
const SHA = /^sha256:[0-9a-f]{64}$/;

function parseArgs(argv) {
    const o = { acao: null, relatorio: null, envFile: null, aplicar: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--ligar' || a === '--desligar') o.acao = a.slice(2);
        else if (a === '--aplicar') o.aplicar = true;
        else if (a === '--relatorio') o.relatorio = argv[++i];
        else if (a === '--env-file') o.envFile = argv[++i];
        else throw new Error('ARGUMENTO_INVALIDO');
    }
    if (!o.acao) throw new Error('ACAO_OBRIGATORIA');
    return o;
}

function envFlag(file, readFile = fs.readFileSync) {
    const m = String(readFile(file, 'utf8')).match(/^\s*DOCX_PREPARATION_ENABLED\s*=\s*(\S+)\s*$/m);
    return m ? m[1].replace(/^['"]|['"]$/g, '').toLowerCase() : 'false';
}

function validateReport(text) {
    let r; try { r = JSON.parse(text); } catch { throw new Error('RELATORIO_INVALIDO'); }
    if (r?.ok !== true || r.officialImages !== true || !SHA.test(r.converterImage || '') || !SHA.test(r.inspectorImage || '')
        || !(r.clamavSignaturesDate && /^\d{4}-\d{2}-\d{2}/.test(r.clamavSignaturesDate))) throw new Error('RELATORIO_NAO_HOMOLOGA_IMAGENS_OFICIAIS');
    return { converterImage: r.converterImage, inspectorImage: r.inspectorImage, clamavSignaturesDate: r.clamavSignaturesDate.slice(0, 10) };
}

async function main({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout, Pool, readFile = fs.readFileSync } = {}) {
    let pool, code = 1;
    try {
        const o = parseArgs(argv);
        const alvo = o.acao === 'ligar';
        if (!o.envFile) throw new Error('ENV_FILE_OBRIGATORIO');
        if ((envFlag(o.envFile, readFile) === 'true') !== alvo) throw new Error('ENV_DA_API_DIVERGENTE');
        let meta = {};
        if (alvo) {
            if (!o.relatorio) throw new Error('RELATORIO_OBRIGATORIO');
            meta = validateReport(readFile(o.relatorio, 'utf8'));
        }
        if (!o.aplicar) { stdout.write(JSON.stringify({ status: 'simulacao', docx_habilitado: alvo }) + '\n'); return 0; }
        const url = env.SGTCA_ADMIN_DATABASE_URL;
        if (!url) throw new Error('SGTCA_ADMIN_DATABASE_URL_AUSENTE');
        if (!Pool) ({ Pool } = require('pg'));
        pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10000 });
        pool.on('error', () => {});
        const c = await pool.connect();
        try {
            await c.query('BEGIN');
            const prev = await c.query('SELECT docx_habilitado FROM sgtca.configuracao_preparacao_documento FOR UPDATE');
            if (prev.rows.length !== 1) throw new Error('CONFIGURACAO_INVALIDA');
            const antes = prev.rows[0].docx_habilitado;
            if (antes !== alvo) {
                await c.query('UPDATE sgtca.configuracao_preparacao_documento SET docx_habilitado=$1', [alvo]);
                await c.query(`INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,metadados)
                  VALUES('migracao',current_user,$1,'configuracao_preparacao_documento',$2::jsonb)`,
                    [alvo ? 'docx.habilitado' : 'docx.desabilitado', JSON.stringify({ antes, depois: alvo, ...meta })]);
            }
            await c.query('COMMIT');
            stdout.write(JSON.stringify({ status: antes === alvo ? 'sem_mudanca' : 'aplicado', docx_habilitado: alvo }) + '\n');
            code = 0;
        } catch (e) { try { await c.query('ROLLBACK'); } catch {} throw e; } finally { c.release(); }
    } catch (e) {
        stdout.write(JSON.stringify({ status: 'recusado', motivo: /^[A-Z0-9_]+$/.test(e?.message || '') ? e.message : 'INDISPONIVEL' }) + '\n');
        code = 1;
    } finally { if (pool) await pool.end().catch(() => {}); }
    return code;
}

if (require.main === module) main().then(c => { process.exitCode = c; });
module.exports = { main, parseArgs, envFlag, validateReport };
