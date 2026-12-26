'use strict';

// F0-C: campo `menu` de GET /api/navigation (contrato METIS, seção 4, corrigido). /api/me não muda. O menu é derivado só dos itens que as sondas
// de permissão já existentes geraram; estes testes conferem ids e ordem por perfil, a soma sem repetição,
// os casos negativos (403, 503, erro inesperado, área sem permissão) e os estados fechados.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createSgtcaService } = require('../src/services/sgtca-service');
const { buildMenu } = require('../src/routes/session');

const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };
const silent = { log() {}, info() {}, warn() {}, error() {} };
const userId = '11111111-1111-4111-8111-111111111111';
const projectId = '22222222-2222-4222-8222-222222222222';
const advisorId = '33333333-3333-4333-8333-333333333333';
const denied = () => new HttpError(403, 'FORBIDDEN', 'Negado.');

// Mundo sintético: `can` diz quais sondas passam; `fail` força erro numa sonda; `state` é o estado da conta.
function world({ funcao = 'admin', can = [], fail = {}, state = {} } = {}) {
    const has = new Set(can);
    const calls = [];
    const probe = (name, ok, otherwise) => async () => {
        calls.push(name);
        if (fail[name]) throw fail[name];
        if (has.has(ok)) return otherwise[0]();
        return otherwise[1]();
    };
    const gateway = {
        async withSessionProfile(actor, fn) {
            calls.push('perfil');
            assert.equal(actor.userId, userId);
            return fn({ async query() { return { rows: [{ situacao: 'ativo', id: userId, nome: 'Pessoa Sintética', email: 'p@example.test', funcao }] }; } });
        },
        async withActor(actor, fn) {
            calls.push('projeto');
            assert.equal(actor.userId, userId);
            return fn({ async query(sql) {
                assert.match(sql, /resolver_projeto_proprio/);
                if (!has.has('projeto')) throw Object.assign(new Error('PROJETO_NAO_ENCONTRADO'), { code: 'P0001' });
                return { rows: [{ id: projectId, id_aluno: userId, id_professor: advisorId, status: 'em_producao' }] };
            } });
        },
    };
    const real = createSgtcaService({ auth: {}, postgresGateway: gateway });
    const service = Object.create(real);
    service.authenticate = async token => {
        if (token !== 'ok') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.');
        return { userId };
    };
    const yes = value => () => value;
    const no = () => { throw denied(); };
    const services = {
        permissionsService: { getAdminModel: probe('acessos', 'acessos', [yes({}), no]) },
        accountsService: {
            async state() {
                calls.push('estado');
                if (state === 'erro') throw new Error('estado indisponível');
                return { trocaSenhaPendente: false, mfaPendente: false, ...state };
            },
            list: probe('contas', 'contas', [yes({ contas: [] }), no]),
        },
        campaignsService: {
            list: probe('campanhas', 'gerencia-campanha', [
                yes({ campanhas: [{ estado: 'aberta', acoes: { gerenciar: true, consultar: true } }] }),
                () => ({ pode_criar: has.has('cria-campanha'), campanhas: has.has('campanha-aberta') ? [{ estado: 'aberta', acoes: { gerenciar: false, consultar: true } }] : [] }),
            ]),
        },
        archiveService: { listAdministration: probe('catalogo', 'catalogo', [yes({ items: [] }), no]) },
        boardService: {
            listProjects: probe('bancas', 'bancas', [yes({ projetos: [{ id_projeto: projectId }] }), yes({ projetos: [] })]),
            listMyBoards: probe('minhas-bancas', 'minhas-bancas', [yes({ bancas: [{ id_banca: projectId }] }), yes({ bancas: [] })]),
            listCalendar: probe('calendario', 'calendario', [yes({ apresentacoes: [{ id_banca: projectId }] }), yes({ apresentacoes: [] })]),
        },
        deadlinesService: {
            campaigns: probe('prazos-gestao', 'prazos', [yes([{ id: projectId }]), yes([])]),
            mine: probe('prazos-meus', 'meus-prazos', [yes({ papel: 'aluno', projetos: [{ id: projectId }] }), yes({ papel: 'nenhum', projetos: [] })]),
        },
        auditService: { canQuery: probe('auditoria', 'auditoria', [yes(true), yes(false)]) },
    };
    return { service, services, calls };
}

async function request(options, paths = ['/api/me', '/api/navigation']) {
    const { service, services, calls } = world(options);
    const app = createApp({ config, service, ...services, logger: silent });
    const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const out = { calls: {} };
        for (const target of paths) {
            calls.length = 0;
            const response = await fetch(base + target, { headers: { Authorization: 'Bearer ok' } });
            out[target] = { status: response.status, body: await response.json() };
            out.calls[target] = [...calls];
        }
        return out;
    } finally { await new Promise(resolve => server.close(resolve)); }
}

const shape = menu => menu.map(group => [group.id, group.itens.map(item => item.id)]);
const ids = menu => menu.flatMap(group => group.itens.map(item => item.id));

const PROFILES = [
    ['aluno sem projeto', { funcao: 'aluno' }, [['principal', ['inicio', 'acervo']]]],
    ['aluno com projeto', { funcao: 'aluno', can: ['projeto', 'meus-prazos'] },
        [['principal', ['inicio', 'meu-tca', 'mensagens', 'acervo']], ['acompanhar', ['agenda']]]],
    ['aluno com campanha aberta', { funcao: 'aluno', can: ['campanha-aberta'] }, [['principal', ['inicio', 'inscricoes', 'acervo']]]],
    ['orientador', { funcao: 'professor', can: ['meus-prazos', 'calendario'] },
        [['principal', ['inicio', 'orientandos', 'mensagens', 'acervo']], ['acompanhar', ['agenda']]]],
    ['avaliador', { funcao: 'avaliador', can: ['minhas-bancas', 'calendario'] },
        [['principal', ['inicio', 'minhas-bancas', 'acervo']], ['acompanhar', ['agenda']]]],
    ['coordenação', { funcao: 'admin', can: ['gerencia-campanha', 'prazos', 'bancas', 'catalogo'] },
        [['principal', ['inicio', 'campanhas', 'orientadores', 'projetos', 'comunicados', 'prazos', 'bancas', 'acervo', 'catalogacao']], ['acompanhar', ['relatorios']]]],
    ['secretaria', { funcao: 'admin', can: ['contas'] }, [['principal', ['inicio', 'acervo']], ['administrar', ['contas']]]],
    ['gestão/auditoria', { funcao: 'admin', can: ['auditoria'] }, [['principal', ['inicio', 'acervo']], ['administrar', ['auditoria']]]],
    ['técnico', { funcao: 'admin', can: ['acessos', 'auditoria'] }, [['principal', ['inicio', 'acervo']], ['administrar', ['acessos', 'auditoria']]]],
];

for (const [name, options, expected] of PROFILES) {
    test(`menu (F0-C): ${name} recebe exatamente os itens e a ordem do contrato`, async () => {
        const result = await request(options);
        const me = result['/api/me'];
        const nav = result['/api/navigation'];
        assert.equal(nav.status, 200);
        assert.deepEqual(shape(nav.body.data.menu), expected);
        assert.equal(nav.body.data.menu[0].label, null);
        // Corpo de /api/navigation: os campos de antes, na mesma ordem, e `menu` no fim.
        assert.deepEqual(Object.keys(nav.body.data), ['perfil', 'itens', 'menu']);
        assert.equal(nav.body.data.perfil.funcao, options.funcao);
        // Custo de /api/navigation igual ao de antes: estado, perfil da navegação e as 10 sondas, uma vez cada.
        assert.deepEqual(result.calls['/api/navigation'], ['estado', 'perfil', ...(options.funcao === 'aluno' ? ['projeto'] : []),
            'acessos', 'contas', 'campanhas', 'catalogo', 'bancas', 'minhas-bancas', 'calendario', 'prazos-gestao', 'prazos-meus', 'auditoria']);
        // /api/me idêntico ao de antes: só o perfil, nenhuma sonda, 2 chamadas.
        assert.equal(me.status, 200);
        assert.deepEqual(me.body, { data: { perfil: { id: userId, nome: 'Pessoa Sintética', email: 'p@example.test', funcao: options.funcao } } });
        assert.deepEqual(result.calls['/api/me'], ['perfil', 'estado']);
    });
}

test('menu (F0-C): grupos, rótulos, destinos e ícones seguem o contrato e o sprite', async () => {
    const sprite = readFileSync(path.join(__dirname, '..', 'public', 'metis-icons.svg'), 'utf8');
    const result = await request({ funcao: 'aluno', can: ['projeto', 'calendario', 'meus-prazos', 'minhas-bancas', 'gerencia-campanha', 'prazos',
        'bancas', 'catalogo', 'contas', 'acessos', 'auditoria'] }, ['/api/navigation']);
    const menu = result['/api/navigation'].body.data.menu;
    assert.deepEqual(menu.map(group => [group.id, group.label]), [['principal', null], ['acompanhar', 'Acompanhar'], ['administrar', 'Administração']]);
    const flat = Object.fromEntries(menu.flatMap(group => group.itens).map(item => [item.id, [item.label, item.href]]));
    assert.deepEqual(flat, {
        inicio: ['Início', '/home'], 'meu-tca': ['Meu TCA', '/project'], mensagens: ['Mensagens', '/messages'],
        'minhas-bancas': ['Minhas bancas', '/my-boards'], campanhas: ['Campanhas', '/campaign-admin'], orientadores: ['Orientadores', '/orientadores'], projetos: ['Projetos', '/projects-admin'], comunicados: ['Comunicados', '/comunicados'], prazos: ['Prazos', '/deadline-admin'],
        bancas: ['Bancas', '/board-admin'], acervo: ['Acervo', '/archive'], catalogacao: ['Catalogação', '/archive-admin'],
        agenda: ['Agenda', '/calendar'], relatorios: ['Relatórios', '/reports'], contas: ['Contas', '/accounts'],
        acessos: ['Acessos', '/access-admin'], auditoria: ['Auditoria', '/audit'],
    });
    const every = buildMenu([
        { id: 'student-campaigns', href: '/campaigns' }, { id: 'professor-projects', href: '/teacher' },
    ]).flatMap(group => group.itens).concat(menu.flatMap(group => group.itens));
    for (const item of every) {
        assert.deepEqual(Object.keys(item), ['id', 'label', 'href', 'icon']);
        assert.match(item.href, /^\/(?!\/)[a-z0-9_./#-]+$/i);
        assert.ok(sprite.includes(`id="${item.icon}"`), `ícone ${item.icon} existe no sprite`);
    }
});

test('menu (F0-C): quem acumula funções recebe a soma, sem repetição', async () => {
    const result = await request({ funcao: 'professor', can: ['minhas-bancas', 'bancas', 'calendario', 'meus-prazos', 'gerencia-campanha', 'auditoria'] }, ['/api/navigation']);
    const menu = result['/api/navigation'].body.data.menu;
    assert.deepEqual(shape(menu), [
        ['principal', ['inicio', 'orientandos', 'mensagens', 'minhas-bancas', 'campanhas', 'orientadores', 'projetos', 'comunicados', 'bancas', 'acervo']],
        ['acompanhar', ['agenda', 'relatorios']], ['administrar', ['auditoria']],
    ]);
    assert.equal(new Set(ids(menu)).size, ids(menu).length);
    // Calendário e prazos próprios liberam a mesma Agenda uma vez só; com calendário, o destino é /calendar.
    assert.equal(menu[1].itens[0].href, '/calendar');
});

test('menu (F0-C): só prazos próprios leva a Agenda para /my-deadlines', async () => {
    const result = await request({ funcao: 'professor', can: ['meus-prazos'] }, ['/api/navigation']);
    assert.deepEqual(result['/api/navigation'].body.data.menu[1], { id: 'acompanhar', label: 'Acompanhar',
        itens: [{ id: 'agenda', label: 'Agenda', href: '/my-deadlines', icon: 'calendar-days' }] });
});

test('menu (F0-C): orientador recebe Mensagens (a página lista as conversas dele); avaliador e coordenação sem orientandos não', async () => {
    const result = await request({ funcao: 'professor', can: ['meus-prazos', 'calendario', 'minhas-bancas'] }, ['/api/navigation']);
    const entry = result['/api/navigation'].body.data.menu[0].itens.find(item => item.id === 'mensagens');
    assert.deepEqual(entry, { id: 'mensagens', label: 'Mensagens', href: '/messages', icon: 'message-square' });
    assert.equal(ids(result['/api/navigation'].body.data.menu).includes('servidor'), false);
    for (const options of [{ funcao: 'avaliador', can: ['minhas-bancas'] }, { funcao: 'admin', can: ['gerencia-campanha', 'bancas'] }]) {
        const other = await request(options, ['/api/navigation']);
        assert.equal(ids(other['/api/navigation'].body.data.menu).includes('mensagens'), false, options.funcao);
    }
});

// Para cada área administrativa: tudo o mais disponível, só aquela permissão ausente → item fora.
const ALL = ['gerencia-campanha', 'prazos', 'bancas', 'catalogo', 'contas', 'acessos', 'auditoria', 'minhas-bancas', 'calendario', 'meus-prazos'];
for (const [area, missing, absent] of [
    ['campanhas', ['gerencia-campanha'], ['campanhas', 'orientadores', 'projetos', 'comunicados']],
    ['prazos', ['prazos'], ['prazos']],
    ['bancas', ['bancas'], ['bancas']],
    ['catalogação', ['catalogo'], ['catalogacao']],
    ['relatórios', ['gerencia-campanha', 'catalogo'], ['relatorios', 'campanhas', 'orientadores', 'projetos', 'comunicados', 'catalogacao']],
    ['contas', ['contas'], ['contas']],
    ['acessos', ['acessos'], ['acessos']],
    ['auditoria', ['auditoria'], ['auditoria']],
]) {
    test(`menu (F0-C, negativo): sem a permissão de ${area}, o item não aparece mesmo com os outros serviços disponíveis`, async () => {
        const result = await request({ funcao: 'admin', can: ALL.filter(item => !missing.includes(item)) }, ['/api/navigation']);
        const got = ids(result['/api/navigation'].body.data.menu);
        for (const id of absent) assert.equal(got.includes(id), false, id);
        const full = ids((await request({ funcao: 'admin', can: ALL }, ['/api/navigation']))['/api/navigation'].body.data.menu);
        assert.deepEqual(got, full.filter(id => !absent.includes(id)));
    });
}

const PROBES = [
    ['acessos', 'acessos', 'gestao-acessos', 'acessos'], ['contas', 'contas', 'contas', 'contas'],
    ['campanhas', 'gerencia-campanha', 'campanhas', 'campanhas'], ['catalogo', 'catalogo', 'catalogacao-acervo', 'catalogacao'],
    ['bancas', 'bancas', 'coordenacao-bancas', 'bancas'], ['minhas-bancas', 'minhas-bancas', 'minhas-bancas', 'minhas-bancas'],
    ['calendario', 'calendario', 'calendario', null], ['prazos-gestao', 'prazos', 'prazos', 'prazos'],
    ['auditoria', 'auditoria', 'auditoria', 'auditoria'],
];
for (const [probe, grant, module, id] of PROBES) {
    test(`menu (F0-C, negativo): sonda ${probe} com 403 tira o item; com 503 tira o item e marca ${module}; erro inesperado propaga`, async () => {
        const can = ['gerencia-campanha', 'prazos', 'bancas', 'catalogo', 'contas', 'acessos', 'auditoria', 'minhas-bancas', 'calendario'];
        const target = id || 'agenda';
        assert.ok(ids((await request({ funcao: 'admin', can }, ['/api/navigation']))['/api/navigation'].body.data.menu).includes(target));
        for (const [error, status] of [[new HttpError(403, 'X', 'Negado.'), 403], [new HttpError(404, 'X', 'Ausente.'), 404], [new HttpError(503, 'X', 'Fora.'), 503]]) {
            const result = await request({ funcao: 'admin', can, fail: { [probe]: error } });
            const nav = result['/api/navigation'].body.data;
            assert.equal(result['/api/navigation'].status, 200);
            assert.equal(ids(nav.menu).includes(target), false, `${target} com ${status}`);
            if (status === 503) assert.deepEqual(nav.modulosIndisponiveis, [module]);
            else assert.equal(Object.hasOwn(nav, 'modulosIndisponiveis'), false);
            assert.deepEqual(result['/api/me'].body, { data: { perfil: { id: userId, nome: 'Pessoa Sintética', email: 'p@example.test', funcao: 'admin' } } });
        }
        const broken = await request({ funcao: 'admin', can, fail: { [probe]: new Error('falha inesperada') } });
        assert.equal(broken['/api/navigation'].status, 500);
        assert.equal(Object.hasOwn(broken['/api/navigation'].body, 'data'), false);
        // /api/me não roda sondas: a falha de uma sonda não a afeta (login, verificação e configurações seguem).
        assert.equal(broken['/api/me'].status, 200);
        assert.deepEqual(broken.calls['/api/me'], ['perfil', 'estado']);
    });
}

test('menu (F0-C, negativo): aluno sem projeto não recebe Meu TCA nem Mensagens, e item adulterado não entra', async () => {
    const result = await request({ funcao: 'aluno', can: ['calendario'] }, ['/api/navigation']);
    const me = result['/api/navigation'].body.data;
    assert.equal(me.itens[0].id, 'student-project');
    assert.equal(me.itens[0].enabled, false);
    assert.deepEqual(shape(me.menu), [['principal', ['inicio', 'acervo']], ['acompanhar', ['agenda']]]);
    // A derivação só aceita ids conhecidos com o destino esperado; cartão desabilitado ou estranho não vira menu.
    assert.deepEqual(shape(buildMenu([
        { id: 'student-project', href: '/project' }, { id: 'student-project', href: '/project', enabled: 'true' },
        { id: 'accounts', href: '/painel' }, { id: 'audit', href: '/audit', enabled: false }, { id: 'servidor', href: '/painel' },
        { id: 'access-administration', href: '//evil.example' }, null, 'reports',
    ])), [['principal', ['inicio']]]);
    assert.deepEqual(shape(buildMenu(undefined)), [['principal', ['inicio']]]);
});

const PERFIL = { id: userId, nome: 'Pessoa Sintética', email: 'p@example.test', funcao: 'admin' };
for (const [name, state, meExtra, navExtra] of [
    ['troca de senha pendente', { trocaSenhaPendente: true, mfaPendente: true }, { trocaSenhaPendente: true }, { trocaSenhaPendente: true }],
    ['verificação em duas etapas pendente', { mfaPendente: true }, { mfaPendente: true }, { mfaPendente: true }],
    ['conta indisponível', 'erro', {}, { modulosIndisponiveis: ['conta'] }],
]) {
    test(`menu (F0-C): ${name} — /api/me e /api/navigation respondem como antes, sem menu e sem sondas`, async () => {
        const result = await request({ funcao: 'admin', can: ALL, state });
        assert.equal(result['/api/me'].status, 200);
        assert.deepEqual(result['/api/me'].body, { data: { perfil: PERFIL, ...meExtra } });
        assert.deepEqual(result.calls['/api/me'], ['perfil', 'estado']);
        assert.equal(result['/api/navigation'].status, 200);
        assert.deepEqual(result['/api/navigation'].body, { data: { perfil: PERFIL, itens: [], ...navExtra } });
        assert.deepEqual(result.calls['/api/navigation'], ['estado', 'perfil']);
    });
}

// 113: a mesma listagem leve informa criação; nenhuma sonda adicional.
test('primeira campanha: capacidade libera menu sem campanha existente', async () => {
 const result = await request({ can: ['cria-campanha'] }, ['/api/navigation']);
 assert.ok(ids(result['/api/navigation'].body.data.menu).includes('campanhas'));
 assert.equal(result.calls['/api/navigation'].filter(c => c === 'campanhas').length, 1);
});
test('primeira campanha: ausência de capacidade não libera administração e aluno mantém Inscrições', async () => {
 for (const can of [[], ['campanha-aberta']]) {
  const result = await request({ funcao: 'aluno', can }, ['/api/navigation']);
  const menu = ids(result['/api/navigation'].body.data.menu);
  assert.equal(menu.includes('campanhas'), false);
  assert.equal(menu.includes('inscricoes'), can.length > 0);
 }
});
