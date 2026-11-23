'use strict';
// F2-E: lista de projetos da coordenação (public/project-list.js) contra um DOM falso por getElementById.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const script = fs.readFileSync('public/project-list.js', 'utf8');
const html = fs.readFileSync('projetos.html', 'utf8');
const id = n => `123e4567-e89b-42d3-a456-4266141742${String(n).padStart(2, '0')}`;
const CAMP = '123e4567-e89b-42d3-a456-426614174001', CYCLE = '123e4567-e89b-42d3-a456-426614174002';

class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; this.attrs = {}; this.dataset = {}; this.checked = false; this.className = ''; this.parentNode = null; }
    append(...items) { for (const item of items) { const n = typeof item === 'string' ? Object.assign(new Element('#text'), { textContent: item }) : item; n.parentNode = this; this.children.push(n); } }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    querySelector(sel) { return this.walk(n => sel === '.num' && /\bnum\b/.test(n.className || ''))[0] || null; }
    querySelectorAll(sel) { return this.walk(n => sel === 'button' ? n.tagName === 'button' : n.tagName === 'input'); }
    walk(fn) { const out = []; const go = n => { for (const c of n.children) { if (fn(c)) out.push(c); go(c); } }; go(this); return out; }
    addEventListener(name, cb) { this.listeners[name] = cb; }
    emit(name, extra = {}) { return this.listeners[name]?.({ preventDefault() {}, ...extra }); }
    focus() { this.focused = true; }
    remove() {} click() { this.clicked = true; }
}
const text = n => [n.textContent, ...n.children.map(text)].join(' ').replace(/\s+/g, ' ').trim();
const find = (n, fn) => { if (fn(n)) return n; for (const c of n.children) { const h = find(c, fn); if (h) return h; } return null; };
const reply = (data, status = 200, extra = {}) => ({ ok: status < 400, status, json: async () => (status < 400 ? { data } : { ...extra }) });
const camp = { id: CAMP, codigo: 'C1', nome: 'Campanha Ágora', estado: 'aberta', id_ciclo: CYCLE };
const row = (n, extra = {}) => ({ id_projeto: id(n), aluno: `Aluno ${n}`, orientador: 'Profa. Helena', turma: '3º A', tema: 'Tema', estado_projeto: 'em_producao', etapa: 'producao', versoes: 2, ultimo_envio: '2026-11-17T12:00:00Z', ...extra });
const page = (itens, extra = {}) => ({ campanhas: [camp], campanha: camp, pagina: 1, limite: 20, agora: '2026-11-18T12:00:00Z', total: itens.length,
    contagens: { todas: itens.length, inscricao: 0, tema: 1, producao: 3, banca: 2, resultado: 0, acervo: 0, concluido: 0 }, itens, ...extra });

const ETAPAS = ['', 'tema', 'producao', 'banca', 'resultado', 'acervo', 'concluido'];
function setup(handler, windowExtra = {}) {
    const nodes = new Map(), calls = [], blobs = [];
    const getElementById = key => {
        if (!nodes.has(key)) {
            const n = new Element(key === 'pj-etapas' ? 'div' : key.endsWith('-picker') ? 'div' : 'div');
            if (key === 'pj-etapas') for (const e of ETAPAS) { const b = new Element('button'); b.dataset.etapa = e; const num = new Element('span'); num.className = 'num'; b.append(num); n.append(b); }
            nodes.set(key, n);
        }
        return nodes.get(key);
    };
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'staff' } } } }), onAuthStateChange() {} } };
    const window = { location: { href: '/projects-admin' }, metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente: client }, ...windowExtra };
    const fetch = async (url, options = {}) => { calls.push({ url, ...options }); return handler(url, options, calls); };
    const document = { getElementById, createElement: tag => new Element(tag), createTextNode: t => Object.assign(new Element('#text'), { textContent: t }), body: new Element('body') };
    vm.runInNewContext(script, { window, document, fetch, setTimeout, clearTimeout, URLSearchParams, Intl, Promise, Date, Math, Number, String, Object, Array, Map, JSON,
        Blob: class { constructor(parts) { this.parts = parts; blobs.push(parts.join('')); } }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} } });
    return { node: getElementById, calls, window, blobs };
}
const api = rows => (url) => { if (url.startsWith('/api/coordination/projects')) return reply(rows(new URL(url, 'http://x'))); throw new Error(`inesperado ${url}`); };
const linhas = app => app.node('pj-linhas').children;

test('carrega a página com UMA chamada; Trilha em miniatura certa; texto literal; contagens e resumo', async () => {
    const itens = [row(1, { aluno: '<b>Ana</b>', etapa: 'producao' }), row(2, { etapa: 'concluido', estado_projeto: 'aprovado' }), row(3, { etapa: 'tema', estado_projeto: 'inscrito', ultimo_envio: null }),
        row(4, { etapa: 'resultado', estado_projeto: 'ajustes_requeridos' })];
    const app = setup(api(() => page(itens, { total: 4 }))); await app.window.sgtcaProjectListReady;
    assert.equal(app.calls.length, 1, 'uma consulta por página, nenhuma por linha');
    assert.equal(app.calls[0].url, '/api/coordination/projects?pagina=1&limite=20');
    assert.equal(app.calls[0].headers.Authorization, 'Bearer token');
    assert.equal(linhas(app).length, 4);
    assert.match(text(linhas(app)[0]), /<b>Ana<\/b>/, 'nome entra como texto');
    const barras = i => find(linhas(app)[i], n => /trilha--mini/.test(n.className)).children.map(b => b.className || '-').join('');
    assert.equal(barras(0), 'ddc---'); assert.equal(barras(1), 'dddddd'); assert.equal(barras(2), 'dc----'); assert.equal(barras(3), 'ddddc-');
    assert.equal(find(linhas(app)[0], n => /trilha--mini/.test(n.className)).attrs['aria-hidden'], 'true');
    assert.match(text(linhas(app)[1]), /Concluído/); assert.match(text(linhas(app)[3]), /Resultado Ajustes pedidos/);
    assert.match(text(app.node('pj-resumo')), /4 trabalhos · Campanha Ágora/);
    assert.equal(app.node('pj-etapas').children[3].children[0].textContent, '2', 'contagem da etapa Banca');
    assert.equal(app.node('pj-carregando').hidden, true); assert.equal(app.node('pj-tabela').hidden, false);
    assert.equal(app.node('pj-faixa').textContent, '1–4 de 4'); assert.equal(app.node('pj-pagina').textContent, 'Página 1 de 1');
    assert.equal(app.node('pj-anterior').disabled, true); assert.equal(app.node('pj-proxima').disabled, true);
});

test('Produção sem envio há 14 dias ou nunca enviada pede atenção; outras etapas não', async () => {
    const itens = [row(1, { ultimo_envio: '2026-11-01T12:00:00Z' }), row(2, { ultimo_envio: null }), row(3, { ultimo_envio: '2026-11-17T12:00:00Z' }), row(4, { etapa: 'banca', ultimo_envio: null })];
    const app = setup(api(() => page(itens))); await app.window.sgtcaProjectListReady;
    assert.match(text(linhas(app)[0]), /Há 17 dias/); assert.match(text(linhas(app)[0]), /Sem envio há 17 dias/);
    assert.match(text(linhas(app)[1]), /Nenhum envio.*Sem envio ainda/);
    assert.doesNotMatch(text(linhas(app)[2]), /Sem envio/); assert.match(text(linhas(app)[2]), /Ontem/);
    assert.doesNotMatch(text(linhas(app)[3]), /Sem envio ainda/);
});

test('filtros: etapa, busca (com espera), pager e limpar voltam à página 1 e refazem a consulta', async () => {
    const app = setup(api(url => page([row(1)], { total: 45, pagina: Number(url.searchParams.get('pagina')) }))); await app.window.sgtcaProjectListReady;
    assert.equal(app.node('pj-pagina').textContent, 'Página 1 de 3'); assert.equal(app.node('pj-proxima').disabled, false);
    app.node('pj-proxima').emit('click'); await new Promise(r => setTimeout(r, 20));
    assert.match(app.calls.at(-1).url, /pagina=2/); assert.equal(app.node('pj-anterior').disabled, false); assert.equal(app.node('pj-faixa').textContent, '21–21 de 45');
    app.node('pj-etapas').emit('click', { target: app.node('pj-etapas').children[3] }); await new Promise(r => setTimeout(r, 20));
    assert.match(app.calls.at(-1).url, /pagina=1&limite=20&campanha=[0-9a-f-]+&etapa=banca/); assert.equal(app.node('pj-etapas').children[3].attrs['aria-pressed'], 'true');
    assert.equal(app.node('pj-limpar-filtros').hidden, false);
    const antes = app.calls.length; app.node('pj-busca').value = 'ana'; app.node('pj-busca').emit('input'); app.node('pj-busca').value = 'ana j'; app.node('pj-busca').emit('input');
    assert.equal(app.calls.length, antes, 'espera o fim da digitação');
    await new Promise(r => setTimeout(r, 400));
    assert.equal(app.calls.length, antes + 1, 'uma só consulta para a digitação'); assert.match(app.calls.at(-1).url, /q=ana\+j/);
    app.node('pj-limpar-filtros').emit('click'); await new Promise(r => setTimeout(r, 20));
    assert.equal(app.calls.at(-1).url, '/api/coordination/projects?pagina=1&limite=20&campanha=' + CAMP);
    assert.equal(app.node('pj-busca').value, '');
});

test('sem resultado: estado vazio com frase e "Limpar filtros"; campanha sem projetos não oferece limpar', async () => {
    const app = setup(api(url => page([], { total: 0, contagens: { todas: 0 } }))); await app.window.sgtcaProjectListReady;
    assert.equal(app.node('pj-vazio').hidden, false); assert.equal(app.node('pj-tabela').hidden, true);
    assert.match(app.node('pj-vazio-t').textContent, /ainda não tem projetos/); assert.equal(app.node('pj-vazio-limpar').hidden, true);
    app.node('pj-etapas').emit('click', { target: app.node('pj-etapas').children[1] }); await new Promise(r => setTimeout(r, 20));
    assert.match(app.node('pj-vazio-t').textContent, /Nenhum projeto com esses filtros/); assert.equal(app.node('pj-vazio-limpar').hidden, false);
});

test('seleção em massa: marcar página, contador, baixar CSV sem fórmula (linhas vindas do servidor, que audita) e limpar', async () => {
    const itens = [row(1, { aluno: '=CMD()', tema: '@x; "a"' }), row(2)];
    const exportados = [];
    const app = setup((url, options) => {
        if (url === '/api/coordination/projects/export') { exportados.push({ method: options.method, type: options.headers['Content-Type'], body: JSON.parse(options.body) }); return reply({ campanha: camp, agora: '2026-11-18T12:00:00Z', itens }); }
        return api(() => page(itens))(url);
    }); await app.window.sgtcaProjectListReady;
    assert.equal(app.node('pj-bulk').hidden, true);
    const caixas = () => app.node('pj-linhas').querySelectorAll();
    caixas()[0].checked = true; caixas()[0].emit('change');
    assert.equal(app.node('pj-bulk').hidden, false); assert.equal(app.node('pj-bulk-n').textContent, '1 selecionado');
    app.node('pj-marcar').checked = true; app.node('pj-marcar').emit('change');
    assert.equal(app.node('pj-bulk-n').textContent, '2 selecionados'); assert.ok(caixas().every(c => c.checked));
    await app.node('pj-exportar').emit('click');
    assert.deepEqual(exportados, [{ method: 'POST', type: 'application/json', body: { campanha: CAMP, ids: [id(1), id(2)] } }], 'um pedido ao servidor antes do arquivo');
    assert.match(app.node('pj-status').textContent, /2 projetos baixados em CSV/); assert.equal(app.node('pj-exportar').disabled, false);
    const csv = app.blobs.at(-1);
    assert.ok(csv.startsWith('﻿aluno;turma;orientador;etapa_da_trilha;situacao;versoes_enviadas;ultimo_envio;tema'));
    assert.match(csv, /'=CMD\(\);/); assert.match(csv, /"'@x; ""a"""/); assert.ok(!/\r\n=/.test(csv));
    assert.equal(csv.split('\r\n').filter(Boolean).length, 3);
    app.node('pj-limpar-selecao').emit('click');
    assert.equal(app.node('pj-bulk').hidden, true); assert.ok(caixas().every(c => !c.checked));
});

test('exportação recusada ou indisponível: nenhum arquivo é gerado e a frase do servidor aparece', async () => {
    for (const [status, extra, frase] of [[400, { code: 'PROJECTS_EXPORT_TOO_MANY', error: 'Selecione até 1000 projetos por arquivo.' }, /não foi gerado\. Selecione até 1000 projetos/],
        [503, { error: 'detalhe interno' }, /não foi gerado\. O serviço está indisponível/]]) {
        const app = setup((url) => url === '/api/coordination/projects/export' ? reply(null, status, extra) : api(() => page([row(1)]))(url));
        await app.window.sgtcaProjectListReady;
        const caixa = app.node('pj-linhas').querySelectorAll()[0]; caixa.checked = true; caixa.emit('change');
        await app.node('pj-exportar').emit('click');
        assert.equal(app.blobs.length, 0, 'sem arquivo'); assert.equal(app.node('pj-erro').hidden, false);
        assert.match(app.node('pj-erro-t').textContent, frase); assert.doesNotMatch(app.node('pj-erro-t').textContent, /detalhe interno/);
        assert.equal(app.node('pj-exportar').disabled, false);
    }
});

test('gaveta: Trilha inteira com etapa atual dita em texto, dados do projeto e foco; Esc fecha', async () => {
    const app = setup(api(() => page([row(1, { aluno: 'Ana', etapa: 'banca', estado_projeto: 'enviado_banca', tema: 'Água <i>limpa</i>' })]))); await app.window.sgtcaProjectListReady;
    const nome = find(linhas(app)[0], n => n.tagName === 'button'); nome.emit('click');
    assert.equal(app.node('pj-gaveta').hidden, false); assert.equal(app.node('pj-g-nome').textContent, 'Ana');
    const passos = app.node('pj-g-trilha').children;
    assert.equal(passos.length, 6);
    assert.deepEqual(passos.map(p => p.className), ['trilha__step is-done', 'trilha__step is-done', 'trilha__step is-done', 'trilha__step is-current', 'trilha__step', 'trilha__step']);
    assert.equal(passos[3].attrs['aria-current'], 'step'); assert.match(text(passos[3]), /Banca , etapa atual/); assert.match(text(passos[0]), /, concluída/); assert.match(text(passos[5]), /, a fazer/);
    assert.match(text(app.node('pj-g-dados')), /Situação Enviado à banca/); assert.equal(app.node('pj-g-tema').textContent, 'Água <i>limpa</i>');
    assert.equal(app.node('pj-g-fechar').focused, true);
    app.node('pj-gaveta').emit('keydown', { key: 'Escape' });
    assert.equal(app.node('pj-gaveta').hidden, true); assert.equal(nome.focused, true, 'o foco volta para quem abriu');
});

test('várias campanhas: seletor aparece; trocar de campanha consulta de novo com a campanha escolhida', async () => {
    const outra = { ...camp, id: id(50), nome: 'Outra' };
    const app = setup(api(url => page([row(1)], { campanhas: [camp, outra], campanha: url.searchParams.get('campanha') === id(50) ? outra : camp }))); await app.window.sgtcaProjectListReady;
    assert.equal(app.node('pj-campanha').hidden, false); assert.equal(app.node('pj-campanha').children.length, 2);
    app.node('pj-campanha').value = id(50); app.node('pj-campanha').emit('change'); await new Promise(r => setTimeout(r, 20));
    assert.match(app.calls.at(-1).url, new RegExp(`campanha=${id(50)}`)); assert.match(app.node('pj-resumo').textContent, /Outra/);
});

test('erros em frase: 403, 404, 500 sem detalhe; sem moldura, sem cliente e semAcesso', async () => {
    const falha = (status, error) => setup(() => reply(null, status, { error, code: 'X' }));
    const a = falha(403, 'Sua conta não pode ver os projetos desta campanha.'); await a.window.sgtcaProjectListReady;
    assert.equal(a.node('pj-erro').hidden, false); assert.match(a.node('pj-erro-t').textContent, /não pode ver/); assert.equal(a.node('pj-tabela').hidden, true);
    const b = falha(500, 'erro interno: stack'); await b.window.sgtcaProjectListReady;
    assert.match(b.node('pj-erro-t').textContent, /indisponível/); assert.doesNotMatch(b.node('pj-erro-t').textContent, /stack/);
    const c = setup(() => { throw new Error('não chama'); }, { metis: undefined }); await c.window.sgtcaProjectListReady;
    assert.match(c.node('pj-erro-t').textContent, /Atualize para tentar de novo/); assert.equal(c.calls.length, 0);
    const d = setup(() => { throw new Error('não chama'); }, { metis: { pronto: Promise.resolve({}), cliente: null } }); await d.window.sgtcaProjectListReady;
    assert.match(d.node('pj-erro-t').textContent, /Atualize para tentar de novo/);
    const e = setup(() => { throw new Error('não chama'); }, { metis: { pronto: Promise.resolve({ semAcesso: true }), cliente: {} } }); await e.window.sgtcaProjectListReady;
    assert.equal(e.calls.length, 0); assert.equal(e.node('pj-erro-t').textContent, '');
});

test('documento: moldura, ids que o script usa, seletores, sem script embutido, on*, estilo em linha nem SGTCA', () => {
    assert.match(html, /<metis-shell atual="projetos" trilha="Coordenação \/ Projetos">/);
    for (const key of ['pj-erro', 'pj-erro-t', 'pj-status', 'pj-resumo', 'pj-campanha', 'pj-busca', 'pj-etapas', 'pj-turma', 'pj-orient', 'pj-turma-picker', 'pj-orient-picker', 'pj-bulk', 'pj-bulk-n', 'pj-exportar',
        'pj-limpar-selecao', 'pj-limpar-filtros', 'pj-carregando', 'pj-tabela', 'pj-marcar', 'pj-linhas', 'pj-faixa', 'pj-anterior', 'pj-pagina', 'pj-proxima', 'pj-vazio', 'pj-vazio-t', 'pj-vazio-p', 'pj-vazio-limpar',
        'pj-gaveta', 'pj-g-nome', 'pj-g-sub', 'pj-g-fechar', 'pj-g-trilha', 'pj-g-dados', 'pj-g-tema'])
        assert.ok(html.includes(`id="${key}"`), key);
    assert.match(html, /<script src="\/assets\/metis-picker\.js"><\/script>\s*<script src="\/assets\/project-list\.js">/);
    assert.doesNotMatch(html, /<script>|\son[a-z]+=|SGTCA|\sstyle=|https?:\/\//);
    assert.match(html, /<table class="table">[\s\S]*<caption class="sr-only">/);
    assert.equal((html.match(/role="combobox"/g) || []).length, 2);
});

test('funções puras: posição da Trilha, dias desde o último envio e células de CSV', () => {
    const app = setup(api(() => page([]))); const h = app.window.sgtcaProjectListHelpers;
    assert.deepEqual(['inscricao', 'tema', 'producao', 'banca', 'resultado', 'acervo', 'concluido'].map(h.posicao), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(h.diasDesde('2026-11-17T12:00:00Z', '2026-11-18T11:00:00Z'), 0); assert.equal(h.diasDesde(null, '2026-11-18T11:00:00Z'), null); assert.equal(h.diasDesde('x', 'y'), null);
    assert.equal(h.textoEnvio(null), 'Nenhum envio'); assert.equal(h.textoEnvio(0), 'Hoje'); assert.equal(h.textoEnvio(5), 'Há 5 dias');
    assert.equal(h.csvCell('+55'), "'+55"); assert.equal(h.csvCell('a;b'), '"a;b"'); assert.equal(h.csvCell(null), ''); assert.equal(h.dataCurta('2026-11-17T12:00:00Z'), '17 nov');
});

test('F4-R2 (I-1/M-4): /projects-admin?campanha=…&projeto=… (busca da paleta) filtra pelo ID, nunca pelo nome, e abre a gaveta', async () => {
    const aba = () => { const m = new Map(); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
    const s = aba();
    // Resto de uma versão anterior da paleta: é apagado ao abrir a tela e não vira filtro por nome.
    s.setItem('metis.paleta.alvo', JSON.stringify({ id: id(2), rotulo: 'Bruna  Prado', em: Date.now() - 1000 }));
    const app = setup(api(() => page([row(2, { aluno: 'Bruna Prado' })])),
        { location: { href: '/projects-admin', search: `?campanha=${CAMP.toUpperCase()}&projeto=${id(2).toUpperCase()}` }, sessionStorage: s });
    await app.window.sgtcaProjectListReady;
    const pedido = new URL(app.calls[0].url, 'http://x').searchParams;
    assert.equal(pedido.get('campanha'), CAMP); assert.equal(pedido.get('projeto'), id(2)); assert.equal(pedido.get('q'), null);
    assert.ok(app.calls.every(c => !/Bruna|Prado/i.test(decodeURIComponent(c.url))), 'nenhuma requisição leva o nome do aluno');
    assert.equal(app.node('pj-busca').value, '', 'a caixa de busca não recebe o nome');
    assert.equal(s.m.has('metis.paleta.alvo'), false, 'chave antiga apagada');
    assert.equal(app.node('pj-gaveta').hidden, false); assert.equal(app.node('pj-g-nome').textContent, 'Bruna Prado');
    assert.match(app.node('pj-resumo').textContent, /Trabalho escolhido na busca/);
    assert.equal(app.node('pj-limpar-filtros').hidden, false, 'dá para voltar à lista inteira');
    // "Limpar filtros" tira o filtro do projeto.
    app.node('pj-limpar-filtros').emit('click'); await new Promise(r => setTimeout(r, 20));
    const depois = new URL(app.calls.at(-1).url, 'http://x').searchParams;
    assert.equal(depois.get('projeto'), null); assert.equal(depois.get('campanha'), CAMP);

    // Endereço colado (sem nada na aba): filtra pelo id do mesmo jeito; trabalho que o servidor não devolve não abre gaveta.
    const outra = setup(api(() => page([])), { location: { href: '/projects-admin', search: `?campanha=${CAMP}&projeto=${id(9)}` }, sessionStorage: aba() });
    await outra.window.sgtcaProjectListReady;
    const p = new URL(outra.calls[0].url, 'http://x').searchParams;
    assert.equal(p.get('projeto'), id(9)); assert.equal(p.get('q'), null);
    assert.equal(outra.node('pj-g-nome').textContent, '', 'trabalho fora da lista não abre gaveta');
    // Endereço com lixo: ignorado.
    const lixo = setup(api(() => page([row(1)])), { location: { href: '/projects-admin', search: '?campanha=x&projeto=../y' } });
    await lixo.window.sgtcaProjectListReady;
    assert.equal(lixo.calls[0].url, '/api/coordination/projects?pagina=1&limite=20');
});
