'use strict';
// F4-B: comparar duas versões — serviço (forma, limites e tradução das recusas do banco), rotas (validação, limite por
// conta, caminhos do aluno e do orientador), configuração e o diff do navegador. A autorização efetiva (mesma regra da
// prévia, versão por versão; versão de outro projeto recusada) é provada em database/tests/version-text-compare-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { loadConfig } = require('../src/config');
const { createSgtcaService } = require('../src/services/sgtca-service');
const { normalizeComparison } = require('../src/services/version-compare');
const Diff = require('../public/version-diff.js');

const STUDENT = '123e4567-e89b-42d3-a456-426614174000';
const PROFESSOR = '123e4567-e89b-42d3-b456-426614174001';
const PROJECT = '123e4567-e89b-42d3-a456-426614174002';
const V1 = '123e4567-e89b-42d3-a456-426614174003';
const V2 = '123e4567-e89b-42d3-a456-426614174013';
const OTHER = '123e4567-e89b-42d3-a456-426614174099';

const row = (id, numero, extra = {}) => ({ id_versao: id, numero_versao: numero, enviada_em: new Date('2026-11-01T12:00:00Z'), situacao: 'pronto',
    caracteres: 5, paginas: 1, texto: `texto ${numero}`, ...extra });

test('F4-B normalizeComparison: sempre da mais antiga para a mais nova; limite de caracteres; forma inesperada = indisponível', () => {
    const out = normalizeComparison([row(V2, 2), row(V1, 1)], { a: V2, b: V1, maxChars: 300000 });
    assert.equal(out.antes.numero, 1); assert.equal(out.depois.numero, 2);
    assert.equal(out.antes.texto, 'texto 1'); assert.equal(out.depois.enviada_em, '2026-11-01T12:00:00.000Z');
    assert.equal(out.limite_caracteres, 300000);
    const big = normalizeComparison([row(V1, 1, { texto: 'x'.repeat(10001) }), row(V2, 2)], { a: V1, b: V2, maxChars: 10000 });
    assert.deepEqual([big.antes.situacao, big.antes.texto, big.antes.caracteres], ['grande_demais', null, null]);
    const scan = normalizeComparison([row(V1, 1, { situacao: 'sem_texto', texto: null }), row(V2, 2)], { a: V1, b: V2, maxChars: 10000 });
    assert.equal(scan.antes.situacao, 'sem_texto'); assert.equal(scan.antes.texto, null);
    // Texto só acompanha 'pronto', mesmo se o banco mandasse junto.
    assert.equal(normalizeComparison([row(V1, 1, { situacao: 'pendente' }), row(V2, 2)], { a: V1, b: V2, maxChars: 10000 }).antes.texto, null);
    for (const rows of [[row(V1, 1)], [row(V1, 1), row(OTHER, 2)], [row(V1, 1), row(V2, 2, { situacao: 'aprovado' })],
        [row(V1, 1), row(V2, 2, { texto: '' })], [row(V1, 1), row(V1, 2)], null])
        assert.throws(() => normalizeComparison(rows, { a: V1, b: V2, maxChars: 10000 }), error => error.status === 503);
});

function gatewayFor({ compare, role = 'aluno' }) {
    const calls = [];
    const gateway = {
        async withSessionProfile(_actor, operation) {
            return operation({ query: async () => ({ rows: [{ situacao: 'ativo', id: role === 'aluno' ? STUDENT : PROFESSOR, nome: 'Pessoa', email: 'p@example.test', funcao: role }] }) });
        },
        async withActor(actor, operation) {
            return operation({ query: async (sql, values) => {
                calls.push({ actor: actor.userId, sql, values });
                if (sql.includes('resolver_projeto_proprio')) return { rows: [{ id: PROJECT, id_aluno: STUDENT, id_professor: PROFESSOR, status: 'em_producao' }] };
                if (sql.includes('resolver_projeto_orientado')) return { rows: [{ id: PROJECT, id_professor: PROFESSOR }] };
                if (sql.includes('comparar_textos_versoes')) return compare(values);
                throw new Error(`consulta inesperada: ${sql}`);
            } });
        },
    };
    return { gateway, calls };
}
const marker = message => Object.assign(new Error(message), { code: 'P0001' });

test('F4-B serviço: aluno e orientador chamam a RPC com o projeto resolvido; recusas do banco viram frases e códigos HTTP', async () => {
    const ok = () => ({ rows: [row(V1, 1), row(V2, 2)] });
    let { gateway, calls } = gatewayFor({ compare: ok });
    let service = createSgtcaService({ auth: {}, postgresGateway: gateway });
    const data = await service.compareStudentVersions({ studentId: STUDENT, a: V2, b: V1, maxChars: 300000 });
    assert.equal(data.antes.numero, 1);
    const rpc = calls.find(c => c.sql.includes('comparar_textos_versoes'));
    assert.deepEqual(rpc.values, [PROJECT, V2, V1]); assert.equal(rpc.actor, STUDENT);
    ({ gateway, calls } = gatewayFor({ compare: ok, role: 'professor' }));
    service = createSgtcaService({ auth: {}, postgresGateway: gateway });
    await service.compareProfessorVersions({ professorId: PROFESSOR, projectId: PROJECT, a: V1, b: V2, maxChars: 300000 });
    assert.deepEqual(calls.find(c => c.sql.includes('comparar_textos_versoes')).values, [PROJECT, V1, V2]);
    // Mesma versão: recusada antes do banco.
    ({ gateway, calls } = gatewayFor({ compare: ok }));
    service = createSgtcaService({ auth: {}, postgresGateway: gateway });
    await assert.rejects(service.compareStudentVersions({ studentId: STUDENT, a: V1, b: V1.toUpperCase(), maxChars: 300000 }), { status: 400, code: 'INVALID_VERSION_PAIR' });
    assert.ok(!calls.some(c => c.sql.includes('comparar_textos_versoes')));
    for (const [error, status, code] of [[marker('ENTREGA_NAO_AUTORIZADA'), 403, 'VERSION_COMPARE_FORBIDDEN'],
        [marker('DOCUMENTO_NAO_DISPONIVEL'), 409, 'VERSION_NOT_AVAILABLE'], [marker('COMPARACAO_ENTRADA_INVALIDA'), 400, 'INVALID_VERSION_PAIR'],
        [Object.assign(new Error('function sgtca.comparar_textos_versoes(uuid, uuid, uuid) does not exist'), { code: '42883' }), 503, 'VERSION_COMPARE_UNAVAILABLE'],
        [Object.assign(new Error('relation "sgtca.textos_versao" does not exist'), { code: '42P01' }), 503, 'ACCESS_CONTEXT_UNAVAILABLE']]) {
        ({ gateway } = gatewayFor({ compare: () => { throw error; } }));
        service = createSgtcaService({ auth: {}, postgresGateway: gateway });
        await assert.rejects(service.compareStudentVersions({ studentId: STUDENT, a: V1, b: V2, maxChars: 300000 }), e => e.status === status && e.code === code, code);
    }
});

const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: ['https://sgtca.escola.test'],
    supabaseUrl: 'https://supabase.escola.test', supabaseInternalUrl: 'http://127.0.0.1:8000', supabaseAnonKey: 'anon', supabaseServiceRoleKey: 'segredo',
    versionComparePerMinute: 4, versionCompareMaxChars: 12345 };
function app(overrides = {}) {
    const calls = [];
    const service = {
        async authenticate(token) { if (token !== 'ok') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.'); return { userId: STUDENT }; },
        async checkReadiness() {},
        async compareStudentVersions(input) { calls.push(['aluno', input]); return { antes: { numero: 1 }, depois: { numero: 2 }, limite_caracteres: input.maxChars }; },
        async compareProfessorVersions(input) { calls.push(['orientador', input]); return { antes: { numero: 1 }, depois: { numero: 2 }, limite_caracteres: input.maxChars }; },
        ...overrides,
    };
    return { app: createApp({ config, service, logger: { log() {}, error() {}, info() {}, warn() {} } }), calls };
}
async function withServer(application, fn) {
    const server = application.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    try { return await fn(`http://127.0.0.1:${server.address().port}`); } finally { await new Promise(r => server.close(r)); }
}
const get = (base, path) => fetch(base + path, { headers: { Authorization: 'Bearer ok' } });

test('F4-B rotas: aluno e orientador, validação dos identificadores, limite configurado e sem cache', async () => {
    const { app: application, calls } = app();
    await withServer(application, async base => {
        let response = await get(base, `/api/aluno/projeto/versoes/comparar?a=${V1}&b=${V2}&project=${PROJECT}`);
        assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual((await response.json()).data.limite_caracteres, 12345);
        assert.deepEqual(calls[0][1].a, V1); assert.equal(calls[0][1].projectId, PROJECT); assert.equal(calls[0][1].studentId, STUDENT);
        response = await get(base, `/api/professor/projetos/${PROJECT}/versoes/comparar?a=${V1}&b=${V2}`);
        assert.equal(response.status, 200); assert.equal(calls[1][0], 'orientador'); assert.equal(calls[1][1].projectId, PROJECT); assert.equal(calls[1][1].maxChars, 12345);
        for (const path of [`/api/aluno/projeto/versoes/comparar?a=x&b=${V2}`, `/api/aluno/projeto/versoes/comparar?a=${V1}`,
            `/api/professor/projetos/nao-uuid/versoes/comparar?a=${V1}&b=${V2}`, `/api/aluno/projeto/versoes/comparar?a=${V1}&b=${V2}&project=x`])
            assert.equal((await get(base, path)).status, 400, path);
        assert.equal(calls.length, 2, 'nada inválido chega ao serviço');
        assert.equal((await fetch(`${base}/api/aluno/projeto/versoes/comparar?a=${V1}&b=${V2}`)).status, 401);
        // Limite por conta (4 por minuto na configuração de teste; as recusas por validação também contam).
        const last = await get(base, `/api/aluno/projeto/versoes/comparar?a=${V1}&b=${V2}`);
        assert.equal(last.status, 429);
    });
    const denied = app({ async compareStudentVersions() { throw new HttpError(403, 'VERSION_COMPARE_FORBIDDEN', 'Você não pode ver uma das versões escolhidas.'); } });
    await withServer(denied.app, async base => {
        const response = await get(base, `/api/aluno/projeto/versoes/comparar?a=${V1}&b=${OTHER}`);
        assert.equal(response.status, 403); assert.equal((await response.json()).error, 'Você não pode ver uma das versões escolhidas.');
    });
});

test('F4-B configuração da API: padrões e faixas de VERSION_COMPARE_*', () => {
    const base = { NODE_ENV: 'test', SUPABASE_URL: 'https://supabase.escola.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'segredo',
        CORS_ORIGIN: 'https://sgtca.escola.test' };
    let parsed;
    try { parsed = loadConfig(base); } catch (error) { assert.fail(`configuração mínima recusada: ${error.message}`); }
    assert.equal(parsed.versionComparePerMinute, 20); assert.equal(parsed.versionCompareMaxChars, 300000);
    const custom = loadConfig({ ...base, VERSION_COMPARE_PER_MINUTE: '60', VERSION_COMPARE_MAX_CHARS: '50000' });
    assert.equal(custom.versionComparePerMinute, 60); assert.equal(custom.versionCompareMaxChars, 50000);
    for (const bad of [{ VERSION_COMPARE_PER_MINUTE: '0' }, { VERSION_COMPARE_PER_MINUTE: '601' }, { VERSION_COMPARE_MAX_CHARS: '400001' }, { VERSION_COMPARE_MAX_CHARS: 'muito' }])
        assert.throws(() => loadConfig({ ...base, ...bad }), /VERSION_COMPARE/);
});

test('F4-B diff: o que entrou e o que saiu por palavra; espaços não contam; reconstrução exata dos dois lados', () => {
    const r = Diff.compare('Introdução\nA linha foi desativada nos anos 1970, mas o desenho continua.\nFim.',
        'Introdução\nA linha  foi desativada em 1978, mas o desenho continua visível.\nParágrafo novo.\nFim.');
    assert.equal(r.status, 'ok');
    assert.deepEqual(r.changes.map(c => [c.removed, c.added]), [['nos anos 1970', 'em 1978'], ['', 'visível'], ['', 'Parágrafo novo.']]);
    assert.equal(r.removed, 3); assert.equal(r.added, 5);
    // Pedaço igual curto entre duas mudanças entra na mudança (uma troca legível, não três picadas).
    const merged = Diff.compare('Este trabalho pretende mostrar a importância da ferrovia.', 'Este trabalho investiga como a memória da ferrovia.');
    assert.deepEqual(merged.changes.map(c => [c.removed, c.added]), [['pretende mostrar a importância', 'investiga como a memória']]);
    const same = Diff.compare('Um texto.\nOutro.', 'Um   texto.\n\nOutro.  ');
    assert.deepEqual([same.status, same.changes.length], ['ok', 0]);
    // Propriedade: cada lado, sem as marcas do outro, reproduz o texto original (normalizado).
    let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const W = ['a', 'b', 'c', 'd', 'e', 'á', '1', ','];
    const norm = s => s.split('\n').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
    for (let t = 0; t < 400; t++) {
        const mk = () => Array.from({ length: rnd(5) }, () => Array.from({ length: rnd(7) + 1 }, () => W[rnd(W.length)]).join(' ')).join('\n');
        const A = mk(), B = mk(), out = Diff.compare(A, B);
        const side = (paras, skip) => paras.map(p => p.filter(s => s.type !== skip).map(s => s.text).join('')).join('\n');
        assert.equal(norm(side(out.left, 'ins')), norm(A)); assert.equal(norm(side(out.right, 'del')), norm(B));
        assert.ok(out.left.flat().every(s => s.type !== 'ins') && out.right.flat().every(s => s.type !== 'del'));
    }
});

test('F4-B diff: limites — texto grande demais, diferenças demais e trecho longo comparado por parágrafo inteiro', () => {
    assert.equal(Diff.compare('x'.repeat(400001), 'y').status, 'grande_demais');
    const lines = n => Array.from({ length: n }, (_, i) => `linha ${i}`).join('\n');
    assert.equal(Diff.compare(lines(20001), 'y').status, 'grande_demais');
    const limits = { ...Diff.LIMITS, maxLineEdits: 10 };
    assert.equal(Diff.compare(lines(20), Array.from({ length: 20 }, (_, i) => `outra ${i}`).join('\n'), limits).status, 'diferencas_demais');
    const long = Array.from({ length: 7000 }, (_, i) => `p${i % 13}`).join(' ');
    const out = Diff.compare(long, `${long} fim`, { ...Diff.LIMITS, maxWordTokens: 6000 });
    assert.equal(out.status, 'ok'); assert.equal(out.changes.length, 1, 'trecho acima do limite vira uma mudança de parágrafo inteiro');
    const started = Date.now();
    const para = i => `Parágrafo ${i} ${'texto de exemplo com várias palavras '.repeat(8)}`;
    const A = Array.from({ length: 1000 }, (_, i) => para(i)).join('\n');
    const B = A.split('\n').map((p, i) => i % 50 ? p : p.replace('exemplo', 'amostra')).join('\n');
    assert.equal(Diff.compare(A, B).changes.length, 20);
    assert.ok(Date.now() - started < 3000, 'texto de ~300 mil caracteres com poucas mudanças compara rápido');
});
