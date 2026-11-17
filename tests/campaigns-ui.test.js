'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const script = readFileSync(join(__dirname, '../public/campaigns.js'), 'utf8');
const html = readFileSync(join(__dirname, '../campanhas.html'), 'utf8');

class Element {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.textContent = ''; this.value = ''; this.hidden = false; this.disabled = false; this.className = ''; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    emit(name, event = {}) { return this.listeners[name]?.({ preventDefault() {}, ...event }); }
    setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); }
    querySelectorAll(selector) { return this.children.flatMap(child => [...(child.tag === selector ? [child] : []), ...child.querySelectorAll(selector)]); }
    focus() { this.focused = true; if (this.ownerDocument) this.ownerDocument.activeElement = this; }
}

const campaign = (overrides = {}) => ({ id: 'campaign-1', codigo: '2026-TCA', nome: 'Orientação 2026', estado: 'aberta', abre_em: '2026-09-17T10:00:00Z', encerra_em: '2026-09-19T20:00:00Z', agora_servidor: '2026-09-17T12:00:00Z', acoes: { consultar: true }, ...overrides });
const offer = (overrides = {}) => ({ id: 'offer-1', id_etapa: 'stage-1', id_professor: 'teacher-1', nome_professor: 'Professora Ana', area_interesse: 'Ciências', capacidade: 2, vagas_restantes: 1, ...overrides });
const campaignDetail = (overrides = {}) => ({ ...campaign(), elegivel: true, inscricao: null, ofertas: [offer()], acoes: { inscrever: true, gerenciar: false, intervir: false }, ...overrides });

async function settle() { for (let index = 0; index < 10; index++) await new Promise(setImmediate); }

function setup(overrides = {}) {
    const ids = ['campaign-error', 'campaign-status', 'campaign-browser', 'campaign-list', 'campaign-refresh', 'campaign-detail', 'campaign-detail-content', 'campaign-back'];
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    nodes['campaign-detail'].hidden = true;
    const timers = new Map(); let nextTimer = 1; let authListener;
    const calls = [];
    const state = {
        session: { access_token: 'token-1', user: { id: 'student-1' } },
        list: { agora_servidor: '2026-09-17T12:00:00Z', campanhas: [campaign()] },
        detail: campaignDetail(), enrollStatus: 201, enrollError: null, networkFailure: false, ...overrides,
    };
    const client = { auth: {
        async getSession() { return { data: { session: state.session } }; },
        onAuthStateChange(fn) { authListener = fn; },
        async signOut() { state.signedOut = true; },
    } };
    const document = new Element('document');
    document.body = new Element('body');
    document.activeElement = document.body;
    for (const node of Object.values(nodes)) node.ownerDocument = document;
    document.visibilityState = 'visible';
    document.createElement = tag => Object.assign(new Element(tag), { ownerDocument: document });
    document.getElementById = id => {
        if (nodes[id]) return nodes[id];
        const all = Object.values(nodes).flatMap(node => [node, ...walk(node)]);
        return all.find(node => node.id === id) || null;
    };
    const walk = node => node.children.flatMap(child => [child, ...walk(child)]);
    const context = vm.createContext({
        window: { metis: state.semMetis ? undefined : { pronto: Promise.resolve({ perfil: { nome: 'Aluno' }, menu: [], itens: [], semAcesso: state.semAcesso === true }), cliente: state.semCliente ? null : client } }, document, AbortController,
        crypto: { randomUUID: (() => { let value = 0; return () => `request-${++value}`; })() },
        Date: class extends Date { static now() { return state.clock ?? Date.now(); } }, URLSearchParams,
        setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
        clearTimeout: id => timers.delete(id),
        fetch: async (url, options = {}) => {
            calls.push({ url, ...options });
            if (url === '/api/config') return response(200, { supabaseUrl: 'http://local.test', supabaseAnon: 'public' });
            if (options.method === 'POST' && state.beforePost) await state.beforePost();
            if (state.networkFailure && options.method === 'POST') throw new TypeError('offline');
            if (options.method === 'POST') {
                if (state.enrollStatus >= 400) return response(state.enrollStatus, state.enrollError || { error: 'Conflito', code: 'SGTCA_VAGAS_ESGOTADAS' });
                const data = { id_inscricao:'enrollment-1', id_oferta:JSON.parse(options.body).offerId,
                    id_projeto: state.projectId === undefined ? '123e4567-e89b-42d3-a456-426614174004' : state.projectId,
                    confirmada_em:'2026-09-17T12:02:00Z', replay:false };
                if (data.id_projeto) state.detail = { ...state.detail, inscricao:{...data,estado:'confirmada'},acoes:{...state.detail.acoes,inscrever:false} };
                return response(201, { success:true, data });
            }
            if (url === '/api/campaigns') return response(state.readStatus || 200, state.readStatus >= 400 ? { error: 'Acesso recusado' } : { data: state.list });
            const detailResponse = response(state.detailStatus || 200, state.detailStatus >= 400 ? { error: 'Acesso recusado' } : { data: state.detail });
            if (state.rotateSessionOnDetail) detailResponse.json = async () => {
                state.session = { access_token: 'token-2', user: { id: 'student-2' } };
                return { data: state.detail };
            };
            return detailResponse;
        },
    });
    vm.runInContext(script, context, { filename: 'campaigns.js' });
    const ready = context.window.sgtcaCampaignsReady;
    return { nodes, state, calls, timers, document, ready, authChange: session => authListener?.('SIGNED_OUT', session), walk: node => [node, ...walk(node)] };
}

function response(status, payload) { return { ok: status < 400, status, json: async () => payload }; }

async function openFirst(app) {
    await app.ready;
    const button = app.nodes['campaign-list'].querySelectorAll('button')[0];
    assert.equal(button.disabled, false);
    await button.emit('click'); await settle();
}

test('lista e detalhe usam as ações da API, mantendo lotação apenas informativa', async () => {
    const app = setup({ detail: campaignDetail({ estado: 'encerrada', acoes: { inscrever: true }, ofertas: [offer({ vagas_restantes: 0 })] }) });
    await openFirst(app);
    assert.equal(app.nodes['campaign-detail'].hidden, false);
    const inputs = app.nodes['campaign-detail-content'].querySelectorAll('input');
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].disabled, true);
    assert.match(app.nodes['campaign-detail-content'].textContent + app.walk(app.nodes['campaign-detail-content']).map(node => node.textContent).join(' '), /Sem vagas/);
    assert.match(app.nodes['campaign-status'].textContent, /Horário do servidor/);
});

test('ação negada mantém ofertas desabilitadas após atualização de controles', async () => {
    const app = setup({ detail: campaignDetail({ acoes: { inscrever: false }, ofertas: [offer({ vagas_restantes: 2 })] }) });
    await openFirst(app);
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].disabled, true);
});

test('recarregamento apresenta inscrição cancelada sem mensagem de confirmação', async () => {
    const app = setup({ detail: campaignDetail({
        inscricao: { id_oferta: 'offer-1', estado: 'cancelada', confirmada_em: '2026-09-17T12:02:00Z', cancelada_em: '2026-09-18T09:00:00Z' },
        acoes: { inscrever: false },
    }) });
    await openFirst(app);
    const content = app.walk(app.nodes['campaign-detail-content']).map(node => node.textContent).join(' ');
    assert.match(content, /Inscrição cancelada/);
    assert.doesNotMatch(content, /Inscrição confirmada/);
});

test('seleção exige confirmação e envia somente oferta e chave da tentativa', async () => {
    const app = setup(); await openFirst(app);
    const radio = app.nodes['campaign-detail-content'].querySelectorAll('input')[0];
    radio.emit('change');
    const confirmation = app.document.getElementById('campaign-confirmation');
    assert.match(app.walk(confirmation).map(node => node.textContent).join(' '), /Professora Ana/);
    await confirmation.querySelectorAll('button')[0].emit('click'); await settle();
    const post = app.calls.find(call => call.method === 'POST');
    assert.deepEqual(JSON.parse(post.body), { offerId: 'offer-1', clientRequestId: 'request-1' });
    assert.equal(app.nodes['campaign-status'].textContent, 'Inscrição confirmada com sucesso.');
    const link=app.walk(app.nodes['campaign-detail-content']).find(node=>node.tag==='a');
    assert.equal(link.href,'/project?project=123e4567-e89b-42d3-a456-426614174004');
});

test('resposta sem projeto não confirma e conserva a chave para consulta da mesma tentativa', async () => {
    const app=setup({projectId:null}); await openFirst(app);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    const button=app.document.getElementById('campaign-confirmation').querySelectorAll('button')[0];
    await button.emit('click'); await settle();
    assert.match(app.nodes['campaign-error'].textContent,/mesma tentativa/);
    assert.doesNotMatch(app.nodes['campaign-status'].textContent,/sucesso/);
    app.state.projectId='123e4567-e89b-42d3-a456-426614174004';
    await button.emit('click'); await settle();
    const requests=app.calls.filter(call=>call.method==='POST').map(call=>JSON.parse(call.body));
    assert.equal(requests[0].clientRequestId,requests[1].clientRequestId);
});

test('falha ambígua preserva a chave e não presume sucesso', async () => {
    const app = setup({ networkFailure: true }); await openFirst(app);
    let radio = app.nodes['campaign-detail-content'].querySelectorAll('input')[0]; radio.emit('change');
    let button = app.document.getElementById('campaign-confirmation').querySelectorAll('button')[0];
    await button.emit('click'); await settle();
    assert.match(app.nodes['campaign-error'].textContent, /mesma tentativa/);
    app.state.networkFailure = false;
    await button.emit('click'); await settle();
    const posts = app.calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body));
    assert.equal(posts.length, 2);
    assert.equal(posts[0].clientRequestId, posts[1].clientRequestId);
    assert.equal(app.nodes['campaign-status'].textContent, 'Inscrição confirmada com sucesso.');
});

test('503 de transição preserva escolha e chave em refresh e só repete POST manualmente', async () => {
    const app = setup({ enrollStatus: 503, enrollError: { code: 'SGTCA_INSCRICAO_EM_TRANSICAO', error: 'SQL segredo' } });
    await openFirst(app);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    await app.document.getElementById('campaign-confirmation').querySelectorAll('button')[0].emit('click'); await settle();
    assert.match(app.nodes['campaign-error'].textContent, /temporariamente indisponíveis/);
    assert.doesNotMatch(app.nodes['campaign-error'].textContent, /SQL segredo/);
    assert.match(app.nodes['campaign-status'].textContent, /não foi confirmada/);
    await app.nodes['campaign-refresh'].emit('click'); await settle();
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].checked, true);
    const poll = [...app.timers.values()].find(timer => timer.ms === 20000);
    await poll.fn(); await settle();
    assert.equal(app.calls.filter(call => call.method === 'POST').length, 1);
    assert.doesNotMatch(app.walk(app.nodes['campaign-detail-content']).map(node => node.textContent).join(' '), /Inscrição confirmada/);
    app.state.enrollStatus = 201;
    await app.document.getElementById('campaign-confirmation').querySelectorAll('button')[0].emit('click'); await settle();
    const posts = app.calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body));
    assert.equal(posts.length, 2);
    assert.equal(posts[0].clientRequestId, posts[1].clientRequestId);
    assert.equal(app.nodes['campaign-status'].textContent, 'Inscrição confirmada com sucesso.');
});

test('erro de transição tardio após troca da sessão remove escolha e dados privados', async () => {
    const app = setup(); await openFirst(app);
    app.state.detailStatus = 503;
    app.state.rotateSessionOnDetail = true;
    await app.nodes['campaign-refresh'].emit('click'); await settle();
    assert.equal(app.nodes['campaign-detail'].hidden, true);
    assert.equal(app.nodes['campaign-detail-content'].children.length, 0);
    assert.equal(app.nodes['campaign-list'].children.length, 0);
    assert.match(app.nodes['campaign-error'].textContent, /sessão mudou/);
});

test('POST tardio após logout ou conta B não restaura avisos, ação ou estado da tentativa antiga', async () => {
    for (const identity of ['logout', 'userB']) for (const outcome of ['network', 'timeout', 'http', 'success']) {
        let release;
        const wait = new Promise(resolve => { release = resolve; });
        const app = setup({
            enrollStatus: outcome === 'http' ? 503 : 201,
            beforePost: async () => {
                await wait;
                if (outcome === 'network') throw new TypeError('offline');
                if (outcome === 'timeout') throw Object.assign(new Error('timeout'), { name: 'AbortError' });
            },
        });
        await openFirst(app);
        app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
        const pending = app.document.getElementById('campaign-confirmation').querySelectorAll('button')[0].emit('click');
        await settle();
        app.state.session = identity === 'logout' ? null : { access_token: 'token-B', user: { id: 'student-B' } };
        // Logout callback blocks immediately; user B also covers identity change without callback.
        if (identity === 'logout') app.authChange(null);
        release(); await pending; await settle();
        assert.equal(app.nodes['campaign-detail-content'].children.length, 0, `${identity}/${outcome}`);
        assert.equal(app.nodes['campaign-list'].children.length, 0);
        assert.equal(app.nodes['campaign-detail'].hidden, true);
        assert.equal(app.nodes['campaign-refresh'].disabled, true);
        assert.equal(app.nodes['campaign-status'].textContent, '');
        assert.match(app.nodes['campaign-error'].textContent, /sessão mudou/);
        assert.doesNotMatch(app.nodes['campaign-error'].textContent, /mesma tentativa|Confirmar inscrição|sucesso/);
        assert.equal(app.calls.filter(call => call.method === 'POST').length, 1);
        assert.equal([...app.timers.values()].some(timer => timer.ms === 20000), false);
    }
});

test('conflito de vaga é claro e atualiza o detalhe antes de nova escolha', async () => {
    const app = setup({ enrollStatus: 409 }); await openFirst(app);
    const radio = app.nodes['campaign-detail-content'].querySelectorAll('input')[0]; radio.emit('change');
    const readsBefore = app.calls.filter(call => call.url.includes('/api/campaigns/campaign-1')).length;
    await app.document.getElementById('campaign-confirmation').querySelectorAll('button')[0].emit('click'); await settle();
    assert.match(app.nodes['campaign-error'].textContent, /última vaga/);
    assert.equal(app.calls.filter(call => call.url.includes('/api/campaigns/campaign-1') && call.method !== 'POST').length, readsBefore + 1);
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('section')[0].hidden, false);
    app.state.enrollStatus = 201;
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    await app.document.getElementById('campaign-confirmation').querySelectorAll('button')[0].emit('click'); await settle();
    const posts = app.calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body));
    assert.notEqual(posts[0].clientRequestId, posts[1].clientRequestId);
});

test('401 encerra sessão e 403 remove dados anteriores', async () => {
    for (const statusCode of [401, 403]) {
        const app = setup(); await app.ready;
        app.state.readStatus = statusCode;
        app.nodes['campaign-refresh'].emit('click'); await settle();
        assert.equal(app.nodes['campaign-list'].children.length, 0);
        assert.equal(app.nodes['campaign-refresh'].disabled, true);
        if (statusCode === 401) assert.equal(app.state.signedOut, true);
    }
});

test('resposta em voo não é aplicada depois de troca da sessão atual', async () => {
    const app = setup({ rotateSessionOnDetail: true });
    await app.ready;
    await app.nodes['campaign-list'].querySelectorAll('button')[0].emit('click');
    await settle();
    assert.equal(app.nodes['campaign-detail'].hidden, true);
    assert.equal(app.nodes['campaign-list'].children.length, 0);
    assert.match(app.nodes['campaign-error'].textContent, /sessão mudou/i);
});

test('polling de 20 segundos não consulta enquanto a aba está oculta', async () => {
    const app = setup(); await app.ready;
    const count = app.calls.length;
    app.document.visibilityState = 'hidden';
    const poll = [...app.timers.values()].find(timer => timer.ms === 20000);
    assert.ok(poll); await poll.fn(); await settle();
    assert.equal(app.calls.length, count);
    assert.ok([...app.timers.values()].some(timer => timer.ms === 20000));
});

test('revisão dedicada informa campanha e etapa; voltar não envia inscrição', async () => {
    const app = setup({ detail: campaignDetail({ ofertas: [offer({ nome_etapa: 'Ensino Médio' })] }) });
    await openFirst(app);
    assert.equal(app.nodes['campaign-detail-content'].children[1].className, 'detail-grid');
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('section')[0].hidden, true);
    assert.equal(app.nodes['campaign-detail-content'].children[1].className, 'detail-grid detail-grid-single');
    const confirmation = app.document.getElementById('campaign-confirmation');
    const content = app.walk(confirmation).map(node => node.textContent).join(' ');
    assert.match(content, /Orientação 2026/);
    assert.match(content, /Ensino Médio/);
    await confirmation.querySelectorAll('button')[1].emit('click');
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('section')[0].hidden, false);
    assert.equal(app.nodes['campaign-detail-content'].children[1].className, 'detail-grid');
    assert.equal(app.calls.filter(call => call.method === 'POST').length, 0);
});

test('espera segue relógio do servidor e só libera escolha após resposta atualizada', async () => {
    const clock = Date.parse('2035-01-01T00:00:00Z');
    const app = setup({ clock, detail: campaignDetail({ estado: 'agendada', abre_em: '2026-09-17T12:00:02Z', acoes: { inscrever: false } }) });
    await openFirst(app);
    assert.match(app.document.getElementById('campaign-countdown').textContent, /00:00:02/);
    assert.equal(app.nodes['campaign-detail-content'].children[1].className, 'detail-grid detail-grid-single');
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].disabled, true);
    app.state.clock += 2000;
    await [...app.timers.values()].find(timer => timer.ms === 1000).fn();
    assert.match(app.document.getElementById('campaign-countdown').textContent, /servidor/);
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].disabled, true);
    app.state.detail = campaignDetail({ agora_servidor: '2026-09-17T12:00:02Z' });
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].disabled, false);
    assert.equal(app.nodes['campaign-detail-content'].children[1].className, 'detail-grid');
    assert.equal(app.calls.filter(call => call.method === 'POST').length, 0);
});

test('limite de encerramento desabilita confirmação mesmo antes do próximo polling', async () => {
    const app = setup({ clock: 1000000, detail: campaignDetail({ encerra_em: '2026-09-17T12:00:01Z' }) });
    await openFirst(app);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    const confirmation = app.document.getElementById('campaign-confirmation').querySelectorAll('button')[0];
    app.state.clock += 1000;
    await [...app.timers.values()].find(timer => timer.ms === 1000).fn();
    assert.equal(confirmation.disabled, true);
    await confirmation.emit('click'); await settle();
    assert.equal(app.calls.filter(call => call.method === 'POST').length, 0);
});

test('resultado confirmado ou cancelado ocupa painel único sem reabrir ofertas', async () => {
    for (const estado of ['confirmada', 'cancelada']) {
        const app = setup({ detail: campaignDetail({
            inscricao: { id_oferta: 'offer-1', estado, confirmada_em: '2026-09-17T12:02:00Z' },
            acoes: { inscrever: false },
        }) });
        await openFirst(app);
        assert.equal(app.nodes['campaign-detail-content'].children[1].className, 'detail-grid detail-grid-single');
        assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('section')[0].hidden, true);
        assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].disabled, true);
        assert.equal(app.calls.filter(call => call.method === 'POST').length, 0);
    }
});

test('polling preserva foco na revisão e não o rouba de controles externos', async () => {
    const app = setup(); await openFirst(app);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    assert.equal(app.document.activeElement.id, 'campaign-confirm-submit');
    app.document.getElementById('campaign-confirm-back').focus();
    const oldBack = app.document.activeElement;
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    assert.equal(app.document.activeElement.id, 'campaign-confirm-back');
    assert.notEqual(app.document.activeElement, oldBack);
    assert.equal(app.document.activeElement.disabled, false);
    app.nodes['campaign-back'].focus();
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    assert.equal(app.document.activeElement, app.nodes['campaign-back']);
});

test('oferta removida sai da revisão e permite nova escolha sem tentativa pendente', async () => {
    const app = setup(); await openFirst(app);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    app.state.detail = campaignDetail({ ofertas: [offer({ id: 'offer-2' })] });
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('section')[0].hidden, false);
    assert.equal(app.document.getElementById('campaign-confirm-submit'), null);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    await app.document.getElementById('campaign-confirm-submit').emit('click'); await settle();
    assert.equal(JSON.parse(app.calls.find(call => call.method === 'POST').body).offerId, 'offer-2');
});

test('remoção após falha ambígua bloqueia nova reserva e preserva chave até oferta reaparecer', async () => {
    const app = setup({ networkFailure: true }); await openFirst(app);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    await app.document.getElementById('campaign-confirm-submit').emit('click'); await settle();
    app.state.detail = campaignDetail({ ofertas: [offer({ id: 'offer-2' })] });
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    const alternative = app.nodes['campaign-detail-content'].querySelectorAll('input')[0];
    assert.equal(alternative.disabled, true);
    alternative.emit('change');
    assert.equal(app.document.getElementById('campaign-confirm-submit'), null);
    assert.equal(app.calls.filter(call => call.method === 'POST').length, 1);
    app.state.detail = campaignDetail(); app.state.networkFailure = false;
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    await app.document.getElementById('campaign-confirm-submit').emit('click'); await settle();
    const requests = app.calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body));
    assert.equal(requests[0].clientRequestId, requests[1].clientRequestId);
});

test('elegibilidade revogada limpa revisão e bloqueia confirmação antiga', async () => {
    const app = setup(); await openFirst(app);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    const oldSubmit = app.document.getElementById('campaign-confirm-submit');
    app.state.detail = campaignDetail({ elegivel: false, acoes: { inscrever: false } });
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    assert.equal(app.document.getElementById('campaign-confirm-submit'), null);
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].disabled, true);
    await oldSubmit.emit('click'); await settle();
    assert.equal(app.calls.filter(call => call.method === 'POST').length, 0);
    app.state.detail = campaignDetail();
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('section')[0].hidden, false);
    assert.equal(app.document.getElementById('campaign-confirm-submit'), null);
});

test('voltar à lista e visitar outra campanha não descarta tentativa ambígua', async () => {
    const app = setup({ networkFailure: true, list: { agora_servidor: '2026-09-17T12:00:00Z', campanhas: [campaign(), campaign({ id: 'campaign-2' })] } });
    await openFirst(app);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    await app.document.getElementById('campaign-confirm-submit').emit('click'); await settle();
    app.state.detail = campaignDetail({ ofertas: [offer({ id: 'offer-2' })] });
    await [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    await app.nodes['campaign-back'].emit('click');
    await app.nodes['campaign-list'].querySelectorAll('button')[0].emit('click'); await settle();
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].disabled, true);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    assert.equal(app.document.getElementById('campaign-confirm-submit'), null);
    await app.nodes['campaign-back'].emit('click');
    // Same offer UUID in a distinct campaign must also remain blocked.
    app.state.detail = campaignDetail({ id: 'campaign-2' });
    await app.nodes['campaign-list'].querySelectorAll('button')[1].emit('click'); await settle();
    assert.equal(app.nodes['campaign-detail-content'].querySelectorAll('input')[0].disabled, true);
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    assert.equal(app.document.getElementById('campaign-confirm-submit'), null);
    assert.equal(app.calls.filter(call => call.method === 'POST').length, 1);
    await app.nodes['campaign-back'].emit('click');
    app.state.detail = campaignDetail(); app.state.networkFailure = false;
    await app.nodes['campaign-list'].querySelectorAll('button')[0].emit('click'); await settle();
    app.nodes['campaign-detail-content'].querySelectorAll('input')[0].emit('change');
    await app.document.getElementById('campaign-confirm-submit').emit('click'); await settle();
    const requests = app.calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body));
    assert.equal(requests.length, 2);
    assert.equal(requests[0].clientRequestId, requests[1].clientRequestId);
    assert.equal(requests[1].offerId, 'offer-1');
});

test('documento está na moldura METIS, sem tema antigo, topo próprio nem SGTCA visível', () => {
    assert.match(html, /<metis-shell atual="inscricoes" trilha="Inscrições">/);
    assert.doesNotMatch(html, /campaigns\.css|profile-menu|Voltar ao início|SGTCA/);
    assert.doesNotMatch(html, /<script(?![^>]*src=)/);
    assert.ok(html.indexOf('/assets/metis-shell.js') < html.indexOf('/assets/campaigns.js'));
});
test('na moldura: usa o cliente da moldura, sem /api/config nem createClient', async () => {
    const app = setup(); await app.ready;
    assert.ok(!app.calls.some(call => call.url === '/api/config'));
    assert.ok(app.calls.some(call => call.url === '/api/campaigns'));
});
test('sem o cliente da moldura mostra erro em frase e não chama a API', async () => {
    for (const overrides of [{ semCliente: true }, { semMetis: true }]) {
        const app = setup(overrides); await app.ready;
        assert.match(app.nodes['campaign-error'].textContent, /Não foi possível iniciar a página/);
        assert.equal(app.calls.length, 0);
    }
});
test('com semAcesso a página não chama a API', async () => {
    const app = setup({ semAcesso: true }); await app.ready;
    assert.equal(app.calls.length, 0);
    assert.equal(app.nodes['campaign-error'].textContent, '');
});
