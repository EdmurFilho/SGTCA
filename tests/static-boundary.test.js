'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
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

const service = {
    async authenticate() { throw new Error('não usado'); },
    async checkReadiness() {},
};

const silentLogger = { log() {}, error() {} };

async function withServer(callback) {
    const app = createApp({ config, service, logger: silentLogger });
    const server = await new Promise((resolve) => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });

    try {
        return await callback(server.address().port);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
}

function rawRequest(port, path) {
    return new Promise((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => resolve({
                status: response.statusCode,
                headers: response.headers,
                body: Buffer.concat(chunks).toString('utf8'),
            }));
        });
        request.on('error', reject);
        request.end();
    });
}

test('Express real serve somente páginas e assets da lista explícita', async () => {
    await withServer(async (port) => {
        const pages = ['/', '/home', '/project', '/teacher', '/review', '/messages', '/notifications', '/campaigns', '/campaign-admin'];
        for (const path of pages) {
            const response = await rawRequest(port, path);
            assert.equal(response.status, 200, path);
            assert.match(response.headers['content-type'], /text\/html/, path);
            assert.equal(response.headers['cache-control'], 'no-store', path);
        }

        const publicAssets = [
            '/assets/login-guard.js',
            '/assets/login.js',
            '/assets/home.js',
            '/assets/student-dashboard.js',
            '/assets/advisor-chat-card.js',
            '/assets/pdf-margem.js',
            '/assets/teacher-dashboard.js',
            '/assets/review-version.js',
            '/assets/messages.js',
            '/assets/notifications-page.js',
            '/assets/notifications.js',
            '/assets/metis.css',
            '/assets/campaign-admin.js',
            '/vendor/supabase.js',
        ];
        for (const path of publicAssets) {
            const response = await rawRequest(port, path);
            assert.equal(response.status, 200, path);
            assert.match(response.headers['content-type'], path.endsWith('.css') ? /text\/css/ : /javascript/, path);
            assert.equal(path.startsWith('/assets/') ? response.headers['cache-control'] : 'public', path.startsWith('/assets/') ? 'no-cache' : 'public', path);
        }

        const privateResponse = await rawRequest(port, '/api/config');
        assert.equal(privateResponse.status, 200);
        assert.equal(privateResponse.headers['cache-control'], 'no-store');
        assert.doesNotMatch(privateResponse.body, /segredo-sintetico/);
    });
});

test('Express real recusa arquivos internos e tentativas de travessia', async () => {
    await withServer(async (port) => {
        const blockedPaths = [
            '/.env',
            '/.git/config',
            '/database/migrations/202609150009_academic_campaigns.sql',
            '/src/app.js',
            '/package.json',
            '/AGENTS.md',
            '/assets/../package.json',
            '/assets/%2e%2e/package.json',
            '/%2e%2e%2fpackage.json',
            '/%2e%2e/%2e%2e/etc/passwd',
        ];

        for (const path of blockedPaths) {
            const response = await rawRequest(port, path);
            assert.ok(response.status === 403 || response.status === 404, `${path}: ${response.status}`);
            assert.match(response.headers['content-type'], /application\/json/, path);
            const payload = JSON.parse(response.body);
            assert.equal(payload.code, 'ROUTE_NOT_FOUND', path);
            assert.doesNotMatch(response.body, /sgtca-api|use strict|CREATE TABLE|Instruções de trabalho no SGTCA/i, path);
        }
    });
});

// P6 (service_role): o cliente administrativo do Supabase só pode servir Auth e Storage.
// Nenhum dado de tabela ou RPC do banco pode passar por `.from(`/`.rpc(` de um cliente Supabase em src/ ou server.js.
const fs = require('node:fs');
const path = require('node:path');

function sourceFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) return sourceFiles(full);
        return entry.name.endsWith('.js') || entry.name.endsWith('.cjs') ? [full] : [];
    });
}

function withoutComments(source) {
    return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

const SAFE_FROM_OWNERS = /(?:\bstorage|\b(?:Buffer|Array|Object|Uint8Array))\s*$/;
const SAFE_DESTRUCTURE_SOURCES = /^(?:Buffer|Array|Object|Uint8Array)$/;

// Achados de uso proibido de .from/.rpc de cliente de dados: chamada pontuada, acesso por colchetes e desestruturação.
function boundaryViolations(source) {
    const code = withoutComments(source);
    const found = [];
    for (const match of code.matchAll(/\.\s*rpc\s*\(/g)) found.push(`.rpc( @${match.index}`);
    for (const match of code.matchAll(/\.\s*from\s*\(/g)) {
        if (!SAFE_FROM_OWNERS.test(code.slice(Math.max(0, match.index - 40), match.index))) found.push(`.from( @${match.index}`);
    }
    for (const match of code.matchAll(/\[\s*(['"`])(from|rpc)\1\s*\]/g)) found.push(`['${match[2]}'] @${match.index}`);
    for (const match of code.matchAll(/\{([^{}]*)\}\s*=(?![=>])\s*([\w$.]+)/g)) {
        const keys = match[1].split(',').map((entry) => entry.trim().split(/[:=\s]/)[0].replace(/^['"`]|['"`]$/g, ''));
        for (const key of keys.filter((name) => name === 'from' || name === 'rpc')) {
            if (!SAFE_DESTRUCTURE_SOURCES.test(match[2])) found.push(`desestruturação de ${key} de ${match[2]} @${match.index}`);
        }
    }
    if (/supabaseAdmin\s*\.\s*(?!auth\b|storage\b)\w+/.test(code)) found.push('supabaseAdmin além de auth/storage');
    if (/supabaseAdmin\s*\[/.test(code)) found.push('supabaseAdmin[...]');
    return found;
}

function applicationFiles() {
    const root = path.resolve(__dirname, '..');
    return { root, files: [...sourceFiles(path.join(root, 'src')), path.join(root, 'server.js')] };
}

test('src/ e server.js não chamam .rpc(, .from( de tabela, ["from"], ["rpc"] nem desestruturam from/rpc de cliente Supabase', () => {
    const { root, files } = applicationFiles();
    assert.ok(files.length > 20, 'a varredura precisa encontrar o código da aplicação');
    const offenders = files.flatMap((file) => boundaryViolations(fs.readFileSync(file, 'utf8')).map((item) => `${path.relative(root, file)}: ${item}`));
    assert.deepEqual(offenders, []);
    const server = withoutComments(fs.readFileSync(path.join(root, 'server.js'), 'utf8'));
    assert.match(server, /auth:\s*\{\s*getUser:\s*\(token\)\s*=>\s*supabaseAdmin\.auth\.getUser\(token\)\s*\}/);
    assert.doesNotMatch(server, /auth:\s*supabaseAdmin\.auth\s*[,}]/, 'o auth administrativo inteiro não pode ser repassado');
    assert.match(server, /storage:\s*createRestrictedStorage\(\{\s*storage:\s*supabaseAdmin\.storage,\s*documentBucket\s*\}\)/);
    assert.doesNotMatch(server.replace(/createRestrictedStorage\(\{[^}]*\}\)/g, ''), /supabaseAdmin\.storage/, 'o Storage cru não pode chegar aos serviços');
    assert.doesNotMatch(server, /createSgtcaService\(\{\s*supabaseAdmin/);
});

test('a varredura da fronteira reconhece os padrões proibidos (teste do próprio teste)', () => {
    const offends = (code) => boundaryViolations(code).length > 0;
    for (const bad of [
        "await supabaseAdmin.from('usuarios').select()", "await client\n  .from('x')", "await admin.rpc('f')", "await admin?.rpc('f')",
        "await client['from']('usuarios')", 'await client["rpc"]("f")', 'await client[`rpc`]("f")', "client[ 'from' ]('t')",
        "const { from } = createClient(u, k)", "const { rpc } = client", "const { auth, from: tabela } = admin", "const { rpc: chamar, auth } = supabase",
        "let { from = null } = cliente", "supabaseAdmin['rpc']('f')", "supabaseAdmin.schema('x')",
    ]) assert.equal(offends(bad), true, bad);
    for (const good of [
        "client.storage.from(BUCKET).download()", "// admin.rpc('f') comentado", "const { auth } = supabaseAdmin", "const b = Buffer.from('x')",
        "const { from } = Array", "x = Array.from(y)", "const { data, error } = await auth.getUser(t)", "const a = { from: 1 }; a.from",
    ]) assert.equal(offends(good), false, good);
});

test('withSessionProfile só é chamado pelo serviço de perfil e withActor não aceita requireActiveActor', () => {
    const { root, files } = applicationFiles();
    const callers = [];
    for (const file of files) {
        const code = withoutComments(fs.readFileSync(file, 'utf8'));
        const relative = path.relative(root, file).split(path.sep).join('/');
        if (/withSessionProfile/.test(code)) callers.push(relative);
        if (/requireActiveActor/.test(code)) assert.equal(relative, 'src/infra/postgres-gateway.js', `${relative} usa requireActiveActor`);
    }
    assert.deepEqual(callers.sort(), ['src/infra/postgres-gateway.js', 'src/services/sgtca-service.js']);
    const service = withoutComments(fs.readFileSync(path.join(root, 'src/services/sgtca-service.js'), 'utf8'));
    assert.equal([...service.matchAll(/\.withSessionProfile\(/g)].length, 1, 'uma única chamada, dentro de getProfile');
    const profileBody = service.slice(service.indexOf('async function getProfile('), service.indexOf('async function getStudentProject('));
    assert.match(profileBody, /\.withSessionProfile\(/);
    assert.match(profileBody, /consultar_perfil_sessao/);
});

test('comportamento: serviço montado como no server.js nunca toca .from/.rpc do cliente administrativo', async () => {
    const touched = [];
    const admin = new Proxy({
        auth: { async getUser() { return { data: { user: { id: '123e4567-e89b-42d3-a456-426614174000' } }, error: null }; } },
        storage: { from() { return { async download() { return { data: new Blob(['x']), error: null }; } }; } },
    }, { get(target, key) {
        if (key === 'auth' || key === 'storage') return target[key];
        touched.push(String(key));
        throw new Error(`Cliente administrativo usado para dados: ${String(key)}`);
    } });
    const profile = { situacao: 'ativo', id: '123e4567-e89b-42d3-a456-426614174000', nome: 'Aluno', email: 'a@example.test', funcao: 'aluno' };
    const run = (operation) => operation({ async query(sql) {
        if (sql.includes('consultar_perfil_sessao')) return { rows: [profile] };
        if (sql.includes('listar_notificacoes')) return { rows: [{ pagina: { itens: [], nao_lidas: 0, ha_mais: false } }] };
        throw Object.assign(new Error('PROJETO_NAO_ENCONTRADO'), { code: 'P0001' });
    } });
    const gateway = { withActor: (_actor, operation) => run(operation), withSessionProfile: (_actor, operation) => run(operation), async ready() {} };
    const { createSgtcaService } = require('../src/services/sgtca-service');
    const { createRestrictedStorage } = require('../src/infra/restricted-storage');
    const service = createSgtcaService({ auth: admin.auth, storage: createRestrictedStorage({ storage: admin.storage, documentBucket: 'documentos-tca' }), documentBucket: 'documentos-tca', postgresGateway: gateway });
    const userId = profile.id;
    assert.equal((await service.authenticate('t')).userId, userId);
    await service.getMyProfile({ userId });
    await service.getMyNavigation({ userId });
    await service.getStudentDashboard({ studentId: userId });
    await service.listNotifications({ userId });
    await service.checkReadiness();
    await assert.rejects(service.listStudentVersions({ studentId: userId }), (error) => error.status === 404);
    assert.deepEqual(touched, []);
    assert.equal(typeof service.enrollStudent, 'undefined');
});

test('createClient e a chave de service role só aparecem nos módulos autorizados; src/ não chama /rest/v1', () => {
    const { root, files } = applicationFiles();
    const scripts = sourceFiles(path.join(root, 'scripts'));
    const rel = file => path.relative(root, file).split(path.sep).join('/');
    // createClient: cliente administrativo (infra/supabase), runtime do worker (cliente de Storage com chave dedicada, injetado)
    // e os scripts de manutenção que criam o cliente de Storage com chaves dedicadas.
    const CREATE_CLIENT = new Set(['src/infra/supabase.js', 'src/document-worker-runtime.js',
        'scripts/cleanup-docx-derivatives.cjs', 'scripts/cleanup-archive-files.cjs', 'scripts/process-document.cjs',
        // Laço do worker no modo container (implantação de teste): mesmo runtime do process-document.
        'scripts/document-worker-loop.cjs']);
    // A chave de service role (config -> infra/supabase -> server.js) não pode circular por outros módulos.
    const SERVICE_KEY = new Set(['src/config.js', 'src/infra/supabase.js', 'server.js']);
    const createClientUsers = [], keyUsers = [], restUsers = [];
    for (const file of [...files, ...scripts]) {
        const code = withoutComments(fs.readFileSync(file, 'utf8'));
        if (/\bcreateClient\b/.test(code)) createClientUsers.push(rel(file));
        if (/supabaseServiceRoleKey|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEY|serviceRoleKey/i.test(code)) keyUsers.push(rel(file));
        if (/\/rest\/v1/.test(code) && rel(file).startsWith('src/')) restUsers.push(rel(file));
    }
    assert.deepEqual(createClientUsers.filter(file => !CREATE_CLIENT.has(file)), [], 'createClient fora da lista autorizada');
    assert.deepEqual(keyUsers.filter(file => !SERVICE_KEY.has(file)), [], 'chave de service role fora da lista autorizada');
    assert.deepEqual(restUsers, [], '/rest/v1 (PostgREST) é proibido em src/');
    assert.ok(createClientUsers.includes('src/infra/supabase.js') && keyUsers.includes('src/infra/supabase.js'));
    // O único createClient com a chave de service role é o de infra/supabase.js.
    const supabase = withoutComments(fs.readFileSync(path.join(root, 'src/infra/supabase.js'), 'utf8'));
    assert.match(supabase, /createClient\(config\.supabaseInternalUrl,\s*config\.supabaseServiceRoleKey/);
});
