'use strict';
// F2-D: Início da coordenação (public/visao-geral.js + public/home.js, DOM falso no padrão de home-orientador-ui.test.js).
// Confere: quem entra na visão geral, a única consulta, a manchete e as barras, o radar (com a lista que abre e fecha),
// os links (só destinos fixos), a troca de campanha, o estado vazio, a volta ao modo do perfil quando o servidor nega
// e o erro total.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const home = readFileSync(path.join(__dirname, '../public/home.js'), 'utf8');
const visao = readFileSync(path.join(__dirname, '../public/visao-geral.js'), 'utf8');

class Element {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.textContent = ''; this.className = ''; this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } }; }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.children.push(child); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; if (key === 'class') this.className = value; }
    getAttribute(key) { return Object.hasOwn(this.attributes, key) ? this.attributes[key] : null; }
    removeAttribute(key) { delete this.attributes[key]; }
    addEventListener(key, handler) { this.listeners[key] = handler; }
}
const all = (node, pred, out = []) => { if (node && typeof node === 'object') { if (pred(node)) out.push(node); for (const c of node.children || []) all(c, pred, out); } return out; };
const text = node => typeof node === 'string' ? node : [node.textContent, ...(node.children || []).map(text)].join('');
async function settle() { for (let i = 0; i < 16; i++) await new Promise(setImmediate); }

const C1 = '33333333-3333-4333-8333-333333333301', C2 = '33333333-3333-4333-8333-333333333302';
const em = (dias, hora = 0) => new Date(Date.now() + dias * 86400000 + hora * 3600000).toISOString();
const VISAO = {
    campanha: { id: C1, nome: 'Campanha TCA 2026', estado: 'encerrada', encerra_em: '2026-03-15T23:00:00Z' },
    campanhas: [{ id: C1, nome: 'Campanha TCA 2026', estado: 'encerrada' }, { id: C2, nome: 'Campanha TCA 2025', estado: 'encerrada' }, { id: 'forjada', nome: 'x' }],
    gerado_em: '2026-11-18T11:40:00Z', dias_sem_envio: 14, acesso: { bancas: true, prazos: true },
    etapas: { inscricao: 0, tema: 4, producao: 61, banca: 15, resultado: 6, acervo: 0, banca_com_data: 9, total: 86 },
    atencao: {
        sem_envio: { n: 7, nomes: ['Heitor Sampaio', 'Davi Nogueira', 'Íris Cavalcanti', 'Lucas Andrade', 'Marina Teles', 'Noah Ferreira', 'Olívia Rangel'] },
        bancas_incompletas: { n: 3, nomes: ['Bianca Rezende'], sem_data: 2, proxima_em: '2030-11-19T12:00:00Z', proxima_aluno: 'Bianca Rezende' },
        entregas_48h: { n: 0, nomes: [] },
        atrasados: { n: 2, nomes: ['Yasmin Prado', 'Tales Moreira'] },
    },
    bancas_semana: { n: 5, itens: [
        { aluno: 'Heitor Sampaio', orientador: 'Otávio Siqueira', inicio: em(1), local: 'Sala 12', estado: 'pronta' },
        { aluno: 'Bianca Rezende', orientador: 'Helena Brandão', inicio: em(2), local: 'Lab. 2', estado: 'falta_avaliador' },
        { aluno: 'Yasmin Prado', orientador: 'Renato Vasques', inicio: em(3), local: 'Auditório', estado: 'sem_versao_final' },
        { aluno: 'Forjado', inicio: 'não é data', estado: 'pronta' } ] },
    orientadores: { n: 11, pareceres: 6, devolucao: { dias: 3.8, versoes: 42 }, itens: [
        { nome: 'Darlene Couto', area: 'Língua Portuguesa', vagas: 10, ocupadas: 8, pareceres: 5, parecer_mais_antigo_em: em(-12), devolucao_dias: 6.4 },
        { nome: 'Helena Brandão', area: 'Biologia', vagas: 10, ocupadas: 10, pareceres: 1, parecer_mais_antigo_em: em(-1), devolucao_dias: 1.8 },
        { nome: 'Otávio Siqueira', area: 'Matemática', vagas: 8, ocupadas: 6, pareceres: 0, parecer_mais_antigo_em: null, devolucao_dias: null } ] },
    prazos: [{ titulo: 'Entrega da versão 3', tipo: 'entrega_versao', vence_em: '2030-11-22T02:59:00Z', pendentes: 61 },
        { titulo: 'Semana de bancas', tipo: 'informativo', vence_em: '2030-12-07T12:00:00Z', pendentes: null }],
};
const ok = data => ({ status: 200, body: { data } });
const ITENS_COORD = [{ id: 'campaign-administration', label: 'Administração de campanhas', href: '/campaign-admin', description: 'x' }];

async function setup({ funcao = 'professor', itens = ITENS_COORD, respostas = {}, carregaVisao = true, hold = false } = {}) {
    const ids = ['access-grid', 'welcome', 'error', 'inicio-cabecalho', 'aluno-inicio', 'orientador-inicio', 'coordenacao-inicio'];
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    for (const id of ['aluno-inicio', 'orientador-inicio', 'coordenacao-inicio']) nodes[id].hidden = true;
    const state = { requests: [], respostas: { visao: ok(VISAO), resumo: { status: 200, body: { data: { perfil: { funcao }, tipo: funcao, resumo: { situacao: 'sem-orientandos' } } } }, ...respostas } };
    const document = new Element();
    document.visibilityState = 'visible';
    document.getElementById = id => nodes[id];
    document.createElement = tag => new Element(tag);
    document.createElementNS = (_ns, tag) => new Element(tag);
    const session = { access_token: 'one', user: { id: 'coord' } };
    const cliente = { auth: { async getSession() { return { data: { session } }; }, onAuthStateChange() {} } };
    const window = { location: { origin: 'http://local.test' }, addEventListener() {}, setInterval() {},
        SgtcaNotifications: { async start() {} },
        metis: { pronto: Promise.resolve({ perfil: { nome: 'Coordenação Fictícia', funcao }, menu: [], itens }), cliente } };
    const context = vm.createContext({ window, document, fetch: async (url, options) => {
        state.requests.push([url, options?.headers?.Authorization]);
        if (hold) await new Promise(() => {});
        const r = /visao-geral/.test(url) ? state.respostas.visao : state.respostas.resumo;
        const resposta = typeof r === 'function' ? r(url) : r;
        return { ok: resposta.status === 200, status: resposta.status, json: async () => resposta.body };
    } });
    if (carregaVisao) vm.runInContext(visao, context);
    vm.runInContext(home, context);
    await settle();
    return { nodes, state, raiz: nodes['coordenacao-inicio'] };
}

test('coordenação: uma consulta; manchete pela etapa da maioria; barras com --n/--max e etapa atual anunciada', async () => {
    const app = await setup();
    assert.deepEqual(app.state.requests, [['http://local.test/api/coordenacao/visao-geral', 'Bearer one']], 'uma consulta, só o token');
    assert.equal(app.raiz.hidden, false);
    for (const id of ['access-grid', 'inicio-cabecalho', 'aluno-inicio', 'orientador-inicio']) assert.equal(app.nodes[id].hidden, true, id);
    assert.equal(all(app.raiz, n => n.tag === 'h1')[0].textContent, '61 dos 86 trabalhos estão na produção');
    assert.match(text(app.raiz), /Campanha TCA 2026 · 21 trabalhos já seguiram para a banca/);
    const bars = all(app.raiz, n => n.className === 'bars')[0];
    assert.equal(bars.style.props['--max'], '61');
    assert.match(bars.attributes['aria-label'], /por etapa/);
    const cols = all(bars, n => /bars__col/.test(n.className));
    assert.deepEqual(cols.map(c => c.style.props['--n']), ['0', '4', '61', '15', '6', '0']);
    assert.equal(cols[2].attributes['aria-current'], 'step'); assert.match(cols[2].className, /is-here/);
    assert.match(cols[0].className, /is-zero/);
    assert.match(text(cols[0]), /Inscrição.*Encerrada em 15 mar/);
    assert.match(text(cols[2]), /Produção.*71% da campanha/);
    assert.match(text(cols[3]), /Banca.*9 já com data/);
    const primarios = all(app.raiz, n => /btn--primary/.test(n.className));
    assert.equal(primarios.length, 1, 'um único botão primário');
    assert.equal(primarios[0].href, '/board-admin'); assert.match(text(primarios[0]), /Marcar bancas/);
});

test('radar: só itens com contagem; nomes resumidos; lista que abre e fecha; chips com palavra; links fixos', async () => {
    const app = await setup();
    const radar = all(app.raiz, n => n.attributes?.id === 'vg-radar')[0];
    const linhas = all(radar, n => n.className === 'attn');
    assert.equal(linhas.length, 3, 'entregas em 48 h com zero não aparece');
    assert.match(text(linhas[0]), /^7Alunos sem envio há mais de 14 diasHeitor Sampaio, Davi Nogueira, Íris Cavalcanti e mais 4UrgenteVer os 7$/);
    assert.match(text(linhas[1]), /3Bancas sem os três avaliadoresA de Bianca Rezende é terça, 19 nov, às 9hUrgenteCompletar bancas/);
    assert.match(text(linhas[2]), /2Entregas atrasadasYasmin Prado e Tales MoreiraAguarda vocêProrrogar ou cobrar/);
    const botao = all(linhas[0], n => n.tag === 'button')[0];
    const lista = all(radar, n => n.attributes?.id === botao.attributes['aria-controls'])[0];
    assert.equal(lista.tag, 'ul'); assert.equal(lista.attributes.hidden, '');
    assert.equal(lista.children.length, 7);
    botao.listeners.click();
    assert.equal(botao.attributes['aria-expanded'], 'true'); assert.equal(lista.hidden, false); assert.equal(botao.textContent, 'Recolher');
    botao.listeners.click();
    assert.equal(botao.attributes['aria-expanded'], 'false'); assert.equal(lista.hidden, true);
    assert.match(text(radar), /Atualizado às 8h40/);
    const links = all(app.raiz, n => n.tag === 'a').map(n => n.href);
    assert.ok(links.every(h => ['/board-admin', '/deadline-admin', '/orientadores', '/campaign-admin', '/reports'].includes(h)), links.join(' '));
});

test('prazos, bancas da semana e orientadores: datas em Brasília, estados em palavra, vagas e pareceres', async () => {
    const app = await setup();
    const t = text(app.raiz);
    assert.match(t, /21novEntrega da versão 3Quinta, até 23h59 · faltam 61 trabalhos/);
    assert.match(t, /7dezSemana de bancasSábado, 9h/);
    const bancas = all(app.raiz, n => /vg-bancas/.test(n.className))[0];
    const linhas = all(bancas, n => n.tag === 'tr' && all(n, c => c.tag === 'td').length > 0);
    assert.equal(linhas.length, 3, 'data inválida não vira linha');
    assert.deepEqual(linhas.map(l => all(l, c => /chip/.test(c.className))[0].textContent), ['Pronta', 'Falta avaliador', 'Sem versão final']);
    assert.match(text(linhas[0]), /Heitor Sampaio.*com Otávio Siqueira.*Sala 12/);
    assert.match(t, /Mais 1 banca nesta semana/);
    const orient = all(app.raiz, n => /vg-orient/.test(n.className))[0];
    const ol = all(orient, n => n.tag === 'tr' && all(n, c => c.tag === 'td').length > 0);
    assert.match(text(ol[0]), /Darlene Couto.*Língua Portuguesa.*8 de 10.*5.*6,4 dias/);
    assert.equal(all(ol[0], n => /chip--warn/.test(n.className)).length, 1, 'parecer esperando há mais de 7 dias');
    assert.equal(all(ol[1], n => /meter--warn/.test(n.className)).length, 1, 'vagas esgotadas');
    assert.equal(all(ol[1], n => n.attributes?.role === 'img')[0].attributes['aria-label'], '10 de 10 vagas ocupadas');
    assert.match(text(ol[1]), /1,8 dia$/);
    assert.match(text(ol[2]), /—$/);
    assert.match(t, /Ver os 11/);
    // F4-H: a regra em uma frase e a média da campanha no rodapé; a coluna Devolução não tem cor (só "Pareceres" e
    // "Vagas" têm chip/medidor, e a tabela não é ordenada pela devolução).
    const card = all(app.raiz, n => n.attributes?.['aria-labelledby'] === 'vg-orientadores')[0];
    const rodape = all(card, n => n.className === 'card__foot')[0];
    assert.match(text(rodape), /Devolução: média de dias corridos entre o envio de cada versão e a publicação do parecer, nesta campanha; versões ainda sem parecer não entram\./);
    assert.match(text(rodape), /Média da campanha: 3,8 dias, em 42 versões\./);
    assert.doesNotMatch(text(card), /4 semanas/);
    for (const linha of ol) {
        const celula = all(linha, n => n.attributes?.['data-label'] === 'Devolução')[0];
        assert.equal(all(celula, n => /chip|warn|danger/.test(n.className || '')).length, 0, 'devolução sem cor');
    }
    const semMedia = await setup({ respostas: { visao: ok({ ...VISAO, orientadores: { ...VISAO.orientadores, devolucao: { dias: null, versoes: 0 } } }) } });
    assert.equal(all(semMedia.raiz, n => n.attributes?.id === 'vg-devolucao-campanha').length, 0, 'sem versões, sem média');
});

test('troca de campanha: só ids listados pelo servidor; nova consulta com ?campanha=', async () => {
    const app = await setup({ respostas: { visao: url => ok(/campanha=/.test(url) ? { ...VISAO, campanha: { ...VISAO.campanha, id: C2, nome: 'Campanha TCA 2025' } } : VISAO) } });
    const select = all(app.raiz, n => n.tag === 'select')[0];
    assert.deepEqual(select.children.map(o => o.attributes.value), [C1, C2], 'id forjado fica fora');
    select.value = 'forjada'; select.listeners.change(); await settle();
    assert.equal(app.state.requests.length, 1, 'valor fora do formato não consulta');
    select.value = C2; select.listeners.change(); await settle();
    assert.equal(app.state.requests.at(-1)[0], `http://local.test/api/coordenacao/visao-geral?campanha=${C2}`);
    assert.match(text(app.raiz), /Campanha TCA 2025/);
    all(app.raiz, n => n.attributes?.id === 'vg-atualizar')[0].listeners.click(); await settle();
    assert.equal(app.state.requests.at(-1)[0], `http://local.test/api/coordenacao/visao-geral?campanha=${C2}`, 'Atualizar mantém a campanha');
});

test('sem campanha em andamento: estado vazio com caminho para as campanhas', async () => {
    const app = await setup({ respostas: { visao: ok({ campanha: null, campanhas: [] }) } });
    assert.match(text(app.raiz), /Nenhuma campanha em andamento/);
    assert.equal(all(app.raiz, n => /btn--primary/.test(n.className))[0].href, '/campaign-admin');
});

test('sem bancas e prazos na permissão: blocos explicam em frase; manchete sem trabalhos', async () => {
    const app = await setup({ respostas: { visao: ok({ ...VISAO, acesso: { bancas: false, prazos: false }, bancas_semana: null, prazos: null,
        etapas: { inscricao: 12, tema: 0, producao: 0, banca: 0, resultado: 0, acervo: 0, banca_com_data: 0, total: 0 },
        campanha: { ...VISAO.campanha, estado: 'aberta' },
        atencao: { sem_envio: { n: 0, nomes: [] }, bancas_incompletas: null, entregas_48h: null, atrasados: null } }) } });
    const t = text(app.raiz);
    assert.equal(all(app.raiz, n => n.tag === 'h1')[0].textContent, 'Nenhum trabalho nesta campanha ainda');
    assert.match(t, /12 alunos ainda sem inscrição/);
    assert.match(t, /Nada pede atenção agora/);
    assert.match(t, /Alertas de bancas e de prazos não aparecem/);
    assert.match(t, /Sua conta não gerencia os prazos desta campanha/);
    assert.match(t, /Sua conta não gerencia as bancas desta campanha/);
    assert.equal(all(app.raiz, n => /btn--primary/.test(n.className))[0].href, '/campaign-admin');
});

test('servidor nega (403): volta ao Início do perfil (orientador) e não insiste', async () => {
    const app = await setup({ respostas: { visao: { status: 403, body: { code: 'SGTCA_ACESSO_NEGADO' } } } });
    assert.deepEqual(app.state.requests.map(r => r[0]), ['http://local.test/api/coordenacao/visao-geral', 'http://local.test/api/me/resumo']);
    assert.equal(app.raiz.hidden, true);
    assert.equal(app.nodes['orientador-inicio'].hidden, false);
});

test('quem não gerencia campanhas (ou sem o script) segue no modo do perfil', async () => {
    const a = await setup({ itens: [{ label: 'Meus orientandos', href: '/teacher', description: 'x' }] });
    assert.deepEqual(a.state.requests.map(r => r[0]), ['http://local.test/api/me/resumo']);
    const b = await setup({ carregaVisao: false });
    assert.deepEqual(b.state.requests.map(r => r[0]), ['http://local.test/api/me/resumo']);
    const c = await setup({ funcao: 'admin', itens: [{ id: 'campaign-administration', enabled: false, label: 'x', description: 'x' }] });
    assert.equal(c.state.requests.length, 0, 'item desabilitado não conta; admin fica na lista de áreas');
});

test('carregando e erro total: esqueleto com status; falha vira mensagem com Tentar de novo', async () => {
    const a = await setup({ hold: true });
    assert.equal(a.raiz.attributes['aria-busy'], 'true');
    assert.match(text(a.raiz), /Carregando a visão geral/);
    const b = await setup({ respostas: { visao: { status: 503, body: {} } } });
    assert.match(text(b.raiz), /Não foi possível carregar o seu início/);
    assert.equal(all(b.raiz, n => n.attributes?.id === 'inicio-tentar').length, 1);
    const c = await setup({ respostas: { visao: { status: 429, body: {} } } });
    assert.match(text(c.raiz), /Muitas consultas em pouco tempo/);
});
