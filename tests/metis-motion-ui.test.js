'use strict';
// F4-G: passagem da Trilha e números que contam (public/metis-motion.js), contra um DOM falso.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const script = readFileSync(path.join(__dirname, '../public/metis-motion.js'), 'utf8');
const css = readFileSync(path.join(__dirname, '../public/metis.css'), 'utf8');

class Node {
    constructor() { this.children = []; this.textContent = ''; this.attributes = {}; this.className = ''; this.style = {}; this.classList = { add: c => { this.className += ` ${c}`; }, remove: c => { this.className = this.className.replace(c, '').trim(); } }; }
    append(c) { this.children.push(c); c.pai = this; }
    setAttribute(k, v) { this.attributes[k] = v; }
    remove() { this.pai.children = this.pai.children.filter(x => x !== this); }
}
function setup({ reduzir = false, storage = new Map(), semStorage = false } = {}) {
    const frames = [];
    const sessionStorage = semStorage ? { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); } }
        : { getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, v) };
    const window = { sessionStorage, matchMedia: () => ({ matches: reduzir }), getComputedStyle: () => ({ color: 'rgb(0,0,0)' }) };
    const ctx = vm.createContext({ window, document: { createElement: () => new Node() }, performance: { now: () => 0 },
        requestAnimationFrame: f => frames.push(f) });
    vm.runInContext(script, ctx);
    return { M: window.MetisMotion, frames };
}

test('passagem: só diz a etapa anterior quando a etapa mudou na sessão', () => {
    const storage = new Map();
    const { M } = setup({ storage });
    assert.equal(M.passagem('p1', 'producao'), null, 'primeira vez: nada a mostrar');
    assert.equal(M.passagem('p1', 'producao'), null, 'recarregar não anima');
    assert.equal(M.passagem('p1', 'banca'), 'producao', 'mudou: passagem de producao');
    assert.equal(M.passagem('p1', 'banca'), null);
    assert.equal(M.passagem('p2', 'banca'), null, 'cada projeto tem a sua última etapa');
});
test('passagem: sessionStorage bloqueado não quebra nem anima; movimento reduzido guarda mas não anima', () => {
    assert.equal(setup({ semStorage: true }).M.passagem('p1', 'banca'), null);
    const storage = new Map();
    const { M } = setup({ reduzir: true, storage });
    M.passagem('p1', 'producao');
    assert.equal(M.passagem('p1', 'banca'), null);
});
test('contar: o valor final fica no DOM e o número vivo é aria-hidden e some no fim', () => {
    const { M, frames } = setup();
    const no = new Node(); no.textContent = '61';
    M.contar(no);
    assert.equal(no.textContent, '61', 'valor final intacto');
    const vivo = no.children[0];
    assert.equal(vivo.attributes['aria-hidden'], 'true');
    frames.shift()(280);
    assert.ok(Number(vivo.textContent) > 0 && Number(vivo.textContent) < 61);
    frames.shift()(600);
    assert.equal(no.children.length, 0);
    assert.equal(no.textContent, '61');
});
test('contar: decimais e sufixo; texto que não é número e movimento reduzido ficam como estão', () => {
    const { M, frames } = setup();
    const d = new Node(); d.textContent = '4,5 dias'; M.contar(d);
    frames.shift()(600);
    assert.equal(d.children.length, 0);
    const t = new Node(); t.textContent = 'sem dado'; M.contar(t); assert.equal(t.children.length, 0);
    const um = new Node(); um.textContent = '1'; M.contar(um); assert.equal(um.children.length, 0);
    const r = setup({ reduzir: true }); const n = new Node(); n.textContent = '61'; r.M.contar(n);
    assert.equal(n.children.length, 0); assert.equal(r.frames.length, 0);
});
test('CSS: movimento só com no-preference, só transform e opacity, curto', () => {
    const bloco = css.slice(css.indexOf('F4-G: passagem'), css.indexOf('@keyframes trilha-sobe'));
    assert.match(bloco, /prefers-reduced-motion: no-preference/);
    assert.match(bloco, /trilha-passa 360ms/);
    for (const k of bloco.match(/@keyframes [^{]+\{ from \{[^}]*\}/g)) assert.doesNotMatch(k, /width|height|margin|top|left|background/);
});
