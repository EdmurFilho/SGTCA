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
    emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
}
function text(node) { return [node.textContent, ...node.children.map(text)].join(' '); }
function find(node, predicate) { if (predicate(node)) return node; for (const child of node.children) { const hit = find(child, predicate); if (hit) return hit; } return null; }
function reply(data, status = 200, extra = {}) { return { ok: status < 400, status, json: async () => ({ data, ...extra }) }; }

function setup(script, handler, extraWindow = {}) {
    const nodes = new Map(), calls = [], listeners = {};
    const getElementById = key => { if (!nodes.has(key)) nodes.set(key, new Element()); return nodes.get(key); };
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'staff' } } } }), onAuthStateChange() {} } };
    const window = { supabase: { createClient: () => client }, location: { href: '/accounts' }, confirm: () => true,
        addEventListener(name, cb) { listeners[name] = cb; }, dispatchEvent(event) { listeners[event.type]?.(event); }, ...extraWindow };
    const fetch = async (url, options = {}) => {
        calls.push({ url, ...options });
        if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'synthetic', supabaseAnon: 'public' }) };
        return handler(url, options, calls);
    };
    class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
    vm.runInNewContext(script, { window, document: { getElementById, createElement: tag => new Element(tag) }, fetch, setTimeout, URLSearchParams, CustomEvent, Blob: class { constructor(parts) { this.parts = parts; } }, Intl, Promise, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, navigator: {} });
    return { node: getElementById, calls, window, listeners };
}


const prazo = { id: id, id_campanha: grantId, tipo: 'entrega_versao', titulo: '<i>Capítulo 1</i>', abre_em: null, vence_em: '2026-12-01T15:00:00Z', revisao: 1, cancelado: false, prorrogacoes: 0 };

test('067 UI meus prazos: texto literal, prazo geral e efetivo, sem justificativa', async () => {
    const app = setup(mineScript, () => reply({ papel: 'aluno', projetos: [{ id_projeto: id, titulo_projeto: '<b>Meu TCA</b>', aluno: 'Ana',
        prazos: [{ id_prazo: id, titulo: 'Capítulo 1', tipo: 'entrega_versao', vence_geral: '2026-12-01T15:00:00Z', vence_efetivo: '2026-12-10T15:00:00Z', prorrogado: true, situacao: 'pendente' }] }] }));
    await app.window.sgtcaMyDeadlinesReady;
    const all = text(app.node('md-projects'));
    assert.match(all, /<b>Meu TCA<\/b>/); assert.match(all, /prorrogado individualmente/); assert.match(all, /Pendente/);
    assert.match(all, /01\/12\/2026/); assert.match(all, /10\/12\/2026/);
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
    });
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
