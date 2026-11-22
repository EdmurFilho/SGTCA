'use strict';
// F2-B: tela do assistente de nova campanha (coordenacao_nova_campanha.html + public/campaign-wizard.js).
// Regras puras testadas direto; o fluxo roda o script contra um DOM falso mínimo (sem dependência nova).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('coordenacao_nova_campanha.html', 'utf8');
const script = fs.readFileSync('public/campaign-wizard.js', 'utf8');
const { rules } = require('../public/campaign-wizard.js');

test('documento: moldura, metis.css, seletor, sem script embutido nem on*=, sem "SGTCA" visível; ids que o script usa existem', () => {
    assert.match(html, /<metis-shell atual="campanhas" trilha="Campanhas \/ Nova campanha">/);
    assert.match(html, /href="\/assets\/metis\.css"/);
    assert.doesNotMatch(html, /<script(?![^>]*src=)/i);
    assert.doesNotMatch(html, /\son[a-z]+=/i);
    assert.doesNotMatch(html, /style="/);
    assert.doesNotMatch(html, /SGTCA/);
    for (const src of ['/vendor/supabase.js', '/assets/metis-shell.js', '/assets/metis-picker.js', '/assets/campaign-wizard.js']) assert.ok(html.includes(`<script src="${src}"></script>`), src);
    const ids = [...new Set([...script.matchAll(/byId\('([a-z0-9-]+)'\)/g)].map(m => m[1]))];
    for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), id);
    for (const n of [1, 2, 3, 4, 5]) assert.match(html, new RegExp(`id="wz-step${n}" data-step="${n}"`));
    assert.match(html, /role="alert"/); assert.match(html, /role="status"/);
    assert.match(html, /class="picker" id="wz-prof-picker"[\s\S]*role="combobox"[\s\S]*type="hidden"/);
    assert.match(html, /Inscrições e dados de alunos nunca são copiados/);
    assert.doesNotThrow(() => new vm.Script(script));
});

test('regras: código sai do nome sem acento; ano sugerido; vagas x alunos; pendências apontam o passo', () => {
    assert.equal(rules.codeFromName('TCA 2027'), 'TCA-2027');
    assert.equal(rules.codeFromName('  Feira de Ciências — 3º ano '), 'FEIRA-DE-CIENCIAS-3-ANO');
    assert.equal(rules.codeFromName('é'), '');
    assert.equal(rules.codeFromName('x'.repeat(60)).length, 40);
    assert.equal(rules.suggestYear(new Date(2026, 10, 19)), 2027);
    assert.equal(rules.suggestYear(new Date(2026, 2, 1)), 2026);
    assert.deepEqual(rules.seats(88, 34, 3), { kind: 'warn', titulo: '34 vagas para 88 alunos: faltam 54', texto: rules.seats(88, 34, 3).texto });
    assert.match(rules.seats(88, 34, 3).texto, /só abrem com vagas para todos/);
    assert.equal(rules.seats(88, 90, 9).kind, 'ok');
    assert.equal(rules.seats(0, 0, 0).kind, 'none');
    assert.deepEqual(rules.pendingList(['turmas', 'vagas', 'datas']).map(p => p.step), [2, 3, 4]);
    assert.equal(rules.listNames(['3º A', '3º B', '3º C']), '3º A, 3º B e 3º C');
    assert.equal(rules.openLabel(null), 'Abrir inscrições');
    assert.equal(rules.openLabel('2000-01-01T00:00:00Z'), 'Abrir inscrições agora');
    assert.match(rules.openLabel(new Date(2099, 1, 1, 8).toISOString()), /^Abrir inscrições em 1 fev, às 8h$/);
    assert.equal(rules.instant(''), null); assert.equal(rules.instant('lixo'), undefined);
    assert.equal(rules.localValue(rules.instant('2091-02-01T08:30')), '2091-02-01T08:30');
    assert.match(rules.copySummary({ turmas_incluidas: 3, turmas_criadas: 3, orientadores_incluidos: 2, orientadores_ignorados: 1, prazos_copiados: 2, prazos_ignorados: 0 }),
        /^Copiado: 3 turmas incluídas \(3 criadas sem alunos\); 2 orientadores incluídos; 1 orientador ficou de fora \(inativo ou sem perfil de orientação\); 2 prazos copiados\.$/);
    assert.match(rules.copySummary({}), /Nada novo/);
});

// ------------------------------------------------------------------ DOM falso mínimo
class Node {
    constructor(tag, doc) { this.tagName = String(tag).toUpperCase(); this.nodeType = 1; this.ownerDocument = doc; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this._text = ''; this.value = ''; this.hidden = false; this.disabled = false; this.checked = false; this.parentNode = null; this.className = ''; const self = this; this.classList = { add: c => { if (!self.className.split(' ').includes(c)) self.className = `${self.className} ${c}`.trim(); }, toggle: (c, on) => { const has = self.className.split(' ').includes(c); if (on ?? !has) self.classList.add(c); else self.className = self.className.split(' ').filter(x => x !== c).join(' '); }, contains: c => self.className.split(' ').includes(c) }; }
    get textContent() { return this._text + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); }
    set textContent(v) { this._text = String(v); this.children = []; }
    get firstChild() { return this.children[0]; }
    append(...nodes) { for (const n of nodes) { if (n && typeof n === 'object') n.parentNode = this; this.children.push(n); } }
    replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
    insertBefore(n, ref) { n.parentNode = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, n); }
    addEventListener(n, h) { (this.listeners[n] ||= []).push(h); }
    async emit(n, extra = {}) { for (const h of this.listeners[n] || []) await h({ preventDefault() {}, stopPropagation() {}, target: this, currentTarget: this, ...extra }); }
    dispatchEvent(e) { this.emit(e.type); return true; }
    setAttribute(n, v) { this.attributes[n] = String(v); if (n === 'id') this.id = String(v); if (n === 'class') this.className = String(v); }
    getAttribute(n) { return this.attributes[n] ?? null; }
    removeAttribute(n) { delete this.attributes[n]; }
    contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
    closest() { return null; }
    focus() { this.ownerDocument.activeElement = this; }
    matches(sel) { return sel.split(',').map(s => s.trim()).some(s => s.startsWith('[') ? (s.slice(1, -1).startsWith('data-') ? this.dataset[s.slice(6, -1).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] !== undefined : this.attributes[s.slice(1, -1)] !== undefined) : s.startsWith('#') ? this.id === s.slice(1) : s.startsWith('.') ? this.classList.contains(s.slice(1)) : this.tagName === s.toUpperCase()); }
    querySelectorAll(sel) { const out = []; const walk = n => { for (const c of n.children) if (c && typeof c === 'object') { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    get elements() { const map = {}; for (const c of this.querySelectorAll('input,select,textarea')) if (c.name) map[c.name] = c; return map; }
}
function element(doc, tag, attrs = {}, kids = []) { const n = new Node(tag, doc); for (const [k, v] of Object.entries(attrs)) { if (k === 'data') Object.assign(n.dataset, v); else if (k === 'class') n.className = v; else if (k in { id: 1, name: 1, type: 1, value: 1 }) { n[k] = v; if (k === 'id') n.setAttribute('id', v); } else n.setAttribute(k, v); } n.append(...kids); return n; }

function page(state) {
    const doc = new Node('document'); doc.ownerDocument = doc;
    doc.createElement = tag => new Node(tag, doc); doc.createElementNS = (_ns, tag) => new Node(tag, doc);
    const e = (tag, attrs, kids) => element(doc, tag, attrs, kids);
    const bar = (back = true) => e('div', { class: 'formbar' }, [back ? e('button', { type: 'button', data: { back: '' } }) : e('a'), e('button', { type: 'button', data: { save: '' } }), e('button', { type: 'submit' })]);
    const copy = id => e('div', { data: { copyRow: '' } }, [e('button', { id, type: 'button' }, [e('span', { data: { copyLabel: '' } })])]);
    const step = (n, kids) => e('form', { id: `wz-step${n}`, data: { step: String(n) } }, [e('h2'), ...kids, bar(n > 1)]);
    const root = e('div', {}, [
        e('h1', { id: 'wz-title' }), e('p', { id: 'wz-saved' }), e('p', { id: 'wz-error' }), e('p', { id: 'wz-status' }),
        e('section', { id: 'wz-drafts-card' }, [e('div', { id: 'wz-drafts' })]),
        e('div', { id: 'wizard' }, [
            e('ol', { id: 'wz-stepper' }), e('p', { id: 'wz-count' }),
            step(1, [e('input', { id: 'wz-nome', name: 'nome' }), e('input', { id: 'wz-ano', name: 'ano' }), e('input', { id: 'wz-codigo', name: 'codigo' }), e('p', { id: 'wz-codigo-hint' }),
                e('textarea', { id: 'wz-descricao', name: 'descricao' }), e('select', { id: 'wz-origem', name: 'origem' }), e('label', { id: 'wz-copiar-tudo-field' }, [e('input', { id: 'wz-copiar-tudo', type: 'checkbox' })])]),
            step(2, [copy('wz-copy-turmas'), e('div', { id: 'wz-turmas' }), e('select', { id: 'wz-turma-etapa' }), e('input', { id: 'wz-turma-codigo' }), e('input', { id: 'wz-turma-nome' }), e('button', { id: 'wz-turma-criar', type: 'button' })]),
            step(3, [e('div', { id: 'wz-vagas' }), e('div', { id: 'wz-prof-picker' }), e('div', { id: 'wz-orients' }), copy('wz-copy-orientadores')]),
            step(4, [e('input', { id: 'wz-abre', name: 'abre_em' }), e('input', { id: 'wz-fecha', name: 'encerra_em' }), e('p', { id: 'wz-janela-hint' }), copy('wz-copy-janela'), e('div', { id: 'wz-prazos' }), copy('wz-copy-prazos')]),
            step(5, [e('div', { id: 'wz-review' }), e('div', { id: 'wz-review-callout' })]),
            e('dl', { id: 'wz-summary' }),
        ]),
    ]);
    root.querySelector('#wz-step5').querySelector('button[type=submit]');
    const submit5 = root.querySelector('#wz-step5').children.at(-1).children[2]; submit5.setAttribute('id', 'wz-open'); submit5.append(e('span', { id: 'wz-open-label' }));
    root.querySelector('#wz-copiar-tudo').checked = true;
    doc.append(root);
    const all = () => doc.querySelectorAll('*');
    doc.querySelectorAll = sel => { const out = []; const walk = n => { for (const c of n.children) if (c && typeof c === 'object') { if (c.matches(sel)) out.push(c); walk(c); } }; walk(doc); return out; };
    doc.getElementById = id => { const walk = n => { for (const c of n.children) if (c && typeof c === 'object') { if (c.id === id) return c; const f = walk(c); if (f) return f; } return null; }; return walk(doc); };
    void all; void state;
    return doc;
}

const CAMP = '123e4567-e89b-42d3-a456-426614174001', T1 = '123e4567-e89b-42d3-a456-426614174011', T2 = '123e4567-e89b-42d3-a456-426614174012', ORIG = '123e4567-e89b-42d3-a456-426614174020';
const P1 = '123e4567-e89b-42d3-a456-426614174031';
function wizardState(over = {}) {
    return { id: CAMP, codigo: 'TCA-2091', nome: 'TCA 2091', estado: 'rascunho', ano_letivo: 2091, descricao: null, passo: 2, atualizado_em: '2091-01-10T12:12:00Z',
        ciclo: { id: 'c', codigo: 'CICLO-2091', nome: 'Ano letivo 2091' }, origem: { id: ORIG, nome: 'TCA 2090', codigo: 'TCA-2090', ano_letivo: 2090 },
        turmas: [{ id: T1, codigo: '3A', nome: '3º A', etapa: { id: 'e', nome: '3º ano' }, alunos: 30, selecionada: true }, { id: T2, codigo: '3B', nome: '3º B', etapa: { id: 'e', nome: '3º ano' }, alunos: 29, selecionada: false }],
        etapas: [{ id: '123e4567-e89b-42d3-a456-426614174099', nome: '3º ano', unidade: 'Médio' }],
        orientadores: [{ id_professor: P1, nome: 'Helena Brandão', vagas: 12, area: 'Biologia', apto: true, orientou_na_origem: 10 }],
        prazos: [], inscricoes: { abre_em: null, encerra_em: null }, totais: { turmas: 1, alunos: 30, orientadores: 1, vagas: 12, etapas: 1 }, pendencias: ['vagas', 'datas'], ...over };
}
async function settle() { for (let i = 0; i < 20; i++) await new Promise(setImmediate); }
function setup({ search = '', responses = {}, session = { access_token: 'tok', user: { id: 'coord' } } } = {}) {
    const doc = page();
    const calls = [];
    const replaced = [];
    const client = { auth: { async getSession() { return { data: { session } }; } } };
    const respond = (status, data) => ({ ok: status < 400, status, json: async () => (status < 400 ? { data } : data) });
    const fetch = async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({ url, method: options.method || 'GET', body, auth: options.headers?.Authorization });
        const key = `${options.method || 'GET'} ${url.replace(/\?.*$/, '')}`;
        const r = responses[key];
        if (typeof r === 'function') return r(body);
        if (r) return respond(...r);
        throw new Error(`inesperado: ${key}`);
    };
    const window = { document: doc, location: { search }, history: { replaceState: (_s, _t, url) => replaced.push(url) }, fetch, metis: { pronto: Promise.resolve({}), cliente: client } };
    const context = vm.createContext({ window, document: doc, fetch, setTimeout, clearTimeout, AbortController, URLSearchParams, Date, Number, JSON, Event: class { constructor(t) { this.type = t; } } });
    vm.runInContext(script, context);
    return { doc, calls, replaced, ready: window.metisCampaignWizardReady, respond, byId: id => doc.getElementById(id) };
}
const HOME = ['GET /api/campaign-wizard', [200, { rascunhos: [{ id: CAMP, codigo: 'X', nome: 'TCA 2091', ano_letivo: 2091, passo: 3, atualizado_em: '2091-01-01T00:00:00Z' }], origens: [{ id: ORIG, nome: 'TCA 2090', ano_letivo: 2090, turmas: 2, orientadores: 3, prazos: 1 }], pode_criar: true }]];

test('fluxo: início lista rascunhos e origens; criar envia nome, código, ano e origem e copia tudo; vai ao passo 2', async () => {
    const app = setup({ responses: { [HOME[0]]: HOME[1], 'POST /api/campaign-wizard': [201, wizardState()],
        [`POST /api/campaign-wizard/${CAMP}/copiar`]: [200, { copia: { turmas_incluidas: 2, turmas_criadas: 2 }, assistente: wizardState() }] } });
    await app.ready; await settle();
    assert.equal(app.byId('wz-drafts-card').hidden, false);
    assert.equal(app.byId('wz-drafts').querySelectorAll('a')[0].href, `/campaign-new?id=${CAMP}&passo=3`);
    assert.equal(app.byId('wz-origem').value, ORIG);
    assert.equal(app.byId('wz-count').textContent, 'Passo 1 de 5 · Identificação');
    app.byId('wz-nome').value = 'TCA 2091'; await app.byId('wz-nome').emit('input');
    assert.equal(app.byId('wz-codigo').value, 'TCA-2091');
    app.byId('wz-ano').value = '2091';
    await app.byId('wz-step1').emit('submit'); await settle();
    const post = app.calls.find(c => c.method === 'POST' && c.url === '/api/campaign-wizard');
    assert.deepEqual(post.body, { nome: 'TCA 2091', codigo: 'TCA-2091', ano: 2091, descricao: null, origem: ORIG });
    assert.equal(post.auth, 'Bearer tok');
    assert.deepEqual(app.calls.find(c => c.url.endsWith('/copiar')).body, { partes: ['turmas', 'orientadores', 'prazos', 'inscricoes'] });
    assert.equal(app.byId('wz-step2').hidden, false); assert.equal(app.byId('wz-step1').hidden, true);
    assert.equal(app.replaced.at(-1), `/campaign-new?id=${CAMP}&passo=2`);
    assert.match(app.byId('wz-status').textContent, /Rascunho criado\. Copiado: 2 turmas incluídas/);
    assert.ok(!JSON.stringify(app.calls.map(c => c.body)).includes('coord'), 'identidade nunca vai no corpo');
});

test('fluxo: nome curto e código inválido não chegam ao servidor; erro do servidor aparece em frase', async () => {
    const app = setup({ responses: { [HOME[0]]: HOME[1], 'POST /api/campaign-wizard': [409, { code: 'ASSISTENTE_CODIGO_EM_USO', error: 'Já existe uma campanha com este código neste ano letivo. Troque o código.' }] } });
    await app.ready; await settle();
    app.byId('wz-nome').value = 'TC'; await app.byId('wz-step1').emit('submit'); await settle();
    assert.match(app.byId('wz-error').textContent, /pelo menos 3 letras/);
    app.byId('wz-nome').value = 'TCA 2091'; app.byId('wz-codigo').value = 'a b'; app.byId('wz-codigo').dataset.touched = 'true';
    await app.byId('wz-step1').emit('submit'); await settle();
    assert.match(app.byId('wz-error').textContent, /código aceita/);
    assert.equal(app.calls.filter(c => c.method === 'POST').length, 0);
    app.byId('wz-codigo').value = 'TCA-2091'; await app.byId('wz-step1').emit('submit'); await settle();
    assert.equal(app.byId('wz-error').textContent, 'Já existe uma campanha com este código neste ano letivo. Troque o código.');
    assert.equal(app.byId('wz-error').hidden, false);
});

test('fluxo: rascunho pela URL; continuar salva turmas marcadas e o passo; vagas inválidas param no cliente', async () => {
    let saved = null;
    const app = setup({ search: `?id=${CAMP}&passo=2`, responses: { [`GET /api/campaign-wizard/${CAMP}`]: [200, wizardState({ passo: 3 })],
        [`PUT /api/campaign-wizard/${CAMP}`]: body => { saved = body; return { ok: true, status: 200, json: async () => ({ data: wizardState({ passo: 3, turmas: wizardState().turmas.map(t => ({ ...t, selecionada: true })) }) }) }; } } });
    await app.ready; await settle();
    assert.equal(app.byId('wz-step2').hidden, false);
    const boxes = app.byId('wz-turmas').querySelectorAll('input');
    assert.deepEqual(boxes.map(b => b.checked), [true, false]);
    boxes[1].checked = true;
    await app.byId('wz-step2').emit('submit'); await settle();
    assert.deepEqual(saved, { turmas: [T1, T2] }, 'passo 3 já alcançado: não manda passo');
    assert.equal(app.byId('wz-step3').hidden, false);
    assert.match(app.byId('wz-vagas').textContent, /12 vagas para 30 alunos: faltam 18/);
    const vagas = app.byId(`v-${P1}`); assert.equal(vagas.value, '12');
    vagas.value = '0'; await vagas.emit('input');
    saved = null;
    await app.byId('wz-step3').emit('submit'); await settle();
    assert.equal(saved, null); assert.match(app.byId('wz-error').textContent, /vão de 1 a 100/);
    vagas.value = '30'; await vagas.emit('input');
    assert.match(app.byId('wz-vagas').textContent, /30 vagas para 30 alunos/);
    await app.byId('wz-step3').emit('submit'); await settle();
    assert.deepEqual(saved, { orientadores: [{ id_professor: P1, vagas: 30, area: 'Biologia' }], passo: 4 });
});

test('revisar: com pendências o botão de abrir fica travado e cada pendência leva ao passo; sem pendências abre e mostra a confirmação', async () => {
    const ready = wizardState({ passo: 5, pendencias: [], inscricoes: { abre_em: '2099-02-01T11:00:00Z', encerra_em: '2099-02-12T21:00:00Z' }, totais: { turmas: 1, alunos: 30, orientadores: 1, vagas: 30, etapas: 1 } });
    const pending = setup({ search: `?id=${CAMP}&passo=5`, responses: { [`GET /api/campaign-wizard/${CAMP}`]: [200, wizardState({ passo: 5 })] } });
    await pending.ready; await settle();
    assert.equal(pending.byId('wz-open').disabled, true);
    const links = pending.byId('wz-review-callout').querySelectorAll('a');
    assert.deepEqual(links.map(a => a.href), [`/campaign-new?id=${CAMP}&passo=3`, `/campaign-new?id=${CAMP}&passo=4`]);
    assert.equal(pending.byId('wizard').classList.contains('is-review'), true);
    const app = setup({ search: `?id=${CAMP}&passo=5`, responses: { [`GET /api/campaign-wizard/${CAMP}`]: [200, ready],
        [`POST /api/campaign-wizard/${CAMP}/abrir`]: [200, { id: CAMP, estado: 'agendada', abre_em: ready.inscricoes.abre_em, encerra_em: ready.inscricoes.encerra_em }] } });
    await app.ready; await settle();
    assert.equal(app.byId('wz-open').disabled, false);
    assert.match(app.byId('wz-open-label').textContent, /^Abrir inscrições em 1 fev, às \d+h$/);
    assert.match(app.byId('wz-review-callout').textContent, /os alunos de 3º A passam a ver a campanha/);
    await app.byId('wz-step5').emit('submit'); await settle();
    assert.deepEqual(app.calls.find(c => c.url.endsWith('/abrir')).body, {});
    assert.equal(app.byId('wizard').hidden, true);
    assert.match(app.byId('wizard').parentNode.textContent, /TCA 2091: inscrições agendadas/);
});

test('sem sessão ou com 403 a página diz o que houve em frase e não monta o assistente', async () => {
    const forbidden = setup({ responses: { [HOME[0]]: [403, { code: 'SGTCA_ACESSO_NEGADO', error: 'Sua conta não possui acesso ativo a esta operação.' }] } });
    await forbidden.ready; await settle();
    assert.match(forbidden.byId('wz-error').textContent, /não possui acesso/);
    const noSession = setup({ session: null, responses: {} });
    await noSession.ready; await settle();
    assert.match(noSession.byId('wz-error').textContent, /sessão/);
    assert.equal(noSession.calls.length, 0);
});
