'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const adminScript = fs.readFileSync('public/deadline-admin.js', 'utf8');
const mineScript = fs.readFileSync('public/my-deadlines.js', 'utf8');
const id = '123e4567-e89b-42d3-a456-426614174000';
const grantId = '123e4567-e89b-42d3-a456-426614174001';

class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; this.attrs = {}; this.dataset = {}; this.checked = false; }
    append(...items) { this.children.push(...items.map(item => typeof item === 'string' ? Object.assign(new Element('#text'), { textContent: item }) : item)); }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    setAttribute(key, value) { this.attrs[key] = value; if (key === 'value') this.value = value; }
    querySelector() { return null; }
    querySelectorAll() { const out = []; const walk = n => { for (const c of n.children) { if (c.tagName === 'input') out.push(c); walk(c); } }; walk(this); return out; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    emit(name, extra = {}) { return this.listeners[name]?.({ preventDefault() {}, ...extra }); }
}
function text(node) { return [node.textContent, ...node.children.map(text)].join(' '); }
function find(node, predicate) { if (predicate(node)) return node; for (const child of node.children) { const hit = find(child, predicate); if (hit) return hit; } return null; }
function reply(data, status = 200, extra = {}) { return { ok: status < 400, status, json: async () => ({ data, ...extra }) }; }

function setup(script, handler, extraWindow = {}) {
    const nodes = new Map(), calls = [], listeners = {};
    const getElementById = key => { if (!nodes.has(key)) nodes.set(key, new Element()); return nodes.get(key); };
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'staff' } } } }), onAuthStateChange() {} } };
    let created = 0;
    const window = { supabase: { createClient: () => { created++; return client; } }, location: { href: '/accounts' }, confirm: () => true,
        addEventListener(name, cb) { listeners[name] = cb; }, dispatchEvent(event) { listeners[event.type]?.(event); }, ...extraWindow };
    const fetch = async (url, options = {}) => {
        calls.push({ url, ...options });
        if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'synthetic', supabaseAnon: 'public' }) };
        return handler(url, options, calls);
    };
    // Páginas dentro da <metis-shell> (meus prazos): window.metis traz o cliente; só com `metis` pedido.
    if (extraWindow.metis === 'ok') window.metis = { pronto: Promise.resolve({ perfil: { nome: 'Ana' }, menu: [], itens: [] }), cliente: client };
    if (extraWindow.metis === 'sem-acesso') window.metis = { pronto: Promise.resolve({ semAcesso: true }), cliente: client };
    if (extraWindow.metis === 'sem-cliente') window.metis = { pronto: Promise.resolve({}), cliente: null };
    class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
    vm.runInNewContext(script, { window, ...(extraWindow.DateImpl ? { Date: extraWindow.DateImpl } : {}), document: { getElementById, createElement: tag => new Element(tag) }, fetch, setTimeout, URLSearchParams, CustomEvent, Blob: class { constructor(parts) { this.parts = parts; } }, Intl, Promise, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, navigator: {} });
    return { node: getElementById, calls, window, listeners, created: () => created };
}


// Moldura METIS: o cliente e o menu vêm de window.metis (a página não busca /api/config).
const staffClient = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'staff' } } } }), onAuthStateChange() {} } };
const adminWindow = (over = {}) => ({ metis: { pronto: Promise.resolve({ perfil: { nome: 'Coord' }, menu: [], itens: [], semAcesso: false }), cliente: staffClient, ...over } });
// F1-K: data fixa para a situação do prazo (hoje = 16/11/2026, 12h em Brasília) e fuso do processo fixo.
process.env.TZ = 'America/Sao_Paulo';
const HOJE = Date.parse('2026-11-16T15:00:00Z');
class DataFixa extends Date { constructor(...args) { super(...(args.length ? args : [HOJE])); } static now() { return HOJE; } }
const prazo = { id: id, id_campanha: grantId, tipo: 'entrega_versao', titulo: '<i>Capítulo 1</i>', abre_em: null, vence_em: '2026-12-01T15:00:00Z', revisao: 1, cancelado: false, prorrogacoes: 0 };

test('067 UI meus prazos: texto literal, prazo geral e efetivo, sem justificativa', async () => {
    const app = setup(mineScript, () => reply({ papel: 'aluno', projetos: [{ id_projeto: id, titulo_projeto: '<b>Meu TCA</b>', aluno: 'Ana',
        prazos: [{ id_prazo: id, titulo: 'Capítulo 1', tipo: 'entrega_versao', vence_geral: '2026-12-01T15:00:00Z', vence_efetivo: '2026-12-10T15:00:00Z', prorrogado: true, situacao: 'pendente' }] }] }), { metis: 'ok', DateImpl: DataFixa });
    await app.window.sgtcaMyDeadlinesReady;
    const all = text(app.node('md-projects'));
    assert.match(all, /<b>Meu TCA<\/b>/); assert.match(all, /prorrogado individualmente/); assert.match(all, /No prazo/);
    assert.match(all, /01\/12\/2026/); assert.match(all, /10\/12\/2026/);
    assert.equal(app.created(), 0, 'usa o cliente da moldura');
    assert.ok(!app.calls.some(c => c.url === '/api/config'), 'não busca /api/config');
    assert.ok(find(app.node('md-projects'), n => /\bchip\b/.test(n.className || '') && n.textContent === 'No prazo'), 'situação vira chip, em palavra e calculada pela data');
});
test('067 UI meus prazos na moldura: sem cliente mostra erro em frase; semAcesso não chama a API', async () => {
    const semCliente = setup(mineScript, () => reply({}), { metis: 'sem-cliente' });
    await semCliente.window.sgtcaMyDeadlinesReady;
    assert.match(semCliente.node('md-error').textContent, /Atualize para tentar de novo/);
    assert.equal(semCliente.calls.length, 0);
    const semMoldura = setup(mineScript, () => reply({}));
    await semMoldura.window.sgtcaMyDeadlinesReady;
    assert.match(semMoldura.node('md-error').textContent, /Atualize para tentar de novo/);
    const semAcesso = setup(mineScript, () => reply({}), { metis: 'sem-acesso' });
    await semAcesso.window.sgtcaMyDeadlinesReady;
    assert.equal(semAcesso.calls.length, 0);
    assert.equal(semAcesso.node('md-error').textContent, '');
});

test('067 UI prazos (coordenação): cria prazo com ISO e prorroga só os selecionados, com justificativa', async () => {
    const overview = { prazo: prazo, projetos: [
        { id_projeto: id, aluno: 'Ana', orientador: 'Prof', turma: 'T1', vence_efetivo: prazo.vence_em, situacao: 'atrasado', prorrogado: false },
        { id_projeto: grantId, aluno: 'Bia', orientador: 'Prof', turma: 'T2', vence_efetivo: prazo.vence_em, situacao: 'pendente', prorrogado: false }] };
    const app = setup(adminScript, (url, options) => {
        if (url === '/api/deadlines/campaigns') return reply([{ id: grantId, codigo: 'C1', nome: 'Campanha', estado: 'aberta' }]);
        if (url === `/api/deadlines/campaigns/${grantId}` && options.method === 'GET') return reply([prazo]);
        if (url === `/api/deadlines/campaigns/${grantId}` && options.method === 'POST') return reply(prazo, 201);
        if (url.endsWith('/overview')) return reply(overview);
        if (url.endsWith('/history')) return reply([]);
        if (url.endsWith('/extensions')) return reply({ id_lote: id, concedidas: 1, alteradas: 0 }, 201);
        throw new Error(`inesperado ${url}`);
    }, adminWindow());
    await app.window.sgtcaDeadlineAdminReady;
    assert.match(text(app.node('dl-list')), /<i>Capítulo 1<\/i>/);
    app.node('dl-new-title-input').value = 'Capítulo 2'; app.node('dl-new-due').value = '2026-12-20T18:00'; app.node('dl-new-type').value = 'entrega_versao';
    await app.node('dl-new').emit('submit');
    const created = JSON.parse(app.calls.find(c => c.method === 'POST').body);
    assert.equal(created.titulo, 'Capítulo 2'); assert.equal(created.venceEm, '2026-12-20T21:00:00.000Z', 'interpreta como horário de Brasília'); assert.equal(created.abreEm, null);
    const see = find(app.node('dl-list'), n => n.tagName === 'button' && n.textContent.startsWith('Ver alunos'));
    await see.emit('click');
    assert.equal(app.node('dl-overview').hidden, false);
    const boxes = app.node('dl-rows').querySelectorAll();
    assert.equal(boxes.length, 2);
    boxes[1].checked = true;
    app.node('dl-extend-date').value = '2026-12-15T18:00'; app.node('dl-extend-reason').value = 'curto';
    await app.node('dl-extend').emit('submit');
    assert.ok(!app.calls.some(c => c.url.endsWith('/extensions')), 'justificativa curta não envia');
    app.node('dl-extend-reason').value = 'Transporte suspenso na região';
    await app.node('dl-extend').emit('submit');
    const ext = JSON.parse(app.calls.find(c => c.url.endsWith('/extensions')).body);
    assert.deepEqual(ext.projetos, [grantId]); assert.equal(ext.motivo, 'Transporte suspenso na região');
});

test('prazos (coordenação) na moldura: sem /api/config nem createClient, e cai em erro em frase sem cliente', async () => {
    const handler = url => { if (url === '/api/deadlines/campaigns') return reply([]); throw new Error(`inesperado ${url}`); };
    const ok = setup(adminScript, handler, adminWindow()); await ok.window.sgtcaDeadlineAdminReady;
    assert.ok(!ok.calls.some(c => c.url === '/api/config'));
    assert.match(ok.node('dl-error').textContent, /não gerencia prazos/);
    for (const metis of [null, { pronto: Promise.resolve({}), cliente: null }]) {
        const app = setup(adminScript, handler, { metis: metis || undefined }); await app.window.sgtcaDeadlineAdminReady;
        assert.match(app.node('dl-error').textContent, /Não foi possível iniciar a página/);
        assert.equal(app.calls.length, 0);
    }
});
test('prazos (coordenação) com semAcesso não chama a API', async () => {
    const app = setup(adminScript, () => { throw new Error('não deveria chamar'); }, adminWindow({ pronto: Promise.resolve({ semAcesso: true }) }));
    await app.window.sgtcaDeadlineAdminReady;
    assert.equal(app.calls.length, 0); assert.equal(app.node('dl-error').textContent, '');
});
test('prazos (coordenação): documento na moldura e diálogo de alteração com erro próprio', () => {
    const html = fs.readFileSync('prazos.html', 'utf8');
    assert.match(html, /<metis-shell atual="prazos" trilha="Coordenação \/ Prazos">/);
    assert.doesNotMatch(html, /campaign-admin\.css|Voltar ao início|SGTCA/);
    assert.match(html, /<div id="dl-edit" class="scrim" hidden>/); assert.match(html, /id="dl-edit-error"/);
});

// ───── F1-K: situação, agrupamento por mês, filtro e abas ─────
const textos = node => (node.textContent ? [node.textContent] : []).concat(...node.children.map(textos));
const linhas = node => (/\bprazo\b/.test(node.className || '') ? [node] : node.children.flatMap(linhas));
const dePrazo = (titulo, vence, situacao, extra = {}) => ({ id_prazo: id, titulo, tipo: 'entrega_versao', vence_geral: vence, vence_efetivo: vence, prorrogado: false, situacao, ...extra });
const resposta = (prazos, papel = 'aluno') => reply({ papel, projetos: [{ id_projeto: id, titulo_projeto: 'Meu TCA', aluno: 'Ana', prazos }] });
const chipDe = linha => linha.children[2];

test('F1-K situação do prazo em palavra, calculada com a data de hoje e o fuso de Brasília', async () => {
    const app = setup(mineScript, () => resposta([
        dePrazo('Atrasado de 3 dias', '2026-11-13T15:00:00Z', 'atrasado'),
        dePrazo('Hoje', '2026-11-16T23:00:00Z', 'pendente'),
        dePrazo('Amanhã', '2026-11-17T15:00:00Z', 'pendente'),
        dePrazo('Em seis dias', '2026-11-22T15:00:00Z', 'pendente'),
        dePrazo('Longe', '2026-12-30T15:00:00Z', 'pendente'),
        dePrazo('Entregue', '2026-11-10T15:00:00Z', 'cumprido'),
        dePrazo('Entregue tarde', '2026-11-11T15:00:00Z', 'cumprido_com_atraso'),
        dePrazo('Fechado', '2026-11-12T15:00:00Z', 'encerrado'),
    ]), { metis: 'ok', DateImpl: DataFixa });
    await app.window.sgtcaMyDeadlinesReady;
    // padrão: só o que está em aberto, do mais antigo ao mais novo
    const abertos = linhas(app.node('md-projects'));
    assert.deepEqual(abertos.map(l => l.children[1].children[0].textContent), ['Atrasado de 3 dias', 'Hoje', 'Amanhã', 'Em seis dias', 'Longe']);
    assert.deepEqual(abertos.map(l => chipDe(l).textContent), ['Atrasado há 3 dias', 'Vence hoje', 'Vence amanhã', 'Vence em 6 dias', 'No prazo']);
    assert.match(chipDe(abertos[0]).className, /chip--danger/); assert.match(chipDe(abertos[1]).className, /chip--warn/); assert.match(chipDe(abertos[4]).className, /chip--action/);
    const filtro = app.node('md-filter');
    assert.deepEqual(filtro.children.map(b => b.children[0].textContent), ['5', '3', '8']);
    filtro.children[1].emit('click');
    const fechados = linhas(app.node('md-projects'));
    assert.deepEqual(fechados.map(l => chipDe(l).textContent), ['Cumprido', 'Cumprido com atraso', 'Encerrado']);
    assert.match(chipDe(fechados[0]).className, /chip--ok/); assert.match(chipDe(fechados[1]).className, /chip--warn/); assert.match(fechados[0].className, /is-feito/);
    assert.equal(filtro.children[1].attrs['aria-pressed'], 'true');
});

test('F1-K prazo que vence hoje às 23h aparece como "Vence hoje" mesmo com o navegador em outro fuso', async () => {
    process.env.TZ = 'Pacific/Auckland';
    try {
        const app = setup(mineScript, () => resposta([dePrazo('Hoje à noite', '2026-11-17T02:00:00Z', 'pendente')]), { metis: 'ok', DateImpl: DataFixa });
        await app.window.sgtcaMyDeadlinesReady;
        const [linha] = linhas(app.node('md-projects'));
        assert.equal(chipDe(linha).textContent, 'Vence hoje');
        assert.match(textos(linha).join(' '), /Segunda-feira, 16\/11\/2026, até 23h00/);
    } finally { process.env.TZ = 'America/Sao_Paulo'; }
});

test('F1-K prazos agrupados por mês, em ordem cronológica, com o dia em destaque', async () => {
    const app = setup(mineScript, () => resposta([
        dePrazo('Banca', '2026-12-09T17:00:00Z', 'pendente'), dePrazo('Versão 3', '2026-11-21T23:00:00Z', 'pendente'), dePrazo('Versão final', '2026-11-30T23:00:00Z', 'pendente'), dePrazo('Sem data', null, 'pendente', { vence_geral: null, vence_efetivo: null })]),
        { metis: 'ok', DateImpl: DataFixa });
    await app.window.sgtcaMyDeadlinesReady;
    const grupos = app.node('md-projects').children;
    assert.deepEqual(grupos.map(g => g.children[0].children[0].textContent), ['Novembro de 2026', 'Dezembro de 2026', 'Sem data definida']);
    assert.deepEqual(grupos.map(g => g.children[0].children[1].textContent), ['2 prazos', '1 prazo', '1 prazo']);
    const [v3] = linhas(grupos[0]);
    assert.equal(v3.children[0].textContent, '21'); assert.equal(v3.children[0].children[0].textContent, 'nov');
    assert.equal(v3.children[1].children[0].textContent, 'Versão 3');
    assert.match(v3.children[1].children[1].textContent, /Entrega de versão · Meu TCA/);
});

test('F1-K orientador vê o nome do orientando em cada prazo; sem prazos mostra estado vazio com frase', async () => {
    const o = setup(mineScript, () => resposta([dePrazo('Versão 3', '2026-11-21T23:00:00Z', 'pendente')], 'orientador'), { metis: 'ok', DateImpl: DataFixa });
    await o.window.sgtcaMyDeadlinesReady;
    assert.match(linhas(o.node('md-projects'))[0].children[1].children[1].textContent, /Ana · Meu TCA/);
    const vazio = setup(mineScript, () => resposta([]), { metis: 'ok', DateImpl: DataFixa });
    await vazio.window.sgtcaMyDeadlinesReady;
    assert.equal(vazio.node('md-filter').hidden, true);
    assert.equal(vazio.node('md-projects').children[0].children[1].textContent, 'Nenhum prazo por enquanto');
    assert.match(vazio.node('md-projects').children[0].children[2].textContent, /coordenação/);
});

test('F1-K abas Calendário e Prazos só aparecem para quem tem as duas páginas; a página marca a atual', async () => {
    const com = setup(mineScript, () => resposta([]), { metis: 'ok', DateImpl: DataFixa });
    com.node('agenda-abas').hidden = true; await com.window.sgtcaMyDeadlinesReady;
    assert.equal(com.node('agenda-abas').hidden, true, 'a moldura sem os dois itens não mostra as abas');
    const html = fs.readFileSync('meus_prazos.html', 'utf8');
    assert.match(html, /<nav class="tabs tabs--solta" id="agenda-abas" aria-label="Agenda" hidden>/);
    assert.match(html, /<a class="tab" href="\/calendar">Calendário<\/a>/);
    assert.match(html, /<a class="tab" href="\/my-deadlines" aria-current="page">Prazos<\/a>/);
    for (const id of ['md-projects', 'md-status', 'md-error', 'md-intro', 'md-filter']) assert.ok(html.includes(`id="${id}"`), id);
    assert.doesNotMatch(html, /<script>|\son[a-z]+=|SGTCA/);
});
test('F1-K abas aparecem quando o menu traz calendário e prazos', async () => {
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 't', user: { id: 'u' } } } }), onAuthStateChange() {} } };
    const app = setup(mineScript, () => resposta([]), { DateImpl: DataFixa, metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [{ id: 'calendar' }, { id: 'my-deadlines' }] }), cliente: client } });
    app.node('agenda-abas').hidden = true; await app.window.sgtcaMyDeadlinesReady;
    assert.equal(app.node('agenda-abas').hidden, false);
});

// ───── F2-E: Prazos no formato de tabela, seleção em massa e diálogos ─────
test('F2-E prazos: lista em tabela com situação e ações; "Novo prazo" abre o diálogo e fecha ao criar', async () => {
    const venc = { ...prazo, id: grantId, titulo: 'Capítulo 0', vence_em: '2020-01-01T15:00:00Z', prorrogacoes: 2 };
    const cancel = { ...prazo, id: id, titulo: 'Velho', cancelado: true };
    const app = setup(adminScript, (url, options) => {
        if (url === '/api/deadlines/campaigns') return reply([{ id: grantId, codigo: 'C1', nome: 'Campanha', estado: 'aberta' }]);
        if (url === `/api/deadlines/campaigns/${grantId}` && options.method === 'GET') return reply([prazo, venc, cancel]);
        if (url === `/api/deadlines/campaigns/${grantId}` && options.method === 'POST') return reply(prazo, 201);
        throw new Error(`inesperado ${url}`);
    }, { ...adminWindow(), DateImpl: DataFixa });
    await app.window.sgtcaDeadlineAdminReady;
    const tabela = find(app.node('dl-list'), n => n.tagName === 'table');
    assert.ok(tabela, 'a lista de prazos é uma tabela'); assert.match(tabela.className, /table/);
    const linhasT = find(tabela, n => n.tagName === 'tbody').children;
    assert.equal(linhasT.length, 3);
    const chips = linhasT.map(r => find(r, n => /\bchip\b/.test(n.className || '')).textContent);
    assert.deepEqual(chips, ['Em andamento', 'Vencido', 'Cancelado']);
    assert.equal(linhasT[1].children[5].textContent, '2'); assert.equal(linhasT[2].children[5].textContent, '—');
    assert.ok(!find(linhasT[2], n => n.tagName === 'button'), 'prazo cancelado não tem ações');
    assert.equal(app.node('dl-new-dialog-open').disabled, false);
    app.node('dl-new-dialog').hidden = true;
    app.node('dl-new-dialog-open').emit('click');
    assert.equal(app.node('dl-new-dialog').hidden, false);
    app.node('dl-new-title-input').value = 'Capítulo 2'; app.node('dl-new-due').value = '2026-12-20T18:00';
    await app.node('dl-new').emit('submit');
    assert.equal(app.node('dl-new-dialog').hidden, true, 'o diálogo fecha depois de criar');
});

test('F2-E prazos: erro de validação aparece DENTRO do diálogo aberto; Esc fecha', async () => {
    const app = setup(adminScript, url => {
        if (url === '/api/deadlines/campaigns') return reply([{ id: grantId, codigo: 'C1', nome: 'Campanha', estado: 'aberta' }]);
        if (url.endsWith(`/campaigns/${grantId}`)) return reply([prazo]);
        throw new Error(`inesperado ${url}`);
    }, adminWindow());
    await app.window.sgtcaDeadlineAdminReady;
    app.node('dl-new-dialog-open').emit('click');
    app.node('dl-new-title-input').value = 'x';
    await app.node('dl-new').emit('submit');
    assert.match(app.node('dl-new-error').textContent, /título/i); assert.equal(app.node('dl-error').textContent, '');
    app.node('dl-new-dialog').emit('keydown', { key: 'Escape' });
    assert.equal(app.node('dl-new-dialog').hidden, true); assert.equal(app.node('dl-new-error').textContent, '');
});

test('F2-E prazos: barra de seleção em massa, diálogo de prorrogação com a contagem e justificativa dentro dele', async () => {
    const overview = { prazo, projetos: [
        { id_projeto: id, aluno: 'Ana', titulo_projeto: 'Tema A', orientador: 'Prof', turma: 'T1', vence_efetivo: prazo.vence_em, situacao: 'atrasado', prorrogado: false },
        { id_projeto: grantId, aluno: 'Bia', orientador: 'Prof', turma: 'T2', vence_efetivo: prazo.vence_em, situacao: 'pendente', prorrogado: false }] };
    const app = setup(adminScript, (url, options) => {
        if (url === '/api/deadlines/campaigns') return reply([{ id: grantId, codigo: 'C1', nome: 'Campanha', estado: 'aberta' }]);
        if (url === `/api/deadlines/campaigns/${grantId}`) return reply([prazo]);
        if (url.endsWith('/overview')) return reply(overview);
        if (url.endsWith('/history')) return reply([]);
        if (url.endsWith('/extensions')) return reply({ id_lote: id, concedidas: 2, alteradas: 0 }, 201);
        throw new Error(`inesperado ${url}`);
    }, adminWindow());
    await app.window.sgtcaDeadlineAdminReady;
    await find(app.node('dl-list'), n => n.tagName === 'button' && n.textContent.startsWith('Ver alunos')).emit('click');
    assert.equal(app.node('dl-bulk').hidden, true, 'sem seleção não há barra');
    assert.match(text(app.node('dl-rows')), /Tema A/);
    app.node('dl-select-all').checked = true; app.node('dl-select-all').emit('change');
    assert.equal(app.node('dl-bulk').hidden, false); assert.equal(app.node('dl-bulk-n').textContent, '2 selecionados');
    const caixas = app.node('dl-rows').querySelectorAll(); caixas[0].checked = false; caixas[0].emit('change');
    assert.equal(app.node('dl-bulk-n').textContent, '1 selecionado'); assert.equal(app.node('dl-select-all').checked, false);
    caixas[0].checked = true; caixas[0].emit('change');
    app.node('dl-extend-open').emit('click');
    assert.equal(app.node('dl-extend-dialog').hidden, false); assert.match(app.node('dl-extend-quem').textContent, /2 alunos/);
    app.node('dl-extend-date').value = '2026-12-15T18:00'; app.node('dl-extend-reason').value = 'curto';
    await app.node('dl-extend').emit('submit');
    assert.match(app.node('dl-extend-error').textContent, /8 caracteres/); assert.equal(app.node('dl-error').textContent, '');
    app.node('dl-extend-reason').value = 'Transporte suspenso na região';
    await app.node('dl-extend').emit('submit');
    assert.equal(app.node('dl-extend-dialog').hidden, true, 'fecha depois de prorrogar');
    assert.match(app.node('dl-status').textContent, /2 prorrogação\(ões\) nova\(s\)/);
    app.node('dl-select-all').checked = true; app.node('dl-select-all').emit('change');
    app.node('dl-bulk-clear').emit('click'); assert.equal(app.node('dl-bulk').hidden, true);
});

test('F2-E prazos: alterar usa a própria variável (não mistura com o prazo do panorama) e o documento tem os três diálogos', async () => {
    const outro = { ...prazo, id: grantId, titulo: 'Outro', revisao: 7 };
    const overview = { prazo, projetos: [{ id_projeto: id, aluno: 'Ana', orientador: 'Prof', turma: 'T1', vence_efetivo: prazo.vence_em, situacao: 'pendente', prorrogado: false }] };
    const app = setup(adminScript, (url, options) => {
        if (url === '/api/deadlines/campaigns') return reply([{ id: grantId, codigo: 'C1', nome: 'Campanha', estado: 'aberta' }]);
        if (url === `/api/deadlines/campaigns/${grantId}`) return reply([prazo, outro]);
        if (url.endsWith('/overview')) return reply(overview);
        if (url.endsWith('/history')) return reply([]);
        if (options.method === 'PATCH') return reply(outro);
        throw new Error(`inesperado ${url}`);
    }, adminWindow());
    await app.window.sgtcaDeadlineAdminReady;
    const botoes = n => { const out = []; const go = x => { for (const c of x.children) { if (c.tagName === 'button') out.push(c); go(c); } }; go(n); return out; };
    await botoes(app.node('dl-list')).find(b => b.textContent.startsWith('Ver alunos')).emit('click');
    botoes(app.node('dl-list')).filter(b => b.textContent === 'Alterar')[1].emit('click');
    assert.equal(app.node('dl-overview').hidden, false, 'o panorama continua aberto por baixo do diálogo');
    assert.equal(app.node('dl-edit-name').value, 'Outro');
    app.node('dl-edit-reason').value = 'Mudança de calendário';
    await app.node('dl-edit-form').emit('submit');
    const patch = app.calls.find(c => c.method === 'PATCH');
    assert.match(patch.url, new RegExp(`/api/deadlines/${grantId}$`)); assert.equal(JSON.parse(patch.body).revisao, 7);
    const html = fs.readFileSync('prazos.html', 'utf8');
    for (const key of ['dl-new-dialog', 'dl-extend-dialog', 'dl-edit']) assert.match(html, new RegExp(`<div id="${key}" class="scrim" hidden>`));
    for (const key of ['dl-new-error', 'dl-extend-error', 'dl-edit-error', 'dl-bulk', 'dl-bulk-n', 'dl-extend-open', 'dl-bulk-clear', 'dl-new-dialog-open', 'dl-extend-quem', 'dl-list', 'dl-rows', 'dl-select-all', 'dl-filter-class', 'dl-history', 'dl-export', 'dl-export-xlsx'])
        assert.ok(html.includes(`id="${key}"`), key);
    assert.doesNotMatch(html, /<script>|\son[a-z]+=|SGTCA|\sstyle=/);
    assert.match(html, /<table class="table table--flow">/); assert.match(html, /class="table-wrap"/); assert.match(html, /class="bulkbar"/);
});
