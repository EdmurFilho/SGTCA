'use strict';
// F1-C: tela de inscrição (/campaigns) contra um DOM falso: espera com a hora do servidor, grade com vagas ao vivo,
// "sua lista" (localStorage que pode falhar), consulta periódica (intervalo, pausa, recuo), confirmação (duplo
// clique, cada erro) e comprovante. As garantias de sessão da versão anterior continuam testadas aqui.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const script = readFileSync(join(__dirname, '../public/campaigns.js'), 'utf8');
const html = readFileSync(join(__dirname, '../campanhas.html'), 'utf8');

// ---------------------------------------------------------------- DOM falso
class El {
    constructor(tag, doc) {
        this.tagName = String(tag).toUpperCase(); this.doc = doc; this.ownerDocument = doc; this.children = []; this.parentNode = null;
        this.attrs = {}; this.listeners = {}; this._text = ''; this.hidden = false; this.disabled = false; this.value = ''; this.checked = false;
        this.dataset = {}; this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } }; this.href = '';
        const cls = new Set(); this._cls = cls;
        this.classList = { add: c => cls.add(c), remove: c => cls.delete(c), toggle: (c, on) => ((on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)), contains: c => cls.has(c) };
    }
    set className(v) { this._cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => this._cls.add(c)); } get className() { return [...this._cls].join(' '); }
    set id(v) { this.attrs.id = v; this.doc.ids.set(v, this); } get id() { return this.attrs.id; }
    set textContent(v) { this._text = String(v); this.children = []; } get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    get isConnected() { return true; }
    get firstElementChild() { return this.children[0] || null; }
    setAttribute(k, v) { if (k === 'id') this.id = v; else if (k === 'class') this.className = v; else if (k === 'href') { this.href = v; this.attrs.href = v; } else this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
    getAttribute(k) { return k === 'id' ? this.id ?? null : k === 'class' ? this.className : (this.attrs[k] ?? null); }
    append(...nodes) { for (const n of nodes) { const x = typeof n === 'string' ? Object.assign(new El('#text', this.doc), { _text: n }) : n; if (x.parentNode) x.remove(); x.parentNode = this; this.children.push(x); } }
    replaceChildren(...nodes) { for (const c of this.children) c.parentNode = null; this.children = []; this.append(...nodes); }
    remove() { const p = this.parentNode; if (p) { p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; } }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    matches(sel) {
        return sel.split(',').map(s => s.trim()).some(s => {
            const m = s.match(/^([a-z]+)?(?:\.([\w-]+))?(?:\[([\w-]+)\])?$/i); if (!m) return false;
            return (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this._cls.has(m[2])) && (!m[3] || m[3] in this.attrs);
        });
    }
    querySelectorAll(sel) { return this.all().filter(n => n.matches(sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    emit(name, extra = {}) { const ev = { preventDefault() {}, target: this, ...extra }; return Promise.all((this.listeners[name] || []).map(fn => fn(ev))); }
    click() { return this.emit('click'); }
    focus() { this.doc.activeElement = this; }
    text() { return this.textContent.replace(/\s+/g, ' ').trim(); }
}
function makeDoc() {
    const doc = { ids: new Map(), activeElement: null, visibilityState: 'visible', listeners: {} };
    doc.createElement = tag => new El(tag, doc);
    doc.createElementNS = (_ns, tag) => new El(tag, doc);
    doc.getElementById = id => { if (!doc.ids.has(id)) { const e = new El('div', doc); e.attrs.id = id; doc.ids.set(id, e); } return doc.ids.get(id); };
    doc.addEventListener = (n, fn) => (doc.listeners[n] ||= []).push(fn);
    doc.emit = n => Promise.all((doc.listeners[n] || []).map(fn => fn({})));
    return doc;
}

// ---------------------------------------------------------------- dados fictícios
const U = n => `123e4567-e89b-42d3-a456-4266141740${String(n).padStart(2, '0')}`;
const CAMP = U(1), PROJ = U(4), INSCR = 'a1b2c3d4-e89b-42d3-a456-426614174099';
const OF = { helena: U(11), otavio: U(12), renato: U(13), ines: U(14) };
const PROF = { helena: U(21), otavio: U(22), renato: U(23), ines: U(24) };
const T0 = Date.parse('2027-02-01T10:00:00Z'); // 7h em Brasília
const offer = (k, nome, area, cap, livres, extra = {}) => ({ id: OF[k], id_etapa: U(30), id_professor: PROF[k], nome_professor: nome, area_interesse: area, capacidade: cap, vagas_restantes: livres, linha_interesse: null, foto_versao: null, ...extra });
const ofertas = () => [
    offer('helena', 'Helena Brandão', 'Natureza', 10, 7, { linha_interesse: 'Ecologia urbana e hortas', foto_versao: '0123456789abcdef' }),
    offer('ines', 'Inês Albuquerque', 'Linguagens', 8, 0),
    offer('otavio', 'Otávio Siqueira', 'Matemática', 10, 4),
    offer('renato', 'Renato Vasques', 'Humanas', 12, 1, { linha_interesse: 'Memória e patrimônio do bairro' }),
];
const detalhe = (o = {}) => ({ id: CAMP, nome: 'TCA 2027', estado: 'aberta', abre_em: '2027-02-01T09:00:00Z', encerra_em: '2027-02-05T21:00:00Z', elegivel: true, inscricao: null, ofertas: ofertas(), acoes: { inscrever: true, gerenciar: false, intervir: false }, ...o });
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };

function reply(status, payload, headers = {}) { return { ok: status < 400, status, headers: { get: k => headers[k] ?? headers[k.toLowerCase()] ?? null }, json: async () => payload }; }

function setup(o = {}) {
    const doc = makeDoc();
    const state = {
        clock: T0, skew: 0, // skew: hora do servidor − hora do aparelho
        session: { access_token: 'token-1', user: { id: 'student-1' } },
        list: null, detail: detalhe(), vagas: null, enroll: null, calls: [], timers: new Map(), nextTimer: 1, random: 0.5,
        storage: new Map(), storageFails: false, ...o,
    };
    state.server = () => new Date(state.clock + state.skew).toISOString();
    const storage = o.armazenamento === null ? null : {
        getItem: k => { if (state.storageFails === 'read') throw new Error('bloqueado'); return state.storage.get(k) ?? null; },
        setItem: (k, v) => { if (state.storageFails) throw new Error('QuotaExceededError'); state.storage.set(k, v); },
    };
    const agendar = (fn, ms) => { const id = state.nextTimer++; state.timers.set(id, { fn, at: state.clock + Math.max(0, ms), ms }); return id; };
    const cancelar = id => state.timers.delete(id);
    let authListener;
    const client = { auth: {
        async getSession() { return { data: { session: state.session } }; },
        onAuthStateChange(fn) { authListener = fn; }, async signOut() { state.signedOut = true; },
    } };
    const retratos = [];
    const fetchFn = async (url, options = {}) => {
        const call = { url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null, at: state.clock };
        state.calls.push(call);
        if (state.beforeReply) await state.beforeReply(call);
        if (state.rota) { const r = state.rota(call); if (r) return r; } // F1-C2: outra campanha
        if (url === '/api/campaigns') return reply(200, { data: state.list || { agora_servidor: state.server(), campanhas: [{ id: CAMP, nome: 'TCA 2027', estado: state.detail.estado, acoes: { consultar: true } }] } });
        if (url === `/api/campaigns/${CAMP}`) return state.detailReply ? state.detailReply() : reply(200, { data: { ...state.detail, ofertas: state.detail.ofertas.map(x => ({ ...x })), agora_servidor: state.server() } });
        if (url === `/api/campaigns/${CAMP}/vagas`) {
            if (state.vagasReply) return state.vagasReply(call);
            const d = state.detail;
            return reply(200, { data: { id: CAMP, estado: d.estado, abre_em: d.abre_em, encerra_em: d.encerra_em, agora_servidor: state.server(), inscricao_estado: d.inscricao?.estado || null,
                ofertas: d.ofertas.map(x => ({ id: x.id, capacidade: x.capacidade, vagas_restantes: x.vagas_restantes })) } });
        }
        if (url === `/api/campaigns/${CAMP}/enroll`) {
            if (state.enroll) { const r = await state.enroll(call); if (r) return r; }
            const data = { id_inscricao: INSCR, id_oferta: call.body.offerId, id_projeto: PROJ, confirmada_em: '2027-02-01T11:02:07.400Z', replay: false, agora_servidor: state.server() };
            state.detail = { ...state.detail, inscricao: { id: INSCR, id_oferta: data.id_oferta, id_projeto: PROJ, confirmada_em: data.confirmada_em, estado: 'confirmada' }, acoes: { ...state.detail.acoes, inscrever: false } };
            return reply(201, { success: true, data });
        }
        return reply(404, { error: 'rota' });
    };
    const window = {
        document: doc, SGTCA_CAMPAIGNS_SEM_BOOT: o.boot !== true, setTimeout: agendar, clearTimeout: cancelar, print() { state.printed = true; },
        crypto: { randomUUID: (() => { let n = 0; return () => `request-${++n}`; })() },
        navigator: { clipboard: { async writeText(t) { state.copied = t; } } },
        MetisRetrato: o.semRetrato ? undefined : { criar(opts) { retratos.push(opts); const e = doc.createElement('div'); e.className = `retrato${opts.tamanho ? ` retrato--${opts.tamanho}` : ''}`; e.dataset.versao = opts.versao || ''; return e; } },
        metis: o.boot ? (o.semMetis ? undefined : { pronto: Promise.resolve({ semAcesso: o.semAcesso === true }), cliente: o.semCliente ? null : client }) : undefined,
    };
    doc.getElementById('campaign-browser');
    // Estrutura mínima dos diálogos (a armadilha de foco procura os botões dentro do .scrim).
    for (const [scrim, dialogo, botoes] of [['inscricao-confirmar', 'dialogo-confirmar', ['confirmar-voltar', 'confirmar']], ['inscricao-esgotou', 'dialogo-esgotou', ['esgotou-voltar', 'escolher-sugestao']]]) {
        const d = doc.getElementById(dialogo); doc.getElementById(scrim).append(d);
        for (const id of botoes) { const b = doc.createElement('button'); b.id = id; d.append(b); }
    }
    const context = vm.createContext({ window, fetch: fetchFn, AbortController, Intl, setTimeout: agendar, clearTimeout: cancelar });
    vm.runInContext(script, context, { filename: 'campaigns.js' });
    const api = window.SgtcaCampaigns;
    const app = o.boot ? null : api.start(client, { agendar, cancelar, agoraLocal: () => state.clock, aleatorio: () => state.random, armazenamento: storage });
    const $ = id => doc.getElementById(id);
    async function advance(ms) {
        const target = state.clock + ms;
        for (;;) {
            const due = [...state.timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            state.clock = Math.max(state.clock, due[1].at); state.timers.delete(due[0]); await due[1].fn(); await settle();
        }
        state.clock = target;
    }
    const card = id => $('grade').children.find(c => c.dataset.id === id);
    const posts = () => state.calls.filter(c => c.method === 'POST');
    const gets = path => state.calls.filter(c => c.method === 'GET' && c.url === path);
    return { doc, state, app, api, $, advance, card, posts, gets, retratos, window, authChange: s => authListener?.('SIGNED_OUT', s), ready: o.boot ? window.sgtcaCampaignsReady : app.pronto };
}

// ---------------------------------------------------------------- partes puras
test('consulta periódica: 10–20 s com variação, um pedido por vez, pausa com a aba oculta, recuo em 429/503/rede', async () => {
    const t = setup(); await t.ready;
    const { criarConsulta } = t.api.util;
    const timers = []; let now = 0, visivel = true, chamadas = 0, resposta = { status: 200 }, solta = null;
    const c = criarConsulta({ executar: async () => { chamadas++; if (resposta === 'lenta') await new Promise(r => { solta = r; }); return resposta; },
        agendar: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, cancelar: () => {}, aleatorio: () => 0, visivel: () => visivel, agoraLocal: () => now });
    assert.equal(c.intervalo(), 10000);
    const c2 = criarConsulta({ executar: async () => ({}), agendar: () => 1, aleatorio: () => 1 }); assert.equal(c2.intervalo(), 20000);
    c.iniciar(); assert.equal(timers.at(-1).ms, 10000);
    await timers.at(-1).fn(); assert.equal(chamadas, 1); assert.equal(timers.at(-1).ms, 10000);
    resposta = { status: 429, retryAfter: 90 }; await timers.at(-1).fn(); assert.equal(timers.at(-1).ms, 90000, 'respeita Retry-After');
    resposta = { status: 503 }; await timers.at(-1).fn(); assert.equal(timers.at(-1).ms, 60000, 'recuo dobra: 30 s → 60 s');
    resposta = { erro: true }; await timers.at(-1).fn(); assert.equal(timers.at(-1).ms, 120000);
    resposta = { status: 200 }; await timers.at(-1).fn(); assert.equal(timers.at(-1).ms, 10000, 'volta ao normal');
    visivel = false; const n = timers.length; await timers.at(-1).fn();
    assert.equal(chamadas, 6 - 1, 'aba oculta: não consulta'); assert.equal(timers.length, n, 'nem agenda');
    visivel = true; c.visibilidade(); assert.ok(timers.at(-1).ms >= 500 && timers.at(-1).ms <= 3000, 'volta logo, com variação');
    resposta = 'lenta'; const primeira = timers.at(-1).fn(); await settle(); await timers.at(-1).fn();
    assert.equal(chamadas, 6, 'nunca dois pedidos ao mesmo tempo'); solta({ status: 200 }); await primeira;
    c.parar(); const m = timers.length; c.visibilidade(); assert.equal(timers.length, m);
});

test('lista: até 3, chave por campanha e conta; armazenamento que falha vale só na página; lixo é ignorado', async () => {
    const t = setup(); await t.ready;
    const { criarLista } = t.api.util;
    const mem = new Map(), arm = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
    const l = criarLista({ armazenamento: arm, chave: 'k' });
    for (const k of ['helena', 'otavio', 'renato']) assert.equal(l.alternar(OF[k]).ok, true);
    assert.deepEqual({ ...l.alternar(OF.ines) }, { ok: false, motivo: 'cheia' });
    assert.deepEqual(JSON.parse(mem.get('k')), [OF.helena, OF.otavio, OF.renato]);
    l.alternar(OF.otavio); assert.deepEqual([...l.ids], [OF.helena, OF.renato]);
    l.podar(new Set([OF.renato])); assert.deepEqual(JSON.parse(mem.get('k')), [OF.renato]);
    const quebrado = criarLista({ armazenamento: { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('QuotaExceededError'); } }, chave: 'k' });
    assert.equal(quebrado.persistente, false); assert.equal(quebrado.alternar(OF.helena).ok, true); assert.deepEqual([...quebrado.ids], [OF.helena]);
    assert.equal(quebrado.persistente, false);
    mem.set('lixo', '["<img src=x>", 3, null, "' + OF.helena + '", "' + OF.helena + '"]');
    assert.deepEqual([...criarLista({ armazenamento: arm, chave: 'lixo' }).ids], [OF.helena]);
    mem.set('ruim', '{nao json'); assert.deepEqual([...criarLista({ armazenamento: arm, chave: 'ruim' }).ids], []);
    assert.equal(criarLista({ armazenamento: null, chave: 'x' }).persistente, false);
});

test('relógio e datas: hora do servidor + meia ida e volta; datas no horário de Brasília; número do comprovante', async () => {
    const t = setup(); await t.ready;
    const { criarRelogio, partesContagem, estadoNaHora, dataHoraCompleta, diaHora, numeroComprovante } = t.api.util;
    let local = 1_000_000; const r = criarRelogio(() => local);
    assert.equal(r.agora(), null);
    r.sincronizar(new Date(5_000_000).toISOString(), local - 400, local); // ida e volta de 400 ms
    assert.equal(r.agora(), 5_000_200); local += 1000; assert.equal(r.agora(), 5_001_200);
    assert.deepEqual({ ...partesContagem(((2 * 60 + 14) * 60 + 37) * 1000 - 1) }, { total: 8077, dias: 0, horas: 2, minutos: 14, segundos: 37 });
    assert.equal(partesContagem(-5000).total, 0);
    assert.equal(partesContagem(26 * 3600 * 1000).dias, 1);
    const c = { estado: 'agendada', abre_em: '2027-02-01T11:00:00Z', encerra_em: '2027-02-01T12:00:00Z' };
    assert.equal(estadoNaHora(c, Date.parse('2027-02-01T10:59:59.999Z')), 'agendada');
    assert.equal(estadoNaHora(c, Date.parse('2027-02-01T11:00:00Z')), 'aberta');
    assert.equal(estadoNaHora({ ...c, estado: 'aberta' }, Date.parse('2027-02-01T12:00:00Z')), 'encerrada');
    assert.equal(dataHoraCompleta('2027-02-01T11:02:07.400Z'), '01/02/2027 às 08:02:07 (horário de Brasília)');
    assert.equal(diaHora('2027-02-01T11:00:00Z'), 'segunda, 1 fev 2027, às 8h');
    assert.equal(diaHora('2027-02-05T21:30:00Z'), 'sexta, 5 fev 2027, às 18h30');
    assert.equal(numeroComprovante(INSCR), 'A1B2-C3D4');
});

// ---------------------------------------------------------------- espera
test('antes da abertura: contagem pela hora do SERVIDOR (relógio do aluno errado), grade para guardar, abre sozinha', async () => {
    // O relógio do aparelho está 3 h atrasado; o servidor diz que faltam 2 h 14 min 37 s.
    const abre = T0 + 3 * 3600e3 + ((2 * 60 + 14) * 60 + 37) * 1000;
    const t = setup({ skew: 3 * 3600e3, detail: detalhe({ estado: 'agendada', abre_em: new Date(abre).toISOString(), acoes: { inscrever: false, gerenciar: false } }) });
    await t.ready;
    assert.equal(t.app.view, 'aguardando');
    assert.equal(t.$('inscricao-aguardando').hidden, false); assert.equal(t.$('inscricao-escolha').hidden, true);
    assert.deepEqual(['rel-h', 'rel-m', 'rel-s'].map(id => t.$(id).textContent), ['02', '14', '37']);
    assert.match(t.$('data-abertura').text(), /segunda, 1 fev 2027, às 12h14/);
    assert.equal(t.$('grade-espera').children.length, 4);
    assert.equal(t.$('grade-espera').all().some(n => n.text() === 'Escolher'), false, 'na espera não há "Escolher"');
    // guardar na lista antes da abertura
    const guardar = t.$('grade-espera').children[0].querySelector('button');
    await guardar.click(); assert.equal(guardar.getAttribute('aria-pressed'), 'true');
    assert.equal(t.$('contador-lista-espera').textContent, '1 de 3 guardados');
    await t.advance(1000); assert.equal(t.$('rel-s').textContent, '36');
    // antes da abertura a consulta é lenta (~1 min) e para nos 90 s finais
    const vagasAntes = () => t.gets(`/api/campaigns/${CAMP}/vagas`).length;
    await t.advance(10 * 60e3);
    assert.ok(vagasAntes() >= 8 && vagasAntes() <= 13, `consulta lenta na espera (${vagasAntes()})`);
    await t.advance(abre - t.state.skew - t.state.clock - 95e3);
    const n = vagasAntes();
    await t.advance(94e3);
    assert.equal(vagasAntes(), n, 'nada nos 90 s finais');
    assert.equal(t.app.view, 'aguardando');
    await t.advance(1000);
    assert.equal(t.app.view, 'escolha', 'abriu pela hora do servidor, sem recarregar');
    const go = t.card(OF.helena).all().find(n => n.text() === 'Escolher');
    assert.equal(go.disabled, false, '"Escolher" liberado na hora');
    assert.equal(t.$('minis').children.length, 1, 'a lista guardada aparece primeiro');
    t.state.detail.estado = 'aberta'; // a leitura leve agora diz "aberta"
    await t.advance(7000);
    assert.equal(vagasAntes(), n + 1, 'confere as vagas logo depois de abrir (2–12 s; com variação 0,5 → 7 s)');
    assert.equal(t.card(OF.helena).all().find(n => n.text() === 'Escolher').disabled, false, 'a consulta leve (estado "aberta") não trava "Escolher"');
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 1, 'sem recarregar a campanha inteira');
});

// F2-H: volta da aba na hora da abertura e relógio com a amostra de menor ida e volta.
test('abertura com a aba em segundo plano: na volta abre na hora, sem pedido; nos 90 s finais a volta não consulta', async () => {
    const abre = T0 + 10 * 60e3;
    const t = setup({ detail: detalhe({ estado: 'agendada', abre_em: new Date(abre).toISOString(), acoes: { inscrever: false, gerenciar: false } }) });
    await t.ready;
    const vagas = () => t.gets(`/api/campaigns/${CAMP}/vagas`).length;
    await t.advance(abre - T0 - 60e3); // faltando 1 min
    t.doc.visibilityState = 'hidden'; await t.doc.emit('visibilitychange');
    t.doc.visibilityState = 'visible'; await t.doc.emit('visibilitychange');
    const n = vagas(); await t.advance(30e3);
    assert.equal(vagas(), n, 'nos 90 s finais a volta da aba não consulta');
    t.doc.visibilityState = 'hidden'; await t.doc.emit('visibilitychange');
    // o navegador segura o tique da aba oculta: simula pulando o relógio sem rodar os tiques
    t.state.clock = abre + 20e3;
    for (const [id, tm] of t.state.timers) if (tm.ms <= 1000) t.state.timers.delete(id);
    assert.equal(t.app.view, 'aguardando');
    t.doc.visibilityState = 'visible'; await t.doc.emit('visibilitychange');
    assert.equal(t.app.view, 'escolha', 'abriu na volta, sem esperar o tique');
    assert.equal(t.card(OF.helena).all().find(x => x.text() === 'Escolher').disabled, false);
    assert.equal(vagas(), n, 'sem pedido na volta');
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 1, 'sem recarregar a campanha');
});

test('relógio: fica a amostra de menor ida e volta; troca se envelhecer ou se o aparelho mudar de hora', async () => {
    const t = setup(); await t.ready;
    let local = 1_000_000; const r = t.api.util.criarRelogio(() => local);
    r.sincronizar(new Date(5_000_000).toISOString(), local - 200, local);
    assert.equal(r.agora(), 5_000_100);
    local += 1000;
    assert.equal(r.sincronizar(new Date(5_001_000 - 2000 + 300).toISOString(), local - 4000, local), false, 'resposta lenta do pico não piora a hora');
    assert.equal(r.agora(), 5_001_100);
    local += 3600e3; // aparelho acertado 1 h para a frente
    assert.equal(r.sincronizar(new Date(5_001_100 + 1000).toISOString(), local - 3000, local), true);
    assert.equal(r.agora(), 5_001_100 + 1000 + 1500);
    local += 700_000;
    assert.equal(r.sincronizar(new Date(6_000_000).toISOString(), local - 5000, local), true, 'mais de 10 min: aceita');
});

// ---------------------------------------------------------------- aberta
test('aberta: cartões com retrato (id do professor + versão da foto), linha de interesse, vagas; esgotado no fim; filtros', async () => {
    const t = setup(); await t.ready;
    assert.equal(t.app.view, 'escolha');
    assert.equal(t.$('sub-escolha').text(), 'TCA 2027 · inscrições até sexta, 5 fev 2027, às 18h');
    const ids = t.$('grade').children.map(c => c.dataset.id);
    assert.deepEqual(ids, [OF.helena, OF.otavio, OF.renato, OF.ines], 'sem vagas vai para o fim');
    const r = t.retratos.find(x => x.id === PROF.helena && !x.tamanho);
    assert.equal(r.versao, '0123456789abcdef'); assert.equal(r.nome, 'Helena Brandão');
    assert.equal(t.retratos.find(x => x.id === PROF.otavio).versao, null, 'sem foto: iniciais');
    const h = t.card(OF.helena);
    assert.match(h.text(), /Helena Brandão.*Natureza.*Ecologia urbana e hortas.*7 de 10 vagas livres.*Escolher/);
    const meter = h.querySelector('div.meter') || h.all().find(n => n._cls.has('meter'));
    assert.equal(meter.getAttribute('aria-valuenow'), '7'); assert.equal(meter.children[0].style.props['--v'], '70%');
    const renato = t.card(OF.renato); assert.match(renato.text(), /Última vaga/); assert.ok(renato.all().find(n => n._cls.has('meter')).className.includes('meter--warn'));
    const ines = t.card(OF.ines); assert.ok(ines.classList.contains('is-esgotado'));
    assert.equal(ines.all().find(n => n.text() === 'Escolher').hidden, true);
    // busca sem acento, por nome ou tema
    t.$('busca').value = 'memoria'; await t.$('busca').emit('input', { target: t.$('busca') });
    assert.deepEqual(t.$('grade').children.filter(c => !c.hidden).map(c => c.dataset.id), [OF.renato]);
    assert.equal(t.$('n-todos').textContent, '1 orientador');
    t.$('busca').value = ''; await t.$('busca').emit('input', { target: t.$('busca') });
    const seg = t.$('areas'); assert.equal(seg.hidden, false);
    assert.deepEqual(seg.children.map(b => b.textContent), ['Todas', 'Humanas', 'Linguagens', 'Matemática', 'Natureza']);
    await seg.children[2].click(); assert.deepEqual(t.$('grade').children.filter(c => !c.hidden).map(c => c.dataset.id), [OF.ines]);
    t.$('so-vagas').checked = true; await t.$('so-vagas').emit('change');
    assert.equal(t.$('sem-resultado').hidden, false); assert.equal(t.$('n-todos').textContent, '0 orientadores');
    await t.$('limpar').click(); assert.equal(t.$('grade').children.filter(c => !c.hidden).length, 4);
});

test('vagas ao vivo: só a leitura leve, atualizada no lugar (o cartão não é refeito), 10–20 s, pausa oculta, recua em 429', async () => {
    const t = setup(); await t.ready;
    const vagas = () => t.gets(`/api/campaigns/${CAMP}/vagas`).length;
    const antes = t.card(OF.otavio);
    t.state.detail.ofertas.find(o => o.id === OF.otavio).vagas_restantes = 2;
    await t.advance(15000);
    assert.equal(vagas(), 1, 'primeira consulta em 15 s (variação 0,5 → 15 s)');
    assert.equal(t.card(OF.otavio), antes, 'mesmo elemento: foco e retrato preservados');
    assert.match(antes.text(), /Últimas 2 vagas.*2 de 10 vagas livres/);
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 1, 'a consulta completa não se repete');
    assert.equal(t.$('chip-vagas').textContent, 'Vagas atualizadas agora');
    await t.advance(60000); assert.equal(vagas(), 5, '~4 por minuto');
    // aba oculta: nada por 5 minutos
    t.doc.visibilityState = 'hidden'; await t.doc.emit('visibilitychange');
    await t.advance(300000); assert.equal(vagas(), 5);
    t.doc.visibilityState = 'visible'; await t.doc.emit('visibilitychange');
    assert.match(t.$('chip-vagas').textContent, /Vagas de 5 min atrás/);
    await t.advance(3000); assert.equal(vagas(), 6, 'volta a consultar logo');
    // 429 com Retry-After: espera o pedido
    t.state.vagasReply = () => reply(429, { code: 'RATE_LIMITED' }, { 'Retry-After': '120' });
    await t.advance(15000); assert.equal(vagas(), 7);
    t.state.vagasReply = null;
    await t.advance(110000); assert.equal(vagas(), 7, 'não consulta antes do Retry-After');
    await t.advance(20000); assert.equal(vagas(), 8);
    // conjunto de ofertas mudou (coordenação incluiu alguém): aí sim recarrega a campanha
    t.state.detail.ofertas.push(offer('otavio', 'Novo orientador', 'Humanas', 5, 5, { id: U(15), id_professor: U(25) }));
    await t.advance(15000);
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 2); assert.equal(t.$('grade').children.length, 5);
});

test('sua lista: estrela guarda até 3 (aviso no 4º), por campanha e conta; armazenamento que falha avisa e segue', async () => {
    const t = setup(); await t.ready;
    const star = id => t.card(id).all().find(n => n._cls.has('ori__star'));
    await star(OF.helena).click(); await star(OF.otavio).click(); await star(OF.renato).click();
    assert.equal(star(OF.helena).getAttribute('aria-pressed'), 'true');
    assert.equal(star(OF.helena).getAttribute('aria-label'), 'Tirar Helena Brandão da minha lista');
    assert.equal(t.$('n-lista').textContent, '3 de 3 guardados');
    assert.deepEqual(t.$('minis').children.map(li => li.dataset.id), [OF.helena, OF.otavio, OF.renato]);
    assert.equal(t.$('minis-vazio').hidden, true);
    t.state.detail.ofertas.find(o => o.id === OF.ines).vagas_restantes = 1; await t.advance(15000);
    await star(OF.ines).click();
    assert.equal(t.$('aviso-lista').textContent, 'Sua lista já tem 3 orientadores. Tire um para guardar outro.');
    assert.deepEqual(JSON.parse(t.state.storage.get(`metis.inscricao.lista.v1.${CAMP}.student-1`)), [OF.helena, OF.otavio, OF.renato]);
    // mini: tirar e escolher
    const mini = t.$('minis').children[1];
    await mini.all().find(n => n._cls.has('mini__star')).click();
    assert.deepEqual(t.$('minis').children.map(li => li.dataset.id), [OF.helena, OF.renato]);

    const f = setup({ storageFails: 'read' }); await f.ready;
    const s2 = f.card(OF.helena).all().find(n => n._cls.has('ori__star'));
    await s2.click();
    assert.equal(s2.getAttribute('aria-pressed'), 'true', 'funciona sem armazenamento');
    assert.match(f.$('aviso-lista').textContent, /não deixou guardar a lista/);
    // lista de outra conta no mesmo navegador não aparece (computador da escola)
    const g = setup(); g.state.storage.set(`metis.inscricao.lista.v1.${CAMP}.outro-aluno`, JSON.stringify([OF.helena]));
    await g.ready; assert.equal(g.$('minis').children.length, 0);
});

// ---------------------------------------------------------------- confirmação
async function escolher(t, id) {
    const go = t.card(id).all().find(n => n.text() === 'Escolher');
    await go.click(); await settle(); return go;
}

test('confirmação: diálogo com foco, duplo clique = um pedido só, comprovante com data e hora e links do trabalho', async () => {
    const t = setup(); await t.ready;
    const go = await escolher(t, OF.helena);
    assert.equal(t.$('inscricao-confirmar').hidden, false);
    assert.equal(t.doc.activeElement, t.$('dialogo-confirmar'), 'o diálogo recebe o foco');
    // Tab não escapa: do último volta ao primeiro; Shift+Tab no diálogo vai ao último
    t.$('confirmar').focus(); await t.$('inscricao-confirmar').emit('keydown', { key: 'Tab', shiftKey: false });
    assert.equal(t.doc.activeElement, t.$('confirmar-voltar'));
    t.$('dialogo-confirmar').focus(); await t.$('inscricao-confirmar').emit('keydown', { key: 'Tab', shiftKey: true });
    assert.equal(t.doc.activeElement, t.$('confirmar'));
    assert.equal(t.$('confirmar-nome').textContent, 'Helena Brandão');
    assert.equal(t.$('confirmar-rotulo').textContent, 'Confirmar inscrição com Helena');
    assert.equal(t.retratos.at(-1).tamanho, 'md');
    // Esc fecha e devolve o foco a quem abriu
    await t.$('inscricao-confirmar').emit('keydown', { key: 'Escape' });
    assert.equal(t.$('inscricao-confirmar').hidden, true); assert.equal(t.doc.activeElement, go);
    await escolher(t, OF.helena);
    let solta; t.state.beforeReply = c => c.method === 'POST' ? new Promise(r => { solta = r; }) : null;
    const a = t.$('confirmar').click(), b = t.$('confirmar').click(); await settle();
    assert.equal(t.$('confirmar').disabled, true); assert.equal(t.$('confirmar-rotulo').textContent, 'Confirmando…');
    assert.equal(t.$('confirmar-voltar').disabled, true);
    await t.$('confirmar').click(); solta(); await Promise.all([a, b]); await settle();
    assert.equal(t.posts().length, 1, 'um pedido só');
    assert.deepEqual(t.posts()[0].body, { offerId: OF.helena, clientRequestId: 'request-1' });
    assert.equal(t.app.view, 'feita'); assert.equal(t.$('inscricao-confirmar').hidden, true);
    assert.equal(t.doc.activeElement, t.$('t-feito'));
    assert.equal(t.$('feito-linha').text(), 'Orientação com Helena Brandão · confirmada em segunda, 1 fev 2027, às 8h02');
    assert.equal(t.$('comp-numero').textContent, 'A1B2-C3D4');
    assert.equal(t.$('comp-quando').textContent, '01/02/2027 às 08:02:07 (horário de Brasília)');
    assert.equal(t.$('comp-orientador').textContent, 'Helena Brandão'); assert.equal(t.$('comp-campanha').textContent, 'TCA 2027');
    assert.equal(t.$('link-meu-tca').href, `/project?project=${PROJ}`); assert.equal(t.$('link-escrever').href, `/messages?project=${PROJ}`);
    assert.equal(t.$('link-escrever-rotulo').textContent, 'Escrever para Helena');
    assert.equal(t.$('campaign-status').textContent, 'Inscrição confirmada.');
    await t.$('imprimir').click(); assert.equal(t.state.printed, true);
    await t.$('copiar').click(); await settle(); assert.equal(t.state.copied, 'A1B2-C3D4');
    const n = t.state.calls.length; await t.advance(120000); assert.equal(t.state.calls.length, n, 'confirmada: para de consultar');
});

test('esgotou no meio da confirmação: nada registrado, sugere alguém da lista com vaga, e escolher a sugestão abre a confirmação', async () => {
    const t = setup(); await t.ready;
    await t.card(OF.renato).all().find(n => n._cls.has('ori__star')).click(); // lista: Renato (1 vaga)
    await t.card(OF.otavio).all().find(n => n._cls.has('ori__star')).click(); // e Otávio (4)
    t.state.enroll = () => { t.state.detail.ofertas.find(o => o.id === OF.renato).vagas_restantes = 0; return reply(409, { code: 'SGTCA_VAGAS_ESGOTADAS', error: 'As vagas desta oferta se esgotaram.' }); };
    await escolher(t, OF.renato);
    await t.$('confirmar').click(); await settle();
    assert.equal(t.$('inscricao-confirmar').hidden, true); assert.equal(t.$('inscricao-esgotou').hidden, false);
    assert.equal(t.$('esgotou-titulo').textContent, 'A última vaga de Renato acabou de ser preenchida.');
    assert.equal(t.$('esgotou-nome').textContent, 'Otávio Siqueira, da sua lista, ainda tem 4 vagas');
    assert.equal(t.$('escolher-sugestao').textContent, 'Escolher Otávio');
    assert.ok(t.card(OF.renato).classList.contains('is-esgotado'));
    assert.equal(t.app.pendingAttempt, null, 'conflito definitivo: a chave da tentativa é descartada');
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 2, 'confere a campanha de novo antes da nova escolha');
    t.state.enroll = null;
    await t.$('escolher-sugestao').click();
    assert.equal(t.$('inscricao-confirmar').hidden, false); assert.equal(t.$('confirmar-nome').textContent, 'Otávio Siqueira');
    await t.$('confirmar').click(); await settle();
    assert.deepEqual(t.posts().map(p => p.body.offerId), [OF.renato, OF.otavio]);
    assert.notEqual(t.posts()[0].body.clientRequestId, t.posts()[1].body.clientRequestId);
    assert.equal(t.app.view, 'feita');
});

test('erro de rede: não repete sozinho; "Tentar de novo" manda a MESMA tentativa (sem inscrever duas vezes)', async () => {
    const t = setup(); await t.ready;
    let falhar = true;
    t.state.enroll = () => { if (falhar) throw new TypeError('Failed to fetch'); return null; };
    await escolher(t, OF.otavio);
    await t.$('confirmar').click(); await settle();
    assert.equal(t.$('inscricao-confirmar').hidden, false);
    assert.match(t.$('confirmar-erro').textContent, /Sem resposta do servidor.*pode ter sido registrada.*Tentar de novo/);
    assert.equal(t.$('confirmar-rotulo').textContent, 'Tentar de novo');
    assert.equal(t.$('confirmar').disabled, false);
    await t.advance(120000);
    assert.equal(t.posts().length, 1, 'nenhuma repetição automática');
    // escolher outro orientador com a tentativa em aberto: volta para a mesma oferta
    await t.$('confirmar-voltar').click();
    await escolher(t, OF.helena);
    assert.equal(t.$('confirmar-nome').textContent, 'Otávio Siqueira');
    assert.match(t.$('campaign-error').textContent, /ficou sem resposta/);
    falhar = false;
    await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 2);
    assert.equal(t.posts()[1].body.clientRequestId, t.posts()[0].body.clientRequestId, 'mesma chave de tentativa');
    assert.equal(t.app.view, 'feita');
});

test('429 na confirmação: espera o tempo pedido com o botão travado e contagem; só o aluno manda de novo', async () => {
    const t = setup(); await t.ready;
    t.state.enroll = () => reply(429, { code: 'RATE_LIMITED', error: 'Muitas requisições.' }, { 'Retry-After': '20' });
    await escolher(t, OF.helena);
    await t.$('confirmar').click(); await settle();
    assert.match(t.$('confirmar-erro').textContent, /Aguarde 20 s.*Nada foi registrado/);
    assert.equal(t.$('confirmar').disabled, true);
    await t.$('confirmar').click(); assert.equal(t.posts().length, 1, 'travado durante a espera');
    await t.advance(5000); assert.equal(t.$('confirmar-rotulo').textContent, 'Tentar de novo em 15 s');
    await t.advance(16000);
    assert.equal(t.$('confirmar').disabled, false); assert.equal(t.$('confirmar-rotulo').textContent, 'Tentar de novo');
    assert.equal(t.posts().length, 1);
    t.state.enroll = null; await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 2); assert.equal(t.app.view, 'feita');
});

test('conflito recuperável (outra confirmação no mesmo instante): nada registrado, confere as vagas, só o aluno tenta de novo', async () => {
    const t = setup(); await t.ready;
    t.state.enroll = () => reply(409, { code: 'SGTCA_AUTORIZACAO_OCUPADA', error: 'Conflito.' });
    await escolher(t, OF.helena); await t.$('confirmar').click(); await settle();
    assert.match(t.$('confirmar-erro').textContent, /Nada foi registrado.*Tentar de novo/);
    assert.equal(t.$('confirmar').disabled, false); assert.equal(t.$('confirmar-rotulo').textContent, 'Tentar de novo');
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 2, 'confere as vagas de novo');
    assert.equal(t.app.pendingAttempt, null, 'resposta definitiva: nova tentativa terá chave nova');
    await t.advance(60000); assert.equal(t.posts().length, 1, 'não repete sozinho');
    t.state.enroll = null; await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 2); assert.notEqual(t.posts()[0].body.clientRequestId, t.posts()[1].body.clientRequestId);
    assert.equal(t.app.view, 'feita');
});

test('campanha fechou durante a escolha e "já inscrito" (outra aba): a tela mostra o estado verdadeiro do servidor', async () => {
    const t = setup(); await t.ready;
    t.state.enroll = () => { t.state.detail = { ...t.state.detail, estado: 'encerrada', acoes: { inscrever: false } }; return reply(409, { code: 'SGTCA_CAMPANHA_FECHADA', error: 'A campanha não está aberta para inscrições.' }); };
    await escolher(t, OF.helena); await t.$('confirmar').click(); await settle();
    assert.equal(t.app.view, 'encerrada'); assert.equal(t.$('inscricao-confirmar').hidden, true);
    assert.equal(t.$('encerrada-titulo').textContent, 'Inscrições encerradas');
    assert.match(t.$('campaign-error').textContent, /encerradas. Nada foi registrado/);

    const u = setup(); await u.ready;
    u.state.enroll = () => { u.state.detail = { ...u.state.detail, inscricao: { id: INSCR, id_oferta: OF.otavio, id_projeto: PROJ, confirmada_em: '2027-02-01T10:59:00Z', estado: 'confirmada' }, acoes: { inscrever: false } }; return reply(409, { code: 'SGTCA_INSCRICAO_EXISTENTE', error: 'Já existe uma inscrição nesta campanha.' }); };
    await escolher(u, OF.helena); await u.$('confirmar').click(); await settle();
    assert.equal(u.app.view, 'feita'); assert.equal(u.$('comp-orientador').textContent, 'Otávio Siqueira');
    assert.match(u.$('campaign-status').textContent, /já tem uma inscrição/);

    // a outra aba confirmou: a consulta leve percebe e mostra o comprovante
    const v = setup(); await v.ready;
    v.state.detail = { ...v.state.detail, inscricao: { id: INSCR, id_oferta: OF.helena, id_projeto: PROJ, confirmada_em: '2027-02-01T10:59:00Z', estado: 'confirmada' }, acoes: { inscrever: false } };
    await v.advance(15000); assert.equal(v.app.view, 'feita');
});

test('encerrada: com inscrição mostra o comprovante; sem inscrição, cancelada ou fora da turma, explica e não oferece escolha', async () => {
    const feita = setup({ detail: detalhe({ estado: 'encerrada', acoes: { inscrever: false }, inscricao: { id: INSCR, id_oferta: OF.renato, id_projeto: PROJ, confirmada_em: '2027-02-02T13:00:00Z', estado: 'confirmada' } }) });
    await feita.ready; assert.equal(feita.app.view, 'feita'); assert.equal(feita.$('comp-quando').textContent, '02/02/2027 às 10:00:00 (horário de Brasília)');
    const sem = setup({ detail: detalhe({ estado: 'encerrada', acoes: { inscrever: false } }) });
    await sem.ready; assert.equal(sem.app.view, 'encerrada'); assert.equal(sem.$('encerrada-titulo').textContent, 'Inscrições encerradas');
    const canc = setup({ detail: detalhe({ acoes: { inscrever: false }, inscricao: { id: INSCR, id_oferta: OF.renato, estado: 'cancelada', confirmada_em: '2027-02-01T10:00:00Z', cancelada_em: '2027-02-01T12:00:00Z' } }) });
    await canc.ready; assert.equal(canc.$('encerrada-titulo').textContent, 'Sua inscrição foi cancelada');
    assert.equal(canc.app.view, 'encerrada'); assert.equal(canc.$('inscricao-feita').hidden, true); assert.equal(canc.card(OF.renato).all().find(n => n.text() === 'Escolher').disabled, true);
    const fora = setup({ detail: detalhe({ elegivel: false, acoes: { inscrever: false, gerenciar: true } }) });
    await fora.ready; assert.equal(fora.app.view, 'encerrada'); assert.equal(fora.$('encerrada-titulo').textContent, 'Esta inscrição não é da sua turma');
    const nada = setup({ list: { agora_servidor: '2027-02-01T10:00:00Z', campanhas: [] } });
    await nada.ready; assert.equal(nada.$('encerrada-titulo').textContent, 'Nenhuma inscrição para você agora');
    assert.equal(nada.gets(`/api/campaigns/${CAMP}`).length, 0);
    // fecha no horário do servidor sem esperar a consulta
    const fecha = setup({ detail: detalhe({ encerra_em: new Date(T0 + 5000).toISOString() }) });
    await fecha.ready; assert.equal(fecha.app.view, 'escolha'); await fecha.advance(6000); assert.equal(fecha.app.view, 'encerrada');
});

// ---------------------------------------------------------------- sessão (garantias da versão anterior)
test('sessão: troca de conta em voo, 401 e 403 apagam o que era da conta anterior e param a consulta', async () => {
    const t = setup(); await t.ready;
    t.state.beforeReply = c => { if (c.url.endsWith('/vagas')) t.state.session = { access_token: 'token-2', user: { id: 'student-2' } }; };
    await t.advance(15000);
    assert.match(t.$('campaign-error').textContent, /sessão mudou/);
    assert.equal(t.$('grade').children.length, 0); assert.equal(t.$('inscricao-escolha').hidden, true);
    const n = t.state.calls.length; await t.advance(120000); assert.equal(t.state.calls.length, n, 'parou de consultar');

    const u = setup(); await u.ready;
    u.state.vagasReply = () => reply(401, { code: 'INVALID_TOKEN' });
    await u.advance(15000); assert.equal(u.state.signedOut, true); assert.match(u.$('campaign-error').textContent, /expirou/);

    const v = setup({ detailReply: () => reply(403, { code: 'SGTCA_ACESSO_NEGADO' }) }); await v.ready;
    assert.match(v.$('campaign-error').textContent, /não tem acesso/); assert.equal(v.$('grade').children.length, 0);

    const w = setup(); await w.ready; await escolher(w, OF.helena);
    w.authChange({ user: { id: 'student-2' } });
    assert.equal(w.$('inscricao-confirmar').hidden, true); assert.match(w.$('campaign-error').textContent, /mudou ou terminou/);
    await w.$('confirmar').click(); await settle(); assert.equal(w.posts().length, 0);
});

test('na moldura: usa o cliente da moldura (sem /api/config); sem cliente mostra erro; com semAcesso não chama a API', async () => {
    const a = setup({ boot: true }); const app = await a.ready;
    assert.ok(app); assert.equal(a.state.calls[0].url, '/api/campaigns'); assert.ok(!a.state.calls.some(c => c.url === '/api/config'));
    const b = setup({ boot: true, semCliente: true }); await b.ready;
    assert.match(b.$('campaign-error').textContent, /Não foi possível iniciar a página/); assert.equal(b.state.calls.length, 0);
    const c = setup({ boot: true, semAcesso: true }); await c.ready; assert.equal(c.state.calls.length, 0); assert.equal(c.$('campaign-error').textContent, '');
    const e = setup({ boot: true, semMetis: true }); await e.ready;
    assert.match(e.$('campaign-error').textContent, /Não foi possível iniciar a página/); assert.equal(e.state.calls.length, 0);
    const d = setup({ semRetrato: true }); await d.ready; assert.equal(d.card(OF.helena).children[0].text(), 'HB', 'sem o componente: iniciais');
});

test('documento: na moldura, CSP (sem script embutido nem on*=), retrato antes do script, ids usados existem, impressão limpa', () => {
    assert.match(html, /<metis-shell atual="inscricoes" trilha="Inscrições">/);
    assert.doesNotMatch(html, /SGTCA|campaigns\.css|profile-menu|Voltar ao início/);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
    assert.doesNotMatch(html, /https?:\/\//);
    assert.ok(html.indexOf('/assets/metis-retrato.js') > 0 && html.indexOf('/assets/metis-retrato.js') < html.indexOf('/assets/campaigns.js'));
    const usados = [...script.matchAll(/\$\('([\w-]+)'\)/g)].map(m => m[1]);
    for (const id of new Set(usados)) assert.match(html, new RegExp(`id="${id}"`), `id ${id} no HTML`);
    const css = readFileSync(join(__dirname, '../public/metis.css'), 'utf8');
    const print = css.slice(css.indexOf('@media print'));
    for (const sel of ['.rail', '.top', '.tabbar', '.comprovante__acoes', '.feito__prox']) assert.ok(print.includes(sel), `impressão esconde ${sel}`);
    assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|eval\(|new Function/);
});

test('comprovante: logotipo do colégio antes do título (canto superior esquerdo); versão escura no tema claro e no papel', () => {
    const topo = html.slice(html.indexOf('comprovante__topo'), html.indexOf('</h2>', html.indexOf('comprovante__topo')));
    assert.ok(topo.indexOf('colegio-shunji-nishimura-escuro.svg') > 0 && topo.indexOf('colegio-shunji-nishimura-escuro.svg') < topo.indexOf('t-comprovante'));
    assert.equal((topo.match(/alt="Colégio Shunji Nishimura"/g) || []).length, 2);
    const css = readFileSync(join(__dirname, '../public/metis.css'), 'utf8');
    assert.match(css, /\.comprovante__topo \{ flex-direction: column; align-items: flex-start;/);
    const print = css.slice(css.indexOf('/* comprovante impresso'), css.indexOf('/* Início do orientador: abertura'));
    assert.match(print, /\.comprovante \{ order: -1;/); assert.match(print, /\.so-tema-claro \{ display: block !important; \} \.comprovante__marca \.so-tema-escuro \{ display: none !important; \}/);
    const claro = readFileSync(join(__dirname, '../public/brand/colegio-shunji-nishimura.svg'), 'utf8'), escuro = readFileSync(join(__dirname, '../public/brand/colegio-shunji-nishimura-escuro.svg'), 'utf8');
    assert.equal(escuro.replace('fill="#1B1A3D"', 'fill="white"'), claro, 'mesmo desenho, só a cor muda');
});

// ---------------------------------------------------------------- F1-C2: garantias da versão anterior (26 testes antigos) no fluxo novo
const CAMP2 = U(2);
const rotaCampanha2 = (t, detalhe2) => call => {
    if (call.url === `/api/campaigns/${CAMP2}`) return reply(200, { data: { ...detalhe2, ofertas: detalhe2.ofertas.map(x => ({ ...x })), agora_servidor: t.state.server() } });
    if (call.url === `/api/campaigns/${CAMP2}/vagas`) return reply(200, { data: { id: CAMP2, estado: detalhe2.estado, abre_em: detalhe2.abre_em, encerra_em: detalhe2.encerra_em, agora_servidor: t.state.server(), inscricao_estado: null, ofertas: detalhe2.ofertas.map(x => ({ id: x.id, capacidade: x.capacidade, vagas_restantes: x.vagas_restantes })) } });
    return null;
};
const botaoEscolher = (t, id) => t.card(id).all().find(n => n.text() === 'Escolher');

test('ação negada pela API (aberta, elegível, com vagas): "Escolher" fica desligado também depois de atualizar; lotação não libera nada', async () => {
    const t = setup({ detail: detalhe({ acoes: { inscrever: false, gerenciar: false } }) }); await t.ready;
    assert.notEqual(t.app.view, 'escolha');
    for (const k of ['helena', 'otavio', 'renato']) assert.equal(botaoEscolher(t, OF[k]).disabled, true, `${k} tem vagas, mas a API negou`);
    await botaoEscolher(t, OF.helena).click(); await settle();
    assert.equal(t.$('inscricao-confirmar').hidden, true);
    await t.$('encerrada-atualizar').click(); await settle();
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 2, 'atualizou');
    assert.equal(botaoEscolher(t, OF.helena).disabled, true);
    await botaoEscolher(t, OF.helena).click(); await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 0);
});

test('resposta 201 sem projeto: não confirma, não mostra comprovante e "Tentar de novo" manda a mesma chave', async () => {
    const t = setup(); await t.ready;
    t.state.enroll = c => reply(201, { success: true, data: { id_inscricao: INSCR, id_oferta: c.body.offerId, id_projeto: null, confirmada_em: '2027-02-01T11:02:07.400Z', replay: false } });
    await escolher(t, OF.helena); await t.$('confirmar').click(); await settle();
    assert.equal(t.app.view, 'escolha'); assert.equal(t.$('inscricao-confirmar').hidden, false);
    assert.match(t.$('confirmar-erro').textContent, /sem confirmar.*pode ter sido registrada.*mesma tentativa/);
    assert.doesNotMatch(t.$('campaign-status').textContent, /Inscrição confirmada/);
    assert.ok(t.app.pendingAttempt, 'a chave é conservada');
    t.state.enroll = null; await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 2); assert.equal(t.posts()[1].body.clientRequestId, t.posts()[0].body.clientRequestId);
    assert.equal(t.app.view, 'feita');
});

test('503 em transição: mensagem própria sem o texto do servidor, conserva escolha e chave na consulta, só o aluno repete', async () => {
    const t = setup(); await t.ready;
    t.state.enroll = () => reply(503, { code: 'SGTCA_INSCRICAO_EM_TRANSICAO', error: 'SQL segredo' });
    await escolher(t, OF.helena); await t.$('confirmar').click(); await settle();
    assert.match(t.$('confirmar-erro').textContent, /temporariamente indisponíveis/);
    assert.doesNotMatch(t.$('confirmar-erro').textContent + t.$('campaign-error').textContent, /SQL segredo/);
    assert.match(t.$('campaign-status').textContent, /não foi confirmada/);
    await t.advance(60000);
    assert.ok(t.gets(`/api/campaigns/${CAMP}/vagas`).length >= 3, 'a consulta seguiu');
    assert.equal(t.posts().length, 1, 'a consulta nunca repete o POST');
    assert.equal(t.$('inscricao-confirmar').hidden, false); assert.equal(t.$('confirmar-nome').textContent, 'Helena Brandão');
    t.state.enroll = null; await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 2); assert.equal(t.posts()[1].body.clientRequestId, t.posts()[0].body.clientRequestId);
    assert.equal(t.app.view, 'feita');
});

test('erro tardio da consulta completa depois da troca de sessão apaga a tela e não mostra o erro antigo', async () => {
    const t = setup(); await t.ready;
    t.state.detailReply = () => { t.state.session = { access_token: 'token-2', user: { id: 'student-2' } }; return reply(503, { error: 'SQL segredo' }); };
    t.state.detail.ofertas.push(offer('otavio', 'Novo orientador', 'Humanas', 5, 5, { id: U(15), id_professor: U(25) }));
    await t.advance(15000);
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 2, 'a consulta leve pediu a completa');
    assert.equal(t.$('grade').children.length, 0); assert.equal(t.$('inscricao-escolha').hidden, true);
    assert.match(t.$('campaign-error').textContent, /sessão mudou/); assert.doesNotMatch(t.$('campaign-error').textContent, /SQL|ocupado/);
});

test('POST que volta depois de sair ou de trocar para a conta B não restaura aviso, ação nem tentativa', async () => {
    for (const identidade of ['logout', 'contaB']) for (const desfecho of ['rede', 'tempo', 'http', 'sucesso']) {
        const caso = `${identidade}/${desfecho}`;
        const t = setup(); await t.ready;
        let solta; const portao = new Promise(r => { solta = r; });
        t.state.beforeReply = async c => {
            if (c.method !== 'POST') return;
            await portao;
            if (desfecho === 'rede') throw new TypeError('offline');
            if (desfecho === 'tempo') throw Object.assign(new Error('timeout'), { name: 'AbortError' });
        };
        if (desfecho === 'http') t.state.enroll = () => reply(503, { code: 'SGTCA_INSCRICAO_EM_TRANSICAO' });
        await escolher(t, OF.helena);
        const pendente = t.$('confirmar').click(); await settle();
        t.state.session = identidade === 'logout' ? null : { access_token: 'token-B', user: { id: 'student-B' } };
        if (identidade === 'logout') t.authChange(null);
        solta(); await pendente; await settle();
        assert.equal(t.$('grade').children.length, 0, caso); assert.equal(t.$('minis').children.length, 0, caso);
        for (const v of ['inscricao-escolha', 'inscricao-feita', 'inscricao-confirmar']) assert.equal(t.$(v).hidden, true, `${caso}: ${v}`);
        assert.equal(t.app.view, null, caso);
        assert.equal(t.$('campaign-status').textContent, '', caso);
        assert.match(t.$('campaign-error').textContent, /sessão mudou/, caso);
        assert.doesNotMatch(t.$('campaign-error').textContent, /mesma tentativa|Tentar de novo|confirmada/, caso);
        assert.equal(t.app.pendingAttempt, null, caso);
        assert.equal(t.posts().length, 1, caso);
        const n = t.state.calls.length; await t.advance(120000); assert.equal(t.state.calls.length, n, `${caso}: parou de consultar`);
        await t.$('confirmar').click(); await settle(); assert.equal(t.posts().length, 1, `${caso}: confirmação antiga não reenvia`);
    }
});

test('fim do prazo pela hora do servidor: fecha a confirmação e barra o envio, mesmo antes do próximo segundo ou da consulta', async () => {
    const t = setup({ detail: detalhe({ encerra_em: new Date(T0 + 5000).toISOString() }) }); await t.ready;
    await escolher(t, OF.helena); assert.equal(t.$('inscricao-confirmar').hidden, false);
    t.state.clock = T0 + 5200; // passou do prazo; o tique de 1 s ainda não rodou
    await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 0, 'não envia depois do prazo');
    await t.advance(1000);
    assert.equal(t.app.view, 'encerrada'); assert.equal(t.$('inscricao-confirmar').hidden, true);
    await t.$('confirmar').click(); await settle(); assert.equal(t.posts().length, 0);
});

test('consulta com a confirmação aberta: não fecha o diálogo nem tira o foco, nem rouba o foco de outro controle', async () => {
    const t = setup(); await t.ready;
    await escolher(t, OF.helena);
    t.$('confirmar-voltar').focus();
    await t.advance(15000);
    assert.equal(t.gets(`/api/campaigns/${CAMP}/vagas`).length, 1);
    assert.equal(t.$('inscricao-confirmar').hidden, false); assert.equal(t.doc.activeElement, t.$('confirmar-voltar'));
    assert.equal(t.$('confirmar').disabled, false);
    // conjunto de ofertas mudou: a campanha é recarregada e os cartões refeitos, mas o diálogo e o foco ficam
    t.state.detail.ofertas.push(offer('otavio', 'Novo orientador', 'Humanas', 5, 5, { id: U(15), id_professor: U(25) }));
    await t.advance(20000);
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 2);
    assert.equal(t.$('inscricao-confirmar').hidden, false); assert.equal(t.doc.activeElement, t.$('confirmar-voltar'));
    await t.$('confirmar-voltar').click();
    t.$('busca').focus();
    await t.advance(20000);
    assert.equal(t.doc.activeElement, t.$('busca'));
});

test('orientador retirado durante a confirmação: o diálogo fecha e outra escolha segue sem tentativa pendente', async () => {
    const t = setup(); await t.ready;
    await escolher(t, OF.helena);
    t.state.detail.ofertas = t.state.detail.ofertas.filter(o => o.id !== OF.helena);
    await t.advance(15000);
    assert.equal(t.gets(`/api/campaigns/${CAMP}`).length, 2);
    assert.equal(t.$('inscricao-confirmar').hidden, true, 'o diálogo do orientador retirado fecha');
    await t.$('confirmar').click(); await settle(); assert.equal(t.posts().length, 0, 'confirmação antiga não envia');
    assert.equal(t.app.pendingAttempt, null);
    await escolher(t, OF.otavio); assert.equal(t.$('confirmar-nome').textContent, 'Otávio Siqueira');
    await t.$('confirmar').click(); await settle();
    assert.deepEqual(t.posts().map(p => p.body.offerId), [OF.otavio]); assert.equal(t.app.view, 'feita');
});

test('falha ambígua e depois o orientador some: não abre outra reserva e guarda a chave até ele voltar', async () => {
    const t = setup(); await t.ready;
    let falhar = true; t.state.enroll = () => { if (falhar) throw new TypeError('Failed to fetch'); return null; };
    await escolher(t, OF.helena); await t.$('confirmar').click(); await settle();
    const chave = t.app.pendingAttempt.clientRequestId;
    const helena = t.state.detail.ofertas.find(o => o.id === OF.helena);
    t.state.detail.ofertas = t.state.detail.ofertas.filter(o => o.id !== OF.helena);
    await t.advance(15000);
    assert.equal(t.$('inscricao-confirmar').hidden, true);
    await escolher(t, OF.otavio);
    assert.equal(t.$('inscricao-confirmar').hidden, true, 'nenhuma nova reserva com a anterior sem resposta');
    assert.match(t.$('campaign-error').textContent, /ficou sem resposta/);
    await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 1); assert.equal(t.app.pendingAttempt.clientRequestId, chave);
    t.state.detail.ofertas.push(helena); falhar = false;
    await t.advance(20000);
    await escolher(t, OF.otavio);
    assert.equal(t.$('confirmar-nome').textContent, 'Helena Brandão', 'volta para a tentativa em aberto');
    await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 2);
    assert.deepEqual(t.posts()[1].body, { offerId: OF.helena, clientRequestId: chave });
    assert.equal(t.app.view, 'feita');
});

test('elegibilidade revogada durante a confirmação: fecha o diálogo e a confirmação antiga não envia, nem depois de voltar', async () => {
    const t = setup(); await t.ready;
    await escolher(t, OF.helena);
    t.state.vagasReply = () => reply(403, { code: 'SGTCA_ACESSO_NEGADO' });
    await t.advance(15000);
    assert.equal(t.$('inscricao-confirmar').hidden, true); assert.equal(t.$('grade').children.length, 0);
    assert.match(t.$('campaign-error').textContent, /não tem acesso/);
    await t.$('confirmar').click(); await settle(); assert.equal(t.posts().length, 0);

    const u = setup(); await u.ready;
    await escolher(u, OF.helena);
    u.state.detail = { ...u.state.detail, elegivel: false, acoes: { inscrever: false, gerenciar: false }, encerra_em: '2027-02-06T21:00:00Z' };
    await u.advance(15000);
    assert.equal(u.app.view, 'encerrada'); assert.equal(u.$('encerrada-titulo').textContent, 'Esta inscrição não é da sua turma');
    assert.equal(u.$('inscricao-confirmar').hidden, true);
    await u.$('confirmar').click(); await settle(); assert.equal(u.posts().length, 0);
    u.state.detail = { ...u.state.detail, elegivel: true, acoes: { inscrever: true, gerenciar: false } };
    await u.$('encerrada-atualizar').click(); await settle();
    assert.equal(u.app.view, 'escolha'); assert.equal(u.$('inscricao-confirmar').hidden, true, 'não reabre a confirmação antiga');
    await u.$('confirmar').click(); await settle(); assert.equal(u.posts().length, 0);
});

test('trocar de campanha não descarta a tentativa ambígua: a outra campanha (mesmo id de oferta) não reserva; ao voltar, mesma chave', async () => {
    const t = setup({ list: { agora_servidor: '2027-02-01T10:00:00Z', campanhas: [{ id: CAMP, nome: 'TCA 2027', estado: 'aberta', acoes: { consultar: true } }, { id: CAMP2, nome: 'TCA 2027 B', estado: 'aberta', acoes: { consultar: true } }] } });
    t.state.rota = rotaCampanha2(t, detalhe({ id: CAMP2, nome: 'TCA 2027 B' }));
    await t.ready;
    let falhar = true; t.state.enroll = () => { if (falhar) throw new TypeError('Failed to fetch'); return null; };
    await escolher(t, OF.helena); await t.$('confirmar').click(); await settle();
    const chave = t.app.pendingAttempt.clientRequestId;
    await t.$('confirmar-voltar').click();
    t.$('campanha-seletor').value = CAMP2; await t.$('campanha-seletor').emit('change'); await settle();
    assert.equal(t.app.detalhe.id, CAMP2);
    for (const k of ['helena', 'otavio']) {
        await escolher(t, OF[k]);
        assert.equal(t.$('inscricao-confirmar').hidden, true, `${k} na outra campanha não abre reserva`);
        await t.$('confirmar').click(); await settle();
    }
    assert.equal(t.posts().length, 1); assert.equal(t.app.pendingAttempt.clientRequestId, chave);
    t.$('campanha-seletor').value = CAMP; await t.$('campanha-seletor').emit('change'); await settle();
    falhar = false;
    await escolher(t, OF.otavio); assert.equal(t.$('confirmar-nome').textContent, 'Helena Brandão');
    await t.$('confirmar').click(); await settle();
    assert.equal(t.posts().length, 2);
    assert.equal(t.posts()[1].url, `/api/campaigns/${CAMP}/enroll`);
    assert.deepEqual(t.posts()[1].body, { offerId: OF.helena, clientRequestId: chave });
});
