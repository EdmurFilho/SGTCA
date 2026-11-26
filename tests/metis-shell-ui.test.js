'use strict';
// Moldura <metis-shell> (fase 0): modelo do menu, filtro de endereço e ícone, texto do servidor como texto,
// estados da conta, sessão, "sem acesso", tema e window.metis. Os scripts rodam em contexto isolado com DOM simulado.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const SHELL = fs.readFileSync(path.join(__dirname, '../public/metis-shell.js'), 'utf8');
const THEME = fs.readFileSync(path.join(__dirname, '../public/metis-theme.js'), 'utf8');
const TOKEN = 'token-ficticio-abc123';

function criarDom() {
    const doc = { listeners: {}, activeElement: null, readyState: 'complete', currentScript: null };
    class FakeElement {
        constructor(tag = 'metis-shell') {
            this.tag = tag; this.children = []; this.parent = null; this.attributes = {}; this.listeners = {};
            this._text = ''; this.className = ''; this.hidden = false; this.style = {}; this.value = ''; this.disabled = false;
            const self = this;
            this.classList = {
                add: c => { if (!self.classList.contains(c)) self.className = `${self.className} ${c}`.trim(); },
                remove: c => { self.className = self.className.split(/\s+/).filter(x => x && x !== c).join(' '); },
                contains: c => self.className.split(/\s+/).includes(c),
            };
        }
        set innerHTML(_v) { throw new Error('innerHTML proibido na moldura'); }
        get innerHTML() { throw new Error('innerHTML proibido na moldura'); }
        get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
        set textContent(v) { this.children = []; this._text = String(v); }
        get firstChild() { return this.children[0] || null; }
        get id() { return this.attributes.id; }
        setAttribute(k, v) { this.attributes[k] = String(v); }
        getAttribute(k) { return Object.hasOwn(this.attributes, k) ? this.attributes[k] : null; }
        removeAttribute(k) { delete this.attributes[k]; }
        appendChild(c) { if (c.parent) c.parent.children = c.parent.children.filter(x => x !== c); c.parent = this; this.children.push(c); return c; }
        append(...cs) { for (const c of cs) this.appendChild(c); }
        replaceChildren(...cs) { for (const c of this.children) c.parent = null; this.children = []; this.append(...cs); }
        addEventListener(n, f) { (this.listeners[n] ||= []).push(f); }
        dispatch(n, evento = {}) { for (const f of this.listeners[n] || []) f({ preventDefault() {}, target: this, ...evento }); }
        contains(x) { for (let n = x; n; n = n.parent) if (n === this) return true; return false; }
        focus() { doc.activeElement = this; }
        querySelector(sel) { return todos(this).find(n => n.tag === sel) || null; }
    }
    const texto = t => { const n = new FakeElement('#text'); n._text = t; return n; };
    const raiz = new FakeElement('html');
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    raiz.append(head, body);
    Object.assign(doc, {
        documentElement: raiz, head, body,
        createElement: t => new FakeElement(t), createElementNS: (_ns, t) => new FakeElement(t), createTextNode: texto,
        getElementById: id => todos(raiz).find(n => n.attributes.id === id) || null,
        addEventListener: (n, f) => { (doc.listeners[n] ||= []).push(f); },
        dispatchEvent: e => { doc.eventos = [...(doc.eventos || []), e]; },
    });
    return { doc, FakeElement };
}
function todos(no) { const out = []; const walk = n => { for (const c of n.children) { out.push(c); walk(c); } }; walk(no); return out; }
const porClasse = (no, c) => todos(no).filter(n => n.className.split(/\s+/).includes(c));
async function settle() { for (let i = 0; i < 20; i++) await new Promise(setImmediate); }

function criarSessionStorage() {
    const m = new Map();
    return { m, get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); } };
}
function contexto({ armazenamento, escuro = false, sessionStorage = criarSessionStorage() } = {}) {
    const { doc, FakeElement } = criarDom();
    const definidos = {};
    const gravados = [];
    const localStorage = armazenamento || {
        dados: {}, getItem(k) { return this.dados[k] ?? null; }, setItem(k, v) { gravados.push([k, v]); this.dados[k] = String(v); },
    };
    const window = {
        location: { href: '/accounts', pathname: '/accounts' }, navigator: { platform: 'Linux' },
        localStorage, sessionStorage, matchMedia: () => ({ matches: escuro }),
        customElements: { define: (n, c) => { definidos[n] = c; }, get: n => definidos[n] },
    };
    const ctx = vm.createContext({ window, document: doc, HTMLElement: FakeElement,
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } });
    return { ctx, window, doc, FakeElement, definidos, gravados };
}

// Monta a moldura com /api/navigation simulada (`nav` é o `data`). /api/me não é chamada.
async function montar({ nav = null, sessao = { access_token: TOKEN, user: { id: 'u1' } }, atual = 'contas', pathname = '/accounts',
    navStatus = 200, sessionStorage, armazenamento, ctxExtra = {} } = {}) {
    const c = contexto({ sessionStorage, armazenamento });
    Object.assign(c.ctx, ctxExtra);
    c.window.location.pathname = pathname;
    const pedidos = [];
    let aoMudar = null, saiu = 0;
    c.window.supabase = { createClient: (url, chave, opcoes) => { c.opcoesCliente = opcoes; return { auth: {
        async getSession() { return { data: { session: c.sessao } }; },
        onAuthStateChange(fn) { aoMudar = fn; return { data: { subscription: { unsubscribe() {} } } }; },
        async signOut() { saiu++; },
    } }; } };
    c.sessao = sessao;
    c.nav = nav;
    c.navStatus = navStatus;
    c.ctx.fetch = async (url, opcoes = {}) => {
        pedidos.push({ url, opcoes });
        if (url === '/api/config') return { ok: true, status: 200, json: async () => ({ supabaseUrl: 'http://local.test', supabaseAnon: 'chave-publica' }) };
        if (url === '/api/navigation') {
            if (c.navStatus === 'rede') throw new TypeError('Failed to fetch');
            return { ok: c.navStatus === 200, status: c.navStatus, json: async () => (c.navStatus === 200 ? { data: c.nav } : { error: 'x' }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
    };
    vm.runInContext(SHELL, c.ctx);
    const Shell = c.definidos['metis-shell'];
    const shell = new Shell();
    shell.setAttribute('atual', atual);
    shell.setAttribute('trilha', 'Administração / Contas');
    const pagina = c.doc.createElement('section');
    pagina.setAttribute('id', 'pagina');
    let cliques = 0;
    pagina.addEventListener('click', () => { cliques++; });
    shell.append(pagina);
    c.doc.body.append(shell);
    shell.connectedCallback();
    await settle();
    return { ...c, definirNav: estado => { c.navStatus = estado; }, shell, pagina, pedidos, cliques: () => cliques, saiu: () => saiu, aoMudar: e => aoMudar(e) };
}

const PERFIL = { nome: 'Ana Souza', email: 'ana@example.test' };
const MENU = [
    { id: 'principal', label: null, itens: [
        { id: 'inicio', label: 'Início', href: '/home', icon: 'house' },
        { id: 'campanhas', label: 'Campanhas', href: '/campaign-admin', icon: 'megaphone' },
        { id: 'prazos', label: 'Prazos', href: '/deadline-admin', icon: 'calendar-clock' },
        { id: 'bancas', label: 'Bancas', href: '/board-admin', icon: 'scale' },
        { id: 'acervo', label: 'Acervo', href: '/archive', icon: 'library' } ] },
    { id: 'acompanhar', label: 'Acompanhar', itens: [{ id: 'relatorios', label: 'Relatórios', href: '/reports', icon: 'chart-column' }] },
    { id: 'administrar', label: 'Administração', itens: [{ id: 'contas', label: 'Contas', href: '/accounts', icon: 'users' }] },
];
function modelo() { const { ctx, window } = contexto(); vm.runInContext(SHELL, ctx); return window.MetisShellModelo; }
const simples = v => JSON.parse(JSON.stringify(v));

test('modelo: `menu` presente vira grupos e itens na ordem do servidor', () => {
    const m = modelo().montarMenu({ perfil: PERFIL, menu: MENU, itens: [{ label: 'Ignorado', href: '/x' }] });
    assert.equal(m.origem, 'menu');
    assert.deepEqual(simples(m.grupos.map(g => [g.id, g.label])), [['principal', null], ['acompanhar', 'Acompanhar'], ['administrar', 'Administração']]);
    assert.deepEqual(simples(m.grupos[0].itens.map(i => i.id)), ['inicio', 'campanhas', 'prazos', 'bancas', 'acervo']);
    assert.deepEqual(simples(m.grupos[2].itens[0]), { id: 'contas', label: 'Contas', href: '/accounts', icon: 'users' });
});

test('modelo: sem `menu`, um grupo único a partir de `itens` (Início primeiro; bloqueados e repetidos saem)', () => {
    const m = modelo().montarMenu({ perfil: PERFIL, itens: [
        { id: 'student-project', label: 'Meu TCA', enabled: false, href: null },
        { id: 'institutional-archive', label: 'Acervo', href: '/archive' },
        { id: 'reports', label: 'Relatórios', href: '/reports' },
        { id: 'outro', label: 'Acervo de novo', href: '/archive' },
    ] });
    assert.equal(m.origem, 'itens');
    assert.equal(m.grupos.length, 1);
    assert.deepEqual(simples(m.grupos[0].itens.map(i => [i.label, i.href, i.icon])), [['Início', '/home', 'house'], ['Acervo', '/archive', 'library'], ['Relatórios', '/reports', 'chart-column']]);
    assert.deepEqual(simples(modelo().montarMenu({ perfil: PERFIL, itens: [] }).grupos), [], 'sem itens, menu vazio (sem Início sozinho)');
});

test('endereço malicioso é descartado e ícone inválido não é usado', () => {
    const M = modelo();
    for (const ruim of ['javascript:alert(1)', '//outro.site/x', 'https://outro.site', '/a b', ' /home', '/\\outro', 'data:text/html,x', null, 42])
        assert.equal(M.enderecoSeguro(ruim), null, String(ruim));
    assert.equal(M.enderecoSeguro('/reports?aba=1#topo'), '/reports?aba=1#topo');
    assert.equal(M.enderecoSeguro('/settings#meus-dados'), '/settings#meus-dados'); // menu da conta: Meus dados e privacidade
    assert.equal(M.iconeSeguro('chart-column'), 'chart-column');
    for (const ruim of ['x"/><script>', 'Casa', '../x', 'a b', '']) assert.equal(M.iconeSeguro(ruim), null);
    const m = M.montarMenu({ menu: [{ id: 'principal', itens: [
        { id: 'inicio', label: 'Início', href: 'javascript:alert(1)' },
        { id: 'acervo', label: 'Acervo', href: '//outro.site' },
        { id: 'relatorios', label: 'Relatórios', href: 'https://outro.site/r' },
        { id: 'contas', label: 'Contas', href: '/accounts', icon: 'x"><img src=x onerror=alert(1)>' },
        { id: 'auditoria', label: 'Auditoria', href: '/audit', icon: 'Bad Icon' },
    ] }] });
    assert.deepEqual(m.grupos[0].itens.map(i => [i.href, i.icon]), [['/accounts', 'users'], ['/audit', 'history']]);
});

test('iniciais, barra de abas (até 4 do grupo principal), trilha e filtro da paleta', () => {
    const M = modelo();
    assert.equal(M.iniciais('Maria da Silva Souza'), 'MS');
    assert.equal(M.iniciais('Ana'), 'AN');
    assert.equal(M.iniciais('', 'zeca@example.test'), 'Z');
    assert.deepEqual(M.itensDaBarra(M.montarMenu({ menu: MENU })).map(i => i.id), ['inicio', 'campanhas', 'prazos', 'bancas']);
    assert.deepEqual(M.itensDaBarra(M.montarMenu({ menu: [MENU[1]] })).map(i => i.id), ['relatorios'], 'sem grupo principal, usa o primeiro');
    assert.deepEqual(simples(M.partesTrilha('Coordenação / Campanhas / TCA 2026')), ['Coordenação', 'Campanhas', 'TCA 2026']);
    const opcoes = [{ label: 'Relatórios' }, { label: 'Trocar senha', dica: 'Conta' }, { label: 'Início' }];
    assert.deepEqual(M.filtrarOpcoes(opcoes, 'relat').map(o => o.label), ['Relatórios']);
    assert.deepEqual(M.filtrarOpcoes(opcoes, 'INICIO').map(o => o.label), ['Início'], 'sem acento e sem caixa');
    assert.deepEqual(M.filtrarOpcoes(opcoes, 'conta').map(o => o.label), ['Trocar senha']);
    assert.equal(M.filtrarOpcoes(opcoes, '').length, 3);
    assert.deepEqual(M.filtrarOpcoes([{ label: 'Mensagens' }, { label: 'Prazos e agenda' }], 'agen').map(o => o.label), ['Prazos e agenda', 'Mensagens'], 'início de palavra primeiro');
});

test('"sem acesso" só quando `menu` veio e o `atual` conhecido não está nele', () => {
    const M = modelo();
    const comMenu = { menu: MENU };
    assert.equal(M.semAcesso(M.montarMenu(comMenu), 'auditoria', comMenu), true);
    assert.equal(M.semAcesso(M.montarMenu(comMenu), 'contas', comMenu), false, 'está no menu');
    assert.equal(M.semAcesso(M.montarMenu(comMenu), 'configuracoes', comMenu), false, 'id fora da tabela do contrato');
    assert.equal(M.semAcesso(M.montarMenu(comMenu), '', comMenu), false);
    const semMenu = { itens: [{ label: 'Acervo', href: '/archive' }] };
    assert.equal(M.semAcesso(M.montarMenu(semMenu), 'auditoria', semMenu), false, 'sem `menu`, não se aplica');
    const indisponivel = { menu: [], modulosIndisponiveis: ['conta'] };
    assert.equal(M.semAcesso(M.montarMenu(indisponivel), 'inicio', indisponivel), false, 'conta indisponível: menu vazio, sem esconder a página');
});

test('moldura: conteúdo movido sem recriar nós; menu, migalhas, conta e window.metis', async () => {
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU } });
    const conteudo = app.doc.getElementById('metis-conteudo');
    assert.equal(conteudo.tag, 'main');
    assert.equal(app.doc.getElementById('pagina'), app.pagina, 'o mesmo nó, agora dentro da área principal');
    assert.equal(app.pagina.parent, conteudo);
    app.pagina.dispatch('click');
    assert.equal(app.cliques(), 1, 'o ouvinte da página continua valendo');
    assert.ok(app.shell.classList.contains('app'));

    const itens = porClasse(app.shell, 'rail__item');
    assert.deepEqual(itens.map(i => i.getAttribute('href')), ['/home', '/campaign-admin', '/deadline-admin', '/board-admin', '/archive', '/reports', '/accounts']);
    assert.deepEqual(itens.filter(i => i.getAttribute('aria-current') === 'page').map(i => i.getAttribute('href')), ['/accounts']);
    assert.deepEqual(porClasse(app.shell, 'rail__group').map(g => g.textContent), ['Acompanhar', 'Administração']);
    const nav = todos(app.shell).find(n => n.tag === 'nav' && n.className === 'rail__nav');
    assert.equal(nav.getAttribute('aria-label'), 'Navegação principal');
    const rail = porClasse(app.shell, 'rail')[0];
    assert.deepEqual(rail.children.slice(-2).map(n => n.className), ['rail__foot', 'rail__school']);
    assert.equal(rail.children.at(-1).children[0].getAttribute('alt'), 'Colégio Shunji Nishimura');
    const migalhas = porClasse(app.shell, 'crumbs')[0];
    assert.deepEqual(migalhas.children.filter(n => n.tag === 'span' && !n.className).map(n => [n.textContent, n.getAttribute('aria-current')]), [['Administração', null], ['Contas', 'page']]);

    const abas = porClasse(app.shell, 'tabbar')[0];
    assert.deepEqual(abas.children.map(a => a.getAttribute('href')), ['/home', '/campaign-admin', '/deadline-admin', '/board-admin', '#metis-mais']);
    assert.equal(abas.children[4].textContent, 'Mais');

    const menu = app.doc.getElementById('metis-menu-conta');
    assert.deepEqual(porClasse(menu, 'menu__item').map(i => [i.textContent, i.getAttribute('href')]),
        [['Configurações', '/settings'], ['Trocar senha', '/password'], ['Meus dados e privacidade', '/settings#meus-dados'], ['Sair', null]]);
    assert.equal(menu.getAttribute('role'), 'menu');

    const detalhe = await app.window.metis.pronto;
    assert.equal(detalhe.perfil.nome, 'Ana Souza');
    assert.deepEqual(simples(detalhe.menu.map(g => g.id)), ['principal', 'acompanhar', 'administrar']);
    assert.ok(app.window.metis.cliente, 'expõe o cliente da moldura');
    assert.equal(app.doc.eventos[0].type, 'metis:pronto');
    assert.deepEqual(simples(app.opcoesCliente), { auth: { persistSession: true, autoRefreshToken: true } });
    assert.deepEqual(app.pedidos.map(p => p.url), ['/api/config', '/api/navigation'], 'só /api/navigation, nunca /api/me');
    assert.equal(app.pedidos.find(p => p.url === '/api/navigation').opcoes.headers.Authorization, `Bearer ${TOKEN}`);
});

test('nome com <img onerror> aparece como texto e não vira elemento; token não vai para atributo nem armazenamento', async () => {
    const nome = '<img src=x onerror=alert(1)> Maria';
    const app = await montar({ nav: { perfil: { nome, email: 'a"><script>@example.test' }, itens: [], menu: [{ id: 'principal', itens: [{ id: 'inicio', label: '<b>Início</b>', href: '/home' }] }] } });
    const imagens = todos(app.shell).filter(n => n.tag === 'img');
    assert.deepEqual(imagens.map(i => i.getAttribute('src')), [
        '/assets/brand/metis-horizontal-escuro.svg',
        '/assets/brand/colegio-shunji-nishimura.svg',
    ], 'só os logotipos fixos');
    assert.equal(todos(app.shell).some(n => n.tag === 'script' || n.tag === 'b'), false);
    const menu = app.doc.getElementById('metis-menu-conta');
    assert.equal(todos(menu).find(n => n.tag === 'strong').textContent, nome);
    assert.equal(porClasse(app.shell, 'rail__item')[0].textContent, '<b>Início</b>');
    for (const n of todos(app.doc.documentElement)) for (const v of Object.values(n.attributes)) {
        assert.equal(v.includes(TOKEN), false, 'token em atributo');
        assert.equal(v.includes('onerror'), false, 'texto do servidor em atributo');
    }
    assert.deepEqual(app.gravados, [], 'a moldura não grava nada sem a pessoa trocar o tema');
    for (const v of app.window.sessionStorage.m.values()) {
        assert.equal(v.includes(TOKEN), false, 'token na cópia do menu');
    }
});

test('sem `menu` em /api/navigation, usa os `itens` e não aplica "sem acesso"', async () => {
    const app = await montar({ atual: 'auditoria',
        nav: { perfil: PERFIL, itens: [{ id: 'institutional-archive', label: 'Acervo', href: '/archive' }, { id: 'x', label: 'Fora', href: '//outro.site' }] } });
    assert.ok(app.pedidos.some(p => p.url === '/api/navigation'));
    assert.deepEqual(porClasse(app.shell, 'rail__item').map(i => i.getAttribute('href')), ['/home', '/archive']);
    assert.equal(app.doc.getElementById('metis-conteudo').hidden, false);
});

test('"sem acesso": esconde o conteúdo (sem destruí-lo) e mostra o estado vazio com link para o Início', async () => {
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: [MENU[0]] }, atual: 'contas' });
    const conteudo = app.doc.getElementById('metis-conteudo');
    assert.equal(conteudo.hidden, true);
    assert.equal(app.pagina.parent, conteudo, 'o conteúdo continua no lugar');
    const vazio = porClasse(app.shell, 'empty')[0];
    assert.equal(vazio.hidden, false);
    assert.match(vazio.textContent, /Esta página não está disponível para o seu perfil/);
    assert.equal(todos(vazio).find(n => n.tag === 'a').getAttribute('href'), '/home');
});

test('trocaSenhaPendente e mfaPendente não desenham menu de navegação', async () => {
    const senha = await montar({ nav: { perfil: PERFIL, itens: [], trocaSenhaPendente: true }, pathname: '/password', atual: '' });
    assert.equal(senha.window.sessionStorage.m.size, 0, 'estado fechado nunca é guardado');
    assert.deepEqual(porClasse(senha.shell, 'rail__item').map(i => i.getAttribute('href')), ['/password']);
    assert.deepEqual(porClasse(senha.doc.getElementById('metis-menu-conta'), 'menu__item').map(i => i.textContent), ['Trocar senha', 'Sair']);
    assert.equal(senha.window.location.href, '/accounts', 'já está em /password: não redireciona');

    const fora = await montar({ nav: { perfil: PERFIL, itens: [], trocaSenhaPendente: true }, pathname: '/accounts' });
    assert.equal(fora.window.location.href, '/password');
    assert.equal(porClasse(fora.shell, 'rail__item').length, 0);

    const mfa = await montar({ nav: { perfil: PERFIL, itens: [], mfaPendente: true }, pathname: '/mfa', atual: '' });
    assert.equal(mfa.window.sessionStorage.m.size, 0);
    assert.deepEqual(porClasse(mfa.shell, 'rail__item').map(i => i.getAttribute('href')), ['/mfa']);
    assert.deepEqual(porClasse(mfa.doc.getElementById('metis-menu-conta'), 'menu__item').map(i => i.textContent), ['Sair']);
    const mfaFora = await montar({ nav: { perfil: PERFIL, itens: [], mfaPendente: true }, pathname: '/home' });
    assert.equal(mfaFora.window.location.href, '/mfa');
});

test('menu vazio é estado válido (falha fechada) com frase que orienta', async () => {
    const vazio = await montar({ nav: { perfil: PERFIL, itens: [], menu: [] }, atual: 'configuracoes' });
    assert.equal(porClasse(vazio.shell, 'rail__item').length, 0);
    assert.match(porClasse(vazio.shell, 'rail__nav')[0].textContent, /Nenhuma área está liberada.*coordenação/);
    {
        const conta = await montar({ nav: { perfil: PERFIL, itens: [], modulosIndisponiveis: ['conta'] }, atual: 'inicio' });
        assert.equal(conta.window.sessionStorage.m.size, 0, 'estado fechado nunca é guardado');
        assert.equal(porClasse(conta.shell, 'rail__item').length, 0);
        assert.match(porClasse(conta.shell, 'rail__nav')[0].textContent, /Não foi possível conferir sua conta/);
        assert.equal(conta.doc.getElementById('metis-conteudo').hidden, false);
    }
});

test('sem sessão redireciona para /; SIGNED_OUT esconde o conteúdo e volta para /; 401 também', async () => {
    const sem = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, sessao: null });
    assert.equal(sem.window.location.href, '/');
    assert.equal(sem.pedidos.some(p => p.url === '/api/navigation'), false);
    await assert.rejects(Promise.race([sem.window.metis.pronto, new Promise((_, r) => setTimeout(() => r(new Error('pendente')), 20))]), /pendente/);

    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU } });
    assert.equal(app.window.sessionStorage.m.size, 1);
    app.aoMudar('SIGNED_OUT');
    assert.equal(app.window.sessionStorage.m.size, 0, 'a cópia do menu é apagada ao sair');
    assert.equal(app.window.location.href, '/');
    assert.equal(app.doc.getElementById('metis-conteudo').hidden, true);

    const expirada = await montar({ navStatus: 401 });
    assert.equal(expirada.window.location.href, '/');
});

test('500 em /api/navigation mostra aviso no menu, rejeita window.metis.pronto e não encerra a sessão', async () => {
    const app = await montar({ navStatus: 500 });
    await assert.rejects(app.window.metis.pronto);
    assert.match(porClasse(app.shell, 'rail__nav')[0].textContent, /Não foi possível carregar o menu agora/);
    assert.equal(app.window.location.href, '/accounts', 'não encerra a sessão');
    assert.equal(app.saiu(), 0);
    assert.equal(app.doc.getElementById('metis-conteudo').hidden, false);
});

test('teclado: menu da conta com aria-expanded, Esc fecha e devolve o foco; Ctrl K abre a paleta; Sair encerra', async () => {
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU } });
    const botao = porClasse(app.shell, 'rail__user')[0];
    const menu = app.doc.getElementById('metis-menu-conta');
    assert.equal(botao.getAttribute('aria-haspopup'), 'menu');
    botao.dispatch('click');
    assert.equal(menu.hidden, false);
    assert.equal(botao.getAttribute('aria-expanded'), 'true');
    assert.equal(app.doc.activeElement.textContent, 'Configurações');
    const tecla = (key, extra = {}) => { for (const f of app.doc.listeners.keydown) f({ key, preventDefault() {}, ...extra }); };
    tecla('ArrowDown');
    assert.equal(app.doc.activeElement.textContent, 'Trocar senha');
    tecla('Escape');
    assert.equal(menu.hidden, true);
    assert.equal(botao.getAttribute('aria-expanded'), 'false');
    assert.equal(app.doc.activeElement, botao, 'o foco volta para quem abriu');

    botao.dispatch('click');
    for (const f of app.doc.listeners.click) f({ target: app.pagina });
    assert.equal(menu.hidden, true, 'clique fora fecha');

    tecla('k', { ctrlKey: true });
    const paleta = app.doc.getElementById('metis-paleta');
    assert.equal(paleta.hidden, false);
    const opcoes = todos(paleta).filter(n => n.attributes.role === 'option');
    assert.deepEqual(opcoes.slice(0, 2).map(o => o.textContent.replace('Enter', '')), ['Início', 'Campanhas']);
    assert.ok(opcoes.some(o => o.textContent.startsWith('Trocar senha')));
    tecla('Escape');
    assert.equal(paleta.hidden, true);

    const sair = porClasse(menu, 'menu__item').at(-1);
    sair.dispatch('click');
    await settle();
    assert.equal(app.saiu(), 1);
    assert.equal(app.window.location.href, '/');
});

test('tema: metis-theme.js e a moldura leem e gravam como no contrato, mesmo com localStorage lançando erro', () => {
    const quebrado = { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); } };
    for (const [armazenamento, escuro, esperado] of [
        [{ getItem: () => 'dark' }, false, 'dark'],
        [{ getItem: () => 'light' }, true, 'light'],
        [{ getItem: () => null }, true, 'dark'],
        [{ getItem: () => 'roxo' }, false, 'light'],
        [quebrado, true, 'dark'],
        [quebrado, false, 'light'],
    ]) {
        const { ctx, doc } = contexto({ armazenamento, escuro });
        vm.runInContext(THEME, ctx);
        assert.equal(doc.documentElement.getAttribute('data-theme'), esperado);
    }
    const semMedia = contexto({ armazenamento: quebrado });
    semMedia.window.matchMedia = () => { throw new Error('sem suporte'); };
    vm.runInContext(THEME, semMedia.ctx);
    assert.equal(semMedia.doc.documentElement.getAttribute('data-theme'), 'light', 'padrão do produto é claro');

    const M = modelo();
    assert.equal(M.lerTema(quebrado, () => ({ matches: true })), 'dark');
    assert.equal(M.lerTema(null, null), 'light');
    assert.equal(M.gravarTema(quebrado, 'dark'), false, 'não lança');
    const guardado = {};
    assert.equal(M.gravarTema({ setItem: (k, v) => { guardado[k] = v; } }, 'dark'), true);
    assert.deepEqual(guardado, { 'metis.tema': 'dark' });
    assert.equal(M.gravarTema({ setItem() { throw new Error('não'); } }, 'azul'), false);
});

test('botão de tema alterna data-theme e grava metis.tema', async () => {
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU } });
    app.doc.documentElement.setAttribute('data-theme', 'light');
    const botao = porClasse(app.shell, 'iconbtn').find(b => b.getAttribute('aria-label') === 'Alternar tema claro e escuro');
    botao.dispatch('click');
    assert.equal(app.doc.documentElement.getAttribute('data-theme'), 'dark');
    assert.equal(botao.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(app.gravados, [['metis.tema', 'dark']]);
});

test('sino: lê a contagem do painel de avisos e leva a /notifications', async () => {
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU } });
    const sino = porClasse(app.shell, 'iconbtn').find(n => n.tag === 'a');
    assert.equal(sino.getAttribute('href'), '/notifications');
    // A página não tinha painel: a moldura criou um oculto, com os ids que public/notifications.js espera.
    const contador = app.doc.getElementById('notification-count');
    for (const id of ['notifications-panel', 'notification-list', 'notification-status', 'notification-error', 'notification-refresh', 'notification-more'])
        assert.ok(app.doc.getElementById(id), id);
    assert.equal(todos(app.doc.head).filter(n => n.tag === 'script')[0].getAttribute('src'), '/assets/notifications.js');
    assert.ok(contador);
});

test('falha de /api/navigation (5xx ou rede) não encerra a sessão: menu vazio, frase e "Tentar de novo"', async () => {
    for (const navStatus of [503, 'rede']) {
        const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, navStatus, atual: 'auditoria' });
        assert.equal(app.window.location.href, '/accounts', 'continua na página');
        assert.equal(porClasse(app.shell, 'rail__item').length, 0);
        const nav = porClasse(app.shell, 'rail__nav')[0];
        assert.match(nav.textContent, /Não foi possível carregar o menu agora/);
        assert.equal(app.doc.getElementById('metis-conteudo').hidden, false, '"sem acesso" não se aplica sem `menu`');
        await assert.rejects(app.window.metis.pronto);
        assert.equal(app.window.sessionStorage.m.size, 0, 'falha não é guardada');
        assert.equal(todos(app.doc.getElementById('metis-menu-conta')).find(n => n.tag === 'strong').textContent, 'Sua conta', 'Sair continua disponível');
        app.definirNav(200);
        const tentar = todos(nav).find(n => n.tag === 'button');
        assert.equal(tentar.textContent, 'Tentar de novo');
        tentar.dispatch('click');
        await settle();
        assert.equal(porClasse(app.shell, 'rail__item').length, 7);
        assert.equal(app.doc.getElementById('metis-conteudo').hidden, true, 'com `menu`, auditoria fora dele vira "sem acesso"');
        assert.equal(app.doc.eventos.at(-1).type, 'metis:pronto', 'o evento sai depois do "Tentar de novo"');
        assert.equal(todos(app.doc.getElementById('metis-menu-conta')).find(n => n.tag === 'strong').textContent, 'Ana Souza');
    }
});

test('cópia de /api/navigation: vale 60 s, não vaza entre usuários e falha de armazenamento não quebra', () => {
    const M = modelo();
    const s = criarSessionStorage();
    const dados = { perfil: { ...PERFIL, cpf: 'não guarda' }, itens: [{ label: 'Acervo', href: '/archive' }], menu: MENU, extra: 'não guarda' };
    assert.equal(M.gravarNavegacao(s, 'u1', dados, 1000), true);
    const guardado = s.getItem(M.chaveNavegacao('u1'));
    assert.equal(guardado.includes('não guarda'), false, 'só id, nome, e-mail e função do perfil; nada fora do contrato');
    assert.deepEqual(JSON.parse(guardado).dados.perfil, { nome: 'Ana Souza', email: 'ana@example.test' });
    assert.equal(M.lerNavegacao(s, 'u1', 1000 + 59999).menu.length, 3);
    assert.equal(M.lerNavegacao(s, 'u2', 1001), null, 'outro usuário não lê');
    assert.equal(M.lerNavegacao(s, 'u1', 1000 + 60000), null, 'expira em 60 s');
    assert.equal(s.getItem(M.chaveNavegacao('u1')), null, 'cópia vencida é apagada');
    M.gravarNavegacao(s, 'u1', dados, 5000);
    assert.equal(M.lerNavegacao(s, 'u1', 4000), null, 'relógio para trás não vale');
    // Cópia adulterada sob a chave de outro usuário não é aceita.
    s.setItem(M.chaveNavegacao('u3'), JSON.stringify({ u: 'u1', em: 1000, dados: { menu: [] } }));
    assert.equal(M.lerNavegacao(s, 'u3', 1001), null);
    s.setItem(M.chaveNavegacao('u4'), '{quebrado');
    assert.equal(M.lerNavegacao(s, 'u4', 1001), null);
    M.gravarNavegacao(s, 'u1', dados, 1000); M.gravarNavegacao(s, 'u2', dados, 1000); s.setItem('outra.chave', 'x');
    M.limparNavegacao(s, 'u2');
    assert.deepEqual([...s.m.keys()].sort(), [M.chaveNavegacao('u2'), 'outra.chave'].sort());
    M.limparNavegacao(s, null);
    assert.deepEqual([...s.m.keys()], ['outra.chave']);
    const quebrado = { get length() { throw new Error('x'); }, key() { throw new Error('x'); }, getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
    assert.equal(M.gravarNavegacao(quebrado, 'u1', dados, 1), false);
    assert.equal(M.lerNavegacao(quebrado, 'u1', 1), null);
    assert.doesNotThrow(() => M.limparNavegacao(quebrado, 'u1'));
    assert.equal(M.lerNavegacao(null, 'u1', 1), null);
});

test('cópia na moldura: segunda página não repete /api/navigation; outro usuário consulta; storage quebrado ainda funciona', async () => {
    const compartilhado = criarSessionStorage();
    const primeira = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, sessionStorage: compartilhado });
    assert.equal(primeira.pedidos.filter(p => p.url === '/api/navigation').length, 1);
    const segunda = await montar({ nav: { perfil: PERFIL, itens: [], menu: [] }, sessionStorage: compartilhado });
    assert.equal(segunda.pedidos.some(p => p.url === '/api/navigation'), false);
    assert.equal(porClasse(segunda.shell, 'rail__item').length, 7, 'usa a cópia');
    assert.equal(todos(segunda.doc.getElementById('metis-menu-conta')).find(n => n.tag === 'strong').textContent, 'Ana Souza');
    const outro = await montar({ nav: { perfil: { nome: 'Bruno' }, itens: [], menu: [MENU[0]] }, sessionStorage: compartilhado,
        sessao: { access_token: 'outro-token', user: { id: 'u2' } }, atual: 'inicio' });
    assert.equal(outro.pedidos.filter(p => p.url === '/api/navigation').length, 1);
    assert.equal(porClasse(outro.shell, 'rail__item').length, 5);
    assert.deepEqual([...compartilhado.m.keys()], [outro.window.MetisShellModelo.chaveNavegacao('u2')], 'a cópia de u1 sai quando u2 entra');
    const quebrado = { get length() { throw new Error('x'); }, key() { throw new Error('x'); }, getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
    const semStorage = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, sessionStorage: quebrado });
    assert.equal(porClasse(semStorage.shell, 'rail__item').length, 7);
});

test('agenda vale em /calendar e /my-deadlines; "sem acesso" olha o id, não o endereço; servidor fora da tabela', () => {
    const M = modelo();
    const itens = M.montarMenu({ itens: [{ id: 'my-deadlines', label: 'Prazos', href: '/my-deadlines' }] });
    assert.equal(M.estaAtual(itens.grupos[0].itens[1], 'agenda', 'itens'), true);
    const comMenu = { menu: [{ id: 'principal', itens: [{ id: 'agenda', label: 'Agenda', href: '/my-deadlines', icon: 'calendar-days' }] }] };
    const m = M.montarMenu(comMenu);
    assert.equal(M.estaAtual(m.grupos[0].itens[0], 'agenda', 'menu'), true);
    assert.equal(M.semAcesso(m, 'agenda', comMenu), false);
    assert.equal(M.semAcesso(m, 'servidor', comMenu), false);
    assert.equal(Object.hasOwn(M.DESTINOS, 'servidor'), false);
    assert.equal(M.DESTINOS.inicio.icon, 'house');
});

test('moldura não aplica estilo inline: usa as classes do metis.css (skip-link, sheet, palette__list, rail__note)', async () => {
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU } });
    const comEstilo = todos(app.shell).filter(n => n.style && Object.keys(n.style).length);
    assert.deepEqual(comEstilo.map(n => n.tag), [], 'nenhum nó com element.style');
    assert.equal(porClasse(app.shell, 'skip-link')[0].getAttribute('href'), '#metis-conteudo');
    const folha = app.doc.getElementById('metis-mais');
    assert.equal(folha.className, 'sheet');
    assert.equal(porClasse(folha, 'sheet__head').length, 1);
    assert.equal(porClasse(folha, 'sheet__body')[0].tag, 'nav');
    assert.equal(app.doc.getElementById('metis-paleta-lista').className, 'palette__list');
    assert.equal(app.doc.getElementById('metis-menu-conta').className, 'pop menu-perfil');
    const falha = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, navStatus: 503 });
    const nota = porClasse(falha.shell, 'rail__note')[0];
    assert.match(nota.textContent, /Não foi possível carregar o menu agora/);
    assert.equal(todos(nota).find(n => n.tag === 'button').textContent, 'Tentar de novo', 'o botão fica dentro do aviso');
    assert.deepEqual(todos(falha.shell).filter(n => n.style && Object.keys(n.style).length).map(n => n.tag), []);
});

test('window.metis.pronto informa `semAcesso` para a página não chamar a própria API à toa', async () => {
    const fora = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, atual: 'auditoria', pathname: '/audit' });
    assert.equal((await fora.window.metis.pronto).semAcesso, true);
    const dentro = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU } });
    assert.equal((await dentro.window.metis.pronto).semAcesso, false);
});

// Revisão F0-R: o "sem acesso" não pode bloquear uso legítimo.
test('"sem acesso" só nas áreas em que a checagem é a permissão, e nunca com módulo indisponível', () => {
    const M = modelo();
    const dados = { menu: [{ id: 'principal', label: null, itens: [{ id: 'inicio', label: 'Início', href: '/home', icon: 'house' }] }] };
    const m = M.montarMenu(dados);
    for (const area of ['contas', 'acessos', 'auditoria', 'catalogacao']) assert.equal(M.semAcesso(m, area, dados), true, area);
    // Itens que somem por falta de dado ou páginas que outro perfil abre: nunca escondem o conteúdo.
    for (const area of ['mensagens', 'inscricoes', 'bancas', 'campanhas', 'prazos', 'minhas-bancas', 'meu-tca', 'orientandos', 'relatorios', 'acervo', 'agenda']) {
        assert.equal(M.semAcesso(m, area, dados), false, area);
    }
    const com503 = { ...dados, modulosIndisponiveis: ['auditoria'] };
    assert.equal(M.semAcesso(M.montarMenu(com503), 'auditoria', com503), false, 'módulo indisponível não é falta de permissão');
});

test('F1-A: o pé da barra lateral mostra o papel (de perfil.funcao) e, sem papel conhecido, o e-mail', async () => {
    const aluno = await montar({ nav: { perfil: { ...PERFIL, funcao: 'aluno' }, itens: [], menu: MENU } });
    const pe = porClasse(aluno.shell, 'rail__user')[0];
    assert.match(pe.textContent, /Ana Souza/);
    assert.match(pe.textContent, /Estudante/);
    assert.doesNotMatch(pe.textContent, /ana@example\.test/);
    assert.match(aluno.doc.getElementById('metis-menu-conta').textContent, /ana@example\.test/, 'o e-mail continua no menu da conta');
    for (const [funcao, rotulo] of [['professor', 'Docente'], ['admin', 'Administração'], ['avaliador', 'Avaliação de banca']]) {
        const app = await montar({ nav: { perfil: { ...PERFIL, funcao }, itens: [], menu: MENU } });
        assert.match(porClasse(app.shell, 'rail__user')[0].textContent, new RegExp(rotulo));
    }
    const outro = await montar({ nav: { perfil: { ...PERFIL, funcao: 'constructor' }, itens: [], menu: MENU } });
    assert.match(porClasse(outro.shell, 'rail__user')[0].textContent, /ana@example\.test/);
});

test('F1-R2 (achado 8): "Sua lista" da inscrição é apagada ao sair; a de outra conta some quando outra pessoa entra', async () => {
    const M = modelo();
    const local = criarSessionStorage();
    const lista = (campanha, conta) => `metis.inscricao.lista.v1.${campanha}.${conta}`;
    local.setItem(lista('c1', 'u1'), '["o1"]'); local.setItem(lista('c2', 'u1'), '["o2"]');
    local.setItem(lista('c1', 'u2'), '["o3"]'); local.setItem(lista('c1', 'u11'), '["o4"]'); local.setItem('metis.tema', 'dark');
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, armazenamento: local });
    assert.deepEqual([...local.m.keys()].sort(), [lista('c1', 'u1'), lista('c2', 'u1'), 'metis.tema'].sort(), 'u1 entrou: só a lista dela fica (u11 não é u1)');
    app.aoMudar('SIGNED_OUT');
    assert.deepEqual([...local.m.keys()], ['metis.tema'], 'ao sair, nenhuma lista fica; o tema fica');
    // Modelo: sem armazenamento ou com armazenamento quebrado, não quebra.
    assert.doesNotThrow(() => M.limparListaInscricao(null, 'u1'));
    assert.doesNotThrow(() => M.limparListaInscricao({ get length() { throw new Error('x'); } }, null));
});

test('F3-R2 (M-5): os filtros salvos da Auditoria são apagados ao Sair; o resto do navegador fica', async () => {
    const M = modelo();
    const local = criarSessionStorage();
    local.setItem('metis.auditoria.filtros.v1.u1', '[{"nome":"Contas","acao":"conta.criada","dias":7}]');
    local.setItem('metis.auditoria.filtros.v1.u2', '[]'); local.setItem('metis.tema', 'dark');
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, armazenamento: local });
    assert.equal(local.m.has('metis.auditoria.filtros.v1.u1'), true, 'enquanto a conta está aberta, os filtros ficam');
    const sair = porClasse(app.doc.getElementById('metis-menu-conta'), 'menu__item').at(-1);
    assert.equal(sair.textContent, 'Sair');
    sair.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(app.saiu(), 1);
    assert.deepEqual([...local.m.keys()], ['metis.tema'], 'ao sair, nenhum filtro salvo da Auditoria fica; o tema fica');
    assert.doesNotThrow(() => M.limparFiltrosAuditoria(null));
    assert.doesNotThrow(() => M.limparFiltrosAuditoria({ get length() { throw new Error('x'); } }));
});

// ───── F4-A: busca de pessoas e trabalhos na paleta ─────
const U1 = '123e4567-e89b-42d3-a456-426614174201', U2 = '123e4567-e89b-42d3-a456-426614174202', CAMP = '123e4567-e89b-42d3-a456-426614174001';

test('F4-A: texto para busca (mínimo sem contar espaço, até 80) e opções do servidor só com formato conferido', () => {
    const M = modelo();
    assert.equal(M.textoParaBusca('br'), null);
    assert.equal(M.textoParaBusca(' b r '), null, 'espaço não conta');
    assert.equal(M.textoParaBusca('  Bru  no '), 'Bru no');
    assert.equal(M.textoParaBusca('bruno', 6), null, 'mínimo do servidor');
    assert.equal(M.textoParaBusca('x'.repeat(81)), null);
    const opcoes = simples(M.opcoesDaBusca({ itens: [
        { tipo: 'orientando', id: U1, rotulo: 'Bruno  Lima', detalhe: 'Tema sobre a água', href: `/teacher?projeto=${U1}` },
        { tipo: 'projeto', id: U2, rotulo: 'Ana Prado', detalhe: 'Orientação: Helena', href: `/projects-admin?campanha=${CAMP}&projeto=${U2}` },
        { tipo: 'conta', id: U1, rotulo: 'Carla', detalhe: null, href: `/accounts?conta=${U1}` },
        { tipo: 'conta', id: U1, rotulo: 'Fora', href: 'https://mal.example/x' },
        { tipo: 'conta', id: U1, rotulo: 'Fora', href: '//mal.example/x' },
        { tipo: 'conta', id: U1, rotulo: 'Fora', href: 'javascript:alert(1)' },
        { tipo: 'banca', id: U1, rotulo: 'Tipo desconhecido', href: '/my-boards' },
        { tipo: 'conta', id: 'id com espaço', rotulo: 'Id ruim', href: '/accounts' },
        { tipo: 'conta', id: U1, rotulo: '   ', href: '/accounts' }, null, 'texto' ] }));
    assert.deepEqual(opcoes, [
        { grupo: 'Orientandos', label: 'Bruno Lima', icon: 'graduation-cap', href: `/teacher?projeto=${U1}`, busca: true, dica: 'Tema sobre a água' },
        { grupo: 'Projetos', label: 'Ana Prado', icon: 'file-text', href: `/projects-admin?campanha=${CAMP}&projeto=${U2}`, busca: true, dica: 'Orientação: Helena' },
        { grupo: 'Contas', label: 'Carla', icon: 'user', href: `/accounts?conta=${U1}`, busca: true },
    ]);
    assert.deepEqual(simples(M.opcoesDaBusca(null)), []);
    assert.equal(M.opcoesDaBusca({ itens: Array.from({ length: 30 }, () => ({ tipo: 'conta', id: U1, rotulo: 'X', href: '/accounts' })) }).length, 20);
});

// Paleta aberta com /api/paleta/busca simulada. `responder(corpo)` devolve { status, data } ou lança.
async function paletaComBusca(responder, extra = {}) {
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: MENU }, ...extra });
    const buscas = [];
    const original = app.ctx.fetch;
    app.ctx.fetch = async (url, opcoes = {}) => {
        if (url !== '/api/paleta/busca') return original(url, opcoes);
        const corpo = JSON.parse(opcoes.body);
        buscas.push({ opcoes, corpo });
        const r = await responder(corpo, opcoes);
        return { ok: r.status === 200, status: r.status, json: async () => r.body };
    };
    for (const f of app.doc.listeners.keydown) f({ key: 'k', ctrlKey: true, preventDefault() {} });
    const paleta = app.doc.getElementById('metis-paleta');
    const entrada = todos(paleta).find(n => n.attributes.role === 'combobox');
    const digitar = async texto => { entrada.value = texto; entrada.dispatch('input'); await settle(); };
    const opcoes = () => todos(paleta).filter(n => n.attributes.role === 'option');
    const estado = () => app.doc.getElementById('metis-paleta-estado');
    return { app, paleta, entrada, digitar, opcoes, estado, buscas };
}
const RESPOSTA = { status: 200, body: { data: { mais: true, minimo: 3, itens: [
    { tipo: 'orientando', id: U1, rotulo: 'Bruno Lima', detalhe: 'Tema sobre a água', href: `/teacher?projeto=${U1}` },
    { tipo: 'projeto', id: U2, rotulo: 'Bruna Prado', detalhe: 'Orientação: Helena · Campanha', href: `/projects-admin?campanha=${CAMP}&projeto=${U2}` },
    { tipo: 'conta', id: U1, rotulo: '<img src=x onerror=alert(1)>', detalhe: 'Estudante · br***@escola.example', href: `/accounts?conta=${U1}` } ] } } };

test('F4-A: paleta busca no servidor (POST com o token, sem o nome no endereço); itens de navegação continuam; Enter abre a tela certa', async () => {
    const p = await paletaComBusca(() => RESPOSTA);
    assert.equal(p.entrada.getAttribute('role'), 'combobox');
    assert.equal(p.entrada.getAttribute('aria-controls'), 'metis-paleta-lista');
    assert.equal(p.entrada.getAttribute('aria-describedby'), 'metis-paleta-estado');
    assert.equal(p.app.doc.getElementById('metis-paleta-lista').getAttribute('role'), 'listbox');
    assert.equal(p.estado().getAttribute('role'), 'status');
    await p.digitar('br');
    assert.equal(p.buscas.length, 0, 'menos de 3 letras não vai ao servidor');
    assert.match(p.estado().textContent, /pelo menos 3 letras/);
    await p.digitar('bru');
    assert.equal(p.buscas.length, 1);
    assert.deepEqual(p.buscas[0].corpo, { q: 'bru' });
    assert.equal(p.buscas[0].opcoes.method, 'POST');
    assert.equal(p.buscas[0].opcoes.headers.Authorization, `Bearer ${TOKEN}`);
    const rotulos = p.opcoes().map(o => o.children[1].textContent);
    assert.deepEqual(rotulos, ['Bruno Lima', 'Bruna Prado', '<img src=x onerror=alert(1)>'], 'texto do servidor como texto');
    assert.ok(!todos(p.paleta).some(n => n.tag === 'img'), 'nenhum elemento criado a partir do nome');
    const grupos = todos(p.paleta).filter(n => n.attributes.role === 'group').map(g => g.getAttribute('aria-label'));
    assert.deepEqual(grupos, ['Orientandos', 'Projetos', 'Contas']);
    assert.match(p.estado().textContent, /3 pessoas ou trabalhos encontrados\. Há mais: continue digitando/);
    // Itens de navegação continuam junto dos resultados da busca.
    await p.digitar('rela');
    assert.equal(p.buscas.at(-1).corpo.q, 'rela');
    assert.equal(p.opcoes()[0].children[1].textContent, 'Relatórios', 'a tela vem primeiro');
    // Setas e Enter: abre a tela do item escolhido; o projeto vai só pelo id do endereço (F4-R2, I-1/M-4).
    await p.digitar('bru');
    const tecla = key => p.entrada.dispatch('keydown', { key });
    tecla('ArrowDown');
    assert.equal(p.entrada.getAttribute('aria-activedescendant'), 'metis-opcao-1');
    assert.equal(p.opcoes()[1].getAttribute('aria-selected'), 'true');
    tecla('Enter');
    assert.equal(p.app.window.location.href, `/projects-admin?campanha=${CAMP}&projeto=${U2}`);
    assert.equal(p.app.window.sessionStorage.getItem('metis.paleta.alvo'), null, 'nada do trabalho fica guardado na aba');
    assert.ok(![...(p.app.window.sessionStorage.m?.values?.() || [])].some(v => /Bruna/.test(String(v))), 'o nome não fica na aba');
    assert.equal(p.paleta.hidden, true);
});

test('F4-A: busca vazia, limite (429), indisponível, sessão encerrada (401) e Esc cancela a resposta atrasada', async () => {
    let resposta = { status: 200, body: { data: { itens: [], mais: false } } };
    const p = await paletaComBusca(() => resposta);
    await p.digitar('zzzz');
    assert.equal(p.estado().textContent, 'Nenhuma pessoa ou trabalho encontrado com esse texto.');
    assert.equal(p.opcoes().length, 0);
    resposta = { status: 429, body: { code: 'RATE_LIMITED', error: 'Muitas buscas' } };
    await p.digitar('zzzzz');
    assert.match(p.estado().textContent, /Muitas buscas em pouco tempo\. Aguarde um minuto/);
    resposta = { status: 400, body: { code: 'SEARCH_TEXT_INVALID', error: 'Digite pelo menos 4 letras (até 80).' } };
    await p.digitar('zzzzzz');
    assert.equal(p.estado().textContent, 'Digite pelo menos 4 letras (até 80).');
    resposta = { status: 503, body: { code: 'SEARCH_UNAVAILABLE' } };
    await p.digitar('abcde');
    assert.match(p.estado().textContent, /Não foi possível buscar pessoas e trabalhos agora/);
    assert.ok(p.opcoes().length === 0 || p.opcoes().every(o => !/abcde/.test(o.textContent)));
    // Resposta que chega depois do Esc não reaparece.
    let soltar;
    const p2 = await paletaComBusca(() => new Promise(r => { soltar = () => r(RESPOSTA); }));
    await p2.digitar('bru');
    assert.match(p2.estado().textContent, /Buscando pessoas e trabalhos/);
    for (const f of p2.app.doc.listeners.keydown) f({ key: 'Escape', preventDefault() {} });
    soltar(); await settle();
    for (const f of p2.app.doc.listeners.keydown) f({ key: 'k', ctrlKey: true, preventDefault() {} });
    assert.equal(p2.opcoes().filter(o => /Bruno Lima/.test(o.textContent)).length, 0, 'paleta reaberta começa limpa');
    // 401: sessão encerrada → volta para a entrada.
    const p3 = await paletaComBusca(() => ({ status: 401, body: {} }));
    await p3.digitar('bru');
    assert.equal(p3.app.window.location.href, '/');
});

test('F4-A: com estado de conta fechado (troca de senha) a paleta não busca pessoas; espera entre teclas cancela a anterior', async () => {
    const senha = await montar({ nav: { perfil: PERFIL, trocaSenhaPendente: true }, pathname: '/password', atual: '' });
    let chamadas = 0;
    const original = senha.ctx.fetch;
    senha.ctx.fetch = async (url, o) => { if (url === '/api/paleta/busca') chamadas++; return original(url, o); };
    for (const f of senha.doc.listeners.keydown) f({ key: 'k', ctrlKey: true, preventDefault() {} });
    const entrada = todos(senha.doc.getElementById('metis-paleta')).find(n => n.attributes.role === 'combobox');
    entrada.value = 'bruno'; entrada.dispatch('input'); await settle();
    assert.equal(chamadas, 0);
    // Com relógio: espera 300 ms; só a última tecla vai ao servidor.
    const pendentes = [];
    const ctxExtra = { setTimeout: (f, ms) => { pendentes.push({ f, ms, vivo: true }); return pendentes.length - 1; },
        clearTimeout: i => { if (pendentes[i]) pendentes[i].vivo = false; } };
    const p = await paletaComBusca(() => RESPOSTA, { ctxExtra });
    await p.digitar('bru'); await p.digitar('brun'); await p.digitar('bruno');
    assert.equal(p.buscas.length, 0, 'nada sai antes da espera');
    assert.deepEqual(pendentes.map(x => [x.ms, x.vivo]), [[300, false], [300, false], [300, true]]);
    pendentes.filter(x => x.vivo).forEach(x => x.f()); await settle();
    assert.deepEqual(p.buscas.map(b => b.corpo.q), ['bruno']);
    assert.equal(p.opcoes().filter(o => /Bruno Lima/.test(o.textContent)).length, 1);
});

test('F4-R2 (M-6): sem Orientandos, Projetos nem Contas no menu, a paleta não consulta o servidor', async () => {
    const M = modelo();
    const grupo = (...hrefs) => ({ grupos: [{ id: 'principal', itens: hrefs.map(href => ({ label: 'x', href })) }] });
    assert.equal(M.buscaPermitida(grupo('/home', '/project', '/messages')), false, 'aluno');
    assert.equal(M.buscaPermitida(grupo('/home', '/my-boards')), false, 'avaliador de banca');
    assert.equal(M.buscaPermitida({ grupos: [] }), false);
    assert.equal(M.buscaPermitida(null), false);
    assert.equal(M.buscaPermitida(grupo('/home', '/teacher')), true, 'orientador');
    assert.equal(M.buscaPermitida(grupo('/projects-admin?campanha=x')), true, 'coordenação');
    assert.equal(M.buscaPermitida(grupo('/accounts')), true, 'secretaria');
    const aluno = [{ id: 'principal', label: null, itens: [{ id: 'inicio', label: 'Início', href: '/home', icon: 'house' },
        { id: 'meu-tca', label: 'Meu TCA', href: '/project', icon: 'file-text' }] }];
    const app = await montar({ nav: { perfil: PERFIL, itens: [], menu: aluno } });
    let chamadas = 0;
    const original = app.ctx.fetch;
    app.ctx.fetch = async (url, o) => { if (url === '/api/paleta/busca') chamadas++; return original(url, o); };
    for (const f of app.doc.listeners.keydown) f({ key: 'k', ctrlKey: true, preventDefault() {} });
    const entrada = todos(app.doc.getElementById('metis-paleta')).find(n => n.attributes.role === 'combobox');
    entrada.value = 'bruno'; entrada.dispatch('input'); await settle();
    assert.equal(chamadas, 0, 'o aluno não gasta consulta nem limite');
    // M-8: sem busca no servidor, "Nada encontrado" é anunciado na região role=status.
    const estado = app.doc.getElementById('metis-paleta-estado');
    assert.equal(estado.getAttribute('role'), 'status');
    assert.equal(estado.textContent, 'Nada encontrado. Tente outra palavra.');
    assert.equal(estado.hidden, false);
    // Com um item do menu que casa, a frase some.
    entrada.value = 'meu'; entrada.dispatch('input'); await settle();
    assert.equal(estado.textContent, '');
});
