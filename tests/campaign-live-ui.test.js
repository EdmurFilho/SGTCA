'use strict';
// F2-H: Abertura ao vivo (coordenação) contra um DOM falso: escolha da campanha, resumo, barras por minuto, vagas por
// orientador, relógio do servidor (aparelho errado), ritmo da consulta (5–10 s, aba oculta, 429, 5xx, encerrada),
// anúncio de orientador que esgotou e as garantias de sessão. Dados fictícios.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const script = readFileSync(join(__dirname, '../public/campaign-live.js'), 'utf8');
const html = readFileSync(join(__dirname, '../abertura_ao_vivo.html'), 'utf8');

class El {
    constructor(tag, doc) {
        this.tagName = String(tag).toUpperCase(); this.doc = doc; this.children = []; this.parentNode = null;
        this.attrs = {}; this.listeners = {}; this._text = ''; this.hidden = false; this.disabled = false; this.value = ''; this.selected = false;
        this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } };
        const cls = new Set(); this._cls = cls;
    }
    set className(v) { this._cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => this._cls.add(c)); } get className() { return [...this._cls].join(' '); }
    set textContent(v) { this._text = String(v); this.children = []; } get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    setAttribute(k, v) { if (k === 'class') this.className = v; else this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    append(...nodes) { for (const n of nodes) { const x = typeof n === 'string' ? Object.assign(new El('#text', this.doc), { _text: n }) : n; x.parentNode = this; this.children.push(x); } }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    emit(name) { return Promise.all((this.listeners[name] || []).map(fn => fn({ target: this }))); }
    click() { return this.emit('click'); }
    focus() { this.doc.activeElement = this; }
    text() { return this.textContent.replace(/\s+/g, ' ').trim(); }
}
function makeDoc() {
    const doc = { ids: new Map(), visibilityState: 'visible', listeners: {} };
    doc.createElement = tag => new El(tag, doc);
    doc.getElementById = id => { if (!doc.ids.has(id)) { const e = new El('div', doc); e.attrs.id = id; doc.ids.set(id, e); } return doc.ids.get(id); };
    doc.addEventListener = (n, fn) => (doc.listeners[n] ||= []).push(fn);
    doc.emit = n => Promise.all((doc.listeners[n] || []).map(fn => fn({})));
    return doc;
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
function reply(status, payload, headers = {}) { return { ok: status < 400, status, headers: { get: k => headers[k] ?? null }, json: async () => payload }; }

const U = n => `123e4567-e89b-42d3-a456-4266141740${String(n).padStart(2, '0')}`;
const CAMP = U(1), OUTRA = U(2), SEM_GESTAO = U(3);
const T0 = Date.parse('2027-02-01T11:03:20Z'); // 8h03 em Brasília
function abertura(state, extra = {}) {
    const agora = state.clock + state.skew, minuto = Math.floor(agora / 60000) * 60000;
    return { id: state.campanha, codigo: 'TCA-2027', nome: 'TCA 2027', estado: state.estado, abre_em: state.abre_em, encerra_em: '2027-02-05T21:00:00Z',
        agora_servidor: new Date(agora).toISOString(),
        totais: { ofertas: 3, capacidade: 22, ocupadas: 13, vagas_restantes: 9, ofertas_esgotadas: 1, elegiveis: 40, sem_inscricao: 27, inscritos: 13, ultima_em: null },
        por_minuto: Array.from({ length: 12 }, (_, i) => ({ minuto: new Date(minuto - (11 - i) * 60000).toISOString(), inscricoes: i === 9 ? 8 : i === 10 ? 4 : i === 11 ? 1 : 0 })),
        ofertas: state.ofertas.map(o => ({ ...o })),
        ...(state.por_etapa ? { por_etapa: state.por_etapa.map(e => ({ ...e })) } : {}), ...(state.antecipada ? { inscricao_antecipada_em: state.antecipada } : {}), ...extra };
}
const ofertas = () => [
    { id: U(11), professor: 'Helena Brandão', etapa: 'Etapa 1', capacidade: 10, ocupadas: 3, vagas_restantes: 7, visivel: true, ultima_em: null, esgotou_em: null },
    { id: U(12), professor: 'Inês Albuquerque', etapa: 'Etapa 1', capacidade: 8, ocupadas: 8, vagas_restantes: 0, visivel: true, ultima_em: '2027-02-01T11:02:07Z', esgotou_em: '2027-02-01T11:02:07Z' },
    { id: U(13), professor: 'Renato Vasques', etapa: 'Etapa 1', capacidade: 4, ocupadas: 3, vagas_restantes: 1, visivel: true, ultima_em: null, esgotou_em: null },
    { id: U(14), professor: 'Professor afastado', etapa: 'Etapa 1', capacidade: 2, ocupadas: 0, vagas_restantes: 2, visivel: false, ultima_em: null, esgotou_em: null },
];

function setup(o = {}) {
    const doc = makeDoc();
    const state = { clock: T0, skew: 0, campanha: CAMP, estado: 'aberta', abre_em: '2027-02-01T11:00:00Z', ofertas: ofertas(), random: 0.5,
        session: { access_token: 'tok', user: { id: 'coord-1' } }, calls: [], timers: new Map(), next: 1, ...o };
    const agendar = (fn, ms) => { const id = state.next++; state.timers.set(id, { fn, at: state.clock + Math.max(0, ms), ms }); return id; };
    const cancelar = id => state.timers.delete(id);
    let authListener;
    const client = { auth: { async getSession() { return { data: { session: state.session } }; }, onAuthStateChange(fn) { authListener = fn; }, async signOut() { state.signedOut = true; } } };
    const fetchFn = async (url, opts = {}) => {
        state.calls.push({ url, at: state.clock, auth: opts.headers?.Authorization });
        if (state.antes) await state.antes(url);
        if (url === '/api/campaigns') return reply(200, { data: { agora_servidor: new Date(state.clock + state.skew).toISOString(), campanhas: state.lista || [
            { id: SEM_GESTAO, nome: 'Só consulta', estado: 'aberta', acoes: { consultar: true } },
            { id: OUTRA, nome: 'TCA 2026', estado: 'encerrada', acoes: { gerenciar: true } },
            { id: CAMP, nome: 'TCA 2027', estado: state.estado, acoes: { gerenciar: true } }] } });
        if (url.endsWith('/abertura')) {
            if (state.resposta) { const r = state.resposta(url); if (r) return r; }
            return reply(200, { data: abertura({ ...state, campanha: url.split('/')[3] }) });
        }
        return reply(404, {});
    };
    for (const id of ['ao-painel', 'ao-espera', 'ao-campanha-linha', 'ao-erro', 'ao-ofertas-vazio']) doc.getElementById(id).hidden = true; // como no HTML
    const window = { document: doc, METIS_ABERTURA_SEM_BOOT: true, setTimeout: agendar, clearTimeout: cancelar };
    const ctx = vm.createContext({ window, fetch: fetchFn, AbortController, Intl, URLSearchParams, setTimeout: agendar, clearTimeout: cancelar });
    vm.runInContext(script, ctx, { filename: 'campaign-live.js' });
    const api = window.MetisAberturaAoVivo;
    const app = api.start(client, { agendar, cancelar, agoraLocal: () => state.clock, aleatorio: () => state.random, busca: o.busca || '' });
    const $ = id => doc.getElementById(id);
    async function advance(ms) {
        const target = state.clock + ms;
        for (;;) {
            const due = [...state.timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            state.clock = Math.max(state.clock, due[1].at); state.timers.delete(due[0]); due[1].fn(); await settle(); // sem esperar: resposta lenta fica pendente
        }
        state.clock = target; await settle();
    }
    const consultas = (id = CAMP) => state.calls.filter(c => c.url === `/api/campaigns/${id}/abertura`);
    return { state, doc, api, app, $, advance, consultas, ready: app.pronto.then(settle), auth: s => authListener?.('x', s) };
}

test('documento: na moldura, sem script embutido nem on*, scripts na ordem; rota e asset registrados', () => {
    assert.match(html, /<metis-shell atual="campanhas" trilha="Coordenação \/ Campanhas \/ Abertura ao vivo">/);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'sem script embutido');
    assert.doesNotMatch(html, /\son[a-z]+=/i, 'sem atributo on*');
    assert.doesNotMatch(html, /https?:\/\//i, 'sem recurso de fora');
    const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(scripts, ['/assets/metis-theme.js', '/vendor/supabase.js', '/assets/metis-shell.js', '/assets/campaign-live.js']);
    for (const id of ['ao-painel', 'ao-bars', 'ao-ofertas', 'ao-pulso', 'ao-contagem', 'st-inscritos', 'st-vagas', 'st-minuto', 'st-sem', 'ao-anuncio', 'ao-erro', 'ao-atualizar', 'ao-campanha'])
        assert.match(html, new RegExp(`id="${id}"`), id);
    const app = readFileSync(join(__dirname, '../src/app.js'), 'utf8');
    for (const s of ["['/campaign-live', 'abertura_ao_vivo.html']", "'campaign-live.js'"]) assert.ok(app.includes(s), s);
    assert.match(readFileSync(join(__dirname, '../coordenacao_campanhas.html'), 'utf8'), /href="\/campaign-live"/, 'link na administração de campanhas');
});

test('abre a campanha aberta que a conta gerencia; resumo, 12 barras e vagas por orientador', async () => {
    const t = setup(); await t.ready;
    assert.equal(t.app.campanhaId, CAMP, 'aberta primeiro; "Só consulta" (sem gerenciar) fica de fora');
    assert.deepEqual(t.$('ao-campanha').children.map(c => c.textContent), ['TCA 2026', 'TCA 2027']);
    assert.equal(t.$('ao-campanha-linha').hidden, false);
    assert.equal(t.$('ao-painel').hidden, false); assert.equal(t.$('ao-carregando').hidden, true);
    assert.equal(t.$('ao-sub').textContent, 'TCA 2027 · aberta até 05/02 às 18:00');
    assert.equal(t.$('st-inscritos').textContent, '13'); assert.equal(t.$('st-inscritos-rot').textContent, 'inscritos de 40 alunos elegíveis');
    assert.equal(t.$('st-vagas').textContent, '9'); assert.equal(t.$('st-vagas-rot').textContent, 'vagas restantes de 22 · 1 orientador sem vaga');
    assert.equal(t.$('st-minuto').textContent, '4'); assert.equal(t.$('st-minuto-rot').textContent, 'inscrições no último minuto (08:02)');
    assert.equal(t.$('st-sem').textContent, '27');
    const bars = t.$('ao-bars');
    assert.equal(bars.children.length, 12); assert.equal(bars.style.props['--max'], '8'); assert.equal(bars.style.props['--steps'], '12');
    const ult = bars.children[11];
    assert.ok(ult._cls.has('is-here')); assert.equal(ult.getAttribute('aria-current'), 'time');
    assert.deepEqual(ult.all().filter(n => n.tagName !== '#TEXT' && n._text).map(n => n._text), ['1', '08:03', 'agora, parcial']);
    assert.ok(bars.children[0]._cls.has('is-zero')); assert.equal(bars.children[9].style.props['--n'], '8');
    assert.equal(t.$('ao-bars-sub').textContent, 'De 07:52 a 08:03 (horário de Brasília)');
    const linhas = t.$('ao-ofertas').children;
    assert.equal(linhas.length, 4);
    const cel = tr => tr.children.map(td => td.text());
    assert.deepEqual(cel(linhas[0]), ['Helena Brandão', 'Etapa 1', '3 de 10 ocupadas', '7 livres']);
    assert.deepEqual(cel(linhas[1]), ['Inês Albuquerque', 'Etapa 1', '8 de 8 ocupadas', 'Esgotou às 08:02:07']);
    assert.equal(cel(linhas[2])[3], 'Última vaga');
    assert.equal(cel(linhas[3])[3], 'Fora da lista dos alunos');
    const meter = linhas[0].all().find(n => n.getAttribute('role') === 'meter');
    assert.equal(meter.getAttribute('aria-valuenow'), '3'); assert.equal(meter.getAttribute('aria-valuemax'), '10'); assert.equal(meter.children[0].style.props['--v'], '30%');
    assert.equal(t.$('ao-ofertas-sub').textContent, '3 orientadores na lista dos alunos');
    assert.equal(t.$('ao-pulso').textContent, 'Atualizado agora');
    assert.equal(t.$('ao-anuncio').textContent, '', 'a primeira carga não anuncia');
    assert.ok(t.state.calls.every(c => c.auth === 'Bearer tok'));
});

test('?campanha= escolhe a campanha; campanha que a conta não gerencia não é aberta', async () => {
    const t = setup({ busca: `?campanha=${OUTRA}`, estado: 'encerrada' }); await t.ready;
    assert.equal(t.app.campanhaId, OUTRA); assert.equal(t.consultas(OUTRA).length, 1);
    const u = setup({ busca: `?campanha=${SEM_GESTAO}` }); await u.ready;
    assert.equal(u.app.campanhaId, CAMP); assert.equal(u.consultas(SEM_GESTAO).length, 0);
    assert.match(u.$('ao-erro-t').textContent, /não está entre as que você gerencia/); assert.equal(u.$('ao-erro').hidden, false);
    const v = setup({ lista: [{ id: SEM_GESTAO, estado: 'aberta', acoes: { consultar: true } }] }); await v.ready;
    assert.match(v.$('ao-erro-t').textContent, /Nenhuma campanha que você gerencia/);
    assert.equal(v.state.calls.length, 1, 'nem consulta a abertura');
});

test('ritmo: 5–10 s com variação, um pedido por vez, mais lento com a aba oculta (não para), volta logo', async () => {
    const t = setup(); await t.ready;
    assert.equal(t.consultas().length, 1);
    await t.advance(7499); assert.equal(t.consultas().length, 1);
    await t.advance(1); assert.equal(t.consultas().length, 2, '7,5 s com variação 0,5');
    t.state.random = 0; assert.equal(t.app.ritmo.intervalo(), 5000, 'piso 5 s');
    t.state.random = 0.9999; assert.equal(t.app.ritmo.intervalo(), 10000, 'teto 10 s');
    t.state.random = 0.5;
    await t.advance(7500); await t.advance(7500); await t.advance(7500); assert.equal(t.consultas().length, 5, '~8 por minuto');
    // resposta lenta: nunca dois pedidos ao mesmo tempo
    let solta; t.state.antes = url => url.endsWith('/abertura') ? new Promise(r => { solta = r; }) : null;
    await t.advance(7500); assert.equal(t.consultas().length, 6);
    await t.advance(30000); assert.equal(t.consultas().length, 6, 'espera a resposta');
    t.state.antes = null; solta(); await t.advance(0);
    await t.advance(7500); assert.equal(t.consultas().length, 7);
    // aba oculta: ~1 min
    t.doc.visibilityState = 'hidden'; await t.doc.emit('visibilitychange');
    await t.advance(7500); const n = t.consultas().length;
    await t.advance(59000); assert.equal(t.consultas().length, n, 'nada antes de ~1 min');
    await t.advance(1500); assert.equal(t.consultas().length, n + 1, 'desacelera, não para');
    t.doc.visibilityState = 'visible'; await t.doc.emit('visibilitychange');
    await t.advance(1300); assert.equal(t.consultas().length, n + 2, 'na volta da aba consulta em 0,5–2 s');
});

test('recuo: 429 respeita Retry-After; 503 e rede recuam de 30 s e dobram; os dados ficam e o aviso é discreto', async () => {
    const t = setup(); await t.ready;
    t.state.resposta = () => reply(429, { code: 'RATE_LIMITED' }, { 'Retry-After': '90' });
    await t.advance(7500); const n = t.consultas().length;
    assert.match(t.$('ao-pulso').textContent, /Muitas consultas em pouco tempo\. Nova tentativa em 9\d s/);
    assert.equal(t.$('ao-erro').hidden, true, 'sem alerta grande: os números anteriores continuam');
    assert.equal(t.$('st-inscritos').textContent, '13');
    await t.advance(89000); assert.equal(t.consultas().length, n, 'respeita Retry-After');
    t.state.resposta = () => reply(503, { error: 'detalhe interno' });
    await t.advance(5000); assert.equal(t.consultas().length, n + 1);
    assert.doesNotMatch(t.$('ao-pulso').textContent, /detalhe interno/);
    const at = t.state.clock;
    await t.advance(200000);
    const ts = t.consultas().slice(n + 1).map(c => c.at - at);
    assert.ok(ts[0] >= 57000 && ts[0] <= 66000, `recuo: 30 s → 60 s (+ até 5 s) (${ts})`);
    assert.ok(ts[1] - ts[0] >= 120000 && ts[1] - ts[0] <= 125000, `e dobra de novo: 120 s (${ts})`);
    t.state.resposta = null; t.state.random = 0.5;
    await t.advance(400000);
    assert.match(t.$('ao-pulso').textContent, /^Atualizado/);
    const depois = t.consultas().length; await t.advance(7500); assert.equal(t.consultas().length, depois + 1, 'volta ao ritmo normal');
});

test('antes da abertura: contagem pela hora do SERVIDOR (aparelho 3 h atrasado), consulta lenta, acelera na hora', async () => {
    const abre = T0 + 125000; // abre daqui a 2 min 5 s pelo servidor
    const t = setup({ estado: 'agendada', abre_em: new Date(abre).toISOString(), skew: 0 });
    t.state.clock = T0 - 3 * 3600e3; t.state.skew = 3 * 3600e3; // aparelho 3 h atrasado
    await t.ready;
    assert.equal(t.$('ao-espera').hidden, false);
    assert.equal(t.$('ao-contagem').textContent, '00:02:05');
    assert.match(t.$('ao-sub').textContent, /abre 01\/02 às 08:05/);
    await t.advance(1000); assert.equal(t.$('ao-contagem').textContent, '00:02:04');
    await t.advance(59000); assert.equal(t.consultas().length, 2, 'lenta: ~1 por minuto');
    // a resposta continua dizendo "agendada" até a abertura; na hora, o tique abre e consulta em 1–4 s
    await t.advance(65000);
    t.state.estado = 'aberta';
    const antes = t.consultas().length;
    await t.advance(4000);
    assert.equal(t.consultas().length, antes + 1, 'consulta logo depois de abrir');
    assert.equal(t.$('ao-espera').hidden, true);
    await t.advance(7500); assert.equal(t.consultas().length, antes + 2, 'agora 5–10 s');
});

test('encerrada: mostra os números e para de consultar; "Atualizar" consulta uma vez', async () => {
    const t = setup({ estado: 'encerrada', busca: `?campanha=${CAMP}` }); await t.ready;
    await t.advance(600000); assert.equal(t.consultas().length, 1, 'nada sozinho');
    assert.match(t.$('ao-pulso').textContent, /^Atualizado às 08:03:20$/);
    assert.equal(t.$('ao-atualizar').disabled, false);
    await t.$('ao-atualizar').click(); await t.advance(0);
    assert.equal(t.consultas().length, 2);
    await t.advance(600000); assert.equal(t.consultas().length, 2);
});

test('anuncia ao leitor de tela só o orientador que esgotou desde a consulta anterior', async () => {
    const t = setup(); await t.ready;
    await t.advance(7500); assert.equal(t.$('ao-anuncio').textContent, '');
    Object.assign(t.state.ofertas[2], { ocupadas: 4, vagas_restantes: 0, esgotou_em: '2027-02-01T11:03:25Z' });
    await t.advance(7500);
    assert.equal(t.$('ao-anuncio').textContent, 'Renato Vasques não tem mais vagas.');
    assert.equal(t.$('ao-ofertas').children[2].children[3].text(), 'Esgotou às 08:03:25');
});

test('trocar de campanha consulta a nova e descarta a anterior', async () => {
    const t = setup(); await t.ready;
    t.$('ao-campanha').value = OUTRA; await t.$('ao-campanha').emit('change'); await t.advance(0);
    assert.equal(t.app.campanhaId, OUTRA); assert.equal(t.consultas(OUTRA).length, 1);
    assert.equal(t.app.dados.id, OUTRA);
});

test('sessão: 401 apaga e sai; 403 apaga e avisa; troca de conta no meio apaga; resposta incompleta não desenha', async () => {
    const a = setup(); await a.ready;
    a.state.resposta = () => reply(401, {});
    await a.advance(7500);
    assert.equal(a.state.signedOut, true); assert.equal(a.$('ao-painel').hidden, true); assert.equal(a.$('ao-ofertas').children.length, 0);
    assert.match(a.$('ao-erro-t').textContent, /expirou/);
    const n = a.consultas().length; await a.advance(600000); assert.equal(a.consultas().length, n, 'a consulta para');

    const b = setup({ resposta: () => reply(403, {}) }); await b.ready;
    assert.match(b.$('ao-erro-t').textContent, /não acompanha a abertura/); assert.equal(b.$('ao-painel').hidden, true);
    await b.advance(600000); assert.equal(b.consultas().length, 1);

    const c = setup(); await c.ready;
    c.state.antes = url => { if (url.endsWith('/abertura')) c.state.session = { access_token: 'outro', user: { id: 'coord-2' } }; };
    await c.advance(7500);
    assert.equal(c.$('ao-painel').hidden, true); assert.match(c.$('ao-erro-t').textContent, /sessão mudou/);
    assert.equal(c.$('ao-bars').children.length, 0);

    const d = setup(); await d.ready; d.auth({ user: { id: 'coord-2' } });
    assert.equal(d.app.bloqueado, true); assert.equal(d.$('ao-painel').hidden, true);

    const e = setup({ resposta: () => reply(200, { data: { id: CAMP, totais: {} } }) }); await e.ready;
    assert.equal(e.$('ao-painel').hidden, true); assert.match(e.$('ao-erro-t').textContent, /incompleta.*Atualizar/);
});

test('relógio: guarda a amostra de menor ida e volta; troca se envelhecer ou se o aparelho mudar de hora', async () => {
    const t = setup(); await t.ready;
    const { criarRelogio } = t.api.util;
    let local = 1_000_000; const r = criarRelogio(() => local);
    r.sincronizar(new Date(5_000_000).toISOString(), local - 200, local); // ida e volta 200 ms
    assert.equal(r.agora(), 5_000_100);
    local += 1000; // pico: resposta de 4 s com o servidor 300 ms "à frente" do que a meia ida e volta supõe
    assert.equal(r.sincronizar(new Date(5_001_000 - 2000 + 300).toISOString(), local - 4000, local), false, 'amostra pior é ignorada');
    assert.equal(r.agora(), 5_001_100);
    local += 1000;
    assert.equal(r.sincronizar(new Date(5_002_050).toISOString(), local - 100, local), true, 'amostra melhor substitui');
    assert.equal(r.agora(), 5_002_100);
    local += 3600e3; // o aparelho foi acertado 1 h para a frente; a amostra nova (ruim) discorda de tudo: aceita
    assert.equal(r.sincronizar(new Date(5_002_100 + 1000).toISOString(), local - 3000, local), true);
    assert.equal(r.agora(), 5_002_100 + 1000 + 1500);
    local += 700_000; // mais de 10 min: aceita mesmo com ida e volta maior
    assert.equal(r.sincronizar(new Date(6_000_000).toISOString(), local - 5000, local), true);
});

const etapa = (n, nome, extra) => ({ id: U(40 + n), nome, ofertas: 2, capacidade: 10, ocupadas: 4, vagas_restantes: 6, ofertas_esgotadas: 0, elegiveis: 10, sem_inscricao: 6, ...extra });

test('F4-P: subtotais por etapa educacional — a etapa esgotada aparece mesmo com sobra na outra; uma etapa só não repete os totais', async () => {
    const t = setup({ por_etapa: [etapa(1, 'Anos finais', { ocupadas: 10, vagas_restantes: 0, ofertas_esgotadas: 2, sem_inscricao: 3, elegiveis: 13 }), etapa(2, 'Ensino médio')] });
    await t.ready;
    assert.equal(t.$('ao-etapas').hidden, false);
    const linhas = t.$('ao-etapas-lista').children;
    assert.deepEqual(linhas.map(l => l.children[0].text()), ['Anos finais', 'Ensino médio']);
    assert.equal(linhas[0].children[1].text(), '3 sem inscrição de 13');
    assert.equal(linhas[0].children[2].children[1].text(), '0 vagas restantes de 10');
    assert.equal(linhas[0].children[3].text(), 'Esgotada · 3 alunos sem vaga');
    assert.equal(linhas[0].children[3].children[0].className, 'chip chip--danger');
    assert.equal(linhas[1].children[3].text(), 'Vagas para todos');
    assert.equal(linhas[0].children[2].children[0].getAttribute('aria-valuetext'), '10 de 10 ocupadas');
    // falta parcial
    t.state.por_etapa = [etapa(1, 'Anos finais', { vagas_restantes: 2, sem_inscricao: 5 }), etapa(2, 'Ensino médio', { sem_inscricao: 0, ocupadas: 10, vagas_restantes: 0 })];
    await t.advance(10000);
    assert.equal(t.$('ao-etapas-lista').children[0].children[3].text(), 'Faltam 3 vagas');
    assert.equal(t.$('ao-etapas-lista').children[1].children[3].text(), 'Todos inscritos');
    // a etapa que fica sem vaga com aluno sem inscrição é anunciada uma vez
    t.state.por_etapa = [etapa(1, 'Anos finais', { vagas_restantes: 0, sem_inscricao: 2 }), etapa(2, 'Ensino médio')];
    await t.advance(10000);
    assert.equal(t.$('ao-anuncio').textContent, 'Anos finais: acabaram as vagas da etapa.');
    // uma etapa só: a seção some (os totais já são da etapa)
    const um = setup({ por_etapa: [etapa(1, 'Ensino médio')] }); await um.ready;
    assert.equal(um.$('ao-etapas').hidden, true);
    // servidor sem a 111 (sem por_etapa): a página funciona como antes
    const antigo = setup(); await antigo.ready;
    assert.equal(antigo.$('ao-etapas').hidden, true); assert.equal(antigo.$('ao-painel').hidden, false);
    assert.doesNotMatch(html.slice(html.indexOf('id="ao-etapas"'), html.indexOf('id="ao-bars-t"')), /aluno [A-Z]/, 'nenhum aluno identificado');
});

test('F4-P: janela antecipada — a data aparece na espera; com ela aberta a consulta fica no ritmo de 5–10 s até a abertura geral', async () => {
    const abre = T0 + 3600e3, ant = T0 + 125000;
    const t = setup({ estado: 'agendada', abre_em: new Date(abre).toISOString(), antecipada: new Date(ant).toISOString() });
    await t.ready;
    assert.equal(t.$('ao-antecipada').hidden, false);
    assert.match(t.$('ao-antecipada').textContent, /^Inscrição antecipada \(vaga garantida\): 01\/02 às 08:05/);
    assert.match(t.$('ao-sub').textContent, /inscrição antecipada 01\/02 às 08:05 · abre 01\/02 às 09:03/);
    await t.advance(60000); assert.equal(t.consultas().length, 2, 'antes da janela antecipada: ~1 por minuto');
    await t.advance(65000); // passou da data antecipada pela hora do servidor

    const antes = t.consultas().length;
    await t.advance(4000); assert.equal(t.consultas().length, antes + 1, 'consulta logo depois de abrir a janela antecipada');
    assert.match(t.$('ao-sub').textContent, /inscrição antecipada aberta · abertura geral 01\/02 às 09:03/);
    assert.match(t.$('ao-antecipada').textContent, /aberta desde/);
    assert.equal(t.$('ao-espera').hidden, false, 'a contagem da abertura geral continua');
    await t.advance(7500); assert.equal(t.consultas().length, antes + 2, 'agora 5–10 s');
});

test('F4-R4 (M-7): com a janela antecipada já aberta, a abertura geral também dispara a conferência rápida (1–4 s)', async () => {
    // janela antecipada aberta há 1 min; abertura geral em 23 s. Ritmo de 7,5 s: consultas em +7,5, +15, +22,5 e +30 s.
    const t = setup({ estado: 'agendada', abre_em: new Date(T0 + 23000).toISOString(), antecipada: new Date(T0 - 60000).toISOString() });
    await t.ready;
    await t.advance(23000);
    const antes = t.consultas().length;
    await t.advance(4000); // sem a correção, a próxima consulta só viria em +30 s
    assert.equal(t.consultas().length, antes + 1, 'consulta logo depois da abertura geral');
    assert.equal(t.$('ao-espera').hidden, true);
});
