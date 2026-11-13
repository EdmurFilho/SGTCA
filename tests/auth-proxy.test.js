'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { authProxyRouter } = require('../src/routes/auth-proxy');
const { loadConfig } = require('../src/config');

async function serve(fetchImpl, checkSession = async () => ({ factors: [] })) {
    const app = express();
    app.use(express.json({ limit: '32kb' }));
    app.use('/auth/v1', authProxyRouter({ internalUrl: 'http://127.0.0.1:18000', fetchImpl, checkSession }));
    const s = await new Promise(r => { const v = app.listen(0, '127.0.0.1', () => r(v)); });
    return { base: `http://127.0.0.1:${s.address().port}/auth/v1`, close: () => new Promise(r => s.close(r)) };
}

test('proxy do Auth: encaminha só token (password/refresh), logout e user, com cabeçalhos filtrados', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return new Response(JSON.stringify({ access_token: 'x' }), { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'a=b' } }); };
    const { base, close } = await serve(fetchImpl);
    const h = { 'Content-Type': 'application/json', apikey: 'anon', Authorization: 'Bearer t', Cookie: 'segredo=1', 'X-Client-Info': 'supabase-js' };
    try {
        let r = await fetch(`${base}/token?grant_type=password`, { method: 'POST', headers: h, body: JSON.stringify({ email: 'a@b.test', password: 'p' }) });
        assert.equal(r.status, 200); assert.equal(r.headers.get('set-cookie'), null); assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.equal(calls[0].url, 'http://127.0.0.1:18000/auth/v1/token?grant_type=password');
        assert.deepEqual(Object.keys(calls[0].opts.headers).sort(), ['apikey', 'authorization', 'content-type', 'x-client-info']);
        assert.deepEqual(JSON.parse(calls[0].opts.body), { email: 'a@b.test', password: 'p' });
        assert.equal(calls[0].opts.redirect, 'manual');
        assert.equal((await fetch(`${base}/token?grant_type=refresh_token`, { method: 'POST', headers: h, body: '{"refresh_token":"r"}' })).status, 200);
        assert.equal((await fetch(`${base}/logout?scope=local`, { method: 'POST', headers: h })).status, 200);
        assert.equal((await fetch(`${base}/user`, { headers: h })).status, 200);
        const before = calls.length;
        for (const [method, p] of [['POST', '/signup'], ['POST', '/token?grant_type=id_token'], ['POST', '/token?grant_type=password&x=1'], ['GET', '/admin/users'],
            ['PUT', '/user'], ['POST', '/recover'], ['GET', '/settings'], ['POST', '/logout?scope=tudo'], ['GET', '/../rest/v1/x'], ['GET', '/user?x=1']]) {
            const r2 = await fetch(`${base}${p}`, { method, headers: h, body: method === 'GET' ? undefined : '{}' });
            assert.equal(r2.status, 404, `${method} ${p}`);
        }
        assert.equal(calls.length, before, 'nada fora da lista chega ao Supabase');
    } finally { await close(); }
});

test('proxy do Auth: falha do Supabase vira 502 sem detalhes; redirecionamento não é seguido', async () => {
    const down = await serve(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:18000 segredo'); });
    try {
        const r = await fetch(`${down.base}/user`);
        assert.equal(r.status, 502); assert.doesNotMatch(await r.text(), /ECONNREFUSED|segredo/);
    } finally { await down.close(); }
    const redirect = await serve(async () => new Response('', { status: 302, headers: { location: 'https://evil.test' } }));
    try {
        const r = await fetch(`${redirect.base}/user`, { redirect: 'manual' });
        assert.equal(r.status, 502); assert.equal(r.headers.get('location'), null);
    } finally { await redirect.close(); }
    const errorPass = await serve(async () => new Response('{"error":"invalid_grant"}', { status: 400, headers: { 'content-type': 'application/json' } }));
    try {
        const r = await fetch(`${errorPass.base}/token?grant_type=password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'invalid_grant' });
    } finally { await errorPass.close(); }
});

test('configuração: AUTH_PROXY_ENABLED exige URL interna e SUPABASE_URL na própria origem do site', () => {
    const base = { NODE_ENV: 'production', SUPABASE_URL: 'https://abc.trycloudflare.com', SUPABASE_PUBLISHABLE_KEY: 'p', SUPABASE_SECRET_KEY: 's',
        CORS_ORIGIN: 'https://abc.trycloudflare.com', AUTH_PROXY_ENABLED: 'true', SUPABASE_INTERNAL_URL: 'http://127.0.0.1:18000' };
    const c = loadConfig(base);
    assert.equal(c.authProxyEnabled, true); assert.equal(c.supabaseInternalUrl.replace(/\/$/, ''), 'http://127.0.0.1:18000');
    assert.throws(() => loadConfig({ ...base, SUPABASE_INTERNAL_URL: undefined }), /SUPABASE_INTERNAL_URL/);
    assert.throws(() => loadConfig({ ...base, SUPABASE_URL: 'https://outro.trycloudflare.com' }), /própria origem/);
    assert.equal(loadConfig({ ...base, AUTH_PROXY_ENABLED: undefined, SUPABASE_URL: 'https://outro.example' }).authProxyEnabled, false);
});

test('070 proxy do Auth: rotas de MFA só com sessão válida no SGTCA; sem fator novo sobre verificado; sem remover verificado; limite por fator', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => { calls.push({ url, method: opts.method }); return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }); };
    const F = '123e4567-e89b-42d3-a456-426614174000', G = '123e4567-e89b-42d3-a456-426614174001';
    let factors = [{ id: G, status: 'unverified' }], revoked = false;
    const { base, close } = await serve(fetchImpl, async token => {
        assert.equal(token, 'tok.en-valido-com-tamanho-suficiente');
        if (revoked) throw Object.assign(new Error('x'), { status: 401, code: 'SESSION_REVOKED' });
        return { factors };
    });
    const h = { 'Content-Type': 'application/json', apikey: 'anon', Authorization: 'Bearer tok.en-valido-com-tamanho-suficiente' };
    try {
        for (const [method, p] of [['POST', '/factors'], ['POST', `/factors/${F}/challenge`], ['POST', `/factors/${F}/verify`], ['DELETE', `/factors/${G}`]])
            assert.equal((await fetch(`${base}${p}`, { method, headers: h, body: '{}' })).status, 200, `${method} ${p}`);
        assert.deepEqual(calls.map(c => c.method), ['POST', 'POST', 'POST', 'DELETE']);
        for (const [method, p] of [['GET', '/factors'], ['POST', '/factors/x/verify'], ['POST', `/factors/${F}/outra`], ['DELETE', '/factors'], ['POST', `/factors?x=1`],
            ['PUT', `/factors/${F}`], ['DELETE', `/admin/users/${F}/factors/${F}`]])
            assert.equal((await fetch(`${base}${p}`, { method, headers: h, body: method === 'GET' ? undefined : '{}' })).status, 404, `${method} ${p}`);
        assert.equal((await fetch(`${base}/factors`, { method: 'POST', headers: { ...h, Authorization: '' }, body: '{}' })).status, 401, 'sem token');
        factors = [{ id: F, status: 'verified' }];
        assert.equal((await fetch(`${base}/factors`, { method: 'POST', headers: h, body: '{}' })).status, 409, 'não cadastra outro fator sobre um verificado');
        assert.equal((await fetch(`${base}/factors/${F}`, { method: 'DELETE', headers: h })).status, 403, 'não remove fator verificado');
        revoked = true;
        assert.equal((await fetch(`${base}/factors/${F}/verify`, { method: 'POST', headers: h, body: '{}' })).status, 401, 'sessão revogada não ressuscita pelo MFA');
        revoked = false;
        const before = calls.length;
        let last;
        for (let i = 0; i < 12; i++) last = await fetch(`${base}/factors/${F}/verify`, { method: 'POST', headers: h, body: '{"code":"000000"}' });
        assert.equal(last.status, 429, 'tentativas de código limitadas por fator');
        assert.equal((await fetch(`${base}/factors/${G}/challenge`, { method: 'POST', headers: h, body: '{}' })).status, 200, 'outro fator e o desafio seguem livres');
        assert.ok(calls.length > before);
    } finally { await close(); }
});

test('070 proxy do Auth: cadastro TOTP com QR code grande (~360 KB) passa; acima de 1 MiB vira 502', async () => {
    let size = 361_581;
    const fetchImpl = async () => new Response(JSON.stringify({ id: '0'.repeat(8), totp: { qr_code: 'x'.repeat(size) } }), { status: 200, headers: { 'content-type': 'application/json' } });
    const { base, close } = await serve(fetchImpl);
    const h = { 'Content-Type': 'application/json', Authorization: `Bearer ${'t'.repeat(40)}` };
    try {
        const ok = await fetch(`${base}/factors`, { method: 'POST', headers: h, body: '{"factor_type":"totp"}' });
        assert.equal(ok.status, 200); assert.equal((await ok.json()).totp.qr_code.length, size);
        size = 1_100_000;
        assert.equal((await fetch(`${base}/factors`, { method: 'POST', headers: h, body: '{"factor_type":"totp"}' })).status, 502);
    } finally { await close(); }
});
