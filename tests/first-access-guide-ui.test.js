'use strict';
// F4-D: primeiro acesso guiado (public/metis-guia.js). Roda o script contra um DOM falso.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const script = readFileSync(path.join(__dirname, '../public/metis-guia.js'), 'utf8');
const css = readFileSync(path.join(__dirname, '../public/metis.css'), 'utf8');
const home = readFileSync(path.join(__dirname, '../inicio.html'), 'utf8');
const settingsHtml = readFileSync(path.join(__dirname, '../configuracoes.html'), 'utf8');

class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.hidden = false; this.textContent = ''; this.parentNode = null; this.focused = 0; this.className = ''; }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k]; }
    removeAttribute(k) { delete this.attributes[k]; }
    append(...nodes) { for (const n of nodes) { n.parentNode = this; this.children.push(n); } }
    removeChild(n) { this.children = this.children.filter(c => c !== n); n.parentNode = null; }
    addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
    focus() { this.focused++; this.doc.activeElement = this; }
    click() { for (const fn of this.listeners.click || []) fn({}); }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
}
const MENU_ALUNO = [{ id: 'principal', itens: [{ id: 'inicio', label: 'Início' }, { id: 'meu-tca', label: 'Meu TCA' }, { id: 'inscricoes', label: 'Inscrições' }, { id: 'mensagens', label: 'Mensagens' }] },
    { id: 'acompanhar', itens: [{ id: 'agenda', label: 'Agenda' }] }];
const MENU_ORIENTADOR = [{ id: 'principal', itens: [{ id: 'inicio', label: 'Início' }, { id: 'orientandos', label: 'Orientandos' }, { id: 'minhas-bancas', label: 'Minhas bancas' }] }];
const MENU_COORD = [{ id: 'principal', itens: [{ id: 'inicio', label: 'Início' }, { id: 'campanhas', label: 'Campanhas' }, { id: 'orientadores', label: 'Orientadores' }, { id: 'relatorios', label: 'Relatórios' }, { id: 'contas', label: 'Contas' }] }];
const MENU_SECRETARIA = [{ id: 'principal', itens: [{ id: 'inicio', label: 'Início' }] }, { id: 'administrar', itens: [{ id: 'contas', label: 'Contas' }, { id: 'acessos', label: 'Acessos' }] }];
async function settle() { for (let i = 0; i < 10; i++) await new Promise(setImmediate); }

async function setup({ pathname = '/home', perfil = { funcao: 'aluno' }, menu = MENU_ALUNO, vistos = [], semAcesso = false, rever = false, listFails = false, postFails = false, noSession = false, pronto, focoAntes = false } = {}) {
    const body = new Node('body');
    const doc = { body, activeElement: body, listeners: {}, nodes: {}, moldura: new Node('metis-shell'), conteudo: new Node('main') };
    body.doc = doc;
    const make = tag => { const n = new Node(tag); n.doc = doc; return n; };
    doc.createElement = make;
    doc.getElementById = id => (id === 'metis-conteudo' ? doc.conteudo : id === 'gd-rever' && rever ? doc.nodes.rever : id === 'gd-cartao' && rever ? doc.nodes.cartao : null);
    doc.querySelector = sel => (sel === 'metis-shell' ? doc.moldura : null);
    doc.addEventListener = (k, fn, capture) => { (doc.listeners[k] ||= []).push({ fn, capture }); };
    doc.removeEventListener = (k, fn) => { doc.listeners[k] = (doc.listeners[k] || []).filter(l => l.fn !== fn); };
    doc.moldura.doc = doc; doc.conteudo.doc = doc;
    doc.nodes.rever = make('button'); doc.nodes.cartao = make('div'); doc.nodes.cartao.hidden = true;
    const antes = focoAntes ? make('a') : null; if (antes) doc.activeElement = antes;
    const state = { requests: [], antes };
    const cliente = { auth: { async getSession() { return { data: { session: noSession ? null : { access_token: 'tk' } } }; } } };
    const window = { location: { pathname }, metis: { cliente, pronto: pronto || Promise.resolve(semAcesso ? { semAcesso: true } : { perfil, menu, itens: [] }) } };
    const context = vm.createContext({ window, document: doc, fetch: async (url, opts = {}) => {
        state.requests.push([opts.method || 'GET', url, opts.headers?.Authorization]);
        if (opts.method === 'POST') return postFails ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ data: { guia: 'x', visto_em: 'x', ja_existia: false } }) };
        return listFails ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ data: { itens: vistos.map(guia => ({ guia, visto_em: '2026-11-22T10:00:00Z' })) } }) };
    } });
    vm.runInContext(script, context);
    await settle();
    const fundo = () => body.children.find(c => c.attributes.id === 'guia-fundo') || null;
    const dialogo = () => fundo()?.children[0] || null;
    const botoes = () => dialogo()?.all().filter(n => n.tag === 'button') || [];
    const botao = texto => botoes().find(b => b.textContent === texto);
    const key = (k, extra = {}) => { const ev = { key: k, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
        for (const l of (doc.listeners.keydown || [])) l.fn(ev); return ev; };
    const titulo = () => dialogo()?.all().find(n => n.attributes.id === 'guia-titulo');
    const texto = () => dialogo()?.all().find(n => n.attributes.id === 'guia-texto');
    return { doc, state, window, fundo, dialogo, botoes, botao, key, titulo, texto, body };
}

test('escolherGuia: coordenação, secretaria, orientador, aluno; sem menu liberado ou sem perfil de guia, nenhum', async () => {
    const { window } = await setup({ semAcesso: true });
    const M = window.MetisGuia, escolher = (perfil, menu) => M.escolherGuia(perfil, M.achatarMenu(menu));
    assert.equal(escolher({ funcao: 'aluno' }, MENU_ALUNO), 'aluno');
    assert.equal(escolher({ funcao: 'professor' }, MENU_ORIENTADOR), 'orientador');
    assert.equal(escolher({ funcao: 'admin' }, MENU_COORD), 'coordenacao', 'quem administra campanhas é coordenação, mesmo com Contas');
    assert.equal(escolher({ funcao: 'admin' }, MENU_SECRETARIA), 'secretaria');
    assert.equal(escolher({ funcao: 'avaliador' }, [{ itens: [{ id: 'inicio', label: 'Início' }, { id: 'minhas-bancas', label: 'Minhas bancas' }] }]), null);
    assert.equal(escolher({ funcao: 'aluno' }, []), null, 'senha ou verificação pendentes: menu vazio, nenhum guia');
    assert.equal(escolher({ funcao: 'professor' }, [{ itens: [{ id: 'inicio', label: 'Início' }] }]), null, 'professor sem orientandos não recebe o guia de orientador');
    assert.equal(escolher(null, null), null);
    assert.deepEqual([...M.GUIAS], ['aluno', 'orientador', 'coordenacao', 'secretaria']);
});

test('passos: curtos, em português claro, citam só o que o menu liberou; sem jargão técnico', async () => {
    const { window } = await setup({ semAcesso: true });
    const M = window.MetisGuia;
    for (const [guia, menu] of [['aluno', MENU_ALUNO], ['orientador', MENU_ORIENTADOR], ['coordenacao', MENU_COORD], ['secretaria', MENU_SECRETARIA]]) {
        const passos = M.passosDoGuia(guia, M.achatarMenu(menu));
        assert.equal(passos.length, 4, guia);
        for (const p of passos) {
            assert.ok(p.titulo.length <= 30, p.titulo); assert.ok(p.texto.length <= 260, `${guia}: ${p.texto.length}`);
            assert.doesNotMatch(`${p.titulo} ${p.texto}`, /SGTCA|API|RPC|banco de dados|servidor|JSON|token|migra/i);
        }
        assert.equal(passos[0].titulo, 'Bem-vindo ao METIS');
        assert.match(passos[2].texto, /No celular, use a barra de baixo e o botão Mais\./);
        assert.match(passos.at(-1).texto, /Ctrl K/); assert.match(passos.at(-1).texto, /Configurações/);
    }
    const aluno = M.passosDoGuia('aluno', M.achatarMenu(MENU_ALUNO));
    assert.match(aluno[1].texto, /Trilha/);
    assert.match(aluno[2].texto, /Meu TCA, Inscrições, Mensagens e Agenda/);
    assert.doesNotMatch(aluno[2].texto, /Acervo/, 'não cita o que o menu da conta não tem');
    assert.match(M.passosDoGuia('coordenacao', M.achatarMenu(MENU_COORD))[2].texto, /Campanhas, Orientadores e Relatórios/);
    assert.match(M.passosDoGuia('secretaria', M.achatarMenu(MENU_SECRETARIA))[2].texto, /Contas e Acessos/);
    assert.match(M.passosDoGuia('aluno', [])[2].texto, /menu com as áreas que o seu perfil pode usar/);
    assert.equal(M.passosDoGuia('qualquer', []).length, 0);
    assert.equal(M.lista(['A']), 'A'); assert.equal(M.lista(['A', 'B']), 'A e B'); assert.equal(M.lista(['A', 'B', 'C']), 'A, B e C');
});

test('primeiro acesso: abre sozinho no Início, com papel de diálogo modal, rótulo e foco no diálogo; a página fica inerte', async () => {
    const t = await setup();
    assert.deepEqual(t.state.requests[0], ['GET', '/api/me/guides', 'Bearer tk']);
    const d = t.dialogo();
    assert.ok(d, 'o diálogo abriu');
    assert.equal(d.attributes.role, 'dialog'); assert.equal(d.attributes['aria-modal'], 'true');
    assert.equal(d.attributes['aria-labelledby'], 'guia-titulo'); assert.equal(d.attributes['aria-describedby'], 'guia-texto');
    assert.equal(t.doc.activeElement, d, 'o foco vai para o diálogo');
    assert.equal(t.doc.moldura.inert, true, 'o resto da página fica inerte');
    assert.equal(t.titulo().textContent, 'Bem-vindo ao METIS');
    assert.equal(t.botao('Voltar').hidden, true);
    assert.ok(t.botao('Pular guia') && t.botao('Próximo'));
    assert.equal(t.state.requests.filter(r => r[0] === 'POST').length, 0, 'abrir não marca nada');
});

test('passo a passo: Próximo avança e leva o foco ao título; Voltar volta; último passo diz "Começar a usar" e marca', async () => {
    const t = await setup();
    t.botao('Próximo').click();
    assert.equal(t.titulo().textContent, 'A Trilha'); assert.equal(t.doc.activeElement, t.titulo());
    assert.equal(t.botao('Voltar').hidden, false);
    t.botao('Voltar').click(); assert.equal(t.titulo().textContent, 'Bem-vindo ao METIS');
    for (let i = 0; i < 3; i++) t.botao('Próximo').click();
    assert.equal(t.titulo().textContent, 'Atalhos e ajuda');
    assert.equal(t.botao('Começar a usar').textContent, 'Começar a usar');
    t.botao('Começar a usar').click(); await settle();
    assert.equal(t.fundo(), null, 'fechou');
    assert.equal(t.doc.moldura.inert, false);
    assert.deepEqual(t.state.requests.filter(r => r[0] === 'POST'), [['POST', '/api/me/guides/aluno/seen', 'Bearer tk']]);
});

test('pular e Esc fecham, marcam como visto e devolvem o foco para quem estava focado', async () => {
    const t = await setup();
    t.botao('Pular guia').click(); await settle();
    assert.equal(t.fundo(), null);
    assert.equal(t.state.requests.filter(r => r[0] === 'POST').length, 1);
    assert.equal(t.doc.activeElement, t.doc.conteudo, 'sem foco anterior, o foco vai para o conteúdo');
    const u = await setup({ focoAntes: true });
    const ev = u.key('Escape');
    assert.equal(ev.prevented, true); assert.equal(u.fundo(), null);
    await settle();
    assert.equal(u.state.requests.filter(r => r[0] === 'POST').length, 1);
    assert.equal(u.doc.activeElement, u.state.antes, 'o foco volta para quem estava focado antes');
    assert.equal(u.doc.listeners.keydown.length, 0, 'o ouvinte de teclado é removido ao fechar');
});

test('foco preso: Tab e Shift+Tab giram entre os botões; Ctrl K não abre a paleta por baixo', async () => {
    const t = await setup();
    const [pular, proximo] = [t.botao('Pular guia'), t.botao('Próximo')];
    proximo.focus();
    let ev = t.key('Tab'); assert.equal(ev.prevented, true); assert.equal(t.doc.activeElement, pular, 'do último vai ao primeiro');
    ev = t.key('Tab', { shiftKey: true }); assert.equal(t.doc.activeElement, proximo, 'do primeiro volta ao último');
    t.doc.activeElement = t.dialogo(); ev = t.key('Tab'); assert.equal(t.doc.activeElement, pular, 'com o foco no diálogo, Tab entra nos botões');
    t.botao('Próximo').click(); // Voltar aparece: agora são três botões
    t.doc.activeElement = t.botao('Voltar'); ev = t.key('Tab'); assert.equal(ev.prevented, undefined, 'no meio, Tab segue o caminho normal');
    ev = t.key('k', { ctrlKey: true }); assert.equal(ev.prevented, true); assert.equal(ev.stopped, true);
    t.key('Escape');
});

test('já viu: não abre; lista com falha: não abre e não incomoda; sem sessão: não abre; só no Início', async () => {
    let t = await setup({ vistos: ['aluno'] }); assert.equal(t.fundo(), null); assert.equal(t.state.requests.length, 1);
    t = await setup({ vistos: ['orientador'] }); assert.ok(t.fundo(), 'a marca é por guia: o de outro perfil não vale');
    t = await setup({ listFails: true }); assert.equal(t.fundo(), null);
    t = await setup({ noSession: true }); assert.equal(t.fundo(), null); assert.equal(t.state.requests.length, 0);
    t = await setup({ pathname: '/project' }); assert.equal(t.fundo(), null); assert.equal(t.state.requests.length, 0, 'fora do Início e sem botão de rever, nada é pedido');
    t = await setup({ semAcesso: true }); assert.equal(t.fundo(), null);
    t = await setup({ menu: [] }); assert.equal(t.fundo(), null, 'senha ou verificação pendentes: sem guia');
    t = await setup({ perfil: { funcao: 'avaliador' }, menu: [{ itens: [{ id: 'inicio', label: 'Início' }] }] }); assert.equal(t.fundo(), null);
    const rejeitada = Promise.reject(new Error('menu')); rejeitada.catch(() => {});
    t = await setup({ pronto: rejeitada }); assert.equal(t.fundo(), null);
});

test('não bloqueia: falha ao marcar não trava nada e o guia fecha igual; abrir duas vezes não empilha', async () => {
    const t = await setup({ postFails: true });
    assert.equal(t.body.children.filter(c => c.attributes.id === 'guia-fundo').length, 1);
    t.botao('Pular guia').click(); await settle();
    assert.equal(t.fundo(), null); assert.equal(t.doc.moldura.inert, false);
});

test('cada perfil recebe o seu guia e a marca vai com o nome certo', async () => {
    for (const [perfil, menu, guia] of [[{ funcao: 'professor' }, MENU_ORIENTADOR, 'orientador'], [{ funcao: 'admin' }, MENU_COORD, 'coordenacao'], [{ funcao: 'admin' }, MENU_SECRETARIA, 'secretaria']]) {
        const t = await setup({ perfil, menu });
        t.botao('Pular guia').click(); await settle();
        assert.deepEqual(t.state.requests.filter(r => r[0] === 'POST').map(r => r[1]), [`/api/me/guides/${guia}/seen`]);
    }
});

test('Configurações: o cartão "Rever o guia" aparece quando há guia, abre o diálogo e NÃO marca nada; no Início não há cartão', async () => {
    const t = await setup({ pathname: '/settings', rever: true, vistos: ['aluno'] });
    assert.equal(t.doc.nodes.cartao.hidden, false);
    assert.equal(t.state.requests.length, 0, 'em Configurações a lista de marcas nem é pedida');
    assert.equal(t.fundo(), null, 'não abre sozinho em Configurações');
    t.doc.nodes.rever.click();
    assert.ok(t.fundo());
    for (let i = 0; i < 3; i++) t.botao('Próximo').click();
    t.botao('Começar a usar').click(); await settle();
    assert.equal(t.fundo(), null); assert.equal(t.state.requests.length, 0, 'rever não grava marca');
    const sem = await setup({ pathname: '/settings', rever: true, perfil: { funcao: 'avaliador' }, menu: [{ itens: [{ id: 'inicio', label: 'Início' }] }] });
    assert.equal(sem.doc.nodes.cartao.hidden, true, 'sem guia para o perfil, o cartão continua escondido');
});

test('páginas e CSS: scripts carregados só no Início e em Configurações; sem script embutido; movimento só fora de reduced-motion', () => {
    assert.match(home, /<script src="\/assets\/metis-guia\.js"><\/script>/);
    assert.match(settingsHtml, /<script src="\/assets\/metis-guia\.js"><\/script>/);
    for (const id of ['gd-cartao', 'gd-rever']) assert.match(settingsHtml, new RegExp(`id="${id}"`));
    assert.match(settingsHtml, /id="gd-cartao"[^>]*hidden/);
    assert.doesNotMatch(settingsHtml, /<script>|\son[a-z]+=|SGTCA/);
    assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|eval\(|new Function|localStorage|sessionStorage/);
    assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{ \.guia__pontos li \{ transition/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.dialog--guia, \.guia__pontos li \{ animation: none; transition: none; \}/);
    const app = readFileSync(path.join(__dirname, '../src/app.js'), 'utf8');
    assert.match(app, /'metis-guia\.js'/);
});
