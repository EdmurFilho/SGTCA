'use strict';
// 066: contas pela secretaria, troca obrigatória de senha e concessão de funções — serviço, Auth administrativo e rotas.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createAccountsService, temporaryPassword, passwordProblem } = require('../src/services/accounts-service');
const { createAuthAdmin } = require('../src/infra/auth-admin');
const { accountsRouter, parseListFilters } = require('../src/routes/accounts');
const { loadConfig } = require('../src/config');
const { HttpError } = require('../src/errors');

const ACTOR = '11111111-1111-4111-8111-111111111111';
const TARGET = '22222222-2222-4222-8222-222222222222';
const NEW_ID = '33333333-3333-4333-8333-333333333333';
const TURMA = '44444444-4444-4444-8444-444444444444';
const pgError = marker => Object.assign(new Error(marker), { code: 'P0001' });
const row = (extra = {}) => ({ id: TARGET, nome: 'Aluno Sintético', email: 'aluno@example.test', tipo: 'aluno', ativo: true,
    troca_senha_pendente: false, privilegiada: false, gerenciavel: true, ...extra });

const registration = values => row({ id: values[0], nome: values[1], email: values[2], tipo: values[3], id_turma: values[5], troca_senha_pendente: true });

function fakes({ db = {}, auth = {} } = {}) {
    const log = [];
    const gateway = {
        async withActor(options, op) { log.push('tx'); return op({ query: async (sql, values) => respond(sql, values) }); },
        async withPendingPasswordActor(options, op) { log.push('tx-pending'); return op({ query: async (sql, values) => respond(sql, values) }); },
    };
    async function respond(sql, values) {
        const name = sql.match(/sgtca\.([a-z0-9_]+)\(/)[1];
        log.push('db:' + name);
        const handler = db[name];
        if (handler instanceof Error) throw handler;
        const value = typeof handler === 'function' ? handler(values) : handler;
        if (value instanceof Error) throw value;
        return { rows: [{ r: value ?? defaults(name, values) }] };
    }
    function defaults(name, values) {
        if (name === 'preparar_criacao_conta_115') return { email: String(values[0]).trim().toLowerCase(), tipo: values[1] };
        if (name === 'registrar_conta_115') return registration(values);
        if (name === 'estado_conta') return { troca_senha_pendente: false, geracao: 3 };
        if (name === 'concluir_troca_senha') return { troca_senha_pendente: false };
        if (name === 'conceder_funcao' || name === 'revogar_funcao_painel') return '44444444-4444-4444-8444-444444444444';
        return row();
    }
    const authAdmin = {
        async createUser(input) { log.push('auth:create:' + input.email); if (auth.create) throw auth.create; return NEW_ID; },
        async deleteUser(id) { log.push('auth:delete:' + id); if (auth.delete) throw auth.delete; },
        async setPassword(id) { log.push('auth:password:' + id); if (auth.password) throw auth.password; },
        async setEmail(id, email) { log.push('auth:email:' + email); if (auth.email) throw auth.email; },
        async setBanned(id, banned) { log.push('auth:ban:' + banned); if (auth.ban) throw auth.ban; },
        async verifyPassword() { log.push('auth:verify'); return auth.verify !== false; },
        async resetMfa(id) { log.push('auth:mfa:' + id); return 2; },
    };
    const service = createAccountsService({ gateway, authAdmin, logger: { warn() {} } });
    return { service, log };
}
const actor = { userId: ACTOR, requestId: 'r1', email: 'secretaria@example.test' };

test('senha temporária: 16 caracteres sem ambiguidade, com maiúscula, minúscula e dígito; política da nova senha', () => {
    for (let i = 0; i < 200; i++) {
        const value = temporaryPassword();
        assert.match(value, /^[A-HJ-NP-Za-km-np-z2-9]{4}(-[A-HJ-NP-Za-km-np-z2-9]{4}){3}$/);
        assert.match(value, /[A-Z]/); assert.match(value, /[a-z]/); assert.match(value, /[2-9]/);
    }
    assert.equal(passwordProblem('curta1', 'a@example.test') !== null, true);
    assert.match(passwordProblem('aaaaaaaaaaaaaaaa', 'a@example.test'), /dois tipos|repetir/);
    assert.match(passwordProblem('fulano.silva2026', 'fulano.silva@example.test'), /e-mail/);
    assert.match(passwordProblem('é'.repeat(40), 'x@example.test'), /72 bytes/);
    assert.equal(passwordProblem('Cavalo-Bateria-27', 'aluno@example.test'), null);
});

test('criar: banco autoriza antes do Auth; falha ao registrar exclui a credencial criada', async () => {
    const ok = fakes();
    const created = await ok.service.create(actor, { nome: 'Aluno Novo', email: 'Novo@Example.test', tipo: 'aluno', idTurma: TURMA });
    assert.deepEqual(ok.log.filter(item => !item.startsWith('tx')), ['db:preparar_criacao_conta_115', 'auth:create:novo@example.test', 'db:registrar_conta_115']);
    assert.equal(created.conta.id, NEW_ID); assert.equal(created.conta.trocaSenhaPendente, true);
    assert.match(created.senhaTemporaria, /^.{4}-.{4}-.{4}-.{4}$/);

    const denied = fakes({ db: { preparar_criacao_conta_115: pgError('SGTCA_ACESSO_NEGADO') } });
    await assert.rejects(denied.service.create(actor, { nome: 'X Y', email: 'x@example.test', tipo: 'aluno', idTurma: TURMA }), e => e.status === 403);
    assert.ok(!denied.log.some(item => item.startsWith('auth:')), 'sem permissão: o Auth nem é chamado');

    const compensate = fakes({ db: { registrar_conta_115: pgError('CONTA_EMAIL_EM_USO') } });
    await assert.rejects(compensate.service.create(actor, { nome: 'X Y', email: 'x@example.test', tipo: 'aluno', idTurma: TURMA }), e => e.status === 409 && e.code === 'CONTA_EMAIL_EM_USO');
    assert.ok(compensate.log.includes('auth:delete:' + NEW_ID), 'credencial órfã removida');

    const authDuplicate = fakes({ auth: { create: new HttpError(409, 'CONTA_EMAIL_EM_USO', 'x') } });
    await assert.rejects(authDuplicate.service.create(actor, { nome: 'X Y', email: 'x@example.test', tipo: 'aluno', idTurma: TURMA }), e => e.status === 409);
    assert.ok(!authDuplicate.log.includes('db:registrar_conta_115'));
});

test('importar: resultados por linha, senha só nas criadas; sem permissão interrompe tudo', async () => {
    let calls = 0;
    const mixed = fakes({ db: { registrar_conta_115: values => { calls++; if (calls === 2) throw pgError('CONTA_EMAIL_EM_USO'); return registration(values); } } });
    const result = await mixed.service.importRows(actor, [
        { nome: 'A A', email: 'a@example.test', tipo: 'aluno', idTurma: TURMA }, { nome: 'B B', email: 'b@example.test', tipo: 'aluno', idTurma: TURMA },
        { nome: 'C C', email: 'c@example.test', tipo: 'professor' }]);
    assert.equal(result.criadas, 2);
    assert.deepEqual(result.resultados.map(item => item.ok), [true, false, true]);
    assert.equal(result.resultados[1].senhaTemporaria, undefined); assert.equal(result.resultados[1].codigo, 'CONTA_EMAIL_EM_USO');
    const denied = fakes({ db: { preparar_criacao_conta_115: pgError('SGTCA_ACESSO_NEGADO') } });
    await assert.rejects(denied.service.importRows(actor, [{ nome: 'A A', email: 'a@example.test', tipo: 'aluno', idTurma: TURMA }]), e => e.status === 403);
});

test('redefinir: banco marca a troca ANTES de gravar a senha; desativar bloqueia no banco antes do login', async () => {
    const reset = fakes();
    const out = await reset.service.resetAccess(actor, TARGET);
    const order = reset.log.filter(item => !item.startsWith('tx'));
    assert.deepEqual(order, ['db:preparar_alteracao_conta', 'db:marcar_redefinicao_acesso', 'auth:password:' + TARGET]);
    assert.match(out.senhaTemporaria, /-/);
    const privileged = fakes({ db: { preparar_alteracao_conta: pgError('CONTA_PRIVILEGIADA') } });
    await assert.rejects(privileged.service.resetAccess(actor, TARGET), e => e.status === 403 && e.code === 'CONTA_PRIVILEGIADA');
    assert.ok(!privileged.log.some(item => item.startsWith('auth:')));

    const off = fakes();
    const result = await off.service.setActive(actor, TARGET, false, 'Saiu da escola');
    assert.deepEqual(off.log.filter(item => !item.startsWith('tx')), ['db:preparar_alteracao_conta', 'db:alterar_situacao_conta', 'auth:ban:true']);
    assert.equal(result.loginAtualizado, true);
    const partial = fakes({ auth: { ban: new HttpError(503, 'AUTH_ADMIN_UNAVAILABLE', 'x') } });
    assert.equal((await partial.service.setActive(actor, TARGET, false, 'Saiu da escola')).loginAtualizado, false, 'banco já bloqueia; login pendente é informado');
    const self = fakes({ db: { preparar_alteracao_conta: pgError('CONTA_PROPRIA') } });
    await assert.rejects(self.service.setActive(actor, ACTOR, false, 'Motivo válido'), e => e.code === 'CONTA_PROPRIA');
});

test('e-mail: Auth só depois da autorização; falha no banco volta o e-mail anterior no Auth', async () => {
    const failing = fakes({ db: { atualizar_conta: pgError('CONTA_EMAIL_EM_USO') } });
    await assert.rejects(failing.service.update(actor, TARGET, { nome: 'Aluno', email: 'novo@example.test' }), e => e.status === 409);
    assert.deepEqual(failing.log.filter(item => item.startsWith('auth:')), ['auth:email:novo@example.test', 'auth:email:aluno@example.test']);
    const sameEmail = fakes();
    await sameEmail.service.update(actor, TARGET, { nome: 'Outro Nome', email: 'ALUNO@example.test' });
    assert.ok(!sameEmail.log.some(item => item.startsWith('auth:')), 'só o nome: o Auth não é tocado');
});

test('trocar senha: política, senha atual conferida no Auth, conclusão pelo caminho da troca pendente', async () => {
    const ok = fakes();
    await ok.service.changePassword(actor, { senhaAtual: 'Temp-Abcd-2345-Efgh', novaSenha: 'Cavalo-Bateria-27' });
    assert.deepEqual(ok.log, ['tx-pending', 'db:estado_conta', 'auth:verify', 'auth:password:' + ACTOR, 'tx-pending', 'db:concluir_troca_senha']);
    const raced = fakes({ db: { concluir_troca_senha: values => { assert.deepEqual(values, [3]); return pgError('CONTA_REDEFINIDA_DURANTE_TROCA'); } } });
    await assert.rejects(raced.service.changePassword(actor, { senhaAtual: 'Temp-Abcd-2345-Efgh', novaSenha: 'Cavalo-Bateria-27' }),
        e => e.status === 409 && e.code === 'CONTA_REDEFINIDA_DURANTE_TROCA');
    const wrong = fakes({ auth: { verify: false } });
    await assert.rejects(wrong.service.changePassword(actor, { senhaAtual: 'errada', novaSenha: 'Cavalo-Bateria-27' }), e => e.code === 'SENHA_ATUAL_INCORRETA');
    assert.ok(!wrong.log.some(item => item.startsWith('auth:password')));
    const weak = fakes();
    await assert.rejects(weak.service.changePassword(actor, { senhaAtual: 'x', novaSenha: 'curta' }), e => e.code === 'SENHA_FRACA');
    assert.deepEqual(weak.log, [], 'senha fraca recusada antes de qualquer chamada');
    const same = fakes();
    await assert.rejects(same.service.changePassword(actor, { senhaAtual: 'Cavalo-Bateria-27', novaSenha: 'Cavalo-Bateria-27' }), e => e.code === 'SENHA_FRACA');
});

test('concessão: último gestor e sobreposição viram 409; sem permissão vira 403', async () => {
    const last = fakes({ db: { revogar_funcao_painel: pgError('SGTCA_ULTIMO_GESTOR') } });
    await assert.rejects(last.service.revoke(actor, TARGET, 'Motivo válido aqui'), e => e.status === 409 && e.code === 'SGTCA_ULTIMO_GESTOR');
    const overlap = fakes({ db: { conceder_funcao: pgError('SGTCA_CONCESSAO_SOBREPOSTA') } });
    await assert.rejects(overlap.service.grant(actor, TARGET, { funcao: 'coordenacao', escopoTipo: 'global', escopoId: null, terminaEm: null, motivo: 'Motivo válido aqui' }), e => e.status === 409);
    const denied = fakes({ db: { modelo_concessao_funcoes: pgError('SGTCA_ACESSO_NEGADO') } });
    await assert.rejects(denied.service.grantModel(actor), e => e.status === 403);
    const unknown = fakes({ db: { listar_contas: new Error('boom') } });
    await assert.rejects(unknown.service.list(actor, { search: '', limit: 1, cursor: null }), e => e.status === 503);
});

test('Auth administrativo: mapeia e-mail duplicado e falhas; conferência de senha encerra a sessão criada', async () => {
    const calls = [];
    const admin = {
        async createUser(input) { calls.push(['create', input.email_confirm, input.user_metadata.nome]); return { data: null, error: { status: 422, code: 'email_exists', message: 'already registered' } }; },
        async updateUserById(id, attrs) { calls.push(['update', attrs]); return { data: {}, error: null }; },
        async deleteUser() { throw new Error('rede'); },
    };
    const fetchCalls = [];
    const fetchImpl = async (url, init) => {
        fetchCalls.push([url, init.headers.authorization ? 'auth' : 'anon']);
        if (url.includes('grant_type=password')) {
            const body = JSON.parse(init.body);
            if (body.password !== 'certa') return new Response('{"error":"invalid_grant"}', { status: 400 });
            return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
        }
        return new Response(null, { status: 204 });
    };
    const authAdmin = createAuthAdmin({ admin, internalUrl: 'http://127.0.0.1:18000', anonKey: 'anon', fetchImpl });
    await assert.rejects(authAdmin.createUser({ email: 'a@example.test', password: 'p', nome: 'A' }), e => e.status === 409 && e.code === 'CONTA_EMAIL_EM_USO');
    assert.deepEqual(calls[0], ['create', true, 'A']);
    await authAdmin.setBanned(TARGET, true); await authAdmin.setBanned(TARGET, false);
    assert.equal(calls[1][1].ban_duration, '876000h'); assert.equal(calls[2][1].ban_duration, 'none');
    await assert.rejects(authAdmin.deleteUser(TARGET), e => e.status === 503);
    assert.equal(await authAdmin.verifyPassword('a@example.test', 'errada'), false);
    assert.equal(await authAdmin.verifyPassword('a@example.test', 'certa'), true);
    assert.deepEqual(fetchCalls.map(item => item[0].replace('http://127.0.0.1:18000', '')), [
        '/auth/v1/token?grant_type=password', '/auth/v1/token?grant_type=password', '/auth/v1/logout?scope=local']);
    assert.equal(fetchCalls[2][1], 'auth');
});

test('F3-A serviço: a lista de contas é uma única chamada ao banco (página, total e contagens) e a resposta é validada', async () => {
    const pagina = { total: 312, pode_criar_equipe: true, resumo: { contas: 312, pendentes: 4 },
        contagens: { tipo: { todas: 312, aluno: 250, professor: 40, avaliador: 12, admin: 10 }, situacao: { todas: 312, ativa: 300, pendente: 4, desativada: 8 } },
        contas: [{ ...row(), turma: '3º A' }, { ...row({ id: NEW_ID, nome: 'Prof', tipo: 'professor' }), turma: '' }] };
    const { service, log } = fakes({ db: { listar_contas_091: values => { log.push(['args', ...values]); return pagina; } } });
    const out = await service.listPage(actor, { search: 'ana', tipo: 'aluno', situacao: 'ativa', pagina: 3, limite: 20 });
    assert.deepEqual(log.filter(item => typeof item === 'string'), ['tx', 'db:listar_contas_091'], 'uma transação, uma função');
    assert.deepEqual(log.find(item => Array.isArray(item)), ['args', 'ana', 'aluno', 'ativa', 3, 20]);
    assert.equal(out.total, 312); assert.equal(out.pagina, 3); assert.equal(out.podeCriarEquipe, true);
    assert.deepEqual(out.resumo, { contas: 312, pendentes: 4 }); assert.equal(out.contagens.tipo.professor, 40); assert.equal(out.contagens.situacao.desativada, 8);
    assert.equal(out.contas[0].turma, '3º A'); assert.equal(out.contas[1].turma, null, 'turma vazia vira nulo');
    assert.equal(out.contas[0].gerenciavel, true);
    const bad = fakes({ db: { listar_contas_091: { contas: 'x' } } });
    await assert.rejects(bad.service.listPage(actor, { search: '', tipo: null, situacao: null, pagina: 1, limite: 20 }), e => e.status === 503);
    const denied = fakes({ db: { listar_contas_091: pgError('SGTCA_ACESSO_NEGADO') } });
    await assert.rejects(denied.service.listPage(actor, { search: '', tipo: null, situacao: null, pagina: 1, limite: 20 }), e => e.status === 403);
    const invalid = fakes({ db: { listar_contas_091: pgError('CONTA_ENTRADA_INVALIDA') } });
    await assert.rejects(invalid.service.listPage(actor, { search: '', tipo: null, situacao: null, pagina: 1, limite: 20 }), e => e.status === 400);
});

test('F3-A serviço: detalhe da conta traz o histórico em ordem, sem campos desconhecidos nem eventos malformados', async () => {
    const { service } = fakes({ db: { detalhe_conta_091: { ...row(), turma: '3º B', origem: 'importacao', historico: [
        { acao: 'conta.desativada', ocorrido_em: '2026-11-12T18:30:00Z', ator: 'Jonas', ator_e_a_conta: false, motivo: 'Saiu da escola', senha_obrigatoria: false, campos: null, email: 'vazou@example.test' },
        { acao: 'conta.atualizada', ocorrido_em: '2026-11-11T18:30:00Z', ator: null, campos: ['nome', 7, 'email'] },
        { acao: 'conta.criada', ocorrido_em: 'não é data' }, { ocorrido_em: '2026-11-10T00:00:00Z' }] } } });
    const d = await service.detail(actor, TARGET);
    assert.equal(d.turma, '3º B'); assert.equal(d.origem, 'importacao'); assert.equal(d.gerenciavel, true);
    assert.deepEqual(d.historico.map(h => h.acao), ['conta.desativada', 'conta.atualizada']);
    assert.equal(d.historico[0].quando, '2026-11-12T18:30:00.000Z'); assert.equal(d.historico[0].motivo, 'Saiu da escola');
    assert.deepEqual(d.historico[1].campos, ['nome', 'email']); assert.equal(d.historico[1].ator, null);
    assert.ok(!JSON.stringify(d).includes('vazou@example.test'), 'só os campos conhecidos saem');
    const missing = fakes({ db: { detalhe_conta_091: pgError('CONTA_NAO_ENCONTRADA') } });
    await assert.rejects(missing.service.detail(actor, TARGET), e => e.status === 404);
});

test('F3-A rota: filtros estritos da lista, detalhe por UUID, limite de consultas e do lote vindos da configuração', async () => {
    assert.deepEqual(parseListFilters({}), { search: '', tipo: null, situacao: null, pagina: 1, limite: 20 });
    assert.deepEqual(parseListFilters({ search: ' ana ', tipo: 'admin', situacao: 'pendente', pagina: '4', limite: '50' }), { search: 'ana', tipo: 'admin', situacao: 'pendente', pagina: 4, limite: 50 });
    for (const query of [{ tipo: 'coordenacao' }, { situacao: 'inativa' }, { pagina: '0' }, { pagina: '100001' }, { limite: '51' }, { limite: '0' }, { pagina: 'x' }, { extra: '1' }, { search: 'a'.repeat(121) }, { search: 'a\u0001' }, { tipo: ['aluno', 'admin'] }])
        assert.throws(() => parseListFilters(query), e => e.status === 400, JSON.stringify(query));
    const seen = [];
    const service = { async listPage(who, filters) { seen.push(['list', who.userId, filters]); return { total: 1, contas: [] }; }, async detail(who, id) { seen.push(['detail', id]); return { id }; } };
    const app = express();
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    app.use('/api', accountsRouter({ accountsService: service, authenticate: (req, res, next) => { req.auth = { userId: ACTOR, email: 'x@example.test' }; next(); }, listPerMinute: 5, bulkMax: 7 }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const srv = http.createServer(app); await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const get = async path => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/api${path}`); return { status: r.status, body: await r.json(), cache: r.headers.get('cache-control') }; };
    try {
        const list = await get('/accounts/list?tipo=aluno&pagina=2');
        assert.equal(list.status, 200); assert.match(list.cache, /no-store/); assert.equal(list.body.data.limiteLote, 7, 'o limite do lote vem da configuração');
        assert.deepEqual(seen.at(-1), ['list', ACTOR, { search: '', tipo: 'aluno', situacao: null, pagina: 2, limite: 20 }]);
        assert.equal((await get('/accounts/list?tipo=x')).status, 400);
        assert.equal((await get(`/accounts/${TARGET}/detail`)).status, 200);
        assert.deepEqual(seen.at(-1), ['detail', TARGET]);
        assert.equal((await get('/accounts/xyz/detail')).status, 400);
        assert.equal((await get(`/accounts/${TARGET}/detail?x=1`)).status, 400);
        assert.equal((await get('/accounts/list')).status, 429, 'a sexta consulta do minuto é recusada (listPerMinute: 5)');
    } finally { await new Promise(resolve => srv.close(resolve)); }
    const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true',
        CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test',
        SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };
    const config = loadConfig(env);
    assert.equal(config.accountsListPerMinute, 120); assert.equal(config.accountsBulkMax, 50);
    assert.equal(loadConfig({ ...env, ACCOUNTS_LIST_PER_MINUTE: '600', ACCOUNTS_BULK_MAX: '100' }).accountsBulkMax, 100);
    for (const bad of [{ ACCOUNTS_BULK_MAX: '0' }, { ACCOUNTS_BULK_MAX: '101' }, { ACCOUNTS_LIST_PER_MINUTE: '9' }, { ACCOUNTS_LIST_PER_MINUTE: 'x' }])
        assert.throws(() => loadConfig({ ...env, ...bad }), /ACCOUNTS_/);
});

async function server(accountsService) {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.requestId = 'req'; next(); });
    const authenticate = (req, res, next) => { req.auth = { userId: ACTOR, email: 'secretaria@example.test' }; next(); };
    const passwordLimiter = (req, res, next) => next();
    app.use('/api', accountsRouter({ accountsService, authenticate, passwordLimiter }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const srv = http.createServer(app);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, body) => {
        const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null), cache: response.headers.get('cache-control') };
    };
    return { call, close: () => new Promise(resolve => srv.close(resolve)) };
}

test('rotas: validação estrita (campos extras, tipo, limites, UUID, escopo) antes do serviço; respostas sem cache', async () => {
    const seen = [];
    const service = new Proxy({}, { get: (target, name) => async (...args) => { seen.push([name, args[1]]); return { ok: true }; } });
    const { call, close } = await server(service);
    try {
        assert.equal((await call('POST', '/accounts', { nome: 'Aluno', email: 'a@example.test', tipo: 'coordenacao' })).status, 400);
        assert.equal((await call('POST', '/accounts', { nome: 'Aluno', email: 'a@example.test', tipo: 'aluno', funcao: 'admin' })).status, 400);
        const created = await call('POST', '/accounts', { nome: ' Aluno Novo ', email: ' A@Example.test ', tipo: 'aluno', idTurma: TURMA });
        assert.equal(created.status, 201); assert.match(created.cache, /no-store/);
        assert.deepEqual(seen.at(-1), ['create', { nome: 'Aluno Novo', email: 'a@example.test', tipo: 'aluno', idTurma: TURMA }]);
        // F3-B: a rota antiga (linhas já lidas no navegador) não existe mais; importar exige o arquivo conferido.
        assert.equal((await call('POST', '/accounts/import', { linhas: [{ nome: 'A A', email: 'a@example.test', tipo: 'aluno', idTurma: TURMA }] })).status, 400);
        assert.ok(!seen.some(item => item[0] === 'importRows'), 'sem arquivo e confirmação, nada é criado');
        assert.equal((await call('GET', '/accounts?limit=51')).status, 400);
        assert.equal((await call('GET', '/accounts?cursor=x')).status, 400);
        assert.equal((await call('GET', '/accounts?extra=1')).status, 400);
        assert.equal((await call('GET', '/accounts?search=ana&limit=10')).status, 200);
        assert.equal((await call('POST', '/accounts/not-a-uuid/reset-access', {})).status, 400);
        assert.equal((await call('POST', `/accounts/${TARGET}/deactivate`, { motivo: 'curto' })).status, 400);
        assert.equal((await call('POST', `/accounts/${TARGET}/deactivate`, { motivo: 'Saiu da escola' })).status, 200);
        assert.deepEqual(seen.at(-1)[0], 'setActive');
        assert.equal((await call('POST', `/access-admin/people/${TARGET}/grants`, { funcao: 'coordenacao', escopoTipo: 'projeto', escopoId: TARGET, motivo: 'Motivo válido aqui' })).status, 400);
        assert.equal((await call('POST', `/access-admin/people/${TARGET}/grants`, { funcao: 'coordenacao', escopoTipo: 'global', escopoId: TARGET, motivo: 'Motivo válido aqui' })).status, 400);
        assert.equal((await call('POST', `/access-admin/people/${TARGET}/grants`, { funcao: 'coordenacao', escopoTipo: 'global', terminaEm: '2000-01-01T00:00:00Z', motivo: 'Motivo válido aqui' })).status, 400);
        assert.equal((await call('POST', `/access-admin/people/${TARGET}/grants`, { funcao: 'coordenacao', escopoTipo: 'global', motivo: 'Motivo válido aqui' })).status, 201);
        assert.equal((await call('POST', '/account/password', { senhaAtual: 'a', novaSenha: 'b', extra: 1 })).status, 400);
        assert.equal((await call('POST', '/account/password', { senhaAtual: 'a', novaSenha: 'b' })).status, 200);
        assert.deepEqual(seen.at(-1)[1], { senhaAtual: 'a', novaSenha: 'b' });
    } finally { await close(); }
});

test('066 revisão: importação interrompida devolve as senhas já geradas; e-mail conferido no banco antes do Auth', async () => {
    let calls = 0;
    const flaky = fakes({ db: { preparar_criacao_conta_115: values => (++calls === 2 ? pgError('SGTCA_ACESSO_NEGADO') : { email: values[0], tipo: values[1] }) } });
    const out = await flaky.service.importRows(actor, [
        { nome: 'A', email: 'a@example.test', tipo: 'aluno', idTurma: TURMA }, { nome: 'B', email: 'b@example.test', tipo: 'aluno', idTurma: TURMA }, { nome: 'C', email: 'c@example.test', tipo: 'aluno', idTurma: TURMA }]);
    assert.equal(out.criadas, 1); assert.equal(out.interrompida, true);
    assert.equal(out.resultados[0].ok, true); assert.match(out.resultados[0].senhaTemporaria, /-/);
    assert.equal(out.resultados[2].codigo, 'NAO_PROCESSADA');
    const first = fakes({ db: { preparar_criacao_conta_115: pgError('SGTCA_ACESSO_NEGADO') } });
    await assert.rejects(first.service.importRows(actor, [{ nome: 'A', email: 'a@example.test', tipo: 'aluno', idTurma: TURMA }]), e => e.status === 403);

    const taken = fakes({ db: { preparar_alteracao_conta: values => { assert.deepEqual(values, [TARGET, 'atualizar', 'novo@example.test']); return pgError('CONTA_EMAIL_EM_USO'); } } });
    await assert.rejects(taken.service.update(actor, TARGET, { nome: 'Aluno', email: 'Novo@example.test' }), e => e.status === 409);
    assert.ok(!taken.log.some(item => item.startsWith('auth:')), 'e-mail em uso recusado antes do Auth');
});

test('070 redefinir MFA: banco autoriza e revoga antes; depois apaga os fatores no Auth; sem permissão nada muda no Auth', async () => {
    const ok = fakes({ db: { registrar_redefinicao_mfa: { id: TARGET, mfa_redefinida: true } } });
    assert.deepEqual(await ok.service.resetMfa(actor, TARGET), { id: TARGET, fatoresRemovidos: 2 });
    assert.deepEqual(ok.log.filter(x => x.startsWith('db:') || x.startsWith('auth:')), ['db:registrar_redefinicao_mfa', 'auth:mfa:' + TARGET]);
    const denied = fakes({ db: { registrar_redefinicao_mfa: pgError('CONTA_PRIVILEGIADA') } });
    await assert.rejects(denied.service.resetMfa(actor, TARGET), e => e.status === 403);
    assert.ok(!denied.log.some(x => x.startsWith('auth:')));
});

test('070 troca voluntária de senha exige sessão verificada quando a conta precisa de MFA (antes de tocar no Auth)', async () => {
    const f = fakes({ db: { estado_conta: { troca_senha_pendente: false, geracao: 1, mfa_pendente: true } } });
    await assert.rejects(f.service.changePassword(actor, { senhaAtual: 'Atual-Senha-123', novaSenha: 'Cavalo-Bateria-27' }), e => e.status === 403 && e.code === 'MFA_REQUIRED');
    assert.ok(!f.log.some(x => x.startsWith('auth:')));
    const pend = fakes({ db: { estado_conta: { troca_senha_pendente: true, geracao: 1, mfa_pendente: true } } });
    await pend.service.changePassword(actor, { senhaAtual: 'Temp-Abcd-2345-Efgh', novaSenha: 'Cavalo-Bateria-27' });
});
