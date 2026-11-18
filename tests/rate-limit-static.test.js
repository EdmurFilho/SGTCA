'use strict';

// F0-J: arquivos estáticos (páginas, /assets, /vendor) não consomem o limite geral; API e /auth continuam contados.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

const config = {
    nodeEnv: 'test',
    serveStatic: true,
    trustProxy: 1,
    corsOrigins: ['https://sgtca.escola.test'],
    supabaseUrl: 'https://supabase.escola.test',
    supabaseInternalUrl: 'http://127.0.0.1:8000',
    supabaseAnonKey: 'anon-sintetica',
    supabaseServiceRoleKey: 'segredo-sintetico',
    maxUploadBytes: 15 * 1024 * 1024,
};
const service = { async authenticate() { throw new Error('não usado'); }, async checkReadiness() {} };
const silentLogger = { log() {}, error() {} };
const LIMITE = 300;

async function withApp(callback) {
    const app = createApp({ config, service, logger: silentLogger });
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); } finally { await new Promise((r) => server.close(r)); }
}
async function repetir(vezes, pedido) {
    const status = [];
    for (let feitos = 0; feitos < vezes; feitos += 25) {
        const lote = await Promise.all(Array.from({ length: Math.min(25, vezes - feitos) }, pedido));
        for (const resposta of lote) { status.push(resposta.status); await resposta.arrayBuffer(); }
    }
    return status;
}

test('páginas, /assets e /vendor não consomem o limite geral', async () => {
    await withApp(async (base) => {
        const caminhos = ['/assets/metis.css', '/assets/fonts/poppins-latin-600-normal.woff2', '/vendor/supabase.js', '/home', '/'];
        let i = 0;
        const status = await repetir(LIMITE + 60, () => fetch(base + caminhos[i++ % caminhos.length]));
        assert.ok(status.every((codigo) => codigo === 200), 'nenhum arquivo estático pode responder 429');
        const estatico = await fetch(`${base}/assets/metis.css`);
        assert.equal(estatico.headers.get('ratelimit'), null, 'resposta estática não carrega contagem');
        await estatico.arrayBuffer();
        // Depois de mais de 300 leituras estáticas, a API ainda tem o limite inteiro (F1-M: pedido sem sessão conta
        // por endereço; /api/config passou a contar só no teto, então o teste usa outro caminho da API).
        const api = await fetch(`${base}/api/nao-existe`);
        assert.equal(api.status, 404);
        assert.match(api.headers.get('ratelimit') || '', /remaining=299/);
    });
});

test('a API continua limitada e arquivo estático segue disponível com o limite estourado', async () => {
    await withApp(async (base) => {
        const status = await repetir(LIMITE + 5, () => fetch(`${base}/api/nao-existe`));
        assert.equal(status.filter((codigo) => codigo === 404).length, LIMITE);
        assert.equal(status.filter((codigo) => codigo === 429).length, 5);
        // Com o limite estourado, a página de erro e o estilo dela ainda chegam.
        const pagina = await fetch(`${base}/nao-existe`, { headers: { accept: 'text/html' } });
        assert.equal(pagina.status, 429, 'endereço desconhecido continua contado');
        await pagina.arrayBuffer();
        const estilo = await fetch(`${base}/assets/metis.css`);
        assert.equal(estilo.status, 200);
        await estilo.arrayBuffer();
    });
});

test('só leitura é isenta: escrita em /assets e caminhos parecidos continuam contados', async () => {
    await withApp(async (base) => {
        const escrita = await fetch(`${base}/assets/metis.css`, { method: 'POST' });
        assert.notEqual(escrita.headers.get('ratelimit'), null, 'POST em /assets entra na contagem');
        await escrita.arrayBuffer();
        for (const caminho of ['/assetsx/metis.css', '/api/assets/x', '/home/x', '/vendorx']) {
            const resposta = await fetch(base + caminho);
            assert.notEqual(resposta.headers.get('ratelimit'), null, `${caminho} entra na contagem`);
            await resposta.arrayBuffer();
        }
    });
});
