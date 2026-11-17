'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createApp } = require('../src/app');
const { errorHandler, isNavigation } = require('../src/middleware/error-handler');
const { HttpError } = require('../src/errors');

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
const HTML = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };

async function listen(app) {
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

async function withApp(callback) {
    const { base, close } = await listen(createApp({ config, service, logger: silentLogger }));
    try { await callback(base); } finally { await close(); }
}

test('navegação para endereço inexistente recebe a página 404; o resto recebe o JSON de sempre', async () => {
    await withApp(async (base) => {
        const page = await fetch(`${base}/nao-existe`, { headers: HTML });
        assert.equal(page.status, 404);
        assert.match(page.headers.get('content-type'), /text\/html/);
        assert.equal(page.headers.get('cache-control'), 'no-store');
        assert.ok(page.headers.get('content-security-policy'));
        const html = await page.text();
        assert.match(html, /<h1[^>]*>Página não encontrada<\/h1>/);
        assert.match(html, /href="\/home"/);
        assert.doesNotMatch(html, /Tentar de novo/);
        assert.doesNotMatch(html, /\{\{/);

        for (const headers of [{ accept: 'application/json' }, {}]) {
            const json = await fetch(`${base}/nao-existe`, { headers });
            assert.equal(json.status, 404);
            const body = await json.json();
            assert.equal(body.code, 'ROUTE_NOT_FOUND');
            assert.equal(body.error, 'Rota não encontrada: GET /nao-existe.');
        }
    });
});

test('API, auth, assets, vendor, health e version nunca respondem HTML; POST também não', async () => {
    await withApp(async (base) => {
        for (const url of ['/api/nao-existe', '/auth/nada', '/assets/nada.js', '/vendor/nada.js', '/health/x', '/version/x']) {
            const res = await fetch(`${base}${url}`, { headers: HTML });
            assert.equal(res.status, 404, url);
            assert.match(res.headers.get('content-type'), /application\/json/, url);
            assert.equal((await res.json()).code, 'ROUTE_NOT_FOUND', url);
        }
        const post = await fetch(`${base}/nao-existe`, { method: 'POST', headers: HTML });
        assert.match(post.headers.get('content-type'), /application\/json/);
    });
});

test('nada da requisição entra no HTML', async () => {
    await withApp(async (base) => {
        const hostile = [
            '/%3Cscript%3Ealert(1)%3C%2Fscript%3E',
            '/%22%3E%3Cimg%20src=x%20onerror=alert(1)%3E',
            '/x?q=%3Cscript%3Ealert(1)%3C/script%3E&token=segredo-123',
        ];
        for (const url of hostile) {
            const res = await fetch(`${base}${url}`, { headers: { ...HTML, 'x-request-id': 'req-hostil-12345', referer: 'https://evil.test/<b>' } });
            const html = await res.text();
            assert.equal(res.status, 404);
            for (const piece of ['alert', 'src=x', 'onerror', 'segredo-123', 'req-hostil', 'evil.test', 'Rota não encontrada']) {
                assert.equal(html.includes(piece), false, `${piece} em ${url}`);
            }
        }
    });
});

test('a página não tem script embutido nem atributo on*=', async () => {
    await withApp(async (base) => {
        const html = await (await fetch(`${base}/nao-existe`, { headers: HTML })).text();
        for (const tag of html.match(/<script\b[^>]*>/gi) || []) assert.match(tag, /\bsrc="\/assets\/[^"]+"/);
        assert.equal(/<script\b[^>]*>\s*[^<\s]/i.test(html), false, 'script com corpo');
        assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'atributo on*=');
        assert.equal(/https?:\/\//i.test(html), false, 'recurso externo');
    });
});

test('limitador geral estourado: navegação recebe HTML 429, API recebe o JSON de hoje com RateLimit', async () => {
    await withApp(async (base) => {
        let last;
        for (let i = 0; i < 301; i++) last = await fetch(`${base}/api/nao-existe`, { headers: { 'x-forwarded-for': '203.0.113.7' } });
        assert.equal(last.status, 429);
        assert.deepEqual(await last.json(), { error: 'Muitas requisições. Tente novamente mais tarde.', code: 'RATE_LIMITED' });
        assert.ok(last.headers.get('ratelimit'), 'cabeçalho RateLimit mantido');
        assert.ok(last.headers.get('ratelimit-policy'));

        const page = await fetch(`${base}/nao-existe`, { headers: { ...HTML, 'x-forwarded-for': '203.0.113.7' } });
        assert.equal(page.status, 429);
        assert.match(page.headers.get('content-type'), /text\/html/);
        assert.ok(page.headers.get('ratelimit'));
        const html = await page.text();
        assert.match(html, /Muitas tentativas em pouco tempo/);
        assert.match(html, /Tente de novo em \d+ (minutos?|segundos)\./);
        assert.match(html, /Tentar de novo<\/a>/);
        assert.doesNotMatch(html, /\{\{/);

        const api = await fetch(`${base}/api/nao-existe`, { headers: { ...HTML, 'x-forwarded-for': '203.0.113.7' } });
        assert.equal(api.status, 429);
        assert.equal((await api.json()).code, 'RATE_LIMITED');
    });
});

test('erro 500 numa rota de página vira HTML sem a mensagem interna; na API continua JSON', async () => {
    const app = express();
    app.get('/pagina-quebrada', () => { throw new Error('senha=segredo-interno stack /srv/app.js'); });
    app.get('/api/quebrada', () => { throw new Error('senha=segredo-interno'); });
    app.get('/proibida', () => { throw new HttpError(403, 'FORBIDDEN', 'Detalhe interno do 403.'); });
    app.use(errorHandler(silentLogger));
    const { base, close } = await listen(app);
    try {
        const page = await fetch(`${base}/pagina-quebrada`, { headers: HTML });
        assert.equal(page.status, 500);
        assert.equal(page.headers.get('cache-control'), 'no-store');
        const html = await page.text();
        assert.match(html, /Algo deu errado do nosso lado/);
        assert.match(html, /Tentar de novo<\/a>/);
        for (const piece of ['segredo-interno', 'srv/app.js', 'Error']) assert.equal(html.includes(piece), false, piece);

        const forbidden = await fetch(`${base}/proibida`, { headers: HTML });
        assert.equal(forbidden.status, 403);
        const forbiddenHtml = await forbidden.text();
        assert.match(forbiddenHtml, /Você não tem acesso a esta página/);
        assert.equal(forbiddenHtml.includes('Detalhe interno'), false);

        const api = await fetch(`${base}/api/quebrada`, { headers: HTML });
        assert.equal(api.status, 500);
        assert.equal((await api.json()).error, 'Erro interno do servidor.');
    } finally { await close(); }
});

test('isNavigation: só GET/HEAD fora dos prefixos técnicos com Accept text/html', () => {
    const nav = (method, url, accept) => isNavigation({ method, originalUrl: url, headers: accept === undefined ? {} : { accept } });
    assert.equal(nav('GET', '/home', 'text/html'), true);
    assert.equal(nav('HEAD', '/home', 'text/html,*/*'), true);
    assert.equal(nav('GET', '/home', '*/*'), false);
    assert.equal(nav('GET', '/home'), false);
    assert.equal(nav('POST', '/home', 'text/html'), false);
    assert.equal(nav('GET', '/API/x', 'text/html'), false);
    assert.equal(nav('GET', '/health', 'text/html'), false);
    assert.equal(nav('GET', '/version', 'text/html'), false);
    assert.equal(nav('GET', '/apiary', 'text/html'), true);
});
