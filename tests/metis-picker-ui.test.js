'use strict';
// F2-A: componente .picker (public/metis-picker.js) num DOM falso mínimo: teclado completo, busca com atraso e
// cancelamento da anterior, estados (carregando, vazio, erro, dica), valor no campo oculto, chip com Remover.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Text { constructor(t) { this.nodeType = 3; this.textContent = t; this.parentNode = null; } }
class El {
    constructor(doc, tag) { this.ownerDocument = doc; this.tagName = tag.toUpperCase(); this.nodeType = 1; this.children = []; this.attrs = {}; this.listeners = {}; this.hidden = false; this.disabled = false; this.value = ''; this.className = ''; this.parentNode = null; this._text = ''; }
    get id() { return this.attrs.id || ''; } set id(v) { this.attrs.id = v; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) { this.children = []; this._text = String(v); }
    _adopt(n) { if (n.parentNode) n.parentNode.children = n.parentNode.children.filter(c => c !== n); n.parentNode = this; return n; }
    append(...n) { for (const x of n) this.children.push(this._adopt(x)); }
    insertBefore(n, ref) { this._adopt(n); const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, n); }
    replaceChildren(...n) { for (const c of this.children) c.parentNode = null; this.children = []; this._text = ''; this.append(...n); }
    setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; } removeAttribute(k) { delete this.attrs[k]; } hasAttribute(k) { return k in this.attrs; }
    addEventListener(n, h) { (this.listeners[n] ||= []).push(h); }
    dispatchEvent(e) { e.target ||= this; let n = this; while (n) { for (const h of n.listeners?.[e.type] || []) h(e); if (!e.bubbles) break; n = n.parentNode; } return true; }
    focus() { const prev = this.ownerDocument.activeElement; this.ownerDocument.activeElement = this; if (prev && prev !== this) prev.dispatchEvent({ type: 'focusout', bubbles: true, relatedTarget: this }); }
    contains(n) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
    closest(sel) { let n = this; while (n) { if (n.tagName === sel.toUpperCase()) return n; n = n.parentNode; } return null; }
    all() { return this.children.flatMap(c => c.nodeType === 1 ? [c, ...c.all()] : []); }
    querySelector(sel) { return this.all().find(n => n.tagName === sel.toUpperCase()) || null; }
    byClass(c) { return this.all().filter(n => n.className.split(' ').includes(c)); }
}
const source = fs.readFileSync('public/metis-picker.js', 'utf8');

function setup(opts = {}) {
    const doc = { activeElement: null };
    doc.createElement = t => new El(doc, t); doc.createTextNode = t => new Text(t);
    const form = new El(doc, 'form'), root = new El(doc, 'div'), group = new El(doc, 'div'), input = new El(doc, 'input'), list = new El(doc, 'div'), hidden = new El(doc, 'input');
    root.className = 'picker'; group.className = 'input-group'; list.className = 'picker__list'; input.setAttribute('aria-controls', 'prof-lista'); hidden.id = 'professorId'; hidden.type = 'hidden';
    group.append(input); root.append(group, list, hidden); form.append(root);
    const calls = []; const pending = [];
    const search = opts.search || ((q, { signal }) => { calls.push({ q, signal }); return new Promise((resolve, reject) => pending.push({ q, signal, resolve, reject })); });
    const context = vm.createContext({ window: {}, document: doc, setTimeout, clearTimeout, AbortController, Event: class { constructor(type, o = {}) { this.type = type; this.bubbles = !!o.bubbles; } } });
    context.window.Event = context.Event;
    vm.runInContext(source, context);
    const changes = []; hidden.addEventListener('change', () => changes.push(hidden.value));
    const chosen = [];
    const api = context.window.MetisPicker.attach(root, { input, list, hidden, group, delay: 5, label: 'Professor', search, onSelect: i => chosen.push(i), ...opts.options });
    const type = async text => { input.value = text; input.dispatchEvent({ type: 'input' }); };
    const key = k => { const e = { type: 'keydown', key: k, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} }; input.dispatchEvent(e); return e; };
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const opts2 = () => list.children[0]?.children || [];
    return { doc, form, root, group, input, list, hidden, api, calls, pending, type, key, wait, changes, chosen, opts: opts2, chip: () => root.byClass('picker__chip')[0] };
}
const DATA = { itens: [{ id: 'id-1', rotulo: 'Hélder Matos', detalhe: 'he***@escola.example' }, { id: 'id-2', rotulo: 'Helena Brandão', detalhe: null }, { id: 'id-3', rotulo: 'Rachel Duarte', detalhe: 'ra***@escola.example' }], mais: false };

test('marcação ARIA: combobox fechado, listbox ligado por aria-controls, região de status', () => {
    const p = setup();
    assert.equal(p.input.getAttribute('aria-expanded'), 'false');
    assert.equal(p.input.getAttribute('aria-autocomplete'), 'list');
    assert.equal(p.input.getAttribute('aria-controls'), 'prof-lista');
    assert.equal(p.list.hidden, true);
    assert.ok(p.root.all().some(n => n.getAttribute('role') === 'status'));
});

test('busca espera o fim da digitação, cancela a anterior em voo e só a última resposta aparece', async () => {
    const p = setup();
    await p.type('h'); await p.type('he'); await p.type('hel'); await p.wait(20);
    assert.deepEqual(p.calls.map(c => c.q), ['hel'], 'uma só busca depois do atraso');
    assert.equal(p.list.hidden, false); assert.equal(p.list.children[0].getAttribute('aria-busy'), 'true', 'carregando');
    assert.equal(p.list.byClass('skel').length, 2);
    await p.type('hele'); await p.wait(20);
    assert.equal(p.calls.length, 2); assert.equal(p.calls[0].signal.aborted, true, 'a busca anterior foi cancelada');
    p.pending[0].resolve({ itens: [{ id: 'velho', rotulo: 'Resposta velha' }], mais: false }); await p.wait(1);
    assert.equal(p.opts().length, 0, 'resposta velha ignorada');
    p.pending[1].resolve(DATA); await p.wait(1);
    assert.equal(p.opts().length, 3);
    assert.equal(p.input.getAttribute('aria-expanded'), 'true');
    assert.equal(p.input.getAttribute('aria-activedescendant'), 'prof-lista-op0');
    assert.match(p.root.all().find(n => n.getAttribute('role') === 'status').textContent, /3 resultados/);
});

test('teclado: setas, Home, End, Enter escolhe; o id vai para o campo oculto e vira chip; Remover limpa', async () => {
    const p = setup();
    await p.type('hel'); await p.wait(20); p.pending[0].resolve(DATA); await p.wait(1);
    const sel = () => p.opts().map(o => o.getAttribute('aria-selected'));
    p.key('ArrowDown'); assert.deepEqual(sel(), ['false', 'true', 'false']);
    p.key('ArrowDown'); p.key('ArrowDown'); assert.deepEqual(sel(), ['false', 'false', 'true'], 'para no último');
    p.key('Home'); assert.equal(p.input.getAttribute('aria-activedescendant'), 'prof-lista-op0');
    p.key('End'); assert.equal(p.input.getAttribute('aria-activedescendant'), 'prof-lista-op2');
    p.key('ArrowUp'); assert.equal(p.input.getAttribute('aria-activedescendant'), 'prof-lista-op1');
    const enter = p.key('Enter');
    assert.equal(enter.prevented, true, 'Enter não envia o formulário');
    assert.equal(p.hidden.value, 'id-2'); assert.deepEqual(p.changes, ['id-2']); assert.equal(p.chosen[0].rotulo, 'Helena Brandão');
    assert.equal(p.list.hidden, true); assert.equal(p.input.getAttribute('aria-expanded'), 'false');
    assert.equal(p.chip().hidden, false); assert.equal(p.group.hidden, true);
    assert.match(p.chip().textContent, /Helena Brandão/);
    const remove = p.chip().querySelector('button');
    assert.equal(remove.getAttribute('aria-label'), 'Remover Helena Brandão de Professor');
    assert.equal(p.doc.activeElement, remove, 'o foco vai para o chip');
    remove.dispatchEvent({ type: 'click' });
    assert.equal(p.hidden.value, ''); assert.equal(p.chip().hidden, true); assert.equal(p.group.hidden, false);
    assert.equal(p.doc.activeElement, p.input); assert.deepEqual(p.changes, ['id-2', '']);
});

test('Esc fecha a lista e cancela a busca; o segundo Esc apaga o texto; Tab fecha', async () => {
    const p = setup();
    await p.type('hel'); await p.wait(20);
    const esc = p.key('Escape'); assert.equal(esc.prevented, true);
    assert.equal(p.list.hidden, true); assert.equal(p.calls[0].signal.aborted, true);
    p.pending[0].resolve(DATA); await p.wait(1); assert.equal(p.list.hidden, true, 'resposta cancelada não reabre');
    assert.equal(p.input.value, 'hel'); p.key('Escape'); assert.equal(p.input.value, '');
    await p.type('hel'); await p.wait(20); p.pending[1].resolve(DATA); await p.wait(1);
    p.key('Tab'); assert.equal(p.list.hidden, true); assert.equal(p.hidden.value, '', 'Tab não escolhe nada');
});

test('clique escolhe; texto da API entra como texto e o trecho buscado sai em negrito sem acento', async () => {
    const p = setup();
    await p.type('HEL'); await p.wait(20);
    p.pending[0].resolve({ itens: [{ id: 'x', rotulo: '<img src=x onerror=alert(1)>', detalhe: '<b>d</b>' }, DATA.itens[0]], mais: true }); await p.wait(1);
    const first = p.opts()[0];
    assert.ok(!first.all().some(n => n.tagName === 'IMG'), 'nada vira HTML');
    assert.match(first.textContent, /<img src=x/);
    const bold = p.opts()[1].all().find(n => n.tagName === 'B');
    assert.equal(bold.textContent, 'Hél');
    assert.ok(p.list.byClass('picker__more').some(n => /Continue digitando/.test(n.textContent)), 'avisa que há mais');
    p.opts()[1].dispatchEvent({ type: 'click' });
    assert.equal(p.hidden.value, 'id-1');
});

test('estados: dica abaixo do mínimo sem buscar, vazio em frase, erro em frase sem quebrar', async () => {
    const p = setup();
    await p.type('h'); await p.wait(20);
    assert.equal(p.calls.length, 0); assert.match(p.list.textContent, /pelo menos 2 letras/);
    await p.type('zz'); await p.wait(20); p.pending[0].resolve({ itens: [], mais: false }); await p.wait(1);
    assert.match(p.list.textContent, /Nada encontrado com “zz”/);
    await p.type('zzz'); await p.wait(20); p.pending[1].reject(new Error('Sua conta não pode fazer esta busca.')); await p.wait(1);
    assert.equal(p.list.byClass('picker__msg--erro')[0].textContent, 'Sua conta não pode fazer esta busca.');
    assert.equal(p.hidden.value, '');
    await p.type('zzzz'); await p.wait(20); p.pending[2].resolve({ nada: true }); await p.wait(1);
    assert.match(p.list.textContent, /indisponível/);
});

test('pré-preenchimento silencioso, reinício do formulário limpa; mínimo 0 busca ao focar', async () => {
    const p = setup();
    p.api.set({ id: 'ciclo-1', rotulo: 'Ciclo 2026', detalhe: '2026' });
    assert.equal(p.hidden.value, 'ciclo-1'); assert.deepEqual(p.chosen, [], 'set não dispara a escolha'); assert.equal(p.chip().hidden, false);
    assert.deepEqual(JSON.parse(JSON.stringify(p.api.item())), { id: 'ciclo-1', rotulo: 'Ciclo 2026', detalhe: '2026' });
    p.form.dispatchEvent({ type: 'reset' }); await p.wait(1);
    assert.equal(p.hidden.value, ''); assert.equal(p.chip().hidden, true);
    const q = setup({ options: { minChars: 0, avatar: false } });
    q.input.dispatchEvent({ type: 'focus' }); await q.wait(1);
    assert.deepEqual(q.calls.map(c => c.q), [''], 'lista curta abre ao focar');
    q.pending[0].resolve(DATA); await q.wait(1);
    assert.ok(!q.opts()[0].all().some(n => n.className === 'avatar'), 'sem avatar para turma/etapa');
});
