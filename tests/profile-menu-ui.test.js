'use strict';
// Menu de perfil (13/11/2026): iniciais, itens da página + Configurações + Sair, links só internos, Esc fecha.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.hidden = false; this.textContent = ''; this.className = ''; this.classList = { add: c => { this.className += ` ${c}`; } }; }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k]; }
    append(...c) { for (const x of c) { x.parent = this; this.children.push(x); } }
    replaceChildren() { this.children = []; }
    addEventListener(n, f) { this.listeners[n] = f; }
    contains(x) { for (let n = x; n; n = n.parent) if (n === this) return true; return false; }
    focus() { ctx.document.activeElement = this; }
    querySelectorAll(sel) { const cls = sel.slice(1); const out = []; const walk = n => { for (const c of n.children) { if (` ${c.className} `.includes(` ${cls} `)) out.push(c); walk(c); } }; walk(this); return out; }
}
const docListeners = {};
const ctx = vm.createContext({ document: { createElement: t => new Node(t), addEventListener: (n, f) => { docListeners[n] = f; }, activeElement: null }, window: { location: { href: '/home' } } });
vm.runInContext(fs.readFileSync('public/profile-menu.js', 'utf8'), ctx);
const menu = ctx.window.SgtcaProfileMenu;

test('menu de perfil: iniciais e itens (página + Configurações + Sair); links externos ignorados', async () => {
    assert.equal(menu.initials('Maria da Silva Souza'), 'MS');
    assert.equal(menu.initials('Ana'), 'AN');
    assert.equal(menu.initials('', 'zeca@example.test'), 'Z');
    const root = new Node('div');
    let saiu = 0;
    menu.mount(root, { nome: 'Aluno Teste', email: 'aluno@example.test', onLogout: async () => { saiu++; },
        itens: [{ label: 'Meus TCAs no acervo', href: '/my-published' }, { label: 'Fora', href: 'https://exemplo.test' }, { label: 'Fora 2', href: '//x.test' }] });
    const [button, dropdown] = root.children;
    assert.equal(button.children[0].textContent, 'AT');
    assert.equal(dropdown.hidden, true);
    const items = dropdown.querySelectorAll('.sgtca-profile-item');
    assert.deepEqual(items.map(i => i.textContent), ['Meus TCAs no acervo', 'Configurações', 'Sair']);
    assert.equal(items[1].href, '/settings');
    button.listeners.click();
    assert.equal(dropdown.hidden, false); assert.equal(button.getAttribute('aria-expanded'), 'true');
    root.listeners.keydown({ key: 'Escape', preventDefault() {} });
    assert.equal(dropdown.hidden, true);
    button.listeners.click();
    docListeners.click({ target: new Node('div') });
    assert.equal(dropdown.hidden, true, 'clique fora fecha');
    await items[2].listeners.click();
    assert.equal(saiu, 1); assert.equal(ctx.window.location.href, '/');
});
