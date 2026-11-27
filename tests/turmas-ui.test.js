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
const ciclos = [
    { id: 'ano-atual', ano: 2026, vigente: true },
    { id: 'ano-seguinte', ano: 2027, vigente: false },
];
const etapas = [{ id: 'etapa', nome: 'TCA', id_unidade: 'escola' }];
function turma(id, id_ciclo, serie_codigo) {
    return { id, id_ciclo, serie_codigo, id_etapa: 'etapa', ativa: true, nome: id, total_alunos: 0,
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

test('catálogo sem anos letivos permite cadastrar o primeiro ano antes da primeira turma', async () => {
    const { dom } = await start({ send: () => ({ ciclos: [], series, etapas, turmas: [] }) });
    assert.equal(dom.ano.disabled, false);
    assert.equal(dom.ciclo.disabled, true);
    assert.equal(dom.nova.disabled, true);
});

test('passagem anual exige revisão, conserva decisões ao voltar e confirma avanço e saída no mesmo lote', async () => {
    const origin = turma('origem', 'ano-atual', '8');
    const promoted = turma('proxima', 'ano-seguinte', '9');
    const students = [
        { id: 'aluna', nome: 'Aluna sintética', ativo: true },
        { id: 'aluno', nome: 'Aluno sintético', ativo: false },
    ];
    const { dom, calls, click, submit, fill } = await start({ send: ({ url, method }) => {
        if (url === '/api/turmas') return { ciclos, series, etapas, turmas: [origin, promoted] };
        if (url === '/api/turmas/origem' && method === 'GET') return { ...origin, alunos: students };
        if (url === '/api/turmas/origem/passagem' && method === 'POST') return { total: 2 };
        assert.fail(`Chamada inesperada: ${method} ${url}`);
    } });
    assert.equal(dom.ciclo.value, 'ano-atual');
    await click(find(dom.lista, el => el.textContent === 'Ver alunos'));
    assert.equal(dom.passagem.hidden, false);
    await click(dom.passagem);
    assert.equal(dom.confirmar.disabled, false, 'a revisão fica disponível depois de consultar a turma');
    const control = nome => find(dom['dialog-corpo'], el => el.tag === 'label' && el.children[0]?.textContent === nome).children.at(-1);
    assert.deepEqual(control(students[0].nome).children.map(item => item.value), ['', 'avanco', 'saida']);
    assert.deepEqual(control(students[1].nome).children.map(item => item.value), ['', 'saida']);
    fill(control(students[0].nome), 'avanco');
    fill(control(students[1].nome), 'saida');
    await submit();
    assert.equal(dom['dialog-titulo'].textContent, 'Revisar passagem de ano');
    assert.ok(find(dom['dialog-corpo'], el => el.textContent.includes('Acesso desativado')));
    assert.equal(calls.length, 2);
    await click(find(dom['dialog-corpo'], el => el.textContent === 'Voltar aos resultados'));
    assert.equal(control(students[0].nome).value, 'avanco');
    await submit();
    await submit();
    assert.deepEqual(calls[2], { url: '/api/turmas/origem/passagem', method: 'POST',
        body: { id_ciclo: 'ano-seguinte', alunos: [
            { id_aluno: 'aluna', resultado: 'avanco', id_turma_destino: 'proxima' },
            { id_aluno: 'aluno', resultado: 'saida', id_turma_destino: null },
        ] },
    });
    assert.equal(dom.dialog.open, false);
    assert.equal(dom.status.textContent, 'Passagem de ano registrada.');
});

test('cadastro usa a série do catálogo, ignora séries ocupadas e seleciona o ano criado', async () => {
    const origin = turma('origem', 'ano-atual', '8');
    const third = { id: 'novo-ano', ano: 2028 };
    let novo = false;
    const { dom, calls, click, submit, field, fill } = await start({ send: ({ url, method }) => {
        if (url === '/api/turmas/ciclos') { novo = true; return { id: third.id }; }
        if (method === 'POST') return { id: 'nova-turma' };
        return { ciclos: novo ? [...ciclos, third] : ciclos, series, etapas, turmas: [origin] };
    } });
    await click(dom.nova);
    assert.equal(field('Série escolar').children.some(item => item.value === '8'), false);
    fill(field('Série escolar'), '9');
    fill(field('Etapa do TCA'), 'etapa');
    await submit();
    assert.deepEqual(calls[1], { url: '/api/turmas', method: 'POST',
        body: { id_ciclo: 'ano-atual', id_etapa: 'etapa', serie_codigo: '9' } });
    await click(dom.ano);
    fill(field('Ano letivo'), '2028');
    await submit();
    assert.equal(dom.ciclo.value, 'novo-ano');
});

test('classificação aplica a série, a ordem é persistida e turma vazia pode ser arquivada', async () => {
    const pending = turma('pendente', 'ano-atual', null);
    const second = turma('nono', 'ano-atual', '9');
    const currentSeries = series.map(item => ({ ...item }));
    const { dom, calls, click, submit, field, fill } = await start({ send: ({ url, method, body }) => {
        if (url === '/api/turmas/series/ordem') {
            for (const item of currentSeries) item.ordem = body.series.indexOf(item.codigo) + 1;
            return {};
        }
        if (url === '/api/turmas') return { ciclos, series: currentSeries, etapas, turmas: [pending, second] };
        if (url === '/api/turmas/pendente') {
            if (method === 'PATCH') pending.serie_codigo = body.serie_codigo;
            if (method === 'DELETE') pending.ativa = false;
            return pending;
        }
        assert.fail(`Chamada inesperada: ${method} ${url}`);
    } });
    await click(find(dom.lista, el => el['aria-label'] === 'Ver alunos de pendente'));
    assert.equal(dom.classificar.hidden, false);
    await click(dom.classificar);
    fill(field('Série escolar'), '8');
    await submit();
    assert.equal(dom['detalhe-titulo'].textContent, '8º ano');
    assert.equal(dom.classificar.hidden, true);
    await click(dom.ordem);
    await click(find(dom['dialog-corpo'], el => el['aria-label'] === 'Descer 8º ano'));
    await submit();
    assert.deepEqual(calls.find(call => call.url === '/api/turmas/series/ordem').body.series,
        ['9', '8', '1EM', '2EM', '3EM']);
    assert.equal(find(dom.lista, el => el.tag === 'strong').textContent, '9º ano');
    await click(find(dom.lista, el => el['aria-label'] === 'Ver alunos de 8º ano'));
    await click(dom.arquivar);
    await submit();
    assert.ok(calls.some(call => call.url === '/api/turmas/pendente' && call.method === 'DELETE'));
    assert.equal(find(dom.lista, el => el['aria-label'] === 'Ver alunos de 8º ano'), undefined);
});
