'use strict';
// F2-C: campanha em abas (coordenacao_campanhas.html + public/campaign-tabs.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('coordenacao_campanhas.html', 'utf8');
const script = fs.readFileSync('public/campaign-tabs.js', 'utf8');
const KEYS = ['inscricoes', 'orientadores', 'turmas', 'producao'];
// Cada id que os scripts e testes usam, na aba onde deve estar agora.
const ONDE = {
    inscricoes: ['link-abertura', 'configuration-form', 'enrollment-list', 'advisor-changes-list', 'archives-list'],
    orientadores: ['offer-form', 'offer-list', 'offer-professor-picker'],
    turmas: ['eligibility-form', 'eligibility-list', 'catalog-form', 'catalog-summary', 'catalog-cycle-picker'],
    producao: ['production-error', 'production', 'production-form', 'production-exception-form', 'checklist-form', 'checklist-list']
};

function painel(key) {
    const i = html.indexOf(`id="camp-painel-${key}"`);
    assert.ok(i > 0, key);
    const next = KEYS[KEYS.indexOf(key) + 1];
    return html.slice(i, next ? html.indexOf(`id="camp-painel-${next}"`) : html.indexOf('id="intervention-dialog"'));
}

test('documento: tablist acessível com 4 abas ligadas aos painéis', () => {
    assert.match(html, /role="tablist" aria-label="Áreas da campanha"/);
    for (const [n, key] of KEYS.entries()) {
        assert.match(html, new RegExp(`<button class="tab" type="button" role="tab" id="camp-aba-${key}" aria-controls="camp-painel-${key}" aria-selected="${n === 0}"`), key);
        assert.match(html, new RegExp(`id="camp-painel-${key}"[^>]*role="tabpanel" aria-labelledby="camp-aba-${key}" tabindex="0"`), key);
        assert.equal(/id="camp-painel-[a-z]+"[^>]*\shidden/.test(painel(key).slice(0, 220)), n !== 0, `só a primeira aba visível: ${key}`);
    }
    assert.deepEqual([...html.matchAll(/role="tab" id="camp-aba-([a-z]+)"[^>]*>([^<]+)</g)].map(m => m[2]), ['Inscrições', 'Orientadores', 'Turmas', 'Produção']);
    assert.ok(!/<nav class="tabs"/.test(html), 'a navegação por âncoras antiga saiu');
});
test('documento: cada id de que o script depende existe uma vez, na aba certa', () => {
    for (const [key, ids] of Object.entries(ONDE)) {
        for (const id of ids) {
            assert.equal(html.split(`id="${id}"`).length - 1, 1, `${id} aparece uma vez`);
            assert.ok(painel(key).includes(`id="${id}"`), `${id} está na aba ${key}`);
        }
    }
    for (const name of ['state', 'opensAt', 'closesAt', 'classId', 'professorDisplayName', 'stageId', 'capacity', 'confirmCount', 'justification', 'kind', 'texto']) assert.ok(html.includes(`name="${name}"`), name);
});
test('documento: link da Abertura ao vivo na aba Inscrições e sem script embutido nem on*=', () => {
    assert.match(painel('inscricoes'), /<a class="btn" href="\/campaign-live" id="link-abertura">/);
    assert.equal(html.split('href="/campaign-live"').length - 1, 1);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)|\son[a-z]+=/);
    assert.ok(html.indexOf('/assets/campaign-tabs.js') > 0);
    assert.ok(painel('producao').includes('id="production-wait"'));
    assert.ok(html.indexOf('id="production-error"') < html.indexOf('id="production"'));
});
test('servidor lista o script novo como arquivo público', () => {
    assert.ok(fs.readFileSync('src/app.js', 'utf8').includes("'campaign-tabs.js'"));
});

class Node {
    constructor() { this.attributes = {}; this.listeners = {}; this.hidden = false; this.focused = 0; }
    setAttribute(k, v) { this.attributes[k] = String(v); } getAttribute(k) { return this.attributes[k]; }
    addEventListener(k, f) { this.listeners[k] = f; }
    focus() { this.focused++; } scrollIntoView() { this.scrolled = true; }
    key(key) { const e = { key, prevented: false, preventDefault() { this.prevented = true; } }; this.listeners.keydown(e); return e; }
}
function setup(hash = '') {
    const nodes = {};
    for (const k of KEYS) { nodes['camp-aba-' + k] = new Node(); nodes['camp-painel-' + k] = new Node(); }
    for (const id of ['offers', 'catalog', 'production']) nodes[id] = new Node();
    const log = { push: [], replace: [] }, win = { listeners: {} };
    win.location = { pathname: '/campaign-admin', search: '?campanha=c1', hash };
    win.history = { pushState: (a, b, u) => log.push.push(u), replaceState: (a, b, u) => log.replace.push(u) };
    win.addEventListener = (n, f) => { win.listeners[n] = f; };
    vm.runInContext(script, vm.createContext({ window: win, document: { getElementById: id => nodes[id] || null }, setTimeout: () => 0 }));
    const sel = () => KEYS.map(k => nodes['camp-aba-' + k].getAttribute('aria-selected') === 'true' ? k : null).filter(Boolean);
    return { nodes, log, win, sel, tab: k => nodes['camp-aba-' + k], panel: k => nodes['camp-painel-' + k] };
}

test('sem hash abre Inscrições; um painel visível, um tab com tabindex 0, sem alterar a URL', () => {
    const t = setup();
    assert.deepEqual(t.sel(), ['inscricoes']);
    assert.deepEqual(KEYS.map(k => t.panel(k).hidden), [false, true, true, true]);
    assert.deepEqual(KEYS.map(k => t.tab(k).getAttribute('tabindex')), ['0', '-1', '-1', '-1']);
    assert.equal(t.log.push.length + t.log.replace.length, 0);
});
test('o hash escolhe a aba ao carregar (recarregar volta para ela)', () => {
    assert.deepEqual(setup('#turmas').sel(), ['turmas']);
    assert.deepEqual(setup('#producao').sel(), ['producao']);
    assert.deepEqual(setup('#qualquer-coisa').sel(), ['inscricoes']);
});
test('clique troca a aba e empilha uma entrada no histórico, mantendo ?campanha=', () => {
    const t = setup();
    t.tab('turmas').listeners.click();
    assert.deepEqual(t.sel(), ['turmas']);
    assert.equal(t.panel('turmas').hidden, false); assert.equal(t.panel('inscricoes').hidden, true);
    assert.deepEqual(t.log.push, ['/campaign-admin?campanha=c1#turmas']);
});
test('setas, Home e End movem o foco e a seleção, com volta circular; sem empilhar histórico', () => {
    const t = setup();
    assert.equal(t.tab('inscricoes').key('ArrowRight').prevented, true);
    assert.deepEqual(t.sel(), ['orientadores']); assert.equal(t.tab('orientadores').focused, 1);
    t.tab('orientadores').key('ArrowLeft'); t.tab('inscricoes').key('ArrowLeft');
    assert.deepEqual(t.sel(), ['producao']);
    t.tab('producao').key('ArrowRight'); assert.deepEqual(t.sel(), ['inscricoes']);
    t.tab('inscricoes').key('End'); assert.deepEqual(t.sel(), ['producao']);
    t.tab('producao').key('Home'); assert.deepEqual(t.sel(), ['inscricoes']);
    assert.equal(t.tab('inscricoes').key('Tab').prevented, false);
    assert.equal(t.log.push.length, 0); assert.ok(t.log.replace.length >= 5);
});
test('Voltar/Avançar (hashchange e popstate) seguem o hash', () => {
    const t = setup('#orientadores');
    t.win.location.hash = '#producao'; t.win.listeners.popstate();
    assert.deepEqual(t.sel(), ['producao']);
    t.win.location.hash = '#inscricoes'; t.win.listeners.hashchange();
    assert.deepEqual(t.sel(), ['inscricoes']);
});
test('links antigos (#offers, #catalog, #production) abrem a aba nova, rolam até a seção e trocam o hash', () => {
    for (const [old, key] of [['offers', 'orientadores'], ['catalog', 'turmas'], ['production', 'producao']]) {
        const t = setup('#' + old);
        assert.deepEqual(t.sel(), [key], old);
        assert.equal(t.nodes[old].scrolled, true, old);
        assert.deepEqual(t.log.replace, [`/campaign-admin?campanha=c1#${key}`], old);
    }
});
