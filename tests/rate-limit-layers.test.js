'use strict';

// F1-M: limite geral em camadas. Relógio injetado (rateLimitClock): nada espera 15 minutos de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { addressKey, createWindowCounter } = require('../src/middleware/general-rate-limit');
const { loadConfig } = require('../src/config');
const { currentAuthTime } = require('../src/infra/auth-context');
const { loginIdentifier } = require('../src/routes/auth-proxy');

const ESCOLA = '198.51.100.10';
const OUTRA_ESCOLA = '203.0.113.50';
const silentLogger = { log() {}, error() {} };
const token = (n) => `sessao-valida-aluno-${String(n).padStart(4, '0')}`;
const userOf = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TOKEN = /^sessao-valida-aluno-(\d{4})$/;
// Sessão revogada no SGTCA que o Auth ainda aceita (JWT dentro da validade): o banco recusa pelo instante de entrada.
const REVOKED = /^sessao-revogada-aluno-(\d{4})$/;
const REVOKED_AUTH_TIME = 1;

function baseConfig(extra = {}) {
    return {
        nodeEnv: 'test', serveStatic: true, trustProxy: 1, corsOrigins: ['https://metis.escola.test'],
        supabaseUrl: 'https://metis.escola.test', supabaseInternalUrl: 'http://127.0.0.1:9', supabaseAnonKey: 'anon',
        supabaseServiceRoleKey: 'segredo-sintetico', maxUploadBytes: 15 * 1024 * 1024, ...extra,
    };
}

// Auth simulado: só os tokens do formato acima são válidos; tokens "expirados" e inventados são recusados como no serviço real.
function fakeService(calls) {
    return {
        async authenticate(value) {
            calls.push(value);
            const revoked = REVOKED.exec(value);
            if (revoked) return { userId: userOf(Number(revoked[1])), authTime: REVOKED_AUTH_TIME, factors: [] };
            const match = TOKEN.exec(value);
            if (!match) throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido ou expirado.');
            return { userId: userOf(Number(match[1])), email: `aluno${match[1]}@escola.test`, factors: [] };
        },
        async checkReadiness() {},
    };
}
const accountsService = {
    async state() {
        if (currentAuthTime() === String(REVOKED_AUTH_TIME)) throw new HttpError(401, 'SESSION_REVOKED', 'Sua sessão foi encerrada. Entre novamente.');
        return { ok: true };
    },
    async changePassword() { throw new HttpError(400, 'SENHA_ATUAL_INCORRETA', 'Senha atual incorreta.'); },
};

async function listen(server) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${server.address().port}`;
}

async function withApp(options, callback) {
    const calls = [];
    const clock = { now: 1_800_000_000_000 };
    const upstreamHits = [];
    const upstreamBodies = [];
    const logs = [];
    // Auth interno simulado (Kong): senha sempre errada; código sempre aceito pelo upstream (o limite é que interessa).
    const upstream = http.createServer((req, res) => {
        upstreamHits.push(req.url);
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            upstreamBodies.push(Buffer.concat(chunks).toString('utf8'));
            res.setHeader('content-type', 'application/json');
            if (req.url.startsWith('/auth/v1/token')) { res.statusCode = 400; return res.end('{"error":"invalid_grant"}'); }
            res.end('{}');
        });
    });
    const upstreamBase = await listen(upstream);
    const config = baseConfig({ authProxyEnabled: true, supabaseInternalUrl: upstreamBase, ...options.config });
    const app = createApp({ config, service: fakeService(calls), accountsService, rateLimitClock: () => clock.now,
        logger: { log: (line) => logs.push(String(line)), error: (...args) => logs.push(args.map(String).join(' ')) } });
    const server = http.createServer(app);
    const base = await listen(server);
    try {
        await callback({ base, calls, clock, upstreamHits, upstreamBodies, logs });
    } finally {
        await new Promise((resolve) => server.close(resolve));
        await new Promise((resolve) => upstream.close(resolve));
    }
}

async function call(base, path, { ip, auth, method = 'GET', body, raw, headers = {} } = {}) {
    const response = await fetch(base + path, {
        method,
        headers: { ...(ip ? { 'x-forwarded-for': ip } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}),
            ...(body || raw !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined,
    });
    await response.arrayBuffer();
    return response;
}
const remaining = (response) => Number(/remaining=(\d+)/.exec(response.headers.get('ratelimit') || '')?.[1]);

test('turma de 40 no mesmo endereço, 15 minutos de inscrição aberta (4 pedidos/min cada): ninguém recebe 429', async () => {
    await withApp({}, async ({ base, calls, clock }) => {
        const turma = Array.from({ length: 40 }, (_, i) => i + 1);
        const status = [];
        // Carregamento da página: /api/config (sem sessão) e o resumo da conta.
        for (const r of await Promise.all(turma.map((n) => call(base, '/api/config', { ip: ESCOLA })))) status.push(r.status);
        // 60 passos de 15 s = 15 min; cada aluno consulta uma vez por passo (4/min, ritmo da F1-C).
        for (let passo = 0; passo < 60; passo++) {
            const lote = await Promise.all(turma.map((n) => call(base, '/api/account/state', { ip: ESCOLA, auth: token(n) })));
            for (const r of lote) status.push(r.status);
            if (passo < 59) clock.now += 15_000; // tudo dentro da mesma janela de 15 min (0 a 14:45)
        }
        // No fim da janela, a confirmação (POST) de cada um ainda passa pelo limite geral.
        const confirmacoes = await Promise.all(turma.map((n) => call(base, '/api/account/password', {
            ip: ESCOLA, auth: token(n), method: 'POST', body: { senhaAtual: 'x', novaSenha: 'y' } })));
        for (const r of confirmacoes) status.push(r.status);
        assert.equal(status.length, 40 + 2400 + 40, 'mais de 2400 pedidos saíram do mesmo endereço (o limite antigo era 300)');
        assert.equal(status.filter((s) => s === 429).length, 0, 'ninguém recebe 429');
        assert.ok(confirmacoes.every((r) => r.status === 400), 'a confirmação chega à rota');
        // Cada pedido com token foi validado UMA vez (limite geral e rota reaproveitam o resultado).
        assert.equal(calls.length, 2400 + 40, 'uma validação por pedido');
        // Cada aluno gastou só o próprio contador: 61 de 300 (+1 desta consulta). A confirmação mostra o cabeçalho do
        // limite próprio da rota (10 por conta), que é o mais perto de barrar ali.
        assert.match(confirmacoes[0].headers.get('ratelimit'), /^limit=10, remaining=9/);
        assert.equal(remaining(await call(base, '/api/account/state', { ip: ESCOLA, auth: token(1) })), 300 - 62);
    });
});

test('conta abusiva é barrada sozinha; colegas e visitantes do mesmo endereço seguem; volta depois da janela', async () => {
    await withApp({}, async ({ base, clock }) => {
        let last;
        for (let i = 0; i < 300; i++) last = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(1) });
        assert.equal(last.status, 200);
        assert.equal(remaining(last), 0);
        const barrado = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(1) });
        assert.equal(barrado.status, 429);
        assert.match(barrado.headers.get('ratelimit'), /^limit=300, remaining=0, reset=\d+$/);
        assert.equal(barrado.headers.get('ratelimit-policy'), '300;w=900');
        assert.equal(barrado.headers.get('retry-after'), '900');
        // Trocar de endereço não ajuda: a conta é a mesma.
        assert.equal((await call(base, '/api/account/state', { ip: OUTRA_ESCOLA, auth: token(1) })).status, 429);
        const colega = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(2) });
        assert.equal(colega.status, 200);
        assert.equal(remaining(colega), 299);
        const visitante = await call(base, '/api/nao-existe', { ip: ESCOLA });
        assert.equal(visitante.status, 404);
        assert.equal(remaining(visitante), 299, 'o endereço não foi gasto pela conta abusiva');
        clock.now += 15 * 60_000;
        const depois = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(1) });
        assert.equal(depois.status, 200);
        assert.equal(remaining(depois), 299);
    });
});

test('token inventado, expirado ou fora do cabeçalho não escapa: conta por endereço e no teto', async () => {
    await withApp({}, async ({ base, calls }) => {
        let last;
        for (let i = 0; i < 300; i++) last = await call(base, '/api/account/state', { ip: ESCOLA, auth: `inventado-${i}-${'x'.repeat(30)}` });
        assert.equal(last.status, 401);
        assert.equal(calls.length, 300, 'cada token foi conferido uma vez');
        // Esgotado o endereço: token novo inventado, token "expirado", sem token, conta em parâmetro ou em cabeçalho → 429.
        for (const extra of [
            { auth: 'outro-inventado-com-tamanho-suficiente' },
            { auth: 'sessao-expirada-aluno-0001' },
            {},
            { path: `/api/account/state?access_token=${token(3)}` },
            { headers: { 'x-user-id': userOf(3), 'x-forwarded-user': userOf(3) } },
            { headers: { authorization: `Token ${token(3)}` } },
        ]) {
            const r = await call(base, extra.path || '/api/account/state', { ip: ESCOLA, ...extra });
            assert.equal(r.status, 429, JSON.stringify(extra));
            assert.match(r.headers.get('ratelimit'), /^limit=300, remaining=0/);
        }
        // Quem tem sessão válida no mesmo endereço continua atendido (conta própria).
        assert.equal((await call(base, '/api/account/state', { ip: ESCOLA, auth: token(4) })).status, 200);
    });
});

test('proxy NÃO confiável: trocar X-Forwarded-For não abre contador novo (token inventado continua barrado)', async () => {
    await withApp({ config: { trustProxy: false } }, async ({ base, clock }) => {
        const status = [];
        for (let i = 0; i < 305; i++) status.push((await call(base, '/api/account/state', { ip: `192.0.2.${i % 250}`, auth: `inventado-${i}-${'x'.repeat(30)}` })).status);
        assert.equal(status.filter((s) => s === 401).length, 300);
        assert.equal(status.filter((s) => s === 429).length, 5);
        // F1-M6: os 5 tokens inventados depois do esgotamento gastaram o balde de validações do endereço; sessão nova
        // dali espera a vez (1 por segundo), sem consultar o Auth antes. A conta válida não depende do endereço.
        assert.equal((await call(base, '/api/account/state', { ip: '192.0.2.99', auth: token(1) })).status, 429);
        clock.now += 1_000;
        assert.equal((await call(base, '/api/account/state', { ip: '192.0.2.99', auth: token(1) })).status, 200);
    });
});

test('teto por endereço: soma contas válidas e inválidas, barra antes de consultar o Auth e não afeta outro endereço', async () => {
    await withApp({ config: { rateLimitIpCeiling: 400 } }, async ({ base, calls }) => {
        for (let i = 0; i < 300; i++) await call(base, '/api/account/state', { ip: ESCOLA, auth: `inventado-${i}-${'x'.repeat(30)}` });
        let last;
        for (let i = 0; i < 99; i++) last = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(1 + (i % 40)) });
        assert.equal(last.status, 200);
        // Cabeçalho coerente: mostra a camada mais perto de barrar (o teto, com 1 restante).
        assert.equal(last.headers.get('ratelimit-policy'), '400;w=900');
        assert.match(last.headers.get('ratelimit'), /^limit=400, remaining=1, /);
        assert.equal((await call(base, '/api/account/state', { ip: ESCOLA, auth: token(39) })).status, 200);
        const antes = calls.length;
        const barrado = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(40) });
        assert.equal(barrado.status, 429);
        assert.equal(barrado.headers.get('ratelimit-policy'), '400;w=900');
        assert.ok(Number(barrado.headers.get('retry-after')) > 0);
        assert.equal(calls.length, antes, 'acima do teto o token nem é conferido (enxurrada não vira consulta ao Auth)');
        assert.equal((await call(base, '/api/config', { ip: ESCOLA })).status, 429, '/api/config também está sob o teto');
        assert.equal((await call(base, '/api/account/state', { ip: OUTRA_ESCOLA, auth: token(40) })).status, 200);
    });
});

test('IPv6: endereços diferentes no mesmo /64 contam juntos (girar o endereço não escapa)', async () => {
    await withApp({}, async ({ base }) => {
        const status = [];
        for (let i = 0; i < 302; i++) status.push((await call(base, '/api/nao-existe', { ip: `2001:db8:a:b:${(i + 1).toString(16)}::${i + 7}` })).status);
        assert.equal(status.filter((s) => s === 429).length, 2);
        assert.equal((await call(base, '/api/nao-existe', { ip: '2001:db8:a:c::1' })).status, 404, 'outro /64 é outro endereço');
    });
});

test('código de duas etapas: 10 por fator, mesmo trocando de endereço ou de conta', async () => {
    await withApp({}, async ({ base }) => {
        const fator = '123e4567-e89b-42d3-a456-426614174000';
        const status = [];
        for (let i = 0; i < 11; i++) {
            status.push((await call(base, `/auth/v1/factors/${fator}/verify`, { ip: `198.51.100.${i + 1}`, auth: token(1 + i), method: 'POST',
                body: { challenge_id: fator, code: String(i).padStart(6, '0') } })).status);
        }
        assert.deepEqual(status.slice(0, 10), Array(10).fill(200));
        assert.equal(status[10], 429);
    });
});

test('troca de senha: 10 por conta (mesmo trocando de endereço) e 300 por endereço (mesmo trocando de conta)', async () => {
    await withApp({}, async ({ base }) => {
        const tentar = (n, ip) => call(base, '/api/account/password', { ip, auth: token(n), method: 'POST', body: { senhaAtual: 'chute', novaSenha: 'Nova-Senha-27' } });
        for (let i = 0; i < 10; i++) assert.equal((await tentar(1, ESCOLA)).status, 400);
        assert.equal((await tentar(1, OUTRA_ESCOLA)).status, 429, 'a conta está barrada em qualquer endereço');
        // 30 contas × 10 = 300 no mesmo endereço (a 1ª conta já gastou 10, mais 1 em outro endereço).
        for (let n = 2; n <= 30; n++) for (let i = 0; i < 10; i++) assert.equal((await tentar(n, ESCOLA)).status, 400);
        assert.equal((await tentar(31, ESCOLA)).status, 429, 'conta nova no mesmo endereço também barrada');
        assert.equal((await tentar(31, OUTRA_ESCOLA)).status, 400);
    });
});

test('troca de senha com sessão válida também soma no endereço (o geral por endereço continua valendo para ela)', async () => {
    await withApp({}, async ({ base }) => {
        for (let i = 0; i < 299; i++) await call(base, '/api/nao-existe', { ip: ESCOLA });
        const ultima = await call(base, '/api/account/password', { ip: ESCOLA, auth: token(1), method: 'POST', body: { senhaAtual: 'a', novaSenha: 'b' } });
        assert.equal(ultima.status, 400);
        const barrada = await call(base, '/api/account/password/', { ip: ESCOLA, auth: token(2), method: 'POST', body: { senhaAtual: 'a', novaSenha: 'b' } });
        assert.equal(barrada.status, 429);
        assert.match(barrada.headers.get('ratelimit'), /^limit=300, remaining=0/);
        // O resto da API logada da escola segue (conta por pessoa).
        assert.equal((await call(base, '/api/account/state', { ip: ESCOLA, auth: token(2) })).status, 200);
    });
});

test('estáticos continuam fora de todas as camadas; cabeçalhos da API logada coerentes com o relógio', async () => {
    await withApp({}, async ({ base, clock }) => {
        for (let i = 0; i < 350; i++) {
            const r = await call(base, i % 2 ? '/assets/metis.css' : '/', { ip: ESCOLA });
            assert.equal(r.status, 200);
            assert.equal(r.headers.get('ratelimit'), null);
        }
        const config = await call(base, '/api/config', { ip: ESCOLA });
        assert.equal(config.headers.get('ratelimit'), 'limit=100000, remaining=99999, reset=900', 'estáticos não gastaram o teto');
        const primeiro = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(7) });
        assert.equal(primeiro.headers.get('ratelimit'), 'limit=300, remaining=299, reset=900');
        assert.equal(primeiro.headers.get('ratelimit-policy'), '300;w=900');
        assert.equal(primeiro.headers.get('retry-after'), null);
        clock.now += 100_000;
        const segundo = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(7) });
        assert.equal(segundo.headers.get('ratelimit'), 'limit=300, remaining=298, reset=800');
    });
});

test('Auth fora do ar: o pedido conta por endereço e a rota responde o erro de sempre', async () => {
    const service = { async authenticate() { throw new HttpError(503, 'AUTH_UNAVAILABLE', 'Indisponível.'); }, async checkReadiness() {} };
    const app = createApp({ config: baseConfig(), service, accountsService, logger: silentLogger });
    const server = http.createServer(app);
    const base = await listen(server);
    try {
        const r = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(1) });
        assert.equal(r.status, 503);
        assert.equal(remaining(r), 299);
    } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('chave de endereço: IPv4, IPv4 mapeado, IPv6 agrupado por /64', () => {
    assert.equal(addressKey('198.51.100.10'), '198.51.100.10');
    assert.equal(addressKey('::ffff:198.51.100.10'), '198.51.100.10');
    assert.equal(addressKey('2001:db8:1:2:a::1'), '2001:db8:1:2::/64');
    assert.equal(addressKey('2001:0db8:0001:0002:ffff:eeee:dddd:cccc'), '2001:db8:1:2::/64');
    assert.equal(addressKey('2001:db8::1'), '2001:db8:0:0::/64');
    assert.equal(addressKey('::1'), '0:0:0:0::/64');
    assert.equal(addressKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
    assert.equal(addressKey('64:ff9b::192.0.2.1'), '64:ff9b:0:0::/64');
    assert.equal(addressKey(undefined), 'desconhecido');
});

test('contador de janela fixa: reinicia na hora certa e descarta chaves vencidas', () => {
    let now = 0;
    const counter = createWindowCounter({ windowMs: 1000, now: () => now });
    assert.equal(counter.hit('a').count, 1);
    assert.equal(counter.hit('a').count, 2);
    counter.hit('b');
    now = 999;
    assert.equal(counter.hit('a').count, 3);
    now = 1000;
    assert.deepEqual(counter.hit('a'), { count: 1, resetAt: 2000 });
    assert.equal(counter.size(), 1, 'b venceu e foi descartada');
});

test('RATE_LIMIT_IP_CEILING: padrão 100000 (F2-R2); aceita 300 a 200000; valor inválido impede a inicialização', () => {
    const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true',
        CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test',
        SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };
    assert.equal(loadConfig(env).rateLimitIpCeiling, 100000);
    assert.equal(loadConfig(env).rateLimitIpCeiling, require('../src/middleware/general-rate-limit').DEFAULT_IP_CEILING, 'config e middleware com o mesmo padrão');
    // Pior caso da abertura (F2-H §4): ~95 pedidos por aluno em 15 min; 600 alunos atrás de um endereço cabem com folga.
    assert.ok(loadConfig(env).rateLimitIpCeiling >= 600 * 95 * 1.5);
    assert.equal(loadConfig({ ...env, RATE_LIMIT_IP_CEILING: '20000' }).rateLimitIpCeiling, 20000);
    for (const value of ['299', '200001', 'abc', '1e4', '-1', '15000.5']) {
        assert.throws(() => loadConfig({ ...env, RATE_LIMIT_IP_CEILING: value }), /RATE_LIMIT_IP_CEILING/, value);
    }
});

// ---------------------------------------------------------------------------------------------------------------
// F1-M6: entrada com senha por e-mail (10) E por endereço (200), janela de 15 min.
const LOGIN = '/auth/v1/token?grant_type=password';
const entrar = (base, email, { ip = ESCOLA, senha = 'chute', ...rest } = {}) =>
    call(base, LOGIN, { ip, method: 'POST', body: { email, password: senha }, ...rest });
const cabecalhos429 = (r) => {
    const h = Object.fromEntries(r.headers);
    delete h.date; delete h['x-request-id'];
    return h;
};

test('entrada: turma de 40 no mesmo endereço entra sem 429 (e cada uma ainda pode errar a senha algumas vezes)', async () => {
    await withApp({}, async ({ base, upstreamHits }) => {
        const status = [];
        for (let rodada = 0; rodada < 3; rodada++) {
            for (const r of await Promise.all(Array.from({ length: 40 }, (_, i) => entrar(base, `aluno${i + 1}@escola.test`)))) status.push(r.status);
        }
        assert.equal(status.length, 120);
        assert.equal(status.filter((s) => s === 429).length, 0);
        assert.equal(upstreamHits.length, 120, 'todas chegaram ao Auth');
    });
});

test('entrada: a 11ª tentativa no mesmo e-mail é barrada vinda de qualquer endereço (girando IPv4, IPv6, ou sem proxy confiável)', async () => {
    for (const [config, ipDe] of [
        [{}, (i) => `192.0.2.${i + 1}`],
        [{}, (i) => `2001:db8:${(i + 1).toString(16)}::1`],
        [{ trustProxy: false }, (i) => `192.0.2.${i + 1}`],
    ]) {
        await withApp({ config }, async ({ base, upstreamHits }) => {
            const status = [];
            for (let i = 0; i < 12; i++) status.push((await entrar(base, 'alvo@escola.test', { ip: ipDe(i), senha: `chute-${i}` })).status);
            assert.deepEqual(status, [...Array(10).fill(400), 429, 429], JSON.stringify(config));
            assert.equal(upstreamHits.length, 10, 'a 11ª nem chega ao Auth');
            // Outro e-mail do mesmo endereço segue.
            assert.equal((await entrar(base, 'colega@escola.test', { ip: ipDe(0) })).status, 400);
        });
    }
});

test('entrada: caixa e espaços nas pontas contam no mesmo e-mail; ponto, "+" e outras letras são e-mails diferentes', async () => {
    await withApp({}, async ({ base }) => {
        const variantes = ['alvo@escola.test', 'Alvo@Escola.Test', ' ALVO@ESCOLA.TEST', 'alvo@escola.test  ', '\talvo@ESCOLA.test\n',
            'aLvO@eScOlA.tEsT', 'ALVO@escola.test', ' Alvo@escola.test ', 'alvo@Escola.test', 'ALVO@ESCOLA.test'];
        for (const [i, email] of variantes.entries()) assert.equal((await entrar(base, email, { ip: `192.0.2.${i + 1}` })).status, 400, email);
        assert.equal((await entrar(base, '  aLVO@escola.TEST ', { ip: '192.0.2.200' })).status, 429);
        // O Auth não trata ponto, "+" nem acento como equivalentes; aqui também não.
        for (const outro of ['a.lvo@escola.test', 'alvo+1@escola.test', 'alvó@escola.test']) {
            assert.equal((await entrar(base, outro, { ip: '192.0.2.201' })).status, 400, outro);
        }
        assert.equal(loginIdentifier({ email: 'İLVO@x.test' }), 'email:ilvo@x.test', '"İ" vira "i" como no Go');
        assert.equal(loginIdentifier({ email: 'ΟΔΟΣ@x.test' }), 'email:οδοσ@x.test', 'sem sigma final dependente de contexto');
        assert.equal(loginIdentifier({ phone: '+55 (11) 99999-0000' }), 'phone:5511999990000');
    });
});

test('entrada: a 201ª tentativa do mesmo endereço com e-mails diferentes é barrada; outro endereço segue', async () => {
    await withApp({}, async ({ base, upstreamHits }) => {
        const status = [];
        for (let i = 0; i < 201; i++) status.push((await entrar(base, `conta${i}@escola.test`)).status);
        assert.equal(status.filter((s) => s === 400).length, 200);
        assert.equal(status[200], 429);
        assert.equal(upstreamHits.length, 200);
        // Barrado pelo endereço: nem um e-mail "novo" passa dali; de outro endereço, o mesmo e-mail passa.
        assert.equal((await entrar(base, 'nova@escola.test')).status, 429);
        assert.equal((await entrar(base, 'nova@escola.test', { ip: OUTRA_ESCOLA })).status, 400);
    });
});

test('entrada: 429 idêntico por e-mail e por endereço (corpo, Retry-After e cabeçalhos; sem RateLimit)', async () => {
    let porEmail; let porEndereco;
    await withApp({}, async ({ base }) => {
        for (let i = 0; i < 10; i++) await entrar(base, 'alvo@escola.test', { ip: `192.0.2.${i + 1}` });
        porEmail = await fetch(base + LOGIN, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.50', 'content-type': 'application/json' },
            body: JSON.stringify({ email: 'alvo@escola.test', password: 'x' }) });
    });
    await withApp({}, async ({ base }) => {
        for (let i = 0; i < 200; i++) await entrar(base, `conta${i}@escola.test`, { ip: '192.0.2.50' });
        porEndereco = await fetch(base + LOGIN, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.50', 'content-type': 'application/json' },
            body: JSON.stringify({ email: 'alvo@escola.test', password: 'x' }) });
    });
    assert.equal(porEmail.status, 429);
    assert.equal(porEndereco.status, 429);
    assert.equal(await porEmail.text(), await porEndereco.text());
    assert.deepEqual(cabecalhos429(porEmail), cabecalhos429(porEndereco));
    assert.equal(porEmail.headers.get('retry-after'), '900');
    assert.equal(porEmail.headers.get('ratelimit'), null);
    assert.equal(porEmail.headers.get('ratelimit-policy'), null);
});

test('entrada: o corpo chega intacto ao Auth; o e-mail não aparece em log nem em cabeçalho', async () => {
    await withApp({}, async ({ base, upstreamBodies, logs }) => {
        const enviado = { email: '  Alvo.Secreto+tca@Escola.test ', password: 'S3nha com espaço', gotrue_meta_security: { captcha_token: null } };
        const r = await call(base, LOGIN, { ip: ESCOLA, method: 'POST', body: enviado });
        assert.equal(r.status, 400);
        assert.equal(upstreamBodies.at(-1), JSON.stringify(enviado));
        for (let i = 0; i < 11; i++) await entrar(base, 'alvo.secreto+tca@escola.test', { ip: `192.0.2.${i + 1}` });
        const barrado = await entrar(base, 'ALVO.SECRETO+TCA@escola.test');
        assert.equal(barrado.status, 429);
        const texto = [...logs, ...[...r.headers, ...barrado.headers].map(([k, v]) => `${k}: ${v}`)].join('\n').toLowerCase();
        assert.ok(logs.length > 0, 'o log foi capturado');
        assert.doesNotMatch(texto, /alvo|secreto/);
    });
});

test('entrada: corpo malformado ou sem e-mail não derruba nada; conta numa chave única de "inválidos" e segue para o Auth', async () => {
    await withApp({}, async ({ base, upstreamBodies }) => {
        // JSON inválido para no leitor do corpo (400), antes do proxy e sem contar; lista é recusada pelo proxy (conta).
        assert.equal((await call(base, LOGIN, { ip: ESCOLA, method: 'POST', raw: '{"email": "a@b' })).status, 400);
        assert.equal((await call(base, LOGIN, { ip: ESCOLA, method: 'POST', raw: '[1,2]' })).status, 400);
        const antes = upstreamBodies.length;
        // Sem e-mail, e-mail que não é texto, só espaços, corpo vazio, outro tipo de conteúdo: vão ao Auth, que recusa.
        const corpos = [{ password: 'x' }, { email: 42, password: 'x' }, { email: ['a@b.test'], password: 'x' }, { email: '   ' }, { email: 'x'.repeat(2000) }];
        for (const body of corpos) assert.equal((await call(base, LOGIN, { ip: ESCOLA, method: 'POST', body })).status, 400, JSON.stringify(body).slice(0, 40));
        assert.equal((await call(base, LOGIN, { ip: ESCOLA, method: 'POST', raw: '' })).status, 400);
        assert.equal((await call(base, LOGIN, { ip: ESCOLA, method: 'POST', raw: 'email=a@b.test', headers: { 'content-type': 'text/plain' } })).status, 400);
        assert.deepEqual(JSON.parse(upstreamBodies.at(-4)), { email: '   ' });
        assert.equal(upstreamBodies.length - antes, 7, 'os 7 sem e-mail válido seguiram para o Auth recusar');
        // 8 inválidos contados (a lista e os 7; o JSON quebrado não conta): o 9º e o 10º passam; o 11º é barrado.
        const status = [];
        for (let i = 0; i < 4; i++) status.push((await call(base, LOGIN, { ip: `192.0.2.${i + 1}`, method: 'POST', body: { senha: 'x' } })).status);
        assert.deepEqual(status, [400, 400, 429, 429]);
        // Quem manda e-mail não é afetado.
        assert.equal((await entrar(base, 'aluno1@escola.test')).status, 400);
        assert.equal((await call(base, '/api/health/live')).status, 200);
    });
});

test('entrada por telefone com senha também é limitada pelo identificador', async () => {
    await withApp({}, async ({ base }) => {
        const status = [];
        for (let i = 0; i < 11; i++) {
            status.push((await call(base, LOGIN, { ip: `192.0.2.${i + 1}`, method: 'POST', body: { phone: i % 2 ? '+55 11 99999-0000' : '5511999990000', password: `c${i}` } })).status);
        }
        assert.deepEqual(status, [...Array(10).fill(400), 429]);
    });
});

test('entrada: sessão válida no cabeçalho não muda a contagem; a janela reinicia depois de 15 min', async () => {
    await withApp({}, async ({ base, clock }) => {
        for (let i = 0; i < 10; i++) await entrar(base, 'alvo@escola.test', { auth: token(1) });
        assert.equal((await entrar(base, 'alvo@escola.test', { auth: token(1) })).status, 429);
        clock.now += 15 * 60_000;
        assert.equal((await entrar(base, 'alvo@escola.test')).status, 400);
    });
});

// ---------------------------------------------------------------------------------------------------------------
// F1-M6 (revisão): o limite geral não consulta o Auth depois de esgotado; sessão revogada não gasta a conta da vítima.
test('endereço esgotado: tokens inventados geram no máximo 5 consultas ao Auth (+1 por segundo); a turma com sessão segue', async () => {
    await withApp({}, async ({ base, calls, clock }) => {
        // A turma já está trabalhando (sessões confirmadas).
        for (const r of await Promise.all(Array.from({ length: 40 }, (_, i) => call(base, '/api/account/state', { ip: ESCOLA, auth: token(i + 1) })))) assert.equal(r.status, 200);
        for (let i = 0; i < 300; i++) await call(base, '/api/account/state', { ip: ESCOLA, auth: `inventado-${i}-${'x'.repeat(30)}` });
        const esgotado = calls.length;
        assert.equal(esgotado, 40 + 300);
        const status = [];
        for (let i = 0; i < 100; i++) status.push((await call(base, '/api/account/state', { ip: ESCOLA, auth: `depois-${i}-${'x'.repeat(30)}` })).status);
        assert.ok(status.every((s) => s === 429));
        assert.equal(calls.length - esgotado, 5, 'no máximo 5 consultas com o relógio parado');
        clock.now += 10_000;
        for (let i = 0; i < 100; i++) await call(base, '/api/account/state', { ip: ESCOLA, auth: `mais-${i}-${'x'.repeat(30)}` });
        assert.equal(calls.length - esgotado, 10, 'depois de 10 s, o balde volta a no máximo 5');
        // A turma continua sem 429, cada uma no próprio contador (e cada pedido dela consulta o Auth uma vez).
        const antes = calls.length;
        const turma = await Promise.all(Array.from({ length: 40 }, (_, i) => call(base, '/api/account/state', { ip: ESCOLA, auth: token(i + 1) })));
        assert.ok(turma.every((r) => r.status === 200));
        assert.equal(calls.length - antes, 40);
        // Sessão NOVA depois do esgotamento: passa quando o balde tem vez, e não gasta o balde (válida devolve a vez).
        clock.now += 1_000;
        assert.equal((await call(base, '/api/account/state', { ip: ESCOLA, auth: token(41) })).status, 200);
        assert.equal((await call(base, '/api/account/state', { ip: ESCOLA, auth: token(42) })).status, 200);
        assert.equal((await call(base, '/api/account/state', { ip: OUTRA_ESCOLA, auth: 'inventado-de-outra-escola-xxxxxxxx' })).status, 401, 'outro endereço não foi afetado');
    });
});

test('sessão revogada no SGTCA (ainda aceita pelo Auth) conta no endereço, não na conta da vítima', async () => {
    await withApp({}, async ({ base }) => {
        const revogada = 'sessao-revogada-aluno-0007';
        const status = [];
        for (let i = 0; i < 301; i++) status.push((await call(base, i % 2 ? '/api/nao-existe' : '/api/account/state', { ip: OUTRA_ESCOLA, auth: revogada })).status);
        assert.equal(status.filter((s) => s === 429).length, 1, 'o 301º do endereço é barrado');
        // A vítima, com a sessão nova, tem a conta intacta.
        const vitima = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(7) });
        assert.equal(vitima.status, 200);
        assert.equal(remaining(vitima), 299);
    });
});

test('sessão revogada só em rotas sem autenticação (404) também não gasta a conta; sessão confirmada em 404 continua na conta', async () => {
    await withApp({}, async ({ base }) => {
        for (let i = 0; i < 50; i++) await call(base, '/api/nao-existe', { ip: OUTRA_ESCOLA, auth: 'sessao-revogada-aluno-0008' });
        const vitima = await call(base, '/api/account/state', { ip: ESCOLA, auth: token(8) });
        assert.equal(remaining(vitima), 299, 'a conta da vítima não foi gasta');
        assert.equal(remaining(await call(base, '/api/nao-existe', { ip: OUTRA_ESCOLA })), 300 - 51, 'os 50 foram para o endereço');
        // A vítima, já confirmada, em rota sem autenticação: conta na própria conta, não no endereço da escola.
        assert.equal(remaining(await call(base, '/api/nao-existe', { ip: ESCOLA, auth: token(8) })), 298);
        assert.equal(remaining(await call(base, '/api/nao-existe', { ip: ESCOLA })), 299);
    });
});
