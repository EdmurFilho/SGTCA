'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('../scripts/set-docx-enabled.cjs');

const D = 'sha256:' + 'a'.repeat(64);
const good = JSON.stringify({ ok: true, officialImages: true, converterImage: D, inspectorImage: D, clamavSignaturesDate: '2026-11-03' });
function run(argv, { files = {}, flag = false, rows = 1 } = {}) {
    const q = []; let out = '';
    const Pool = class { on() {} async connect() { return { query: async (s, p) => { q.push([s, p]); return /^SELECT/.test(s) ? { rows: rows ? [{ docx_habilitado: flag }] : [] } : { rows: [] }; }, release() {} }; } async end() {} };
    const readFile = f => { if (!(f in files)) throw new Error('x'); return files[f]; };
    return main({ argv, env: { SGTCA_ADMIN_DATABASE_URL: 'postgres://x' }, stdout: { write: s => { out += s; } }, Pool, readFile }).then(code => ({ code, out: JSON.parse(out), q }));
}
const envOn = { 'e.env': 'DOCX_PREPARATION_ENABLED=true\n' }, envOff = { 'e.env': 'X=1\n' };

test('simulação não toca o banco', async () => {
    const r = await run(['--ligar', '--env-file', 'e.env', '--relatorio', 'r.json'], { files: { ...envOn, 'r.json': good } });
    assert.equal(r.code, 0); assert.equal(r.out.status, 'simulacao'); assert.equal(r.q.length, 0);
});
test('ligar exige env da API coerente e relatório com imagens oficiais', async () => {
    for (const [files, why] of [[{ ...envOff, 'r.json': good }, 'ENV_DA_API_DIVERGENTE'], [{ ...envOn, 'r.json': JSON.stringify({ ok: true, officialImages: false }) }, 'RELATORIO_NAO_HOMOLOGA_IMAGENS_OFICIAIS'], [{ ...envOn, 'r.json': 'x' }, 'RELATORIO_INVALIDO']]) {
        const r = await run(['--ligar', '--aplicar', '--env-file', 'e.env', '--relatorio', 'r.json'], { files });
        assert.equal(r.code, 1); assert.equal(r.out.motivo, why); assert.equal(r.q.length, 0);
    }
    const r = await run(['--ligar', '--aplicar', '--env-file', 'e.env'], { files: envOn });
    assert.equal(r.out.motivo, 'RELATORIO_OBRIGATORIO');
});
test('aplicar liga e audita na mesma transação; repetir não duplica', async () => {
    const r = await run(['--ligar', '--aplicar', '--env-file', 'e.env', '--relatorio', 'r.json'], { files: { ...envOn, 'r.json': good } });
    assert.equal(r.code, 0); assert.equal(r.out.status, 'aplicado');
    const sql = r.q.map(x => x[0]); assert.equal(sql[0], 'BEGIN'); assert.ok(sql.some(s => /UPDATE sgtca.configuracao/.test(s)) && sql.some(s => /eventos_auditoria/.test(s))); assert.equal(sql.at(-1), 'COMMIT');
    const again = await run(['--ligar', '--aplicar', '--env-file', 'e.env', '--relatorio', 'r.json'], { files: { ...envOn, 'r.json': good }, flag: true });
    assert.equal(again.out.status, 'sem_mudanca'); assert.equal(again.q.filter(x => /^\s*(UPDATE|INSERT)/.test(x[0])).length, 0);
});
test('desligar não exige relatório mas exige env desligado', async () => {
    const ok = await run(['--desligar', '--aplicar', '--env-file', 'e.env'], { files: envOff, flag: true });
    assert.equal(ok.out.status, 'aplicado');
    const bad = await run(['--desligar', '--aplicar', '--env-file', 'e.env'], { files: envOn, flag: true });
    assert.equal(bad.out.motivo, 'ENV_DA_API_DIVERGENTE');
});
