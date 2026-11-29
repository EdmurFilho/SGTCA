'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = readFileSync(join(__dirname, '../turmas.html'), 'utf8');
const script = readFileSync(join(__dirname, '../public/turmas.js'), 'utf8');

class Element {
    constructor(tag) {
        this.tag = tag;
        this.listeners = new Map();
        this.children = [];
        this.value = '';
        this.textContent = '';
    }
    append(...items) { this.children.push(...items); }
    add(item) { this.append(item); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(name, value) { this[name] = value; }
    addEventListener(name, handler) { this.listeners.set(name, handler); }
    trigger(name) { this.listeners.get(name)?.({ preventDefault() {} }); }
    querySelectorAll(tag) { return this.children.filter(item => item.tag === tag); }
    focus() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
}

const series = [
    { codigo: '8', nome: '8º ano', ordem: 1 },
    { codigo: '9', nome: '9º ano', ordem: 2 },
    { codigo: '1EM', nome: '1º Ensino Médio', ordem: 3 },
    { codigo: '2EM', nome: '2º Ensino Médio', ordem: 4 },
    { codigo: '3EM', nome: '3º Ensino Médio', ordem: 5 },
];
const etapas = [{ id: 'etapa', nome: 'TCA', id_unidade: 'escola' }];
function turma(id, serie_codigo) {
    return { id, serie_codigo, id_etapa: 'etapa', ativa: true, vigente: true, nome: id, total_alunos: 0,
        alunos: [], alunos_disponiveis: [] };
}
function find(root, predicate) {
    if (predicate(root)) return root;
    for (const child of root.children) {
        const match = find(child, predicate);
        if (match) return match;
    }
}

async function start({ send, semAcesso = false }) {
    const calls = [];
    const dom = Object.fromEntries([...html.matchAll(/id="turmas-([^"]+)"/g)].map(([, id]) => [id, new Element(id)]));
    const document = { createElement: tag => new Element(tag), getElementById: id => dom[id.replace(/^turmas-/, '')] };
    const session = { access_token: 'sintetico', user: { id: 'coordenacao' } };
    const window = {
        metis: { pronto: Promise.resolve({ semAcesso }), cliente: { auth: { getSession: async () => ({
            data: { session },
        }) } } },
        location: { assign: url => calls.push(url) },
    };
    vm.runInNewContext(script, {
        document, window, requestAnimationFrame: callback => callback(),
        Option: class extends Element { constructor(label, value) {
            super('option'); this.textContent = label; this.value = value;
        } },
        fetch: async (url, request) => {
            assert.equal(request.headers.Authorization, 'Bearer sintetico');
            assert.equal(request.cache, 'no-store');
            const call = { url, method: request.method, body: request.body && JSON.parse(request.body) };
            calls.push(call);
            const data = await send(call);
            return { ok: true, json: async () => ({ data }) };
        },
    });
    await window.sgtcaTurmasReady;
    const dispatch = async (node, event) => { node.trigger(event); await new Promise(setImmediate); };
    return { dom, calls, dispatch,
        click: node => dispatch(node, 'click'), submit: () => dispatch(dom.form, 'submit'),
        fill: (node, value) => { node.value = value; node.trigger('change'); },
        field: label => find(dom['dialog-corpo'], el => el.tag === 'label' && el.textContent === label)?.children[0],
    };
}

test('Turmas aguarda a permissão de navegação antes de consultar a API', async () => {
    const { calls } = await start({ semAcesso: true });
    assert.deepEqual(calls, []);
});

test('passagem em lote usa as matrículas da prévia e só grava após a confirmação', async () => {
    const eighth = { ...turma('oitavo', '8'), total_alunos: 2 };
    const ninth = { ...turma('nono', '9'), total_alunos: 1 };
    const last = { ...turma('terceiro', '3EM'), total_alunos: 1 };
    const snapshot = { versao: 'versao-das-matriculas', alunos: [
        { id_vinculo: 'a', id_turma: eighth.id, id_destino: ninth.id, resultado: 'avanco', nome: 'Ana', ativo: true },
        { id_vinculo: 'b', id_turma: eighth.id, id_destino: ninth.id, resultado: 'avanco', nome: 'Bia', ativo: true },
        { id_vinculo: 'c', id_turma: ninth.id, id_destino: null, resultado: 'avanco', nome: 'Caio', ativo: false },
        { id_vinculo: 'd', id_turma: last.id, id_destino: null, resultado: 'conclusao', nome: 'Davi', ativo: true },
    ] };
    const { dom, calls, click, submit, fill } = await start({ send: ({ url }) => {
        if (url === '/api/turmas') return { series, etapas, turmas: [eighth, ninth, last] };
        if (url === '/api/turmas/passagem/prever') return snapshot;
        if (url === '/api/turmas/passagem/confirmar') return { total: 4 };
        assert.fail(url);
    } });
    assert.equal(dom.passagem.disabled, false);
    await click(dom.passagem);
    for (const row of dom['dialog-corpo'].children.filter(item => item.tag === 'label')) row.children[0].checked = true;
    await submit();
    assert.deepEqual(calls[1], { url: '/api/turmas/passagem/prever', method: 'POST',
        body: { turmas: ['oitavo', 'nono', 'terceiro'] } });
    const result = name => find(dom['dialog-corpo'], el => el.tag === 'label' && el.children[0]?.textContent.startsWith(name)).children.at(-1);
    await click(find(dom['dialog-corpo'], el => el.textContent === 'Marcar todos como aprovados'));
    assert.equal(result('Ana').value, 'avanco');
    assert.equal(result('Davi').value, 'conclusao');
    assert.equal(result('Caio').value, 'saida');
    fill(result('Bia'), 'repetencia');
    await submit();
    assert.equal(dom['dialog-titulo'].textContent, 'Revisar passagem de ano');
    assert.ok(find(dom['dialog-corpo'], el => el.textContent.includes('Acesso desativado')));
    assert.equal(calls.length, 2);
    await click(find(dom['dialog-corpo'], el => el.textContent === 'Voltar aos resultados'));
    assert.equal(result('Bia').value, 'repetencia');
    await submit();
    await submit();
    assert.deepEqual(calls[2], { url: '/api/turmas/passagem/confirmar', method: 'POST', body: {
        turmas: ['oitavo', 'nono', 'terceiro'], versao: snapshot.versao, alunos: [
            { id_vinculo: 'a', resultado: 'avanco' },
            { id_vinculo: 'b', resultado: 'repetencia' },
            { id_vinculo: 'c', resultado: 'saida' },
            { id_vinculo: 'd', resultado: 'conclusao' },
        ],
    } });
    assert.equal(dom.dialog.open, false);
    assert.equal(dom.status.textContent, 'Passagem de ano registrada.');
});

test('cadastro de turma permanente oferece apenas séries disponíveis', async () => {
    const origin = turma('nono', '9');
    const { dom, calls, click, submit, field, fill } = await start({ send: ({ method }) =>
        method === 'POST' ? { id: 'nova-turma' } : { series, etapas, turmas: [origin] } });
    await click(dom.nova);
    assert.equal(field('Série escolar').children.some(item => item.value === '9'), false);
    fill(field('Série escolar'), '8');
    await submit();
    assert.deepEqual(calls[1], { url: '/api/turmas', method: 'POST',
        body: { id_etapa: 'etapa', serie_codigo: '8' } });
});

test('a ordem é persistida e uma turma vazia arquivada permanece consultável', async () => {
    const first = turma('oitavo', '8');
    const second = turma('nono', '9');
    const currentSeries = series.map(item => ({ ...item }));
    const { dom, calls, click, submit } = await start({ send: ({ url, method, body }) => {
        if (url === '/api/turmas/series/ordem') {
            for (const item of currentSeries) item.ordem = body.series.indexOf(item.codigo) + 1;
            return {};
        }
        if (url === '/api/turmas') {
            if (method === 'POST') return Object.assign(first, { ativa: true, vigente: true });
            return { series: currentSeries, etapas, turmas: [first, second] };
        }
        if (url === '/api/turmas/oitavo') {
            if (method === 'DELETE') Object.assign(first, { ativa: false, vigente: false });
            return first;
        }
        assert.fail(url);
    } });
    await click(dom.ordem);
    await click(find(dom['dialog-corpo'], el => el['aria-label'] === 'Descer 8º ano'));
    await submit();
    assert.deepEqual(calls.find(call => call.url === '/api/turmas/series/ordem').body.series,
        ['9', '8', '1EM', '2EM', '3EM']);
    await click(find(dom.lista, el => el['aria-label'] === 'Ver alunos de 8º ano'));
    await click(dom.arquivar);
    await submit();
    assert.ok(calls.some(call => call.url === '/api/turmas/oitavo' && call.method === 'DELETE'));
    assert.equal(find(dom.lista, el => el['aria-label'] === 'Ver alunos de 8º ano'), undefined);
    assert.ok(find(dom.arquivadas, el => el['aria-label'] === 'Ver histórico de 8º ano'));
    await click(find(dom.arquivadas, el => el['aria-label'] === 'Ver histórico de 8º ano'));
    assert.equal(dom.reativar.hidden, false);
    await click(dom.reativar);
    await submit();
    assert.deepEqual(calls.find(call => call.url === '/api/turmas' && call.method === 'POST').body,
        { id_etapa: 'etapa', serie_codigo: '8' });
    assert.ok(find(dom.lista, el => el['aria-label'] === 'Ver alunos de 8º ano'));
});
