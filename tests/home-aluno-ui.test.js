'use strict';
// F1-A: Início do aluno em public/home.js (DOM falso, no padrão de home-ui.test.js). Confere estados (carregando,
// com projeto, sem projeto, vários trabalhos, erro parcial, erro total), a Trilha acessível e os links seguros.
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

const PROJETO = { situacao: 'projeto', projeto: { tema: 'A memória da ferrovia', estado: 'em_producao', orientador: { nome: 'Renato Vasques' } },
    trilha: { atual: 'producao', etapas: [
        { id: 'inscricao', nome: 'Inscrição', estado: 'concluida', detalhe: 'Confirmada' }, { id: 'tema', nome: 'Tema', estado: 'concluida', detalhe: 'Definido' },
        { id: 'producao', nome: 'Produção', estado: 'atual', detalhe: 'Versão 3 até 21 nov' }, { id: 'banca', nome: 'Banca', estado: 'futura', detalhe: '9 dez, 14h' },
        { id: 'resultado', nome: 'Resultado', estado: 'futura', detalhe: 'Depois da banca' }, { id: 'acervo', nome: 'Acervo', estado: 'futura', detalhe: 'Se aprovado' }] },
    proximaAcao: { rotulo: 'Enviar a versão 3', destino: '/project' },
    pendencias: [{ titulo: 'Ler o parecer da versão 2', detalhe: 'Publicado em 15 nov', rotulo: 'Abrir o parecer', destino: '/review?version=55555555-5555-4555-8555-555555555552' },
        { titulo: 'Item com link externo', rotulo: 'Ir', destino: '//evil.test' }],
    prazos: [{ tipo: 'entrega_versao', titulo: 'Entrega da versão 3', venceEm: '2030-11-22T02:59:00.000Z', situacao: 'pendente', prorrogado: false }],
    movimentacoes: [{ tipo: 'parecer', texto: 'Renato Vasques publicou o parecer da versão 2', em: '2026-11-15T20:40:00.000Z' }],
    campanha: null, projetos: null, indisponivel: [] };

async function setup({ hold = false, funcao = 'aluno', resposta = { status: 200, body: { data: { perfil: { nome: 'Lívia', funcao: 'aluno' }, tipo: 'aluno', resumo: PROJETO } } } } = {}) {
    const ids = ['access-grid', 'welcome', 'error', 'inicio-cabecalho', 'aluno-inicio'];
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    nodes['aluno-inicio'].hidden = true;
    const state = { requests: [], resposta, wait: hold ? new Promise(() => {}) : null };
    const document = new Element();
    document.visibilityState = 'visible';
    document.getElementById = id => nodes[id];
    document.createElement = tag => new Element(tag);
    document.createElementNS = (_ns, tag) => new Element(tag);
    const session = { access_token: 'one', user: { id: 'student' } };
    const cliente = { auth: { async getSession() { return { data: { session } }; }, onAuthStateChange() {} } };
    const window = { location: { origin: 'http://local.test' }, addEventListener() {}, setInterval() {},
        SgtcaNotifications: { async start() {} },
        metis: { pronto: Promise.resolve({ perfil: { nome: 'Lívia Antunes', funcao }, menu: [], itens: [] }), cliente } };
    const context = vm.createContext({ window, document, fetch: async (url, options) => {
        state.requests.push([url, options?.headers?.Authorization]);
        if (state.wait) await state.wait;
        const r = state.resposta;
        return { ok: r.status === 200, status: r.status, json: async () => r.body };
    } });
    vm.runInContext(script, context);
    await settle();
    return { nodes, state, raiz: nodes['aluno-inicio'] };
}

test('aluno: esqueleto enquanto carrega, depois a tela do protótipo alimentada por /api/me/resumo', async () => {
    const app = await setup();
    assert.deepEqual(app.state.requests, [['http://local.test/api/me/resumo', 'Bearer one']], 'uma consulta, com o token da sessão; nenhum id no endereço');
    assert.equal(app.nodes['access-grid'].hidden, true);
    assert.equal(app.nodes['inicio-cabecalho'].hidden, true);
    assert.equal(app.raiz.hidden, false);
    const h1 = all(app.raiz, n => n.tag === 'h1')[0];
    assert.equal(h1.textContent, 'Seu TCA está na produção');
    assert.match(text(app.raiz), /A memória da ferrovia · orientação de Renato Vasques/);
    const primarios = all(app.raiz, n => /btn--primary/.test(n.className));
    assert.equal(primarios.length, 1, 'um único botão primário');
    assert.equal(primarios[0].href, '/project');
    assert.match(text(primarios[0]), /Enviar a versão 3/);
    const ol = all(app.raiz, n => n.tag === 'ol')[0];
    assert.equal(ol.className, 'trilha');
    assert.equal(ol.attributes['aria-label'], 'Etapas do seu trabalho');
    assert.equal(ol.children.length, 6);
    const atual = ol.children[2];
    assert.equal(atual.className, 'trilha__step is-current');
    assert.equal(atual.attributes['aria-current'], 'step');
    assert.match(text(atual), /Produção.*Versão 3 até 21 nov.*, etapa atual/, 'a etapa atual é dita em texto');
    assert.match(text(ol.children[0]), /, concluída/);
    assert.match(text(ol.children[5]), /, a fazer/);
    assert.equal(ol.attributes['data-enter'], undefined);
    assert.equal(ol.attributes['data-passa'], undefined);
    const links = all(app.raiz, n => n.tag === 'a').map(n => n.href);
    assert.ok(links.includes('/review?version=55555555-5555-4555-8555-555555555552'));
    assert.ok(!links.some(h => /evil/.test(h)), 'destino fora da lista fechada não vira link');
    assert.match(text(app.raiz), /Entrega em \d+ dias/);
    assert.match(text(app.raiz), /Escrever para Renato/);
    assert.equal(all(app.raiz, n => /callout/.test(n.className)).length, 0);
});

test('carregando: esqueleto com status para leitor de tela antes da resposta', async () => {
    const a = await setup({ hold: true });
    assert.equal(a.raiz.attributes['aria-busy'], 'true');
    assert.equal(all(a.raiz, n => n.className === 'skel').length > 0, true);
    assert.match(text(all(a.raiz, n => n.attributes.role === 'status')[0]), /Carregando o seu início/);
    assert.equal(all(a.raiz, n => n.tag === 'h1').length, 0);
});

test('erro parcial: Trilha continua e um aviso diz o que não carregou', async () => {
    const resumo = { ...PROJETO, prazos: null, indisponivel: ['prazos'] };
    const app = await setup({ resposta: { status: 200, body: { data: { tipo: 'aluno', resumo } } } });
    const avisos = all(app.raiz, n => /callout/.test(n.className));
    assert.equal(avisos.length, 1);
    assert.match(text(avisos[0]), /prazos/);
    assert.match(text(app.raiz), /Não foi possível consultar os prazos agora/);
    assert.equal(all(app.raiz, n => n.tag === 'ol')[0].children.length, 6);
});

test('erro total: estado vazio com "Tentar de novo", que consulta de novo e mostra a tela', async () => {
    const app = await setup({ resposta: { status: 503, body: { error: 'x' } } });
    const alerta = all(app.raiz, n => n.attributes.role === 'alert')[0];
    assert.match(text(alerta), /Não foi possível carregar o seu início/);
    const botao = all(app.raiz, n => n.attributes.id === 'inicio-tentar')[0];
    app.state.resposta = { status: 200, body: { data: { tipo: 'aluno', resumo: PROJETO } } };
    botao.listeners.click();
    await settle();
    assert.equal(app.state.requests.length, 2);
    assert.equal(all(app.raiz, n => n.tag === 'h1')[0].textContent, 'Seu TCA está na produção');
    const muitas = await setup({ resposta: { status: 429, body: {} } });
    assert.match(text(muitas.raiz), /Aguarde um minuto/);
});

test('sem projeto: convite para a inscrição quando há campanha; explicação sem botão quando não há', async () => {
    const trilha = { atual: 'inscricao', etapas: PROJETO.trilha.etapas.map((e, i) => ({ ...e, estado: i === 0 ? 'atual' : 'futura' })) };
    const com = await setup({ resposta: { status: 200, body: { data: { tipo: 'aluno', resumo: { situacao: 'sem-projeto', trilha,
        proximaAcao: { rotulo: 'Escolher o orientador', destino: '/campaigns' }, campanha: { nome: 'TCA 2027', estado: 'aberta', encerraEm: '2030-11-30T12:00:00Z' },
        prazos: [], movimentacoes: [], pendencias: [], indisponivel: [] } } } } });
    assert.equal(all(com.raiz, n => n.tag === 'h1')[0].textContent, 'Hora de escolher o orientador');
    assert.equal(all(com.raiz, n => /btn--primary/.test(n.className))[0].href, '/campaigns');
    assert.match(text(com.raiz), /TCA 2027: inscrições até 30 nov/);
    const sem = await setup({ resposta: { status: 200, body: { data: { tipo: 'aluno', resumo: { situacao: 'sem-projeto', trilha, proximaAcao: null, campanha: null, indisponivel: [] } } } } });
    assert.equal(all(sem.raiz, n => /btn--primary/.test(n.className)).length, 0);
    assert.match(text(sem.raiz), /Quando a coordenação abrir as inscrições/);
});

test('vários trabalhos: lista com Trilha em miniatura e nome da etapa; destino malicioso some', async () => {
    const app = await setup({ resposta: { status: 200, body: { data: { tipo: 'aluno', resumo: { situacao: 'varios-projetos', indisponivel: [], projetos: [
        { tema: 'Trabalho A', orientador: 'Renato', etapa: 'producao', etapaNome: 'Produção', destino: '/project?project=22222222-2222-4222-8222-222222222222' },
        { tema: 'Forjado', etapa: 'tema', etapaNome: 'Tema', destino: 'javascript:alert(1)' }] } } } } });
    const itens = all(app.raiz, n => n.tag === 'a' && n.className === 'list__item');
    assert.equal(itens.length, 1);
    const mini = all(itens[0], n => n.className === 'trilha--mini')[0];
    assert.deepEqual(mini.children.map(i => i.className), ['d', 'd', 'c', '', '', '']);
    assert.match(text(itens[0]), /Etapa: Produção/);
    assert.equal(all(app.raiz, n => /btn--primary/.test(n.className)).length, 0);
});

// Professor (orientador) tem Início próprio desde a F1-H: ver tests/home-orientador-ui.test.js.
test('outros perfis: não consulta /api/me/resumo e mantém a lista de áreas', async () => {
    const app = await setup({ funcao: 'admin' });
    assert.deepEqual(app.state.requests, []);
    assert.equal(app.nodes['access-grid'].hidden, undefined);
    assert.equal(app.raiz.hidden, true);
});
