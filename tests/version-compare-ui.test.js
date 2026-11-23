'use strict';
// F4-B: página Comparar versões (comparar_versoes.html + public/version-compare.js) contra um DOM falso.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Page = require('../public/version-compare.js');
const Diff = require('../public/version-diff.js');

const root = path.join(__dirname, '..');
const PROJECT = '123e4567-e89b-42d3-a456-426614174002';
const V1 = '123e4567-e89b-42d3-a456-426614174003', V2 = '123e4567-e89b-42d3-a456-426614174013', V3 = '123e4567-e89b-42d3-a456-426614174023';

class Node {
    constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.doc = doc; this.children = []; this.parent = null; this.attrs = {}; this.listeners = {}; this._text = ''; this.hidden = false; this.disabled = false; this.value = ''; this.className = ''; }
    set id(v) { this.attrs.id = v; this.doc.ids.set(v, this); } get id() { return this.attrs.id; }
    set textContent(v) { this._text = String(v); this.children = []; } get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); } removeAttribute(k) { delete this.attrs[k]; }
    append(...items) { for (const item of items) { const n = typeof item === 'string' ? Object.assign(new Node('#text', this.doc), { _text: item }) : item; n.parent = this; this.children.push(n); } }
    replaceChildren(...items) { this.children = []; this._text = ''; this.append(...items); }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    async emit(name) { for (const fn of this.listeners[name] || []) await fn({ preventDefault() {}, target: this }); }
    focus() { this.doc.activeElement = this; } scrollIntoView(options) { this.scrolled = options; }
}
function makeDocument() {
    const doc = { ids: new Map(), activeElement: null };
    doc.createElement = tag => new Node(tag, doc);
    doc.body = new Node('body', doc);
    const html = fs.readFileSync(path.join(root, 'comparar_versoes.html'), 'utf8');
    for (const [, tag, attrs] of html.matchAll(/<([a-z0-9]+)\s([^>]*\bid="[^"]+"[^>]*)>/g)) {
        const node = doc.createElement(tag);
        for (const [, k, v] of attrs.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)) node.setAttribute(k, v ?? '');
        node.id = node.attrs.id; node.hidden = 'hidden' in node.attrs; node.disabled = 'disabled' in node.attrs;
        doc.body.append(node);
    }
    // Botões do modo (sem id) dentro de #cmp-modo.
    const modo = doc.ids.get('cmp-modo');
    for (const m of ['lado', 'lista']) { const b = doc.createElement('button'); b.setAttribute('data-modo', m); b.setAttribute('aria-pressed', String(m === 'lado')); modo.append(b); }
    doc.getElementById = id => doc.ids.get(id) || null;
    doc.querySelectorAll = selector => {
        const nodes = doc.body.all();
        if (selector === '#cmp-modo button') return modo.children;
        if (selector === '[data-atual]') return nodes.filter(n => n.hasAttribute('data-atual'));
        const m = /^#cmp-lista \[data-mudanca="(\d+)"\]$/.exec(selector);
        if (m) return doc.ids.get('cmp-lista').all().filter(n => n.getAttribute('data-mudanca') === m[1]);
        throw new Error(`seletor não previsto: ${selector}`);
    };
    return doc;
}
const versions = [
    { id: V1, numero_versao: 1, estado: 'pronto', inspecao_estado: 'aprovado', criado_em: '2026-10-10T12:00:00Z' },
    { id: V2, numero_versao: 2, estado: 'pronto', inspecao_estado: 'aprovado', criado_em: '2026-11-09T12:00:00Z' },
    { id: V3, numero_versao: 3, estado: 'quarentena', inspecao_estado: 'pendente', criado_em: '2026-11-20T12:00:00Z' },
];
const cmpData = (antes = {}, depois = {}) => ({ antes: { id: V1, numero: 1, enviada_em: '2026-10-10T12:00:00Z', situacao: 'pronto', texto: 'A linha foi desativada nos anos 1970.\nFim.', ...antes },
    depois: { id: V2, numero: 2, enviada_em: '2026-11-09T12:00:00Z', situacao: 'pronto', texto: 'A linha foi desativada em 1978.\nParágrafo novo.\nFim.', ...depois }, limite_caracteres: 300000 });

async function open({ search = `?project=${PROJECT}`, funcao = 'aluno', list = versions, compare = () => ({ status: 200, data: cmpData() }) } = {}) {
    const document = makeDocument();
    const calls = [];
    const history = [];
    const window = { location: { search, href: `http://127.0.0.1/compare${search}` }, history: { replaceState: (...a) => history.push(a[2]) },
        matchMedia: () => ({ matches: true }),
        metis: { pronto: Promise.resolve({ perfil: { funcao }, semAcesso: false }),
            cliente: { auth: { getSession: async () => ({ data: { session: { access_token: 'tok', user: { id: 'u1' } } } }) } } } };
    const fetch = async (url, options) => {
        calls.push({ url, auth: options.headers.Authorization });
        const answer = url.includes('/comparar') ? compare(url) : { status: 200, data: { versoes: list } };
        return { ok: answer.status < 400, status: answer.status, json: async () => answer.status < 400 ? { data: answer.data } : { error: answer.error } };
    };
    await Page.start({ window, document, fetch, Diff });
    return { document, calls, history, $: id => document.getElementById(id) };
}

test('F4-B página: aluno compara a versão anterior com a mais nova liberada; riscado/sublinhado com texto para leitor de tela', async () => {
    const { calls, $, history, document } = await open();
    assert.equal(calls[0].url, `/api/aluno/projeto/versoes?project=${PROJECT}`);
    assert.equal(calls[1].url, `/api/aluno/projeto/versoes/comparar?a=${V1}&b=${V2}&project=${PROJECT}`, 'a versão em verificação não é escolhida');
    assert.ok(calls.every(c => c.auth === 'Bearer tok'));
    const options = $('cmp-depois').children;
    assert.deepEqual(options.map(o => [o.value, o.disabled]), [[V1, false], [V2, false], [V3, true]]);
    assert.match(options[2].textContent, /ainda em verificação/);
    assert.equal($('cmp-resultado').hidden, false);
    const dels = $('cmp-texto-antes').all().filter(n => n.tagName === 'DEL');
    const ins = $('cmp-texto-depois').all().filter(n => n.tagName === 'INS');
    assert.deepEqual(dels.map(n => n.textContent), ['[saiu: nos anos 1970]']);
    assert.deepEqual(ins.map(n => n.textContent), ['[entrou: em 1978]', '[entrou: Parágrafo novo.]']);
    assert.ok(dels[0].children[0].className === 'sr-only' && dels[0].children.at(-1).className === 'sr-only');
    assert.equal($('cmp-texto-antes').all().filter(n => n.tagName === 'INS').length, 0, 'o lado antigo não mostra o que entrou');
    assert.match($('cmp-resumo').textContent, /^2 mudanças entre a versão 1 e a versão 2: 4 palavras entraram e 3 palavras saíram\.$/);
    assert.equal($('cmp-posicao').textContent, '2 mudanças');
    assert.equal($('cmp-anterior').disabled, true); assert.equal($('cmp-proxima').disabled, false);
    await $('cmp-proxima').emit('click');
    assert.equal($('cmp-posicao').textContent, 'Mudança 1 de 2');
    assert.ok(dels[0].hasAttribute('data-atual') && ins[0].hasAttribute('data-atual'));
    assert.equal(document.activeElement, dels[0]); assert.equal(dels[0].scrolled.behavior, 'auto', 'movimento reduzido respeitado');
    await $('cmp-proxima').emit('click');
    assert.equal($('cmp-posicao').textContent, 'Mudança 2 de 2'); assert.equal($('cmp-proxima').disabled, true);
    assert.ok(!dels[0].hasAttribute('data-atual'));
    // Lista de mudanças: "Saiu:"/"Entrou:" escritos, além da marca.
    await $('cmp-modo').children[1].emit('click');
    assert.equal($('cmp-colunas').hidden, true); assert.equal($('cmp-lista').hidden, false);
    assert.deepEqual($('cmp-lista').children.map(li => li.textContent), ['Mudança 1 de 2Saiu: nos anos 1970Entrou: em 1978', 'Mudança 2 de 2Entrou: Parágrafo novo.']);
    assert.equal($('cmp-modo').children[1].getAttribute('aria-pressed'), 'true');
    await $('cmp-proxima').emit('click');
    assert.ok($('cmp-lista').children[0].hasAttribute('data-atual'));
    assert.equal($('cmp-voltar').href, `/review?version=${V2}&project=${PROJECT}`);
    assert.equal(history.at(-1), `/compare?project=${PROJECT}&a=${V1}&b=${V2}`);
});

test('F4-B página: orientador usa as rotas do projeto orientado; escolha pela URL; mesma versão recusada sem chamar o servidor', async () => {
    const { calls, $ } = await open({ search: `?de=orientador&project=${PROJECT}&b=${V2}`, funcao: 'professor' });
    assert.equal(calls[0].url, `/api/professor/projetos/${PROJECT}/versoes`);
    assert.equal(calls[1].url, `/api/professor/projetos/${PROJECT}/versoes/comparar?a=${V1}&b=${V2}`);
    assert.equal($('cmp-voltar').href, `/advisor-review?project=${PROJECT}&version=${V2}`);
    $('cmp-antes').value = V2; $('cmp-depois').value = V2;
    await $('cmp-form').emit('submit');
    assert.equal(calls.length, 2);
    assert.equal($('cmp-erro').textContent, 'Escolha duas versões diferentes para comparar.');
});

test('F4-B página: PDF escaneado, texto ainda em preparo, recusa do servidor e menos de duas versões dão frases claras, sem erro técnico', async () => {
    let page = await open({ compare: () => ({ status: 200, data: cmpData({ situacao: 'sem_texto', texto: null }) }) });
    assert.equal(page.$('cmp-resultado').hidden, true);
    assert.match(page.$('cmp-erro').textContent, /A versão 1 não tem texto para comparar: parece ser um PDF escaneado/);
    page = await open({ compare: () => ({ status: 200, data: cmpData({}, { situacao: 'pendente', texto: null }) }) });
    assert.match(page.$('cmp-erro').textContent, /A versão 2 ainda está sendo preparada/);
    page = await open({ compare: () => ({ status: 200, data: cmpData({ situacao: 'falhou', texto: null }) }) });
    assert.match(page.$('cmp-erro').textContent, /^Não foi possível ler o texto da versão 1\./);
    page = await open({ compare: () => ({ status: 403, error: 'Você não pode ver uma das versões escolhidas.' }) });
    assert.equal(page.$('cmp-erro').textContent, 'Você não pode ver uma das versões escolhidas.');
    page = await open({ compare: () => ({ status: 429, error: 'x' }) });
    assert.match(page.$('cmp-erro').textContent, /Aguarde um minuto/);
    page = await open({ list: versions.slice(0, 1) });
    assert.equal(page.calls.length, 1, 'com uma versão só, nada é comparado');
    assert.equal(page.$('cmp-vazio').hidden, false); assert.equal(page.$('cmp-form').hidden, true);
    page = await open({ compare: () => ({ status: 200, data: cmpData({}, { texto: 'A linha foi desativada nos anos 1970.\n\nFim.' }) }) });
    assert.equal(page.$('cmp-resumo').textContent, 'Nenhuma diferença de texto entre a versão 1 e a versão 2.');
    assert.equal(page.$('cmp-proxima').disabled, true);
});

// F4-R2 (I-2): o pior caso medido na revisão — 1.100 parágrafos, uma palavra em cada quatro trocada (~320 mil
// caracteres por versão): 11 mil mudanças e 22 mil marcas. Texto fictício.
function revisaoPesada() {
    const palavras = ['memória', 'cidade', 'escola', 'rio', 'estudo', 'bairro', 'feira', 'trabalho', 'leitura', 'pesquisa'];
    const paragrafo = (p, troca) => Array.from({ length: 40 }, (_, w) => (troca && w % 4 === 1 ? `troca${w % 7}` : palavras[(p * 3 + w) % 10]) + (w % 9 === 8 ? ',' : '')).join(' ') + '.';
    return [false, true].map(troca => Array.from({ length: 1100 }, (_, p) => paragrafo(p, troca)).join('\n'));
}

test('F4-R2 (I-2) pior caso: 11 mil mudanças e 22 mil marcas — índice numa passada e página em menos de 300 ms, com aviso', async t => {
    const [antes, depois] = revisaoPesada();
    // Sem o teto, o diff dá 11 mil mudanças; as marcas dos dois lados são indexadas numa única passada.
    const full = Diff.compare(antes, depois, { ...Diff.LIMITS, maxChanges: Infinity });
    assert.equal(full.status, 'ok'); assert.equal(full.changes.length, 11000);
    const doc = makeDocument();
    let t0 = performance.now();
    const left = Page.renderSide(doc, doc.getElementById('cmp-texto-antes'), full.left, 'del');
    const right = Page.renderSide(doc, doc.getElementById('cmp-texto-depois'), full.right, 'ins');
    const desenho = performance.now() - t0;
    assert.equal(left.length + right.length, 22000);
    t0 = performance.now();
    const anchors = Page.indexAnchors(full.changes, left, right);
    const indice = performance.now() - t0;
    assert.equal(anchors.length, 11000);
    assert.ok(anchors.every((a, i) => a.id === i + 1 && a.nodes.length === 2 && a.nodes[0].tagName === 'DEL' && a.nodes[1].tagName === 'INS'));
    assert.ok(indice < 300, `índice em ${indice.toFixed(0)} ms`);
    // A página: acima de 2.000 mudanças não desenha nada e avisa com frase clara, sem travar.
    t0 = performance.now();
    const { $ } = await open({ compare: () => ({ status: 200, data: cmpData({ texto: antes }, { texto: depois }) }) });
    const pagina = performance.now() - t0;
    assert.ok(pagina < 300, `página em ${pagina.toFixed(0)} ms`);
    assert.equal($('cmp-resultado').hidden, true);
    assert.match($('cmp-erro').textContent, /mais de 2\.000 mudanças, mais do que dá para mostrar aqui sem travar a página\. Abra as duas versões na revisão/);
    assert.equal($('cmp-texto-antes').all().length, 0, 'nenhuma marca desenhada');
    assert.equal(Diff.LIMITS.maxChanges, 2000);
    // Logo abaixo do teto a página desenha normalmente.
    const poucos = Diff.compare(antes.split('\n').slice(0, 150).join('\n'), depois.split('\n').slice(0, 150).join('\n'));
    assert.equal(poucos.status, 'ok'); assert.equal(poucos.changes.length, 1500);
    t.diagnostic(`I-2: desenho de 22 mil marcas (DOM falso) ${desenho.toFixed(0)} ms; índice ${indice.toFixed(1)} ms; página com aviso ${pagina.toFixed(0)} ms`);
});

test('F4-B HTML: página na moldura, sem script embutido nem on*, rota e arquivos servidos, atalhos nas duas revisões', () => {
    const html = fs.readFileSync(path.join(root, 'comparar_versoes.html'), 'utf8');
    assert.match(html, /<metis-shell [^>]*largura="total"/);
    assert.doesNotMatch(html, /<script>(?!<\/script>)|<script(?![^>]*\bsrc=)[^>]*>|\son[a-z]+=/i);
    for (const src of ['/assets/version-diff.js', '/assets/version-compare.js', '/assets/metis-shell.js']) assert.ok(html.includes(`<script src="${src}"></script>`), src);
    assert.match(html, /<label class="label" for="cmp-antes">Versão anterior<\/label>/);
    assert.match(html, /<label class="label" for="cmp-depois">Versão nova<\/label>/);
    assert.match(html, /id="cmp-erro" role="alert"/);
    assert.match(html, /<del>Saiu<\/del>/); assert.match(html, /<ins>Entrou<\/ins>/);
    assert.doesNotMatch(html, /SGTCA/);
    const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
    assert.match(app, /\['\/compare', 'comparar_versoes\.html'\]/);
    assert.match(app, /'version-diff\.js'/); assert.match(app, /'version-compare\.js'/);
    assert.match(fs.readFileSync(path.join(root, 'revisao_versao.html'), 'utf8'), /<a class="btn btn--ghost btn--sm" id="compare-link" href="\/compare" hidden>/);
    assert.match(fs.readFileSync(path.join(root, 'revisao_orientador.html'), 'utf8'), /<a class="btn btn--ghost btn--sm" id="review-compare" href="\/compare" hidden>/);
    const css = fs.readFileSync(path.join(root, 'public/metis.css'), 'utf8');
    assert.match(css, /\.diff del \{ text-decoration: line-through; \}/);
    assert.match(css, /\.diff \[data-atual\], \.cmp-lista \[data-atual\] \{ outline: 2px solid/);
});

test('F4-B auditoria: o evento da comparação tem frase própria', () => {
    const { frase } = require('../public/audit-phrases.js');
    const out = frase({ acao: 'versao.textos_comparados', ator_tipo: 'usuario', ator_nome: 'Ana', metadados: {} });
    assert.equal(out.generica, false);
    assert.match(out.frase, /comparou o texto de duas versões de um trabalho/);
});
