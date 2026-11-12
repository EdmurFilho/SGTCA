'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { readRevision } = require('../src/routes/health');

const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };
async function serve(service, revision) {
    const app = createApp({ config, service: { async authenticate() { return { userId: 'u' }; }, ...service }, revision, logger: { log() {}, error() {} } });
    const s = await new Promise(r => { const v = app.listen(0, '127.0.0.1', () => r(v)); });
    return { base: `http://127.0.0.1:${s.address().port}`, close: () => new Promise(r => s.close(r)) };
}

test('/health: 200 quando pronto, 503 quando a dependência falha; sem dados sensíveis e sem cache', async () => {
    const ok = await serve({ async checkReadiness() {} }, 'abc1234');
    try {
        const r = await fetch(`${ok.base}/health`);
        assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await r.json(), { status: 'ok' });
    } finally { await ok.close(); }
    const bad = await serve({ async checkReadiness() { throw new Error('banco postgres://segredo@host falhou'); } }, 'abc1234');
    try {
        const r = await fetch(`${bad.base}/health`);
        assert.equal(r.status, 503);
        const body = await r.text();
        assert.equal(body, JSON.stringify({ status: 'indisponivel' }));
    } finally { await bad.close(); }
});

test('/version: devolve o sha gravado pelo deploy, ou "desconhecida"', async () => {
    const a = await serve({ async checkReadiness() {} }, 'cf6ea026297f8f3430a37cbd863f287dc7718481');
    try { assert.deepEqual(await (await fetch(`${a.base}/version`)).json(), { version: 'cf6ea026297f8f3430a37cbd863f287dc7718481' }); } finally { await a.close(); }
    const b = await serve({ async checkReadiness() {} }, null);
    try { assert.deepEqual(await (await fetch(`${b.base}/version`)).json(), { version: 'desconhecida' }); } finally { await b.close(); }
});

test('readRevision: só aceita sha hexadecimal do arquivo REVISION', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-'));
    assert.equal(readRevision(dir), null, 'sem arquivo');
    fs.writeFileSync(path.join(dir, 'REVISION'), 'cf6ea02\n'); assert.equal(readRevision(dir), 'cf6ea02');
    fs.writeFileSync(path.join(dir, 'REVISION'), '<script>x</script>'); assert.equal(readRevision(dir), null);
    fs.writeFileSync(path.join(dir, 'REVISION'), 'CF6EA02'); assert.equal(readRevision(dir), null);
});
