'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');

const userId = '123e4567-e89b-42d3-a456-426614174000';
const professorId = '123e4567-e89b-42d3-b456-426614174001';

const config = {
    nodeEnv: 'test',
    serveStatic: false,
    trustProxy: false,
    corsOrigins: ['https://sgtca.escola.test'],
    supabaseUrl: 'https://supabase.escola.test',
    supabaseInternalUrl: 'http://127.0.0.1:8000',
    supabaseAnonKey: 'anon-publica',
    supabaseServiceRoleKey: 'segredo-que-nao-pode-vazar',
};

const silentLogger = { log() {}, error() {} };

function fakeService(overrides = {}) {
    return {
        async authenticate(token) {
            if (token !== 'token-valido') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido ou expirado.');
            return { userId, email: 'aluno@escola.test' };
        },
        async checkReadiness() {},
        async getMyProfile() {
            return { id: userId, nome: 'Aluno Teste', funcao: 'aluno' };
        },
        async getMyNavigation() {
            return { perfil: { id: userId, funcao: 'aluno' }, itens: [{ id: 'student-project', href: '/project' }] };
        },
        async getStudentDashboard() {
            return {
                perfil: { id: userId, nome: 'Aluno Teste', funcao: 'aluno' },
                projeto: null,
                orientadores: [],
            };
        },
        async getProfessorDashboard() {
            return {
                perfil: { id: userId, nome: 'Professor Teste', funcao: 'professor' },
                vaga: null,
                projetos: [],
            };
        },
        async enrollStudent(input) {
            return { id_projeto: 'projeto-1', ...input };
        },
        async updateStudentTheme(input) {
            return { id: 'projeto-1', tema_proposto: input.theme, status: 'em_producao' };
        },
        async sendProjectToBoard(input) {
            return { id: input.projectId, status: 'enviado_banca' };
        },
        async listStudentVersions() { return []; },
        async uploadStudentVersion(input) { return { id: 'versao-1', ...input }; },
        async createStudentVersionDownload() { return { blob: new Blob(['%PDF-1.7\n%%EOF']), mimeType: 'application/pdf', fileName: 'tca.pdf', size: 14, preview: false }; },
        async createStudentVersionPreview() { return { blob: new Blob(['%PDF-1.7\n%%EOF']), mimeType: 'application/pdf', fileName: 'tca.pdf', size: 14, preview: true }; },
        async getStudentVersionReview() { return { versao: { id: 'versao-1' }, visualizacao: { caminho: null } }; },
        async listProfessorProjectVersions() { return []; },
        async createProfessorVersionDownload() { return { blob: new Blob(['%PDF-1.7\n%%EOF']), mimeType: 'application/pdf', fileName: 'tca.pdf', size: 14, preview: false }; },
        async createProfessorVersionPreview() { return { blob: new Blob(['%PDF-1.7\n%%EOF']), mimeType: 'application/pdf', fileName: 'tca.pdf', size: 14, preview: true }; },
        async saveProfessorVersionReview(input) { return { parecer: input.feedback, concluida: input.completed }; },
        async listStudentMessages() { return { projeto: { id: 'projeto-1' }, mensagens: [] }; },
        async sendStudentMessage(input) { return { id: 'mensagem-1', conteudo: input.content }; },
        async markStudentMessagesRead() { return { lidoAte: new Date().toISOString() }; },
        async listProfessorProjectMessages() { return { projeto: { id: 'projeto-1' }, mensagens: [] }; },
        async sendProfessorProjectMessage(input) { return { id: 'mensagem-1', conteudo: input.content }; },
        async markProfessorProjectMessagesRead() { return { lidoAte: new Date().toISOString() }; },
        async listNotifications() { return { itens: [], naoLidas: 0 }; },
        async markNotificationRead() { return { id: userId, lida_em: new Date().toISOString() }; },
        ...overrides,
    };
}

async function withServer(service, callback, appConfig = config) {
    const app = createApp({ config: appConfig, service, logger: silentLogger });
    const server = await new Promise((resolve) => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    const address = server.address();

    try {
        return await callback(`http://127.0.0.1:${address.port}`);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
}

test('liveness responde sem consultar dependências e envia headers seguros', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/health/live`);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
        assert.equal(response.headers.get('x-powered-by'), null);
        assert.ok(response.headers.get('content-security-policy'));
        assert.deepEqual(await response.json(), { status: 'ok' });
    });
});

test('modo local serve o login na mesma origem da API', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/`);
        const html = await response.text();
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.match(html, /<title>Entrar · METIS<\/title>/);
        assert.match(html, /<form id="login-form"/);
        const csp = response.headers.get('content-security-policy');
        assert.doesNotMatch(csp, /cdn\.jsdelivr\.net/);
        assert.match(csp, /script-src 'self'/);
        assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
        assert.match(csp, /style-src 'self' 'unsafe-inline'/);
        assert.match(csp, /form-action 'self'/);
        assert.match(csp, /frame-src[^;]*blob:/);
        assert.match(csp, /object-src 'none'/);
        assert.doesNotMatch(csp, /script-src[^;]*blob:/);
    }, { ...config, serveStatic: true });
});

test('modo local serve o cliente Supabase pela própria origem', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/vendor/supabase.js`);
        const script = await response.text();
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /javascript/);
        assert.match(script, /createClient/);
    }, { ...config, serveStatic: true });
});

test('PDF.js é servido localmente com lista fechada de recursos públicos', async () => {
    await withServer(fakeService(), async baseUrl => {
        for (const asset of ['pdf.mjs', 'pdf.worker.mjs', 'standard_fonts/LiberationSans-Regular.ttf', 'cmaps/Adobe-Japan1-0.bcmap']) {
            const response = await fetch(`${baseUrl}/vendor/pdfjs/${asset}`);
            assert.equal(response.status, 200, asset);
            assert.ok(Number(response.headers.get('content-length')) > 0, asset);
            if (asset.endsWith('.mjs')) assert.match(response.headers.get('content-type'), /javascript/);
            await response.body.cancel();
        }
        for (const asset of ['package.json', 'standard_fonts/.env', 'build/pdf.mjs', 'wasm/quickjs-eval.wasm']) {
            assert.equal((await fetch(`${baseUrl}/vendor/pdfjs/${asset}`)).status, 404, asset);
        }
    }, { ...config, serveStatic: true });
});

test('modo local expõe rotas curtas e redireciona URLs HTML antigas', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const clean = await fetch(`${baseUrl}/home`);
        assert.equal(clean.status, 200);
        assert.match(await clean.text(), /Página inicial/);

        // Menu da conta e Configurações: a inicial está dentro da moldura METIS, que traz o menu da conta (Configurações,
        // Trocar senha, Meus dados, Sair); o componente antigo continua servido para as páginas ainda não migradas.
        const homeHtml = await (await fetch(`${baseUrl}/home`)).text().catch(() => '');
        assert.match(homeHtml, /<metis-shell atual="inicio"/);
        assert.match(homeHtml, /<script src="\/assets\/metis-shell\.js"><\/script>/);
        const schoolLogo = await fetch(`${baseUrl}/assets/brand/colegio-shunji-nishimura.svg`);
        assert.equal(schoolLogo.status, 200);
        assert.match(schoolLogo.headers.get('content-type'), /image\/svg\+xml/);
        assert.doesNotMatch(homeHtml, /id="profile-menu"/, 'sem segundo menu de perfil na página');
        const settings = await fetch(`${baseUrl}/settings`);
        assert.equal(settings.status, 200);
        const settingsHtml = await settings.text();
        // Configurações numa página só, dentro da moldura: atalhos de segurança e a seção Meus dados.
        assert.match(settingsHtml, /<metis-shell atual=""/);
        for (const href of ['/password', '/mfa']) assert.match(settingsHtml, new RegExp(`href="${href}"`));
        assert.match(settingsHtml, /id="st-painel-meus-dados"/);
        assert.match(settingsHtml, /id="md-export"/);
        const myData = await fetch(`${baseUrl}/my-data`);
        assert.equal(myData.status, 200);
        assert.match(await myData.text(), /href="\/settings#meus-dados"/);
        for (const asset of ['settings.js', 'my-data.js']) assert.equal((await fetch(`${baseUrl}/assets/${asset}`)).status, 200, asset);
        for (const asset of ['profile-menu.js', 'profile-menu.css', 'campaigns.css', 'review-comments.css']) assert.equal((await fetch(`${baseUrl}/assets/${asset}`)).status, 404, `${asset} foi removido`);

        const legacy = await fetch(`${baseUrl}/inicio.html`, { redirect: 'manual' });
        assert.equal(legacy.status, 308);
        assert.equal(legacy.headers.get('location'), '/home');
    }, { ...config, serveStatic: true });
});

test('configuração pública nunca expõe a chave service_role', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/config`);
        const text = await response.text();
        assert.equal(response.status, 200);
        assert.match(text, /anon-publica/);
        assert.doesNotMatch(text, /segredo-que-nao-pode-vazar/);
        assert.doesNotMatch(text, /127\.0\.0\.1:8000/);
    });
});

test('rota protegida rejeita ausência de bearer token', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/dashboard`);
        const body = await response.json();
        assert.equal(response.status, 401);
        assert.equal(body.code, 'AUTH_REQUIRED');
        assert.equal(typeof body.error, 'string');
    });
});

test('arquivo e prévia privados entregam bytes com Bearer e cabeçalhos sem cache', async () => {
    const version = '223e4567-e89b-42d3-a456-426614174002';
    const project = '323e4567-e89b-42d3-a456-426614174003';
    await withServer(fakeService(), async baseUrl => {
        for (const [path, disposition] of [
            [`/api/aluno/projeto/versoes/${version}/arquivo`, 'attachment'],
            [`/api/aluno/projeto/versoes/${version}/previa`, 'inline'],
            [`/api/professor/projetos/${project}/versoes/${version}/arquivo`, 'attachment'],
            [`/api/professor/projetos/${project}/versoes/${version}/previa`, 'inline'],
        ]) {
            const denied = await fetch(`${baseUrl}${path}`);
            assert.equal(denied.status, 401);
            const response = await fetch(`${baseUrl}${path}`, { headers: { Authorization: 'Bearer token-valido' } });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(response.headers.get('content-type'), 'application/pdf');
            assert.match(response.headers.get('content-disposition'), new RegExp(`^${disposition};`));
            assert.equal(await response.text(), '%PDF-1.7\n%%EOF');
        }
    });
});

test('erro de entrega privada não expõe Storage nem conteúdo', async () => {
    const version = '223e4567-e89b-42d3-a456-426614174002';
    const service = fakeService({ async createStudentVersionDownload() {
        throw new HttpError(409, 'DOCUMENT_NOT_AVAILABLE', 'Documento em quarentena.');
    } });
    await withServer(service, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/aluno/projeto/versoes/${version}/arquivo`, {
            headers: { Authorization: 'Bearer token-valido' },
        });
        assert.equal(response.status, 409);
        assert.equal(response.headers.get('content-type')?.startsWith('application/json'), true);
        assert.equal(response.headers.get('content-disposition'), null);
        assert.equal((await response.text()).includes('storage.test'), false);
    });
});

test('perfil autenticado é obtido pela API sem aceitar ID do cliente', async () => {
    let received;
    const service = fakeService({
        async getMyProfile(input) {
            received = input;
            return { id: userId, nome: 'Aluno Teste', funcao: 'aluno' };
        },
    });

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/me`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.deepEqual(received, { userId });
        assert.equal(body.data.perfil.funcao, 'aluno');
        assert.equal(response.headers.get('cache-control'), 'no-store');
    });
});

test('navegação inicial é calculada no servidor para a identidade autenticada', async () => {
    let received;
    const service = fakeService({
        async getMyNavigation(input) {
            received = input;
            return { perfil: { id: userId, funcao: 'aluno' }, itens: [{ id: 'student-project' }] };
        },
    });
    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/navigation`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.equal(received.userId, userId);
        assert.equal(typeof received.requestId, 'string');
        assert.equal(body.data.itens[0].id, 'student-project');
    });
});

test('dashboard do aluno deriva a identidade exclusivamente do token', async () => {
    let received;
    const service = fakeService({
        async getStudentDashboard(input) {
            received = input;
            return { perfil: { id: userId, funcao: 'aluno' }, projeto: null, orientadores: [] };
        },
    });

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/dashboard?studentId=${professorId}`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        assert.equal(response.status, 200);
        assert.equal(received.studentId, userId);
        assert.equal(received.projectId, undefined);
        assert.match(received.requestId, /^[a-f0-9-]{36}$/);
        assert.deepEqual(Object.keys(received).sort(), ['requestId','studentId']);
    });
});

test('dashboard do professor deriva a identidade exclusivamente do token', async () => {
    let received;
    const service = fakeService({
        async getProfessorDashboard(input) {
            received = input;
            return { perfil: { id: userId, funcao: 'professor' }, vaga: null, projetos: [] };
        },
    });

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/professor/dashboard`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        assert.equal(response.status, 200);
        assert.equal(received.professorId, userId);
        assert.equal(received.limit, 20);
        assert.equal(received.cursor, null);
        assert.match(received.requestId, /^[a-f0-9-]{36}$/);
        assert.deepEqual(Object.keys(received).sort(), ['cursor','limit','professorId','requestId']);
    });
});

test('dashboard docente recusa parâmetros repetidos/desconhecidos e limita páginas antes do serviço', async () => {
    let calls=0;let received;
    await withServer(fakeService({async getProfessorDashboard(input){calls++;received=input;return {};}}),async baseUrl=>{
        for(const query of ['limit=0','limit=51','limit=01','limit=20&limit=20','cursor=invalid','cursor=','cursor='+professorId+'&cursor='+professorId,'professorId='+professorId,'limit[x]=20']){
            const response=await fetch(`${baseUrl}/api/professor/dashboard?${query}`,{headers:{authorization:'Bearer token-valido'}});
            assert.equal(response.status,400,query);assert.equal((await response.json()).code,'INVALID_TEACHER_PAGE');
        }
        assert.equal(calls,0);
        const response=await fetch(`${baseUrl}/api/professor/dashboard?limit=50&cursor=${professorId.toUpperCase()}`,{headers:{authorization:'Bearer token-valido'}});
        assert.equal(response.status,200);assert.equal(received.limit,50);assert.equal(received.cursor,professorId);assert.equal(received.professorId,userId);
    });
});

test('inscrição legada responde 410 antes da autenticação, sem Auth, serviço ou banco, e mantém o limitador', async () => {
    const touched = [];
    const service = fakeService({
        async authenticate() { touched.push('authenticate'); throw new Error('não deve autenticar'); },
        async enrollStudent() { touched.push('enrollStudent'); throw new Error('removida'); },
    });
    await withServer(service, async (baseUrl) => {
        for (const headers of [{}, { authorization: 'Bearer token-valido' }]) {
            const response = await fetch(`${baseUrl}/api/aluno/inscrever`, {
                method: 'POST', headers: { 'content-type': 'application/json', ...headers },
                body: JSON.stringify({ id_professor: professorId, tema_proposto: 'Tema válido para o TCA' }),
            });
            assert.equal(response.status, 410);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.deepEqual(await response.json(), {
                code: 'LEGACY_ENROLLMENT_REMOVED',
                error: 'As inscrições agora são feitas na página Inscrições.',
            });
        }
        // F1-M: o limite geral valida o token uma vez para saber se conta por pessoa ou por endereço (token recusado
        // aqui → conta por endereço). A rota legada em si não usa Auth nem serviço.
        assert.deepEqual(touched, ['authenticate']);
        let limited;
        for (let attempt = 0; attempt < 6; attempt++) {
            limited = await fetch(`${baseUrl}/api/aluno/inscrever`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        }
        assert.equal(limited.status, 429);
        assert.equal((await limited.json()).code, 'RATE_LIMITED');
    });
});

test('alteração de tema usa o aluno autenticado e ignora IDs enviados pelo cliente', async () => {
    let received;
    const service = fakeService({
        async updateStudentTheme(input) {
            received = input;
            return { id: 'projeto-1', tema_proposto: input.theme, status: 'em_producao' };
        },
    });

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/projeto/tema`, {
            method: 'PATCH',
            headers: {
                authorization: 'Bearer token-valido',
                'content-type': 'application/json',
                origin: 'https://sgtca.escola.test',
            },
            body: JSON.stringify({
                id_aluno: professorId,
                id_projeto: professorId,
                tema_proposto: '  Novo   tema para o projeto escolar  ',
            }),
        });
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.match(received.requestId, /^[a-f0-9-]{36}$/);
        assert.deepEqual(received, {
            requestId: received.requestId,
            studentId: userId,
            theme: 'Novo tema para o projeto escolar',
        });
        assert.equal(body.data.projeto.tema_proposto, 'Novo tema para o projeto escolar');
        assert.equal(response.headers.get('cache-control'), 'no-store');
    });
});

test('CORS rejeita origem não autorizada', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/config`, {
            headers: { origin: 'https://atacante.test' },
        });
        const body = await response.json();
        assert.equal(response.status, 403);
        assert.equal(body.code, 'ORIGIN_FORBIDDEN');
    });
});

test('readiness informa indisponibilidade sem vazar o erro interno', async () => {
    await withServer(fakeService({
        async checkReadiness() { throw new Error('senha=segredo'); },
    }), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/health/ready`);
        const text = await response.text();
        assert.equal(response.status, 503);
        assert.match(text, /DEPENDENCY_UNAVAILABLE/);
        assert.doesNotMatch(text, /senha=segredo/);
    });
});

test('upload PDF usa identidade do token e repassa bytes validados', async () => {
    let received;
    const service = fakeService({
        async prepareStudentDocument(input) {
            received = input;
            return { id: 'versao-1', numero_versao: 1 };
        },
    });
    const pdf = Buffer.from('%PDF-1.7\nconteudo\n%%EOF');

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/projetos/123e4567-e89b-42d3-a456-426614174099/preparacoes`, {
            method: 'POST',
            headers: {
                authorization: 'Bearer token-valido',
                'content-type': 'application/pdf',
                'x-file-name': encodeURIComponent('TCA teste.pdf'),
                'idempotency-key': '123e4567-e89b-42d3-a456-426614174099',
            },
            body: pdf,
        });
        assert.equal(response.status, 201);
        assert.equal(received.studentId, userId);
        assert.equal(received.idempotencyKey, '123e4567-e89b-42d3-a456-426614174099');
        assert.equal(received.file.fileName, 'TCA teste.pdf');
        assert.deepEqual(received.file.buffer, pdf);
    });
});

test('upload rejeita tipo desconhecido antes de chamar o serviço', async () => {
    let called = false;
    const service = fakeService({ async prepareStudentDocument() { called = true; } });
    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/projetos/123e4567-e89b-42d3-a456-426614174099/preparacoes`, {
            method: 'POST',
            headers: {
                authorization: 'Bearer token-valido',
                'content-type': 'application/octet-stream',
                'x-file-name': 'arquivo.exe',
            },
            body: Buffer.from('MZ'),
        });
        const body = await response.json();
        assert.equal(response.status, 415);
        assert.equal(body.code, 'PDF_PREPARATION_REQUIRED');
        assert.equal(called, false);
    });
});

test('parecer do professor usa identidade do token e parâmetros validados', async () => {
    let received;
    const requestId = '123e4567-e89b-42d3-a456-426614174099';
    const service = fakeService({
        async saveProfessorVersionReview(input) { received = input; return { concluida: input.completed }; },
    });
    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/professor/projetos/${professorId}/versoes/${userId}/revisao`, {
            method: 'PUT',
            headers: { authorization: 'Bearer token-valido', 'content-type': 'application/json' },
            body: JSON.stringify({
                parecer: '  Ajustar a conclusão do trabalho. ',
                concluida: true,
                versao_esperada: 3,
                requisicao_cliente: requestId,
                justificativa_correcao: 'Corrige uma orientação publicada anteriormente.',
            }),
        });
        assert.equal(response.status, 200);
        assert.deepEqual(received, {
            professorId: userId,
            projectId: professorId,
            versionId: userId,
            feedback: 'Ajustar a conclusão do trabalho.',
            completed: true,
            expectedRevision: 3,
            clientRequestId: requestId,
            correctionJustification: 'Corrige uma orientação publicada anteriormente.',
            requestId: response.headers.get('x-request-id'),
        });
    });
});

test('envio de mensagem do aluno deriva identidade do token e mantém idempotência', async () => {
    let received;
    const service = fakeService({
        async sendStudentMessage(input) { received = input; return { id: 'mensagem-1' }; },
    });
    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/projeto/mensagens`, {
            method: 'POST',
            headers: { authorization: 'Bearer token-valido', 'content-type': 'application/json' },
            body: JSON.stringify({
                client_request_id: professorId,
                conteudo: '  Pode revisar minha introdução?  ',
            }),
        });
        assert.equal(response.status, 201);
        assert.ok(received.requestId);
        const { requestId, ...messageInput } = received;
        assert.deepEqual(messageInput, {
            studentId: userId,
            versionId: null,
            clientRequestId: professorId,
            content: 'Pode revisar minha introdução?',
        });
    });
});

test('notificações são sempre consultadas e alteradas para o usuário autenticado', async () => {
    const received = [];
    const service = fakeService({
        async listNotifications(input) { received.push(['list', input]); return { itens: [], naoLidas: 0 }; },
        async markNotificationRead(input) { received.push(['read', input]); return { id: input.notificationId }; },
    });
    await withServer(service, async (baseUrl) => {
        const listResponse = await fetch(`${baseUrl}/api/notifications?limit=10`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        const readResponse = await fetch(`${baseUrl}/api/notifications/${professorId}/read`, {
            method: 'PATCH', headers: { authorization: 'Bearer token-valido' },
        });
        assert.equal(listResponse.status, 200);
        assert.equal(readResponse.status, 200);
        assert.match(received[0][1].requestId, /^[A-Za-z0-9._-]{1,100}$/);
        assert.deepEqual(received, [
            ['list', { userId, requestId: received[0][1].requestId, limit: '10', cursor: undefined, unread: undefined }],
            ['read', { userId, requestId: received[1][1].requestId, notificationId: professorId }],
        ]);
    });
});

