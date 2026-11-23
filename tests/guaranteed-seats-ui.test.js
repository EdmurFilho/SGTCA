'use strict';
// F4-P (111): seção "Vagas garantidas" da aba Inscrições (coordenacao_campanhas.html + public/campaign-admin.js), contra
// um DOM falso (o mesmo jeito de campaign-admin-ui.test.js). Só a marca: nenhum campo de motivo nem texto livre.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('coordenacao_campanhas.html', 'utf8');
const script = fs.readFileSync('public/campaign-admin.js', 'utf8');

class Element {
    constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.nodeType = 1; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.textContent = ''; this.value = ''; this.hidden = false; this.disabled = false; this.elements = {}; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    addEventListener(n, h) { this.listeners[n] = h; }
    emit(n, event = {}) { return this.listeners[n]?.({ preventDefault() {}, currentTarget: this, target: this, ...event }); }
    dispatchEvent(e) { return this.emit(e.type, { target: this }); }
    setAttribute(n, v) { this.attributes[n] = String(v); }
    querySelectorAll(selector) { const wanted = selector.split(',').map(s => s.trim().toUpperCase()); return this.children.flatMap(c => [...(wanted.includes(c.tagName) ? [c] : []), ...c.querySelectorAll(selector)]); }
    focus() { this.focused = true; }
}
const all = n => [n, ...n.children.flatMap(all)];
const texts = n => all(n).map(x => x.textContent).filter(Boolean);
function form(names) { const f = new Element('form'); for (const name of names) { const input = new Element('input'); input.name = name; f.elements[name] = input; f.append(input); } const b = new Element('button'); f.append(b); return f; }
const response = (status, payload) => ({ ok: status < 400, status, json: async () => payload });
async function settle() { for (let i = 0; i < 15; i++) await new Promise(setImmediate); }

const STUDENT = '123e4567-e89b-42d3-a456-426614174010', OTHER = '123e4567-e89b-42d3-a456-426614174011';
const aluno = (id, nome, extra = {}) => ({ id, nome, turma: '9º A', etapa: 'Anos finais', marcada_em: '2027-01-20T10:00:00Z', inscrito: false, elegivel: true, ...extra });
const lista = (extra = {}) => ({ id_campanha: 'campaign-1', estado: 'agendada', abre_em: '2027-02-01T11:00:00Z', encerra_em: '2027-02-05T21:00:00Z',
    inscricao_antecipada_em: '2027-01-30T11:00:00Z', agora_servidor: '2027-01-20T11:00:00Z', pode_marcar: true, pode_definir_data: true,
    alunos: [aluno(STUDENT, 'Lívia Fictícia', { inscrito: true })], ...extra });

function setup(over = {}) {
    const ids = ['admin-error', 'admin-status', 'campaign-picker', 'admin-refresh', 'admin-campaign-list', 'admin-workspace', 'admin-back', 'admin-campaign-title', 'admin-campaign-meta', 'admin-campaign-state',
        'eligibility-list', 'offer-list', 'enrollment-list', 'catalog-summary', 'production', 'production-summary', 'production-error', 'production-expected', 'production-exception',
        'intervention-dialog', 'intervention-title', 'intervention-description', 'new-offer-field', 'intervention-close', 'reenroll-mode-field',
        'guaranteed', 'guaranteed-error', 'guaranteed-count', 'guaranteed-list', 'guaranteed-dica', 'guaranteed-title', 'early-hint'];
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    nodes['admin-workspace'].hidden = true;
    nodes['configuration-form'] = form(['state', 'opensAt', 'closesAt', 'reason']);
    nodes['eligibility-form'] = form(['classId', 'reason']);
    nodes['offer-form'] = form(['stageId', 'professorId', 'professorDisplayName', 'capacity', 'interestArea', 'reason']);
    nodes['catalog-form'] = form(['kind', 'code', 'name']);
    nodes['intervention-form'] = form(['action', 'enrollmentId', 'newOfferId', 'reason', 'mode']);
    nodes['production-form'] = form(['confirmCount']);
    nodes['production-exception-form'] = form(['projectId', 'studentId', 'justification']);
    nodes['early-form'] = form(['earlyAt']);
    nodes['guaranteed-form'] = form(['studentId']);
    const pickerRoot = new Element(); pickerRoot.querySelector = () => null; pickerRoot.dataset.required = 'o aluno'; nodes['guaranteed-picker'] = pickerRoot;
    nodes['guaranteed-form'].contains = n => n === pickerRoot;
    const attached = {};
    const MetisPicker = { attach(root, options) { const api = { root, options, _item: null, cleared: 0, value() { return this._item?.id || ''; }, item() { return this._item; }, set(i) { this._item = i || null; }, clear() { this._item = null; this.cleared++; }, focus() { root.focused = true; } }; if (root === pickerRoot) attached.g = api; return api; } };
    const calls = [];
    const state = { lista: lista(), postStatus: 200, confirms: [], confirmAnswer: true, ...over };
    const client = { auth: { async getSession() { return { data: { session: { access_token: 'token', user: { id: 'coordinator' } } } }; }, onAuthStateChange() {}, async signOut() {} } };
    const document = new Element('document'); document.createElement = tag => new Element(tag); document.getElementById = id => nodes[id] || null;
    const campaign = { id: 'campaign-1', id_ciclo: 'cycle-1', codigo: 'TCA27', nome: 'TCA 2027', estado: 'agendada', acoes: { consultar: true, gerenciar: true, intervir: true } };
    const admin = { ...campaign, abre_em: '2027-02-01T11:00:00Z', encerra_em: '2027-02-05T21:00:00Z', agora_servidor: '2027-01-20T11:00:00Z', elegibilidades: [], ofertas: [],
        inscricoes: [{ id: 'enroll-1', id_aluno: STUDENT, id_oferta: 'offer-1', id_turma: 'class-1', estado: 'confirmada' }, { id: 'enroll-2', id_aluno: OTHER, id_oferta: 'offer-1', id_turma: 'class-1', estado: 'confirmada' }],
        acoes: { gerenciar: true, intervir: false } };
    const catalog = { ciclo: { id: 'cycle-1' }, unidades: [], turmas: [], vinculos_alunos: [] };
    const context = vm.createContext({ window: { MetisPicker, confirm: text => { state.confirms.push(text); return state.confirmAnswer; }, metis: { pronto: Promise.resolve({ perfil: { nome: 'Coord' }, menu: [], itens: [] }), cliente: client } }, document, AbortController, URL, URLSearchParams, Date, Event: class { constructor(type) { this.type = type; } },
        FormData: class { constructor(f) { this.f = f; } get(n) { return this.f.elements[n]?.value ?? ''; } }, setTimeout, clearTimeout, crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
        fetch: async (url, options = {}) => {
            calls.push({ url, ...options });
            if (url.startsWith('/api/busca/')) return response(200, { data: { itens: [{ id: OTHER, rotulo: 'Nina Fictícia', detalhe: '9º A · Anos finais' }], mais: false } });
            if (url === '/api/campaigns') return response(200, { data: { campanhas: [campaign] } });
            if (url.endsWith('/administration')) return response(200, { data: admin });
            if (url.includes('/catalog/')) return response(200, { data: catalog });
            if (url.endsWith('/vagas-garantidas') && options.method !== 'POST') return response(200, { data: state.lista });
            if (options.method === 'POST' && (url.endsWith('/vagas-garantidas') || url.endsWith('/inscricao-antecipada'))) {
                if (state.postStatus >= 400) return response(state.postStatus, { code: 'VAGA_GARANTIDA_FORA_DO_PRAZO', error: 'A abertura geral das inscrições já passou.' });
                const b = JSON.parse(options.body);
                if ('studentId' in b) state.lista = { ...state.lista, alunos: b.guaranteed ? [...state.lista.alunos, aluno(b.studentId, 'Nina Fictícia')] : state.lista.alunos.filter(a => a.id !== b.studentId) };
                else state.lista = { ...state.lista, inscricao_antecipada_em: b.earlyAt, pode_marcar: b.earlyAt !== null };
                return response(200, { data: state.lista });
            }
            if (/\/(production|archives|advisor-changes|checklist)$/.test(url)) return response(404, { error: 'não usado aqui' });
            throw new Error(`unexpected ${url}`);
        } });
    vm.runInContext(script, context);
    return { nodes, calls, state, picker: () => attached.g, ready: context.window.sgtcaCampaignAdminReady };
}
async function opened(over) { const app = setup(over); await app.ready; await app.nodes['admin-campaign-list'].querySelectorAll('button')[0].emit('click'); await settle(); return app; }
const posts = app => app.calls.filter(c => c.method === 'POST' && !c.url.startsWith('/api/busca/'));

test('documento: seção na aba Inscrições, com seletor e data; nenhum campo de motivo nem texto livre; sem script embutido', () => {
    const start = html.indexOf('<section id="guaranteed"'), end = html.indexOf('</section>', start);
    assert.ok(start > html.indexOf('id="camp-painel-inscricoes"') && start < html.indexOf('id="camp-painel-orientadores"'), 'dentro da aba Inscrições');
    const sec = html.slice(start, end);
    assert.match(sec, /class="picker" id="guaranteed-picker"/); assert.match(sec, /name="studentId"/); assert.match(sec, /id="early-at" name="earlyAt" type="datetime-local"/);
    assert.match(sec, /<label class="label" for="early-at">Inscrição antecipada<\/label>/);
    assert.doesNotMatch(sec, /<textarea|name="(reason|motivo|justificativa)"/);
    // F4-R4 (M-4): a lista não é relida inteira pelo leitor de tela (o status anuncia a ação); o título recebe o foco.
    assert.match(sec, /<div id="guaranteed-list" class="list"><\/div>/); assert.match(sec, /id="guaranteed-title" tabindex="-1"/);
    assert.match(sec, /O motivo não é registrado/);
    assert.doesNotMatch(html, /<script(?![^>]*src=)/); assert.doesNotMatch(html, /\son[a-z]+=/);
    assert.ok(html.indexOf('/assets/metis-picker.js') < html.indexOf('/assets/campaign-admin.js'));
});

test('ao abrir a campanha: lista de vagas garantidas, contagem, data e marca "Vaga garantida" só na inscrição do aluno marcado', async () => {
    const app = await opened();
    assert.ok(app.calls.some(c => c.url === '/api/campaigns/campaign-1/vagas-garantidas' && c.method !== 'POST'));
    assert.equal(app.nodes['guaranteed-count'].textContent, '1 aluno');
    const t = texts(app.nodes['guaranteed-list']);
    assert.ok(t.includes('Lívia Fictícia')); assert.ok(t.includes('9º A · Anos finais')); assert.ok(t.includes('Inscrito'));
    assert.equal(app.nodes['early-form'].elements.earlyAt.value.length, 16, 'data no campo datetime-local');
    const rows = app.nodes['enrollment-list'].children[0].children[1].children;
    assert.ok(texts(rows[0]).includes('Vaga garantida')); assert.ok(!texts(rows[1]).includes('Vaga garantida'));
    assert.equal(app.nodes['guaranteed-dica'].textContent, 'Só aparecem alunos das turmas desta campanha.');
});

test('marcar: sem aluno escolhido não envia; com aluno envia só { studentId, guaranteed: true }, atualiza a lista e limpa o seletor', async () => {
    const app = await opened();
    await app.nodes['guaranteed-form'].emit('submit'); await settle();
    assert.equal(posts(app).length, 0); assert.equal(app.nodes['guaranteed-error'].textContent, 'Escolha o aluno na lista.'); assert.equal(app.nodes['guaranteed-picker'].focused, true);
    const found = await app.picker().options.search('nin', {});
    assert.equal(found.itens[0].rotulo, 'Nina Fictícia');
    // F4-R4 (I-2): POST, com a campanha e o texto no corpo; nada no endereço.
    const busca = app.calls.at(-1);
    assert.equal(busca.url, '/api/busca/alunos-vaga-garantida'); assert.equal(busca.method, 'POST');
    assert.deepEqual(JSON.parse(busca.body), { campanha: 'campaign-1', q: 'nin' });
    assert.equal(busca.headers['Content-Type'], 'application/json'); assert.equal(busca.cache, 'no-store');
    app.picker().set({ id: OTHER, rotulo: 'Nina Fictícia' });
    await app.nodes['guaranteed-form'].emit('submit'); await settle();
    const p = posts(app)[0];
    assert.equal(p.url, '/api/campaigns/campaign-1/vagas-garantidas');
    assert.deepEqual(JSON.parse(p.body), { studentId: OTHER, guaranteed: true });
    assert.equal(app.picker().cleared > 0, true);
    assert.equal(app.nodes['guaranteed-count'].textContent, '2 alunos');
    assert.match(app.nodes['admin-status'].textContent, /Nina Fictícia tem vaga garantida/);
    const rows = app.nodes['enrollment-list'].children[0].children[1].children;
    assert.ok(texts(rows[1]).includes('Vaga garantida'), 'a inscrição do aluno recém-marcado ganha a marca');
});

test('desmarcar: botão com rótulo acessível pede confirmação, envia guaranteed: false e leva o foco ao seletor', async () => {
    const app = await opened();
    const button = app.nodes['guaranteed-list'].querySelectorAll('button')[0];
    assert.equal(button.attributes['aria-label'], 'Tirar a vaga garantida de Lívia Fictícia');
    // F4-R4 (M-4): sem confirmação, nada é enviado
    app.state.confirmAnswer = false;
    await button.emit('click'); await settle();
    assert.equal(posts(app).length, 0);
    assert.equal(app.state.confirms[0], 'Tirar a vaga garantida de Lívia Fictícia? O aluno passa a se inscrever só na abertura geral; dá para marcar de novo até lá. A inscrição já feita continua.');
    app.state.confirmAnswer = true;
    await button.emit('click'); await settle();
    assert.deepEqual(JSON.parse(posts(app)[0].body), { studentId: STUDENT, guaranteed: false });
    assert.equal(app.nodes['guaranteed-count'].textContent, '0 alunos');
    assert.ok(texts(app.nodes['guaranteed-list']).includes('Nenhum aluno com vaga garantida nesta campanha.'));
    assert.equal(app.nodes['guaranteed-picker'].focused, true, 'lista vazia e marcar liberado: o foco vai ao seletor');
});

test('desmarcar (F4-R4, M-4): o foco vai ao próximo "Desmarcar"; o último devolve ao anterior; sem nada, ao título da seção', async () => {
    const tres = [aluno(STUDENT, 'Lívia Fictícia'), aluno(OTHER, 'Nina Fictícia'), aluno('123e4567-e89b-42d3-a456-426614174012', 'Otto Fictício')];
    const app = await opened({ lista: lista({ alunos: tres }) });
    let buttons = app.nodes['guaranteed-list'].querySelectorAll('button');
    await buttons[0].emit('click'); await settle();
    buttons = app.nodes['guaranteed-list'].querySelectorAll('button');
    assert.equal(buttons.length, 2); assert.equal(buttons[0].attributes['aria-label'], 'Tirar a vaga garantida de Nina Fictícia');
    assert.equal(buttons[0].focused, true, 'o próximo da lista');
    await buttons[1].emit('click'); await settle();
    buttons = app.nodes['guaranteed-list'].querySelectorAll('button');
    assert.equal(buttons.length, 1); assert.equal(buttons[0].focused, true, 'era o último: o anterior');
    // depois da abertura geral (marcar travado): a confirmação avisa e a lista vazia leva o foco ao título da seção
    const depois = await opened({ lista: lista({ estado: 'aberta', pode_marcar: false, data_so_recua: true, alunos: [aluno(STUDENT, 'Lívia Fictícia')] }) });
    await depois.nodes['guaranteed-list'].querySelectorAll('button')[0].emit('click'); await settle();
    assert.equal(depois.state.confirms[0], 'Tirar a vaga garantida de Lívia Fictícia? A abertura geral já passou: não dá para marcar de novo.');
    assert.equal(posts(depois).length, 1);
    assert.equal(depois.nodes['guaranteed-title'].focused, true);
    assert.notEqual(depois.nodes['guaranteed-picker'].focused, true);
});

test('data antecipada: envia só { earlyAt }; vazio vira null; data igual ou depois da abertura geral é recusada sem enviar', async () => {
    const app = await opened();
    const f = app.nodes['early-form'];
    f.elements.earlyAt.value = '2027-02-02T08:00'; await f.emit('submit'); await settle();
    assert.equal(posts(app).length, 0); assert.match(app.nodes['guaranteed-error'].textContent, /antes da abertura geral/);
    f.elements.earlyAt.value = '2027-01-29T08:00'; await f.emit('submit'); await settle();
    assert.deepEqual(JSON.parse(posts(app)[0].body), { earlyAt: new Date('2027-01-29T08:00').toISOString() });
    assert.equal(posts(app)[0].url, '/api/campaigns/campaign-1/inscricao-antecipada');
    f.elements.earlyAt.value = ''; await f.emit('submit'); await settle();
    assert.deepEqual(JSON.parse(posts(app)[1].body), { earlyAt: null });
    assert.equal(app.nodes['guaranteed-dica'].textContent, 'Defina primeiro a data da inscrição antecipada.');
    assert.ok(app.nodes['guaranteed-form'].querySelectorAll('input,button').every(c => c.disabled), 'sem data, marcar fica travado');
});

test('depois da abertura geral (F4-R4, M-3): a data só é apagada ou trazida para antes; adiar é recusado sem enviar', async () => {
    const app = await opened({ lista: lista({ estado: 'aberta', pode_marcar: false, pode_definir_data: true, data_so_recua: true }) });
    assert.ok(app.nodes['guaranteed-form'].querySelectorAll('input,button').every(c => c.disabled), 'marcar travado');
    assert.ok(app.nodes['early-form'].querySelectorAll('input,button').every(c => !c.disabled), 'a data continua editável');
    assert.match(app.nodes['early-hint'].textContent, /só pode ser apagada ou trazida para antes/);
    assert.match(app.nodes['guaranteed-dica'].textContent, /abertura geral já passou/);
    const f = app.nodes['early-form'];
    f.elements.earlyAt.value = '2027-01-31T08:00'; await f.emit('submit'); await settle();   // depois da data atual (30/01)
    assert.equal(posts(app).length, 0); assert.match(app.nodes['guaranteed-error'].textContent, /só pode ser apagada ou trazida para antes/);
    assert.equal(f.elements.earlyAt.focused, true);
    f.elements.earlyAt.value = '2027-01-29T08:00'; await f.emit('submit'); await settle();
    assert.deepEqual(JSON.parse(posts(app)[0].body), { earlyAt: new Date('2027-01-29T08:00').toISOString() });
    f.elements.earlyAt.value = ''; await f.emit('submit'); await settle();
    assert.deepEqual(JSON.parse(posts(app)[1].body), { earlyAt: null });
});

test('depois da abertura geral: marcar e a data ficam travados, desmarcar continua; recusa do servidor aparece em frase', async () => {
    const app = await opened({ lista: lista({ estado: 'aberta', pode_marcar: false, pode_definir_data: false }) });
    assert.ok(app.nodes['guaranteed-form'].querySelectorAll('input,button').every(c => c.disabled));
    assert.ok(app.nodes['early-form'].querySelectorAll('input,button').every(c => c.disabled));
    assert.match(app.nodes['guaranteed-dica'].textContent, /abertura geral já passou/);
    const button = app.nodes['guaranteed-list'].querySelectorAll('button')[0];
    assert.equal(button.disabled, false);
    app.state.postStatus = 409;
    await button.emit('click'); await settle();
    assert.equal(app.nodes['guaranteed-error'].textContent, 'A abertura geral das inscrições já passou.');
    assert.ok(app.calls.filter(c => c.url.endsWith('/vagas-garantidas') && c.method !== 'POST').length >= 2, 'recarrega a lista depois do conflito');
});
