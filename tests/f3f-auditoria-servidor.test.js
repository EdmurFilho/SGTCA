'use strict';
// F3-F: frases da auditoria (cobertura dos códigos das migrações), filtros salvos e estado do sistema.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { frase, FRASES } = require('../public/audit-phrases.js');

// Códigos de evento vêm das migrações: argumento de sgtca._registrar_evento(...) e INSERT em eventos_auditoria.
function codigosDasMigracoes() {
    const achados = new Set();
    for (const nome of fs.readdirSync('database/migrations').filter(n => n.endsWith('.sql'))) {
        const sql = fs.readFileSync(`database/migrations/${nome}`, 'utf8');
        for (const m of sql.matchAll(/(_registrar_evento\s*\(|INSERT INTO (?:sgtca|public)\.eventos_auditoria)([^;]*?);/gis)) {
            for (const c of m[2].matchAll(/'([a-z_]+\.[a-z_0-9.]+)'/g)) achados.add(c[1]);
        }
    }
    // Não são eventos: nomes de tabela, permissões consultadas e prefixos que a migração completa com o sufixo.
    const naoEventos = c => /^(public|sgtca)\./.test(c) || ['campanhas.gerenciar', 'repositorio.catalogo.gerenciar'].includes(c) || c.endsWith('_');
    return [...achados].filter(c => !naoEventos(c));
}
const DINAMICOS = ['acervo.autorizacao_concedida', 'acervo.autorizacao_negada', 'comentario.rascunho', 'comentario.publicar', 'comentario.responder',
    'comentario.resolver', 'comentario.reabrir', 'documento.preparacao_confirmar', 'documento.preparacao_descartar', 'banca.ausencia_membro_registrar',
    'banca.ausencia_membro_cancelar', 'banca.resultado_liberar_aluno', 'banca.resultado_ocultar_aluno', 'banca.resultado_registrar_reprovacao',
    'banca.resultado_registrar_revogacao', 'banca.resultado_cancelar_situacao'];

test('todo código de evento das migrações tem frase própria (e os montados por concatenação também)', () => {
    const codigos = codigosDasMigracoes();
    assert.ok(codigos.length > 100, `esperava mais de 100 códigos, achou ${codigos.length}`);
    const sem = [...new Set([...codigos, ...DINAMICOS])].filter(c => !Object.hasOwn(FRASES, c));
    assert.deepEqual(sem, [], `sem frase: ${sem.join(', ')}`);
    for (const c of Object.keys(FRASES)) {
        const r = frase({ acao: c, ator_tipo: 'usuario', ator: 'Ana', metadados: {} });
        assert.equal(r.generica, false, c); assert.match(r.frase, /^Ana [a-zà-ú].*\.$/, c);
    }
});

test('frases: sujeito, metadados seguros e nunca texto livre nem identificador', () => {
    const base = { ator_tipo: 'usuario', ator: 'Helena', id_recurso: '123e4567-e89b-42d3-a456-426614174000' };
    assert.equal(frase({ ...base, acao: 'conta.criada', metadados: { tipo: 'aluno' } }).frase, 'Helena criou uma conta de aluno.');
    assert.equal(frase({ ...base, acao: 'prazo.prorrogado', metadados: { projetos: 1 } }).frase, 'Helena prorrogou um prazo para 1 trabalho.');
    assert.equal(frase({ ...base, acao: 'prazo.prorrogado', metadados: { projetos: 12 } }).frase, 'Helena prorrogou um prazo para 12 trabalhos.');
    assert.equal(frase({ acao: 'lembrete_inscricao.enviado', ator_tipo: 'sistema', ator: 'job', metadados: { destinatarios: 3 } }).frase, 'O sistema enviou o lembrete de inscrição a 3 alunos.');
    assert.match(frase({ ...base, acao: 'projetos.exportados', metadados: { formato: 'xlsx', quantidade: 40 } }).frase, /em Excel \(40 trabalhos\)/);
    const hostil = { motivo: 'SEGREDO-MOTIVO', justificativa: 'SEGREDO-J', comentario: 'SEGREDO-C', texto: 'SEGREDO-T', senha: 'SEGREDO-S', parecer: 'SEGREDO-P',
        id_projeto: '123e4567-e89b-42d3-a456-426614174000', usuario: '123e4567-e89b-42d3-a456-426614174001', tipo: 'aluno', quantidade: 2, itens_retirados: 2, formato: 'csv', posicao: 'terceiro' };
    for (const acao of Object.keys(FRASES)) {
        const f = frase({ ...base, acao, metadados: hostil }).frase;
        assert.doesNotMatch(f, /SEGREDO|123e4567/, acao);
    }
    assert.equal(frase({ ...base, acao: 'conta.criada', metadados: { tipo: '<b>x</b>' } }).frase.includes('<b>'), true, 'texto literal: quem escreve na tela usa textContent');
});

test('frases: código sem frase própria vira formato genérico legível; entrada estranha não lança', () => {
    const g = frase({ acao: 'novidade.coisa_nova_feita', ator_tipo: 'usuario', ator: 'Ana', metadados: { motivo: 'SEGREDO' } });
    assert.equal(g.generica, true); assert.equal(g.frase, 'Ana registrou um evento de Novidade (coisa nova feita).'); assert.doesNotMatch(g.frase, /SEGREDO/);
    assert.equal(frase({ acao: 'projeto.versao_final_confirmada', ator_tipo: 'usuario', ator: 'Ana', metadados: null }).generica, false);
    assert.match(frase({}).frase, /^O sistema registrou um evento sem descrição\.$/);
    assert.match(frase({ acao: 'x<script>.y', ator_tipo: 'usuario', ator: '' }).frase, /^Uma pessoa registrou um evento de/);
    assert.doesNotMatch(frase({ acao: 'x<script>.y' }).frase, /[<>]/);
    assert.equal(frase({ acao: 'toString', ator_tipo: 'usuario', ator: 'A' }).generica, true);
});

// ───────── tela de auditoria: frases e filtros salvos ─────────
class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; this.attrs = {}; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
}
const text = n => [n.textContent, ...n.children.map(text)].join(' ');
const ids = ['au-error', 'au-status', 'au-form', 'au-de', 'au-ate', 'au-acao', 'au-email', 'au-id', 'au-req', 'au-submit', 'au-export', 'au-export-xlsx', 'au-rows', 'au-more',
    'au-salvos', 'au-nome-filtro', 'au-salvar-filtro', 'au-apagar-filtro'];
function auditoria({ store, eventos = [], user = 'gestor' } = {}) {
    const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
    const calls = [];
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 't', user: { id: user } } } }) } };
    const window = { location: { href: '/audit' }, metis: { pronto: Promise.resolve({ semAcesso: false }), cliente: client } };
    if (store !== null) window.localStorage = store || memoria();
    vm.runInNewContext(fs.readFileSync('public/audit-phrases.js', 'utf8'), { window });
    vm.runInNewContext(fs.readFileSync('public/audit.js', 'utf8'), { window, document: { getElementById: id => nodes[id], createElement: tag => new Element(tag), body: new Element('body') },
        fetch: async (url, o = {}) => { calls.push({ url, ...o }); return { ok: true, status: 200, json: async () => ({ data: { eventos, proximo_cursor: null } }) }; },
        Intl, Date, URLSearchParams, URL, setTimeout, Blob: class {} });
    return { nodes, calls, window, ready: window.sgtcaAuditReady };
}
function memoria() { const d = new Map(); return { d, getItem: k => (d.has(k) ? d.get(k) : null), setItem: (k, v) => d.set(k, String(v)), removeItem: k => d.delete(k) }; }

test('auditoria: o evento aparece como frase, com o código e os metadados em Detalhes técnicos', async () => {
    const app = auditoria({ eventos: [{ ocorrido_em: '2026-11-10T12:00:00Z', acao: 'conta.criada', ator_tipo: 'usuario', ator: 'Gestora', ator_email: 'g@example.test', recurso: 'usuario', id_recurso: null, request_id: 'r1', metadados: { tipo: 'aluno' } },
        { ocorrido_em: '2026-11-10T12:01:00Z', acao: 'novo.evento_x', ator_tipo: 'sistema', ator: 'rotina', recurso: 'x', id_recurso: null, request_id: null, metadados: {} }] });
    await app.ready; await app.nodes['au-form'].emit('submit');
    const [a, b] = app.nodes['au-rows'].children;
    assert.match(text(a.children[1]), /Gestora criou uma conta de aluno\./);
    assert.doesNotMatch(text(a.children[1]), /conta\.criada/);
    assert.match(text(a.children[3]), /Detalhes técnicos[\s\S]*Código do evento: conta\.criada[\s\S]*requisição r1/);
    assert.match(text(b.children[1]), /O sistema registrou um evento de Novo \(evento x\)\./);
    assert.match(text(b.children[1]), /Sem descrição própria/);
});

test('filtros salvos: guarda só nome, área e dias na chave da conta; aplica e apaga', async () => {
    const store = memoria(); const app = auditoria({ store });
    await app.ready;
    assert.equal(app.nodes['au-salvos'].children.length, 1);
    app.nodes['au-acao'].value = 'conta.'; app.nodes['au-email'].value = 'alguem@example.test'; app.nodes['au-de'].value = '2026-11-01'; app.nodes['au-ate'].value = '2026-11-20';
    app.nodes['au-nome-filtro'].value = '  Contas   do mês ';
    app.nodes['au-salvar-filtro'].emit('click');
    assert.equal(app.nodes['au-error'].textContent, '');
    const chave = [...store.d.keys()]; assert.deepEqual(chave, ['metis.auditoria.filtros.v1.gestor']);
    assert.deepEqual(JSON.parse(store.d.get(chave[0])), [{ nome: 'Contas do mês', acao: 'conta.', dias: 30 }]);
    assert.doesNotMatch(store.d.get(chave[0]), /alguem|2026-11/);
    assert.equal(app.nodes['au-salvos'].value, 'Contas do mês'); assert.equal(app.nodes['au-apagar-filtro'].disabled, false);
    app.nodes['au-acao'].value = ''; app.nodes['au-salvos'].value = 'Contas do mês'; app.nodes['au-salvos'].emit('change');
    assert.equal(app.nodes['au-acao'].value, 'conta.'); assert.match(app.nodes['au-de'].value, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(app.calls.length, 0, 'aplicar um filtro não consulta nem registra auditoria');
    app.nodes['au-apagar-filtro'].emit('click');
    assert.deepEqual(JSON.parse(store.d.get(chave[0])), []); assert.equal(app.nodes['au-salvos'].children.length, 1);
});

test('filtros salvos: por conta, com limites e sem armazenamento explica', async () => {
    const store = memoria(); store.setItem('metis.auditoria.filtros.v1.outra', JSON.stringify([{ nome: 'Dela', acao: '', dias: 7 }]));
    const app = auditoria({ store }); await app.ready;
    assert.equal(app.nodes['au-salvos'].children.length, 1, 'não lê os filtros de outra conta');
    app.nodes['au-nome-filtro'].value = ''; app.nodes['au-salvar-filtro'].emit('click');
    assert.match(app.nodes['au-error'].textContent, /Dê um nome/);
    app.nodes['au-nome-filtro'].value = 'x'.repeat(41); app.nodes['au-salvar-filtro'].emit('click');
    assert.match(app.nodes['au-error'].textContent, /até 40/);
    for (let i = 0; i < 20; i++) { app.nodes['au-nome-filtro'].value = `f${i}`; app.nodes['au-salvar-filtro'].emit('click'); }
    app.nodes['au-nome-filtro'].value = 'um a mais'; app.nodes['au-salvar-filtro'].emit('click');
    assert.match(app.nodes['au-error'].textContent, /20 filtros/);
    store.setItem('metis.auditoria.filtros.v1.gestor', '{quebrado');
    const corrompido = auditoria({ store }); await corrompido.ready; assert.equal(corrompido.nodes['au-salvos'].children.length, 1);
    const sem = auditoria({ store: null }); await sem.ready;
    sem.nodes['au-nome-filtro'].value = 'A'; sem.nodes['au-salvar-filtro'].emit('click');
    assert.match(sem.nodes['au-error'].textContent, /não permite guardar filtros/);
    const falha = auditoria({ store: { getItem: () => null, setItem() { throw new Error('cheio'); } } }); await falha.ready;
    falha.nodes['au-nome-filtro'].value = 'A'; falha.nodes['au-salvar-filtro'].emit('click');
    assert.equal(falha.nodes['au-salvos'].children.length, 1, 'falha ao gravar não deixa o filtro só na memória');
});

test('auditoria.html: filtros salvos, frases e script na ordem certa', () => {
    const html = fs.readFileSync('auditoria.html', 'utf8');
    for (const id of ['au-salvos', 'au-nome-filtro', 'au-salvar-filtro', 'au-apagar-filtro']) assert.match(html, new RegExp(`id="${id}"`));
    assert.ok(html.indexOf('/assets/audit-phrases.js') > 0 && html.indexOf('/assets/audit-phrases.js') < html.indexOf('/assets/audit.js'));
    assert.match(html, /<th scope="col">O que aconteceu<\/th>/);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)|\son[a-z]+=|https?:\/\//);
});

// ───────── tela Servidor: estado do sistema ─────────
function servidor(handler) {
    const nodes = Object.fromEntries(['sv-estado', 'sv-atualizar', 'sv-resumo', 'sv-saude', 'sv-versao', 'sv-verificado'].map(id => [id, new Element()]));
    const calls = [];
    const window = { addEventListener() {} };
    vm.runInNewContext(fs.readFileSync('public/server-state.js', 'utf8'), { window, document: { getElementById: id => nodes[id], createElement: tag => new Element(tag), hidden: false },
        fetch: async (url, o) => { calls.push(url); return handler(url, o); }, Intl, Date, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}, AbortController });
    return { nodes, calls, ready: window.sgtcaServerStateReady };
}
test('servidor: mostra só /health e /version; sem resposta e indisponível são ditos com clareza', async () => {
    const ok = servidor(url => ({ ok: true, status: 200, json: async () => (url === '/health' ? { status: 'ok' } : { version: 'abcdef0123456789abcdef0123456789abcdef01' }) }));
    await ok.ready;
    assert.deepEqual(ok.calls, ['/health', '/version']);
    assert.match(text(ok.nodes['sv-saude']), /Funcionando/); assert.equal(ok.nodes['sv-versao'].textContent, 'abcdef012345');
    const fora = servidor(url => (url === '/health' ? { ok: false, status: 503, json: async () => ({ status: 'indisponivel' }) } : { ok: true, status: 200, json: async () => ({ version: 'desconhecida' }) }));
    await fora.ready;
    assert.match(text(fora.nodes['sv-saude']), /Indisponível/); assert.equal(fora.nodes['sv-versao'].textContent, 'Não informada');
    const mudo = servidor(() => { throw new Error('rede'); });
    await mudo.ready;
    assert.match(text(mudo.nodes['sv-saude']), /Sem resposta/); assert.match(mudo.nodes['sv-resumo'].textContent, /não respondeu/);
    assert.equal(mudo.nodes['sv-atualizar'].disabled, false);
});
test('painel.html: card de estado do sistema, sem segredo nem variável de ambiente', () => {
    const html = fs.readFileSync('painel.html', 'utf8');
    for (const id of ['sv-estado', 'sv-atualizar', 'sv-resumo', 'sv-saude', 'sv-versao', 'sv-verificado']) assert.match(html, new RegExp(`id="${id}"`));
    assert.ok(html.indexOf('/assets/server-state.js') > html.indexOf('/assets/panel.js'));
    const js = fs.readFileSync('public/server-state.js', 'utf8');
    assert.doesNotMatch(js, /process\.env|localStorage|\/api\//);
});
