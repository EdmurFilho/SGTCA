'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const script = readFileSync(require('node:path').join(__dirname, '../public/home.js'), 'utf8');
class Element {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.textContent = ''; this.className = ''; }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.children.push(child); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    addEventListener(key, handler) { this.listeners[key] = handler; }
}
async function settle() { for (let i = 0; i < 8; i++) await new Promise(setImmediate); }
// Dentro da moldura: window.metis traz o cliente da <metis-shell> e a promessa `pronto` com `perfil` e `itens`.
async function setup({ metis = 'ok' } = {}) {
    const nodes = Object.fromEntries(['access-grid', 'user-name', 'welcome', 'error', 'logout'].map(id => [id, new Element()]));
    const state = { session: { access_token: 'one', user: { id: 'student' } }, items: [
        { label: 'Meu TCA', description: 'Disponível após inscrição', enabled: false, state: 'locked', href: '/project' },
        { label: 'Acervo', href: '/archive' },
        { label: 'Inscrições', href: '/campaigns' },
    ], status: 200 };
    let authChanged;
    const document = new Element();
    document.visibilityState = 'visible';
    document.getElementById = id => nodes[id];
    document.createElement = tag => new Element(tag);
    state.requests = []; state.clientsCreated = 0; state.notificationsClient = null; state.profileMenu = 0;
    const cliente = { auth: {
        async getSession() { return { data: { session: state.session } }; },
        onAuthStateChange(fn) { authChanged = fn; }, async signOut() {},
    } };
    const window = { location: { origin: 'http://local.test' }, addEventListener() {},
        setInterval(fn) { state.poll = fn; }, SgtcaNotifications: { async start(client) { state.notificationsClient = client; } },
        SgtcaProfileMenu: { mount() { state.profileMenu++; } },
        supabase: { createClient: () => { state.clientsCreated++; return cliente; } },
    };
    if (metis === 'ok') window.metis = { pronto: Promise.resolve({ perfil: { nome: 'Aluno Teste' }, menu: [], itens: state.items }), cliente };
    if (metis === 'falha') { const pronto = Promise.reject(new Error('menu')); pronto.catch(() => {}); window.metis = { pronto, cliente }; }
    if (metis === 'sem-cliente') { const pronto = Promise.reject(new Error('config')); pronto.catch(() => {}); window.metis = { pronto, cliente: null }; }
    const context = vm.createContext({ window, document, fetch: async url => {
        state.requests.push(url);
        if (url.endsWith('/api/config')) return { ok: true, json: async () => ({}) };
        if (state.wait) await state.wait;
        return { ok: state.status === 200, json: async () => ({ data: { perfil: { nome: 'Aluno Teste' }, itens: state.items } }) };
    } });
    vm.runInContext(script, context);
    await settle();
    return { nodes, state, window, document, authChanged: event => authChanged(event) };
}
test('Meu TCA bloqueado é um cartão sem link e Acervo continua acessível', async () => {
    const { nodes } = await setup();
    const cards = nodes['access-grid'].children;
    assert.equal(cards.length, 3);
    assert.equal(cards[0].tag, 'article');
    assert.equal(cards[0].href, undefined);
    assert.equal(cards[0].attributes['aria-disabled'], 'true');
    assert.match(cards[0].children[1].textContent, /Aguardando inscrição/);
    assert.equal(cards[1].href, '/archive');
});
test('atualização troca bloqueio por link e remove Inscrições quando servidor encerra campanha', async () => {
    const app = await setup();
    app.state.items = [{ label: 'Meu TCA', enabled: true, href: '/project' }, { label: 'Acervo', href: '/archive' }];
    await app.state.poll(); await settle();
    assert.equal(app.nodes['access-grid'].children.length, 2);
    assert.equal(app.nodes['access-grid'].children[0].href, '/project');
});
test('resposta atrasada de outra sessão e falha de atualização não deixam acessos antigos', async () => {
    const app = await setup();
    let release;
    app.state.wait = new Promise(resolve => { release = resolve; });
    app.state.poll(); await settle();
    app.state.session = { access_token: 'two', user: { id: 'other' } };
    release(); await settle();
    assert.equal(app.nodes['access-grid'].children.length, 0);
    app.state.wait = null; app.state.status = 503;
    app.state.poll(); await settle();
    assert.match(app.nodes.error.textContent, /Não foi possível/);
});
test('saída limpa acessos imediatamente; endereços externos não viram cartões', async () => {
    const app = await setup();
    app.state.items = [{ label: '<script>teste</script>', href: '/archive' }, { label: 'Externo', href: '//outside.test' }, { label: 'Script', href: 'javascript:alert(1)' }];
    app.state.poll(); await settle();
    assert.equal(app.nodes['access-grid'].children.length, 1);
    assert.equal(app.nodes['access-grid'].children[0].children[0].children[0].textContent, '<script>teste</script>');
    app.authChanged('SIGNED_OUT');
    assert.equal(app.nodes['access-grid'].children.length, 0);
    assert.equal(app.window.location.href, '/');
});
test('na moldura: usa o cliente e a primeira resposta de window.metis; não cria cliente nem menu de perfil', async () => {
    const app = await setup();
    assert.equal(app.state.clientsCreated, 0, 'não cria um segundo cliente Supabase');
    assert.deepEqual(app.state.requests, [], 'nem /api/config nem /api/navigation na abertura: a moldura já consultou');
    assert.equal(app.state.notificationsClient, app.window.metis.cliente, 'o painel de avisos usa o cliente da moldura');
    assert.equal(app.state.profileMenu, 0, 'menu da conta e Sair são da moldura');
    assert.equal(app.nodes.welcome.textContent, 'Olá, Aluno');
    assert.equal(app.nodes['access-grid'].children[1].className, 'card card__body access-card');
    assert.equal(app.nodes['access-grid'].children[0].children[1].className, 'chip chip--warn', 'bloqueio é estado com ponto + palavra');
    await app.state.poll(); await settle();
    assert.deepEqual(app.state.requests, ['http://local.test/api/navigation'], 'as atualizações seguem consultando /api/navigation');
});
test('na moldura com menu indisponível: a página consulta por conta própria; sem cliente, mostra erro', async () => {
    const app = await setup({ metis: 'falha' });
    assert.deepEqual(app.state.requests, ['http://local.test/api/navigation']);
    assert.equal(app.nodes['access-grid'].children.length, 3);
    const semCliente = await setup({ metis: 'sem-cliente' });
    assert.match(semCliente.nodes.error.textContent, /Não foi possível carregar a configuração/);
    assert.equal(semCliente.state.clientsCreated, 0);
    const semMoldura = await setup({ metis: null });
    assert.match(semMoldura.nodes.error.textContent, /Não foi possível carregar a página/);
});
test('sem áreas liberadas: estado vazio com marca, título e orientação', async () => {
    const app = await setup();
    app.state.items = [];
    await app.state.poll(); await settle();
    const [vazio] = app.nodes['access-grid'].children;
    assert.equal(vazio.className, 'card empty');
    assert.equal(vazio.children[1].textContent, 'Nenhuma área liberada ainda');
    assert.match(vazio.children[2].textContent, /coordenação/);
});
