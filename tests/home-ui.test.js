'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const script = readFileSync(require('node:path').join(__dirname, '../public/home.js'), 'utf8');
class Element {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.textContent = ''; }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.children.push(child); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, handler) { this.listeners[key] = handler; }
}
async function settle() { for (let i = 0; i < 8; i++) await new Promise(setImmediate); }
async function setup() {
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
    const window = { location: { origin: 'http://local.test' }, addEventListener() {},
        setInterval(fn) { state.poll = fn; }, SgtcaNotifications: { async start() {} },
        supabase: { createClient: () => ({ auth: {
            async getSession() { return { data: { session: state.session } }; },
            onAuthStateChange(fn) { authChanged = fn; }, async signOut() {},
        } }) },
    };
    const context = vm.createContext({ window, document, fetch: async url => {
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
