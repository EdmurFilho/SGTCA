'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('../scripts/set-archive-file-limit.cjs');

function run(argv, { current = 15728640, fail = false } = {}) {
    const q = []; let out = '';
    const Pool = class { on() {} async connect() { return { query: async (s, p) => { q.push([s, p]);
        if (fail && /^INSERT/.test(s)) throw new Error('secret detail');
        return /^SELECT/.test(s) ? { rows: [{ limite_bytes: String(current) }] } : { rows: [] }; }, release() {} }; } async end() {} };
    return main({ argv, env: { SGTCA_ADMIN_DATABASE_URL: 'postgres://x' }, stdout: { write: s => { out += s; } }, Pool })
        .then(code => ({ code, out: JSON.parse(out), q }));
}

test('simulação não toca o banco e calcula bytes', async () => {
    const r = await run(['--mb', '10']);
    assert.equal(r.code, 0); assert.deepEqual(r.out, { status: 'simulacao', limite_bytes: 10485760 }); assert.equal(r.q.length, 0);
});
test('acima de 15 MB, valor inválido ou sem motivo é recusado sem banco', async () => {
    for (const [argv, why] of [[['--mb', '16'], 'LIMITE_ACIMA_DO_INSPETOR'], [['--mb', '0'], 'MB_INVALIDO'], [['--mb', '1.5'], 'MB_INVALIDO'],
        [['--mb', '10', '--aplicar'], 'MOTIVO_OBRIGATORIO'], [['--x'], 'ARGUMENTO_INVALIDO']]) {
        const r = await run(argv); assert.equal(r.code, 1); assert.equal(r.out.motivo, why); assert.equal(r.q.length, 0);
    }
});
test('aplicar altera e audita na mesma transação; repetir não duplica; falha desfaz sem vazar detalhe', async () => {
    const r = await run(['--mb', '10', '--aplicar', '--motivo', 'Ajuste combinado com a coordenação']);
    assert.equal(r.out.status, 'aplicado');
    assert.deepEqual(r.q.map(([s]) => s.split(/\s/)[0]), ['BEGIN', 'SELECT', 'UPDATE', 'INSERT', 'COMMIT']);
    assert.equal(r.q[2][1][0], 10485760);
    const same = await run(['--mb', '15', '--aplicar', '--motivo', 'Ajuste combinado com a coordenação']);
    assert.equal(same.out.status, 'sem_mudanca'); assert.ok(!same.q.some(([s]) => /^INSERT/.test(s)));
    const bad = await run(['--mb', '10', '--aplicar', '--motivo', 'Ajuste combinado com a coordenação'], { fail: true });
    assert.equal(bad.code, 1); assert.equal(bad.out.motivo, 'INDISPONIVEL'); assert.ok(bad.q.some(([s]) => s === 'ROLLBACK'));
});
