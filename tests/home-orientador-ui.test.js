'use strict';
// F1-H: Início do orientador em public/home.js (DOM falso, no padrão de home-aluno-ui.test.js). Confere os estados
// (carregando, com orientandos, sem orientandos, erro parcial, erro total), o botão primário único, a Trilha em
// miniatura de cada orientando e os links (revisão conferida; o resto leva a /teacher).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const script = readFileSync(require('node:path').join(__dirname, '../public/home.js'), 'utf8');

class Element {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.textContent = ''; this.className = ''; }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.children.push(child); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; if (key === 'class') this.className = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    addEventListener(key, handler) { this.listeners[key] = handler; }
}
const all = (node, pred, out = []) => { if (node && typeof node === 'object') { if (pred(node)) out.push(node); for (const c of node.children || []) all(c, pred, out); } return out; };
const text = node => typeof node === 'string' ? node : [node.textContent, ...(node.children || []).map(text)].join('');
async function settle() { for (let i = 0; i < 12; i++) await new Promise(setImmediate); }

const P1 = '22222222-2222-4222-8222-222222222201', V1 = '55555555-5555-4555-8555-555555555512';
const P2 = '22222222-2222-4222-8222-222222222202', V2 = '55555555-5555-4555-8555-555555555521';
const ha = n => new Date(Date.now() - n * 86400000 - 3600000).toISOString();
const RESUMO = { situacao: 'orientandos', totalOrientandos: 3, maisOrientandos: false, filaIncompleta: false, indisponivel: [],
    fila: [
        { aluno: 'Tales Moreira', tema: 'Imigração italiana', versao: 2, paginas: 28, chegouEm: ha(5), diasEspera: 5, rascunho: false, destino: `/advisor-review?project=${P1}&version=${V1}` },
        { aluno: 'Yasmin Prado', tema: 'Cartas de pracinhas', versao: 1, paginas: 41, chegouEm: ha(3), diasEspera: 3, rascunho: true, destino: `/advisor-review?project=${P2}&version=${V2}` },
        { aluno: 'Forjado', tema: 'x', versao: 1, diasEspera: 1, destino: '//evil.test' },
    ],
    orientandos: [
        { aluno: 'Bianca Rezende', tema: 'Mulheres na feira livre', estado: 'enviado_banca', etapa: 'banca', etapaNome: 'Banca', ultimaEntrega: null, aguardaParecer: false },
        { aluno: 'Tales Moreira', tema: 'Imigração italiana', estado: 'em_producao', etapa: 'producao', etapaNome: 'Produção', ultimaEntrega: ha(5), aguardaParecer: true },
        { aluno: 'Íris Cavalcanti', tema: null, estado: 'inscrito', etapa: 'tema', etapaNome: 'Tema', ultimaEntrega: null, aguardaParecer: false },
    ],
    prazos: [
        { tipo: 'entrega_versao', titulo: 'Entrega da versão 3', venceEm: '2030-11-22T02:59:00.000Z', pendentes: 2, atrasados: 0, prorrogado: false },
        { tipo: 'banca', titulo: 'Banca', venceEm: '2030-12-09T17:00:00.000Z', pendentes: null, atrasados: null, detalhe: 'Sala 12 · apresentação presencial' },
    ] };
const ok = resumo => ({ status: 200, body: { data: { perfil: { nome: 'Renato', funcao: 'professor' }, tipo: 'professor', resumo } } });

async function setup({ hold = false, funcao = 'professor', resposta = ok(RESUMO) } = {}) {
    const ids = ['access-grid', 'welcome', 'error', 'inicio-cabecalho', 'aluno-inicio', 'orientador-inicio'];
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    nodes['aluno-inicio'].hidden = true;
    nodes['orientador-inicio'].hidden = true;
    const state = { requests: [], resposta, wait: hold ? new Promise(() => {}) : null };
    const document = new Element();
    document.visibilityState = 'visible';
    document.getElementById = id => nodes[id];
    document.createElement = tag => new Element(tag);
    document.createElementNS = (_ns, tag) => new Element(tag);
    const session = { access_token: 'one', user: { id: 'prof' } };
    const cliente = { auth: { async getSession() { return { data: { session } }; }, onAuthStateChange() {} } };
    const window = { location: { origin: 'http://local.test' }, addEventListener() {}, setInterval() {},
        SgtcaNotifications: { async start() {} },
        metis: { pronto: Promise.resolve({ perfil: { nome: 'Renato Vasques', funcao }, menu: [], itens: [{ label: 'Meus orientandos', href: '/teacher', description: 'x' }] }), cliente } };
    const context = vm.createContext({ window, document, fetch: async (url, options) => {
        state.requests.push([url, options?.headers?.Authorization]);
        if (state.wait) await state.wait;
        const r = state.resposta;
        return { ok: r.status === 200, status: r.status, json: async () => r.body };
    } });
    vm.runInContext(script, context);
    await settle();
    return { nodes, state, raiz: nodes['orientador-inicio'] };
}

test('orientador: fila em destaque com um único botão primário "Revisar a mais antiga", prazos e orientandos', async () => {
    const app = await setup();
    assert.deepEqual(app.state.requests, [['http://local.test/api/me/resumo', 'Bearer one']], 'uma consulta, com o token; nenhum id no endereço');
    assert.equal(app.nodes['access-grid'].hidden, true);
    assert.equal(app.nodes['inicio-cabecalho'].hidden, true);
    assert.equal(app.nodes['aluno-inicio'].hidden, true, 'a tela do aluno continua escondida');
    assert.equal(app.raiz.hidden, false);
    assert.equal(all(app.raiz, n => n.tag === 'h1')[0].textContent, '3 versões esperam o seu parecer');
    assert.match(text(app.raiz), /A mais antiga chegou há 5 dias/);
    const primarios = all(app.raiz, n => /btn--primary/.test(n.className));
    assert.equal(primarios.length, 1, 'um único botão primário');
    assert.equal(primarios[0].href, `/advisor-review?project=${P1}&version=${V1}`, 'leva à revisão da mais antiga');
    assert.match(text(primarios[0]), /Revisar a mais antiga/);
    // Fila: o item com destino fora da lista fechada não vira link nem linha.
    const filas = all(app.raiz, n => n.className === 'fila');
    assert.equal(filas.length, 2);
    assert.match(text(filas[0]), /Tales Moreira.*há 5 dias.*Imigração italiana.*Versão 2 · 28 páginas.*Revisar/);
    assert.equal(all(filas[0], n => /chip--warn/.test(n.className)).length, 1, 'espera longa em destaque');
    assert.match(text(filas[1]), /Versão 1 · 41 páginas · rascunho iniciado.*Continuar/);
    const links = all(app.raiz, n => n.tag === 'a').map(n => n.href);
    assert.ok(!links.some(h => /evil/.test(h)));
    assert.ok(links.includes('/teacher'), 'o Início leva a Meus orientandos');
    assert.ok(links.every(h => /^\/(teacher|calendar|advisor-review\?)/.test(h)), links.join(' '));
    // Prazos: contagem de orientandos que faltam; banca com local.
    assert.match(text(app.raiz), /Entrega da versão 3.*faltam 2 orientandos/);
    assert.match(text(app.raiz), /Banca.*14h · Sala 12 · apresentação presencial/);
    // Orientandos com a Trilha em miniatura e o nome da etapa em texto.
    const linhas = all(app.raiz, n => n.tag === 'tr' && all(n, c => c.tag === 'td').length > 0);
    assert.equal(linhas.length, 3);
    const mini = all(linhas[1], n => n.className === 'trilha--mini')[0];
    assert.equal(mini.attributes['aria-hidden'], 'true');
    assert.deepEqual(mini.children.map(i => i.className), ['d', 'd', 'c', '', '', '']);
    assert.match(text(linhas[1]), /Tales Moreira.*Versão esperando parecer.*Produção.*há 5 dias.*Abrir/);
    assert.match(text(linhas[2]), /Tema ainda não definido/);
    assert.equal(all(linhas[0], n => n.className === 'trilha--mini')[0].children.map(i => i.className).join(','), 'd,d,d,c,,');
    assert.equal(all(app.raiz, n => /callout/.test(n.className)).length, 0);
});

test('fila vazia: manchete de em dia e o botão primário leva a Meus orientandos', async () => {
    const app = await setup({ resposta: ok({ ...RESUMO, fila: [] }) });
    assert.equal(all(app.raiz, n => n.tag === 'h1')[0].textContent, 'Nenhuma versão espera o seu parecer');
    const primarios = all(app.raiz, n => /btn--primary/.test(n.className));
    assert.equal(primarios.length, 1);
    assert.equal(primarios[0].href, '/teacher');
    assert.match(text(app.raiz), /Nenhuma versão esperando parecer/);
});

test('carregando: esqueleto com status para leitor de tela', async () => {
    const a = await setup({ hold: true });
    assert.equal(a.raiz.attributes['aria-busy'], 'true');
    assert.ok(all(a.raiz, n => n.className === 'skel').length > 0);
    assert.match(text(all(a.raiz, n => n.attributes.role === 'status')[0]), /Carregando o seu início/);
    assert.equal(all(a.raiz, n => n.tag === 'h1').length, 0);
});

test('sem orientandos: o vazio do protótipo, com "Explorar o acervo"', async () => {
    const app = await setup({ resposta: ok({ situacao: 'sem-orientandos', orientandos: [], fila: [], prazos: [], totalOrientandos: 0, indisponivel: [] }) });
    assert.equal(all(app.raiz, n => n.tag === 'h1')[0].textContent, 'Você ainda não tem orientandos');
    const primarios = all(app.raiz, n => /btn--primary/.test(n.className));
    assert.equal(primarios.length, 1);
    assert.equal(primarios[0].href, '/archive');
    assert.equal(all(app.raiz, n => n.className === 'empty').length, 1);
});

test('erro parcial: a fila indisponível vira aviso; orientandos e prazos continuam', async () => {
    const app = await setup({ resposta: ok({ ...RESUMO, fila: null, indisponivel: ['fila'] }) });
    const avisos = all(app.raiz, n => /callout/.test(n.className));
    assert.equal(avisos.length, 1);
    assert.match(text(avisos[0]), /fila de revisão/);
    assert.equal(all(app.raiz, n => n.tag === 'h1')[0].textContent, 'Seus orientandos');
    assert.match(text(app.raiz), /Não foi possível consultar a fila agora/);
    assert.equal(all(app.raiz, n => /btn--primary/.test(n.className))[0].href, '/teacher');
    assert.equal(all(app.raiz, n => n.tag === 'tr' && all(n, c => c.tag === 'td').length > 0).length, 3);
    const semPrazos = await setup({ resposta: ok({ ...RESUMO, prazos: null, indisponivel: ['prazos', 'banca'] }) });
    assert.match(text(all(semPrazos.raiz, n => /callout/.test(n.className))[0]), /prazos, agenda das bancas/);
    assert.match(text(semPrazos.raiz), /Não foi possível consultar os prazos agora/);
});

test('erro total: estado vazio com "Tentar de novo"; serviço indisponível no servidor também oferece tentar de novo', async () => {
    const app = await setup({ resposta: { status: 503, body: { error: 'x' } } });
    assert.match(text(all(app.raiz, n => n.attributes.role === 'alert')[0]), /Não foi possível carregar o seu início/);
    app.state.resposta = ok(RESUMO);
    all(app.raiz, n => n.attributes.id === 'inicio-tentar')[0].listeners.click();
    await settle();
    assert.equal(app.state.requests.length, 2);
    assert.equal(all(app.raiz, n => n.tag === 'h1')[0].textContent, '3 versões esperam o seu parecer');
    const indisp = await setup({ resposta: ok({ situacao: 'indisponivel', orientandos: null, fila: null, prazos: null, indisponivel: ['orientandos'] }) });
    assert.match(all(indisp.raiz, n => n.tag === 'h1')[0].textContent, /Não foi possível consultar os seus orientandos/);
    assert.ok(all(indisp.raiz, n => n.attributes.id === 'inicio-tentar').length === 1);
});

test('resposta de outro perfil não desenha o Início do orientador e volta à lista de áreas', async () => {
    const app = await setup({ resposta: { status: 200, body: { data: { tipo: 'admin', resumo: null } } } });
    assert.equal(app.raiz.hidden, true);
    assert.equal(app.nodes['access-grid'].hidden, false);
    assert.equal(all(app.raiz, n => n.tag === 'h1').length, 0);
});

// ───── F4-H: o próprio tempo de devolução ─────
const cartaoDev = raiz => all(raiz, n => n.attributes?.['aria-labelledby'] === 'orient-devolucao')[0];

test('F4-H: cartão "Seu tempo de devolução" com o número da conta, a regra em uma frase e sem cor nem ranking', async () => {
    const app = await setup({ resposta: ok({ ...RESUMO, devolucao: { campanha: 'Campanha TCA 2026', dias: 3.2, versoes: 7 } }) });
    const c = cartaoDev(app.raiz);
    assert.ok(c, 'o cartão aparece');
    assert.match(text(c), /Seu tempo de devolução/);
    assert.match(text(c), /3,2 dias\s*média em Campanha TCA 2026 · 7 versões com parecer publicado/);
    assert.match(text(c), /dias corridos entre o envio de cada versão e a publicação do seu parecer; versões ainda sem parecer não entram na média\./);
    assert.equal(all(c, n => /chip|callout|warn|danger|meter/.test(n.className || '')).length, 0, 'tom informativo: sem chip, cor ou barra');
    assert.equal(all(c, n => n.tag === 'a' || n.tag === 'button').length, 0);
    assert.doesNotMatch(text(c), /ranking|posição|lugar|mais lento|mais rápido/i);
    // Fica entre a fila/prazos e a tabela; continua um único botão primário na página.
    assert.equal(all(app.raiz, n => /btn--primary/.test(n.className)).length, 1);
    const ordem = app.raiz.children.map(n => n.attributes?.['aria-labelledby'] || n.className);
    assert.ok(ordem.indexOf('orient-devolucao') > ordem.indexOf('orient-grade') && ordem.indexOf('orient-devolucao') < ordem.indexOf('orient-lista'), ordem.join(' | '));
    // Singular até 2 dias, como na visão geral.
    const um = await setup({ resposta: ok({ ...RESUMO, devolucao: { campanha: 'C', dias: 1.5, versoes: 1 } }) });
    assert.match(text(cartaoDev(um.raiz)), /1,5 dia\s*média em C · 1 versão com parecer publicado/);
});

test('F4-H: sem parecer publicado, frase de vazio; sem o bloco, nada; indisponível, entra no aviso', async () => {
    const vazio = await setup({ resposta: ok({ ...RESUMO, devolucao: { campanha: 'Campanha TCA 2026', dias: null, versoes: 0 } }) });
    assert.match(text(cartaoDev(vazio.raiz)), /Você ainda não publicou parecer em Campanha TCA 2026\./);
    assert.doesNotMatch(text(cartaoDev(vazio.raiz)), /0,0/);
    const sem = await setup({ resposta: ok({ ...RESUMO, devolucao: null }) });
    assert.equal(cartaoDev(sem.raiz), undefined);
    const fora = await setup({ resposta: ok({ ...RESUMO, devolucao: null, indisponivel: ['devolucao'] }) });
    assert.equal(cartaoDev(fora.raiz), undefined);
    assert.match(text(all(fora.raiz, n => /callout/.test(n.className))[0]), /tempo de devolução/);
});
