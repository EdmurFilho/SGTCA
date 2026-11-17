'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const guard = readFileSync(join(__dirname, '..', 'public', 'login-guard.js'), 'utf8');
const login = readFileSync(join(__dirname, '..', 'public', 'login.js'), 'utf8');

class Element {
    constructor() {
        this.disabled = true;
        this.listeners = {};
        this.style = {};
        this.className = '';
        this.classList = { toggle() {}, add() {}, remove() {} };
    }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    setAttribute() {}
    focus() {}
    select() {}
}

test('login permanece bloqueado no HTML e só habilita envio após instalar os handlers', async () => {
    const ids = ['login-form', 'email-input', 'password-input', 'email-field', 'password-field', 'submit-btn', 'alert-box', 'alert-message', 'alert-icon', 'toggle-password-btn', 'toggle-password-text', 'submit-label'];
    const nodes = Object.fromEntries(ids.map((id) => [id, new Element()]));
    const auth = {
        async getSession() { return { data: { session: null } }; },
        async signInWithPassword() { return { data: {}, error: null }; },
        async signOut() {},
    };
    const window = {
        location: { protocol: 'http:', origin: 'http://local.test', href: '' },
        supabase: { createClient() { return { auth }; } },
    };
    const context = vm.createContext({
        window,
        document: { getElementById(id) { return nodes[id]; } },
        fetch: async () => ({ ok: true, json: async () => ({ supabaseUrl: 'http://local.test', supabaseAnon: 'synthetic' }) }),
        console: { error() {} },
    });

    assert.equal(nodes['submit-btn'].disabled, true);
    vm.runInContext(guard, context, { filename: 'public/login-guard.js' });
    vm.runInContext(login, context, { filename: 'public/login.js' });

    assert.equal(window.sgtcaLoginReady, true);
    assert.equal(nodes['submit-btn'].disabled, false);
    assert.equal(nodes['login-form'].listeners.submit.length, 2);
});
