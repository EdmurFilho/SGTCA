'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const accountsScript = fs.readFileSync('public/accounts.js', 'utf8');
const grantsScript = fs.readFileSync('public/access-grants.js', 'utf8');
const id = '123e4567-e89b-42d3-a456-426614174000';
const grantId = '123e4567-e89b-42d3-a456-426614174001';
const turma = { id: '123e4567-e89b-42d3-a456-426614174002', rotulo: '3º A' };

class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; this.attrs = {}; this.dataset = {}; this.className = ''; this.focused = 0; }
    getAttribute(key) { return this.attrs[key]; }
    get options() { return this.children; }
    removeAttribute(key) { delete this.attrs[key]; }
    focus() { this.focused++; }
    append(...items) { this.children.push(...items.map(item => typeof item === 'string' ? Object.assign(new Element('#text'), { textContent: item }) : item)); }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    setAttribute(key, value) { this.attrs[key] = value; if (key === 'value') this.value = value; }
    querySelector() { return null; }
    querySelectorAll(selector) {
        const found = [];
        const walk = node => { for (const child of node.children) { if (selector === 'input[type=checkbox]' && child.tagName === 'input' && child.attrs.type === 'checkbox') found.push(child); walk(child); } };
        walk(this); return found;
    }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
}
function text(node) { return [node.textContent, ...node.children.map(text)].join(' '); }
function find(node, predicate) { if (predicate(node)) return node; for (const child of node.children) { const hit = find(child, predicate); if (hit) return hit; } return null; }
function reply(data, status = 200, extra = {}) { return { ok: status < 400, status, json: async () => ({ data, ...extra }) }; }

function setup(script, handler, extraWindow = {}) {
    const nodes = new Map(), calls = [], listeners = {};
    const getElementById = key => { if (!nodes.has(key)) nodes.set(key, new Element()); return nodes.get(key); };
    const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'staff' } } } }), onAuthStateChange() {} } };
    // contas.html está dentro da moldura: o cliente vem de window.metis (a moldura já buscou /api/config).
    let created = 0;
    const window = { supabase: { createClient: () => { created++; return client; } }, location: { href: '/accounts' }, confirm: () => true,
        metis: { pronto: Promise.resolve({ perfil: { nome: 'Secretaria' }, menu: [], itens: [] }), cliente: client },
        addEventListener(name, cb) { listeners[name] = cb; }, dispatchEvent(event) { listeners[event.type]?.(event); }, ...extraWindow };
    const fetch = async (url, options = {}) => {
        calls.push({ url, ...options });
        if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'synthetic', supabaseAnon: 'public' }) };
        return handler(url, options, calls);
    };
    class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
    // F3-R2 (M-4): os endereços temporários criados e revogados ficam registrados para os testes.
    const urls = { criados: [], revogados: [] };
    const URL = { createObjectURL: blob => { urls.criados.push(blob.parts.join('')); return `blob:${urls.criados.length}`; }, revokeObjectURL: url => urls.revogados.push(url) };
    vm.runInNewContext(script, { window, document: { getElementById, createElement: tag => new Element(tag), createTextNode: value => Object.assign(new Element('#text'), { textContent: value }) }, fetch, setTimeout, clearTimeout, URLSearchParams, Intl, CustomEvent, Blob: class { constructor(parts) { this.parts = parts; } }, URL, navigator: {} });
    return { node: getElementById, calls, window, listeners, created: () => created, urls };
}

const conta = { id, nome: '<b>Ana</b>', email: 'ana@example.test', tipo: 'aluno', ativo: true, trocaSenhaPendente: true, privilegiada: false, gerenciavel: true };

const lockedId = grantId;
const locked = { ...conta, id: lockedId, nome: 'Gestora', privilegiada: true, gerenciavel: false, trocaSenhaPendente: false };
function pagina(contas, extra = {}) {
    const ativas = contas.filter(c => c.ativo).length;
    return { pagina: 1, limite: 20, total: contas.length, podeCriarEquipe: false, limiteLote: 50,
        resumo: { contas: contas.length, pendentes: contas.filter(c => c.trocaSenhaPendente).length },
        contagens: { tipo: { todas: contas.length, aluno: contas.length, professor: 0, avaliador: 0, admin: 0 }, situacao: { todas: contas.length, ativa: ativas, pendente: 1, desativada: contas.length - ativas } },
        contas: contas.map(c => ({ ...c, turma: null })), ...extra };
}
function detalhe(base, historico = []) { return { ...base, turma: '3º A', origem: 'cadastro', historico }; }
const evento = (acao, extra = {}) => ({ acao, quando: '2026-11-12T18:30:00.000Z', ator: 'Jonas Peixoto', atorEhAConta: false, tipo: null, origem: null, motivo: null, funcao: null, campos: [], senhaObrigatoria: false, ...extra });
const tick = () => new Promise(setImmediate);
const botao = (node, rotulo) => find(node, n => n.tagName === 'button' && n.textContent === rotulo);
const nomeDe = row => find(row, n => n.className === 'link');
const caixaDe = row => find(row, n => n.tagName === 'input');
async function marcar(row, valor = true) { const c = caixaDe(row); c.checked = valor; await c.emit('change'); }

test('066 UI contas: lista como texto, cria conta em diálogo e mostra a senha temporária só na tela', async () => {
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta]));
        if (url === '/api/accounts/turmas') return reply({ turmas: [turma] });
        if (url === '/api/accounts' && options.method === 'POST') return reply({ conta, senhaTemporaria: 'Abcd-Efgh-2345-Jkmn' }, 201);
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    assert.match(text(app.node('acc-list')), /<b>Ana<\/b>/); // texto literal, nunca HTML
    assert.equal(app.node('acc-new-submit').disabled, false);
    await app.node('acc-open-new').emit('click');
    assert.equal(app.node('acc-create').hidden, false, 'a nova conta abre em diálogo');
    app.node('acc-new-name').value = 'Ana Teste'; app.node('acc-new-email').value = 'ana@example.test'; app.node('acc-new-type').value = 'aluno';
    assert.equal(app.node('acc-new-submit').disabled, true);
    app.node('acc-new-class').value = turma.id;
    app.node('acc-new-class').emit('change');
    await app.node('acc-new').emit('submit');
    const post = app.calls.find(call => call.method === 'POST');
    assert.deepEqual(JSON.parse(post.body), { nome: 'Ana Teste', email: 'ana@example.test', tipo: 'aluno', idTurma: turma.id });
    assert.equal(app.node('acc-create').hidden, true);
    assert.equal(app.node('acc-secret').hidden, false);
    assert.equal(app.node('acc-secret-value').textContent, 'Abcd-Efgh-2345-Jkmn');
    await app.node('acc-secret-hide').emit('click');
    assert.equal(app.node('acc-secret-value').textContent, '');
    assert.equal(app.node('acc-secret').hidden, true);
});

test('066 UI contas: erro de criação aparece dentro do diálogo e não fecha o diálogo', async () => {
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta]));
        if (url === '/api/accounts/turmas') return reply({ turmas: [turma] });
        if (options.method === 'POST') return { ok: false, status: 409, json: async () => ({ error: 'Este e-mail já está cadastrado.' }) };
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    await app.node('acc-open-new').emit('click');
    app.node('acc-new-name').value = 'Ana Teste'; app.node('acc-new-email').value = 'ana@example.test';
    app.node('acc-new-class').value = turma.id;
    await app.node('acc-new').emit('submit');
    assert.equal(app.node('acc-create-error').textContent, 'Este e-mail já está cadastrado.');
    assert.equal(app.node('acc-create').hidden, false);
    assert.equal(app.node('acc-error').textContent, '');
    assert.equal(app.node('acc-new-submit').disabled, false);
});

test('066 UI contas: troca de senha pendente redireciona e 403 explica falta de acesso', async () => {
    const pending = setup(accountsScript, () => reply(null, 403, { code: 'PASSWORD_CHANGE_REQUIRED', error: 'x' }));
    await pending.window.sgtcaAccountsReady;
    assert.equal(pending.window.location.href, '/password');
    const denied = setup(accountsScript, () => ({ ok: false, status: 403, json: async () => ({ error: 'Sua conta não pode realizar esta operação.', code: 'ACCOUNTS_FORBIDDEN' }) }));
    await denied.window.sgtcaAccountsReady;
    assert.match(denied.node('acc-error').textContent, /não tem acesso/);
});

test('F3-A lista: uma chamada por página (com total e contagens), filtros e paginação vão ao servidor', async () => {
    const trinta = Array.from({ length: 20 }, (_, i) => ({ ...conta, id: `123e4567-e89b-42d3-a456-4266141740${String(i).padStart(2, '0')}`, nome: `Aluna ${i}`, trocaSenhaPendente: false }));
    const app = setup(accountsScript, url => {
        if (url.startsWith('/api/accounts/list?')) {
            const p = new URL(url, 'http://x').searchParams;
            return reply(pagina(trinta, { pagina: Number(p.get('pagina')), total: 312, resumo: { contas: 312, pendentes: 4 },
                contagens: { tipo: { todas: 312, aluno: 250, professor: 40, avaliador: 12, admin: 10 }, situacao: { todas: 312, ativa: 300, pendente: 4, desativada: 8 } } }));
        }
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    const lists = () => app.calls.filter(call => call.url.startsWith('/api/accounts/list?'));
    assert.equal(lists().length, 1, 'abrir a tela faz uma única consulta da lista');
    assert.equal(app.calls.length, 1, 'nenhuma consulta por linha');
    assert.equal(lists()[0].url, '/api/accounts/list?pagina=1&limite=20');
    assert.equal(app.node('acc-resumo').textContent, '312 contas · 4 aguardando a troca da senha temporária');
    assert.equal(app.node('acc-faixa').textContent, '1–20 de 312');
    assert.equal(app.node('acc-pagina').textContent, 'Página 1 de 16');
    assert.equal(app.node('acc-anterior').disabled, true); assert.equal(app.node('acc-proxima').disabled, false);
    await app.node('acc-proxima').emit('click'); await tick();
    assert.equal(lists().at(-1).url, '/api/accounts/list?pagina=2&limite=20');
    assert.equal(app.node('acc-pagina').textContent, 'Página 2 de 16'); assert.equal(app.node('acc-faixa').textContent, '21–40 de 312');
    const tipo = Object.assign(new Element('button'), { dataset: { tipo: 'professor' } });
    await app.node('acc-tipos').listeners.click({ target: tipo }); await tick();
    assert.equal(lists().at(-1).url, '/api/accounts/list?pagina=1&limite=20&tipo=professor', 'filtrar volta à página 1');
    app.node('acc-situacao').value = 'desativada'; await app.node('acc-situacao').emit('change'); await tick();
    assert.equal(lists().at(-1).url, '/api/accounts/list?pagina=1&limite=20&tipo=professor&situacao=desativada');
    app.node('acc-search').value = '  ana  '; await app.node('acc-search-form').emit('submit');
    assert.equal(lists().at(-1).url, '/api/accounts/list?pagina=1&limite=20&search=ana&tipo=professor&situacao=desativada');
    assert.equal(app.node('acc-limpar-filtros').hidden, false);
    await app.node('acc-limpar-filtros').emit('click'); await tick();
    assert.equal(lists().at(-1).url, '/api/accounts/list?pagina=1&limite=20');
    assert.equal(app.calls.some(call => /^\/api\/accounts\?/.test(call.url)), false, 'não usa a lista antiga por cursor');
});

test('F3-A lista: busca sem resultado mostra o estado vazio com o termo e um caminho de volta', async () => {
    const app = setup(accountsScript, url => {
        if (url.includes('search=zuleica')) return reply(pagina([], { total: 0 }));
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta]));
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    app.node('acc-search').value = 'zuleica'; await app.node('acc-search-form').emit('submit');
    assert.equal(app.node('acc-vazio').hidden, false); assert.equal(app.node('acc-tabela').hidden, true);
    assert.match(app.node('acc-vazio-t').textContent, /Nenhuma conta com “zuleica”/);
    await app.node('acc-vazio-limpar').emit('click'); await tick();
    assert.equal(app.node('acc-vazio').hidden, true);
});

test('F3-A gaveta: histórico em frases; conta de gestão não oferece ações; sem consulta por linha', async () => {
    const app = setup(accountsScript, url => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta, locked]));
        if (url === `/api/accounts/${id}/detail`) return reply(detalhe(conta, [evento('conta.desativada', { motivo: 'Aluno transferido' }), evento('conta.senha_alterada', { senhaObrigatoria: true, ator: 'Ana', atorEhAConta: true }), evento('conta.criada', { tipo: 'aluno', origem: 'cadastro' }), evento('conta.nova_coisa')]));
        if (url === `/api/accounts/${lockedId}/detail`) return reply(detalhe(locked, []));
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    const [rowAna, rowGestora] = app.node('acc-list').children;
    assert.equal(app.calls.length, 1);
    await nomeDe(rowAna).emit('click');
    assert.equal(app.node('acc-gaveta').hidden, false);
    assert.equal(app.node('acc-g-nome').textContent, '<b>Ana</b>');
    const hist = text(app.node('acc-g-hist')).replace(/\s+/g, ' ');
    assert.match(hist, /Conta desativada por\s*Jonas Peixoto/); assert.match(hist, /Justificativa: Aluno transferido/);
    assert.match(hist, /Primeiro acesso: a senha temporária foi trocada/);
    assert.match(hist, /Conta criada \(aluno\) por\s*Jonas Peixoto/);
    assert.match(hist, /Outra alteração registrada na conta/, 'evento desconhecido não some');
    assert.match(text(app.node('acc-g-dados')), /3º A/);
    assert.equal(app.node('acc-g-toggle').hidden, false); assert.equal(app.node('acc-g-nota').hidden, true);
    await app.node('acc-g-fechar').emit('click');
    assert.equal(app.node('acc-gaveta').hidden, true);
    await nomeDe(rowGestora).emit('click');
    assert.equal(app.node('acc-g-nota').hidden, false);
    for (const key of ['acc-g-edit', 'acc-g-reset', 'acc-g-mfa', 'acc-g-toggle']) assert.equal(app.node(key).hidden, true, key);
    assert.equal(caixaDe(rowGestora).disabled, true, 'conta de gestão não entra na seleção');
    app.node('acc-gaveta').listeners.keydown({ key: 'Escape', preventDefault() {} });
    assert.equal(app.node('acc-gaveta').hidden, true, 'Esc fecha a gaveta');
});

test('F3-A gaveta: erro ao carregar o histórico não esconde os dados da conta', async () => {
    const app = setup(accountsScript, url => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta]));
        return { ok: false, status: 503, json: async () => ({ error: 'x' }) };
    });
    await app.window.sgtcaAccountsReady;
    await nomeDe(app.node('acc-list').children[0]).emit('click');
    assert.equal(app.node('acc-g-erro').hidden, false); assert.match(app.node('acc-g-erro').textContent, /Não foi possível carregar o histórico/);
    assert.equal(app.node('acc-g-nome').textContent, '<b>Ana</b>');
});

test('066 UI contas: desativação pela gaveta exige justificativa; a gaveta dá lugar ao diálogo e volta atualizada', async () => {
    let detalhes = 0;
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta, locked]));
        if (url === `/api/accounts/${id}/detail`) { detalhes++; return reply(detalhe(conta, [])); }
        if (url.endsWith('/deactivate')) return reply({ conta: { ...conta, ativo: false }, loginAtualizado: true });
        throw new Error(`inesperado ${url} ${options.method}`);
    });
    await app.window.sgtcaAccountsReady;
    await nomeDe(app.node('acc-list').children[0]).emit('click');
    await app.node('acc-g-toggle').emit('click');
    assert.equal(app.node('acc-gaveta').hidden, true, 'a gaveta sai da frente do diálogo');
    assert.equal(app.node('acc-reason').hidden, false);
    assert.equal(app.node('acc-reason-lote').hidden, true);
    app.node('acc-reason-text').value = 'curto';
    await app.node('acc-reason-form').emit('submit');
    assert.equal(app.calls.some(call => call.url.endsWith('/deactivate')), false);
    app.node('acc-reason-text').value = 'Aluno transferido de escola';
    await app.node('acc-reason-form').emit('submit'); await tick();
    const call = app.calls.find(item => item.url.endsWith('/deactivate'));
    assert.equal(call.url, `/api/accounts/${id}/deactivate`);
    assert.deepEqual(JSON.parse(call.body), { motivo: 'Aluno transferido de escola' });
    assert.equal(app.node('acc-gaveta').hidden, false, 'a gaveta volta');
    assert.equal(detalhes, 2, 'e relê o detalhe');
});

test('F3-X UI contas: desativar avisa que as funções são encerradas; reativar avisa que elas não voltam', async () => {
    const inativa = { ...conta, ativo: false, trocaSenhaPendente: false };
    let atual = conta;
    const app = setup(accountsScript, url => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([atual]));
        if (url === `/api/accounts/${id}/detail`) return reply(detalhe(atual, []));
        if (url.endsWith('/deactivate')) { atual = inativa; return reply({ conta: inativa, loginAtualizado: true }); }
        if (url.endsWith('/reactivate')) { atual = conta; return reply({ conta, loginAtualizado: true }); }
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    await nomeDe(app.node('acc-list').children[0]).emit('click');
    await app.node('acc-g-toggle').emit('click');
    assert.match(app.node('acc-reason-aviso').textContent, /funções da conta .* são encerradas agora\. Reativar a conta depois não as devolve\./);
    app.node('acc-reason-text').value = 'Professor deixou a escola';
    await app.node('acc-reason-form').emit('submit'); await tick();
    assert.equal(app.node('acc-status').textContent, 'Conta desativada.');
    assert.equal(app.node('acc-g-toggle-t').textContent, 'Reativar conta');
    await app.node('acc-g-toggle').emit('click');
    assert.match(app.node('acc-reason-title').textContent, /^Reativar a conta de/);
    assert.match(app.node('acc-reason-aviso').textContent, /Reativar não devolve as funções .* conceda de novo em Acessos/);
    app.node('acc-reason-text').value = 'Professor voltou para a escola';
    await app.node('acc-reason-form').emit('submit'); await tick();
    assert.ok(app.calls.some(call => call.url === `/api/accounts/${id}/reactivate`));
    assert.match(app.node('acc-status').textContent, /^Conta reativada\. As funções não voltam: conceda de novo em Acessos/);
});

test('066 UI contas na moldura: usa o cliente da moldura, lista em linhas de tabela com estado em .chip', async () => {
    const app = setup(accountsScript, url => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta, { ...conta, id: grantId, ativo: false, trocaSenhaPendente: false }], { podeCriarEquipe: true }));
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    assert.equal(app.created(), 0, 'não cria um segundo cliente Supabase');
    assert.equal(app.calls.some(call => call.url === '/api/config'), false);
    const [ativa, desativada] = app.node('acc-list').children;
    assert.equal(ativa.tagName, 'tr');
    assert.deepEqual(ativa.children.map(td => td.attrs['data-label']), ['Selecionar', 'Pessoa', 'Tipo', 'Turma', 'Situação', 'Detalhes'], 'rótulos para a tabela empilhada no celular');
    assert.ok(find(ativa, n => n.className === 'chip chip--ok' && n.textContent === 'Ativa'));
    assert.ok(find(ativa, n => n.className === 'chip chip--warn' && n.textContent === 'Senha temporária'));
    assert.ok(find(desativada, n => n.className === 'chip chip--danger' && n.textContent === 'Desativada'));
    assert.ok(find(app.node('acc-new-type'), n => n.attrs.value === 'admin'), 'o gestor de permissões ganha o tipo Equipe');
});

test('066 UI contas: sem cliente da moldura, a página explica e não chama a API', async () => {
    const app = setup(accountsScript, url => { throw new Error(`inesperado ${url}`); }, { metis: { pronto: Promise.reject(new Error('x')), cliente: null } });
    await app.window.sgtcaAccountsReady;
    assert.match(app.node('acc-error').textContent, /Não foi possível iniciar a página/);
    assert.equal(app.calls.length, 0);
});

test('066 UI contas: redefinir acesso e verificação pedem confirmação em diálogo; cancelar não chama a API', async () => {
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta]));
        if (url === `/api/accounts/${id}/detail`) return reply(detalhe(conta, []));
        if (url.endsWith('/reset-access')) return reply({ senhaTemporaria: 'Nova-Senha-2345-Abcd' });
        if (url.endsWith('/reset-mfa')) return reply({});
        throw new Error(`inesperado ${url} ${options.method}`);
    }, { confirm: () => { throw new Error('window.confirm não é mais usado'); } });
    await app.window.sgtcaAccountsReady;
    await nomeDe(app.node('acc-list').children[0]).emit('click');
    // Cancelar (botão) e Esc fecham sem chamar a API.
    let pedido = app.node('acc-g-reset').emit('click');
    await tick();
    assert.equal(app.node('acc-confirm').hidden, false);
    assert.equal(app.node('acc-confirm-ok').textContent, 'Gerar nova senha');
    assert.match(app.node('acc-confirm-text').textContent, /<b>Ana<\/b>/);
    await app.node('acc-confirm-cancel').emit('click'); await pedido;
    assert.equal(app.node('acc-confirm').hidden, true);
    await tick();
    pedido = app.node('acc-g-mfa').emit('click');
    await tick();
    app.node('acc-confirm').listeners.keydown({ key: 'Escape', preventDefault() {} }); await pedido;
    assert.equal(app.node('acc-confirm').hidden, true);
    assert.equal(app.calls.some(call => call.method === 'POST'), false);
    // Confirmar redefine e mostra a senha nova uma vez.
    await tick();
    pedido = app.node('acc-g-reset').emit('click');
    await tick();
    await app.node('acc-confirm-ok').emit('click'); await pedido;
    assert.equal(app.calls.find(call => call.method === 'POST').url, `/api/accounts/${id}/reset-access`);
    assert.equal(app.node('acc-secret-value').textContent, 'Nova-Senha-2345-Abcd');
    await tick();
    pedido = app.node('acc-g-mfa').emit('click');
    await tick();
    await app.node('acc-confirm-ok').emit('click'); await pedido;
    assert.ok(app.calls.some(call => call.url === `/api/accounts/${id}/reset-mfa`));
    assert.match(app.node('acc-status').textContent, /Verificação redefinida/);
});

test('066 UI contas: diálogo de alterar abre e fecha; erro aparece dentro do diálogo', async () => {
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta]));
        if (url === `/api/accounts/${id}/detail`) return reply(detalhe(conta, []));
        if (options.method === 'PATCH') return { ok: false, status: 409, json: async () => ({ error: 'Já existe uma conta com este e-mail.' }) };
        throw new Error(`inesperado ${url} ${options.method}`);
    });
    await app.window.sgtcaAccountsReady;
    await nomeDe(app.node('acc-list').children[0]).emit('click');
    await app.node('acc-g-edit').emit('click');
    assert.equal(app.node('acc-edit').hidden, false);
    assert.equal(app.node('acc-edit-name').value, '<b>Ana</b>');
    await app.node('acc-edit-form').emit('submit');
    assert.equal(app.node('acc-edit-error').textContent, 'Já existe uma conta com este e-mail.');
    assert.equal(app.node('acc-error').textContent, '', 'o aviso da página (atrás do fundo) fica vazio');
    app.node('acc-edit').listeners.click({ target: app.node('acc-edit') });
    assert.equal(app.node('acc-edit').hidden, true, 'clique no fundo cancela');
});

test('F3-A em massa: usa só as ações de uma conta, uma a uma, e mostra o resultado de cada uma', async () => {
    const outra = { ...conta, id: '123e4567-e89b-42d3-a456-426614174010', nome: 'Beto', email: 'beto@example.test' };
    const terceira = { ...conta, id: '123e4567-e89b-42d3-a456-426614174011', nome: 'Carla', email: 'carla@example.test' };
    const inativa = { ...conta, id: '123e4567-e89b-42d3-a456-426614174012', nome: 'Davi', email: 'davi@example.test', ativo: false };
    let blobs = [];
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta, outra, terceira, inativa, locked]));
        if (url === `/api/accounts/${outra.id}/reset-access`) return { ok: false, status: 409, json: async () => ({ error: 'Outra alteração desta conta está em andamento. Tente novamente.' }) };
        if (url.endsWith('/reset-access')) return reply({ senhaTemporaria: url.includes(id) ? 'Aaaa-1111-Bbbb-2222' : 'Cccc-3333-Dddd-4444' });
        if (url.endsWith('/deactivate')) return reply({ conta: { ativo: false }, loginAtualizado: !url.includes(terceira.id) });
        throw new Error(`inesperado ${url} ${options.method}`);
    }, { });
    await app.window.sgtcaAccountsReady;
    const rows = app.node('acc-list').children;
    assert.equal(app.node('acc-bulk-bar').hidden, true);
    for (const row of rows.slice(0, 4)) await marcar(row);
    assert.equal(app.node('acc-bulk-bar').hidden, false); assert.equal(app.node('acc-bulk-n').textContent, '4 selecionadas');
    await marcar(rows[1], false); assert.equal(app.node('acc-bulk-n').textContent, '3 selecionadas');
    await marcar(rows[1]);
    // Redefinir acesso: confirma; Beto falha (409) e as demais continuam; a conta desativada é pulada sem chamar a API.
    let pedido = app.node('acc-bulk-reset').emit('click'); await tick();
    assert.equal(app.node('acc-confirm').hidden, false); assert.match(app.node('acc-confirm-text').textContent, /4 contas/);
    await app.node('acc-confirm-ok').emit('click'); await pedido;
    const posts = app.calls.filter(call => call.method === 'POST');
    assert.deepEqual(posts.map(call => call.url), [`/api/accounts/${id}/reset-access`, `/api/accounts/${terceira.id}/reset-access`, `/api/accounts/${outra.id}/reset-access`], 'uma chamada por conta aplicável, na ordem da seleção');
    assert.equal(app.node('acc-lote').hidden, false);
    const tabela = text(app.node('acc-lote-resultados')).replace(/\s+/g, ' ');
    assert.match(tabela, /Acesso redefinido/); assert.match(tabela, /Aaaa-1111-Bbbb-2222/); assert.match(tabela, /Cccc-3333-Dddd-4444/);
    assert.match(tabela, /Outra alteração desta conta está em andamento/); assert.match(tabela, /Reative a conta antes de redefinir o acesso/);
    assert.match(app.node('acc-lote-status').textContent, /2 de 4 contas concluídas, 1 com erro, 1 não feita/);
    assert.equal(app.node('acc-lote-csv').hidden, false); assert.equal(app.node('acc-lote-fechar').disabled, false);
    // F3-R2 (M-4): o endereço do arquivo nasce no clique e é revogado logo depois; depois de fechar, o clique não gera nada.
    assert.equal(app.node('acc-lote-csv').attrs.href, '#'); assert.equal(app.urls.criados.length, 0);
    app.node('acc-lote-csv').emit('click');
    assert.equal(app.urls.criados.length, 1); assert.match(app.urls.criados[0], /Aaaa-1111-Bbbb-2222/);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.deepEqual(app.urls.revogados, ['blob:1']); assert.equal(app.node('acc-lote-csv').attrs.href, '#');
    assert.equal(app.node('acc-bulk-n').textContent, '2 selecionadas', 'as que deram certo saem da seleção; Beto e Davi continuam');
    await app.node('acc-lote-fechar').emit('click');
    assert.equal(app.node('acc-lote').hidden, true); assert.equal(text(app.node('acc-lote-resultados')).trim(), '', 'as senhas somem da tela ao fechar');
    app.node('acc-lote-csv').emit('click');
    assert.equal(app.urls.criados.length, 1, 'fechado o diálogo, o arquivo de senhas não existe mais');
    // Desativar: justificativa obrigatória, a mesma para cada conta.
    await app.node('acc-bulk-clear').emit('click');
    for (const row of rows.slice(2, 3)) await marcar(row);
    await app.node('acc-bulk-off').emit('click');
    assert.equal(app.node('acc-reason').hidden, false); assert.equal(app.node('acc-reason-lote').hidden, false);
    assert.match(app.node('acc-reason-title').textContent, /Desativar 1 conta/);
    app.node('acc-reason-text').value = 'curto'; await app.node('acc-reason-form').emit('submit');
    assert.equal(app.calls.filter(call => call.url.endsWith('/deactivate')).length, 0);
    app.node('acc-reason-text').value = 'Encerramento do ciclo de 2026'; await app.node('acc-reason-form').emit('submit');
    const off = app.calls.filter(call => call.url.endsWith('/deactivate'));
    assert.equal(off.length, 1); assert.deepEqual(JSON.parse(off[0].body), { motivo: 'Encerramento do ciclo de 2026' });
    assert.match(text(app.node('acc-lote-resultados')), /o bloqueio de login não pôde ser atualizado/);
    assert.equal(app.node('acc-lote-csv').hidden, true, 'só redefinir acesso gera senhas');
});

test('F3-A em massa: a seleção respeita o limite do servidor e conta de gestão não entra', async () => {
    const duas = [conta, { ...conta, id: '123e4567-e89b-42d3-a456-426614174010', nome: 'Beto' }, { ...conta, id: '123e4567-e89b-42d3-a456-426614174011', nome: 'Carla' }];
    const app = setup(accountsScript, url => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([...duas, locked], { limiteLote: 2 }));
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    const rows = app.node('acc-list').children;
    await marcar(rows[0]); await marcar(rows[1]); await marcar(rows[2]);
    assert.equal(caixaDe(rows[2]).checked, false); assert.match(app.node('acc-status').textContent, /até 2 contas/);
    assert.equal(app.node('acc-bulk-n').textContent, '2 selecionadas');
    await app.node('acc-bulk-clear').emit('click');
    app.node('acc-marcar').checked = true; await app.node('acc-marcar').emit('change');
    assert.equal(app.node('acc-bulk-n').textContent, '2 selecionadas', 'marcar a página inteira para no limite e pula a conta de gestão');
    assert.equal(caixaDe(rows[3]).checked, false);
});

test('F3-A histórico: cada código de evento vira uma frase em português; desconhecido não some', () => {
    const app = setup(accountsScript, () => reply(pagina([])));
    const h = app.window.sgtcaAccountsHelpers;
    assert.equal(h.textoFrase(h.frase(evento('conta.criada', { tipo: 'professor', origem: 'importacao' }))), 'Conta criada (professor), por planilha, por Jonas Peixoto');
    assert.equal(h.textoFrase(h.frase(evento('conta.atualizada', { campos: ['nome', 'email'] }))), 'Nome e e-mail alterados por Jonas Peixoto');
    assert.equal(h.textoFrase(h.frase(evento('conta.atualizada', { campos: ['email'] }))), 'E-mail alterado por Jonas Peixoto');
    assert.equal(h.textoFrase(h.frase(evento('conta.reativada'))), 'Conta reativada por Jonas Peixoto');
    assert.equal(h.textoFrase(h.frase(evento('conta.acesso_redefinido'))), 'Acesso redefinido, com nova senha temporária, por Jonas Peixoto');
    assert.equal(h.textoFrase(h.frase(evento('conta.senha_alterada', { atorEhAConta: true }))), 'Senha trocada pela própria pessoa');
    assert.equal(h.textoFrase(h.frase(evento('conta.mfa_redefinida'))), 'Verificação em duas etapas redefinida por Jonas Peixoto');
    assert.equal(h.textoFrase(h.frase(evento('funcao.concedida', { funcao: 'Orientação' }))), 'Função “Orientação” concedida por Jonas Peixoto');
    assert.equal(h.textoFrase(h.frase(evento('funcao.revogada', { funcao: 'Orientação' }))), 'Função “Orientação” retirada por Jonas Peixoto');
    assert.equal(h.textoFrase(h.frase(evento('conta.excluida', { ator: null }))), 'Conta excluída por uma conta que não existe mais');
    assert.equal(h.textoFrase(h.frase(evento('xyz.qualquer'))), 'Outra alteração registrada na conta por Jonas Peixoto');
    assert.equal(h.iniciais('Heitor Sampaio Lima'), 'HL'); assert.equal(h.iniciais(''), '?');
    assert.equal(h.csvCell('=1+1'), `"'=1+1"`, 'texto nunca vira fórmula na planilha');
    // F3-R2 (M-3): tabulação e retorno de carro no início também (como em reports.js).
    assert.equal(h.csvCell('\t=1+1'), `"'\t=1+1"`); assert.equal(h.csvCell('\r=1+1'), `"'\r=1+1"`);
    assert.equal(h.csvCell('a\tb'), '"a\tb"'); assert.equal(h.csvCell('Ana Lima'), 'Ana Lima');
    assert.match(h.dataHora('2026-11-12T18:30:00.000Z'), /^12 nov, 15h30$/);
});

test('066 UI contas: com "sem acesso" da moldura, a página não chama /api/accounts', async () => {
    const app = setup(accountsScript, url => { throw new Error(`inesperado ${url}`); },
        { metis: { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [], semAcesso: true }), cliente: {} } });
    await app.window.sgtcaAccountsReady;
    assert.equal(app.calls.length, 0);
    assert.equal(app.node('acc-error').textContent, '');
});

test('066 UI concessões: painel some sem permissão e concede/revoga com justificativa', async () => {
    const hidden = setup(grantsScript, () => ({ ok: false, status: 403, json: async () => ({ error: 'x' }) }));
    await hidden.window.sgtcaAccessGrantsReady;
    assert.equal(hidden.node('grant-function').children.length, 0); assert.equal(hidden.node('grant-error').textContent, '');

    const model = { funcoes: [{ codigo: 'orientacao', nome: 'Orientação' }], escopos: { global: [], ciclo: [], turma: [{ id: grantId, rotulo: 'Turma A' }], campanha: [] } };
    const app = setup(grantsScript, url => {
        if (url === '/api/access-admin/grant-model') return reply(model);
        if (url.endsWith('/grants')) return reply({ id: grantId }, 201);
        if (url.endsWith('/revoke')) return reply({ id: grantId });
        throw new Error(`inesperado ${url}`);
    }, { prompt: () => 'Encerrou a orientação' });
    await app.window.sgtcaAccessGrantsReady;
    assert.equal(app.node('grant-panel').hidden, false);
    let refreshed = 0; app.listeners['sgtca:access-refresh'] = () => { refreshed++; };
    app.window.dispatchEvent({ type: 'sgtca:access-person', detail: { pessoa: { id, nome: 'Prof', ativo: true },
        atribuicoes: [{ id: grantId, funcao: 'orientacao', escopo_rotulo: 'Turma A', situacao: 'vigente' }, { id, funcao: 'orientacao', escopo_rotulo: 'Antiga', situacao: 'revogada' }] } });
    assert.equal(app.node('grant-form').hidden, false);
    assert.equal(app.node('grant-revocable').children.length, 1);
    app.node('grant-function').value = 'orientacao'; app.node('grant-scope-type').value = 'turma'; app.node('grant-scope-item').value = grantId;
    app.node('grant-reason').value = 'Orientador do TCC da turma';
    await app.node('grant-form').emit('submit');
    const grant = app.calls.find(call => call.url.endsWith('/grants'));
    assert.equal(grant.url, `/api/access-admin/people/${id}/grants`);
    assert.deepEqual(JSON.parse(grant.body), { funcao: 'orientacao', escopoTipo: 'turma', escopoId: grantId, terminaEm: null, motivo: 'Orientador do TCC da turma' });
    await find(app.node('grant-revocable'), n => n.tagName === 'button').emit('click');
    const revoke = app.calls.find(call => call.url.endsWith('/revoke'));
    assert.equal(revoke.url, `/api/access-admin/grants/${grantId}/revoke`);
    assert.equal(refreshed, 2);
});


test('F3-A documento: todo id que o script usa existe em contas.html; sem script embutido, on*= nem "SGTCA" visível', () => {
    const html = fs.readFileSync('contas.html', 'utf8');
    const usados = new Set([...accountsScript.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map(m => m[1]));
    for (const usado of [...accountsScript.matchAll(/\$\(`([a-z-]+)-error`\)/g)].map(m => m[1])) usados.add(`${usado}-error`);
    assert.ok(usados.size > 60);
    for (const key of usados) assert.ok(html.includes(`id="${key}"`), `falta o id ${key}`);
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, 'sem script embutido');
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'sem atributo on*=');
    assert.equal(/<metis-shell[^>]*atual="contas"/.test(html), true);
    const visivel = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
    assert.equal(/SGTCA/.test(visivel), false);
});

test('F3-B importação: escolher o arquivo confere (nada gravado), mostra cada linha, importa só as válidas em partes e mostra o resultado', async () => {
    const csv = 'nome;email;tipo\nAna;ana@example.test;aluno\n';
    const linhas = [
        { linha: 2, nome: 'Ana Lima', email: 'ana@example.test', tipo: 'aluno', turma: '3A', turmaRotulo: '3º A (3A)', ok: true, erros: [] },
        { linha: 3, nome: 'Bia', email: 'ja@example.test', tipo: 'aluno', turma: null, turmaRotulo: null, ok: false, erros: ['Já existe uma conta com este e-mail.'] },
        { linha: 4, nome: '<i>Caio</i>', email: 'caio@example.test', tipo: 'professor', turma: null, turmaRotulo: null, ok: true, erros: [] },
        { linha: 5, nome: 'Duda', email: 'duda@example.test', tipo: 'aluno', turma: '3A', turmaRotulo: '3º A (3A)', ok: true, erros: [] }];
    const posts = [];
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta], { limiteImportacao: { linhas: 300, kb: 2048 } }));
        if (url === '/api/accounts/import/check') { posts.push(['check', JSON.parse(options.body)]); return reply({ formato: 'csv', hash: 'h', total: 4, validas: 3, comErro: 1, limitePorPedido: 2, confirmacao: '1.x', linhas }); }
        if (url === '/api/accounts/import') {
            const body = JSON.parse(options.body); posts.push(['import', body]);
            if (body.linhas.includes(5)) return { ok: false, status: 409, json: async () => ({ code: 'ACCOUNTS_IMPORT_CHANGED', error: 'A planilha não é a mesma que foi conferida. Confira de novo antes de importar.' }) };
            return reply({ resultados: body.linhas.map(n => ({ linha: n, ok: true, conta: { nome: n === 2 ? 'Ana Lima' : 'Caio', email: `p${n}@example.test`, tipo: 'aluno' }, senhaTemporaria: 'Abcd-Efgh-2345-Jkmn', ...{ turma: { ok: true } } })), criadas: body.linhas.length, interrompida: false, auditada: true });
        }
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    assert.equal(app.node('acc-import-limites').textContent, '300 linhas e 2 MB', 'limites vêm do servidor');
    const h = app.window.sgtcaAccountsHelpers.extra;
    assert.equal(h.base64(new Uint8Array(Buffer.from('Olá, ç!'))), Buffer.from('Olá, ç!').toString('base64'));
    assert.equal(h.base64(new Uint8Array([1])), 'AQ=='); assert.equal(h.base64(new Uint8Array([1, 2])), 'AQI=');
    assert.equal(JSON.stringify(h.partes([1, 2, 3, 4, 5], 2)), '[[1,2],[3,4],[5]]');
    assert.equal(h.importResumo({ total: 4, validas: 3, comErro: 1 }), '3 de 4 linhas podem ser importadas. A linha com problema fica de fora; corrija e confira de novo se quiser incluí-la.');
    assert.equal(h.importResumo({ total: 5, validas: 3, comErro: 2 }), '3 de 5 linhas podem ser importadas. As 2 linhas com problema ficam de fora; corrija e confira de novo se quiser incluí-las.');
    assert.equal(h.importResumo({ total: 2, validas: 0, comErro: 2 }), 'Nenhuma das 2 linhas pode ser importada. Corrija a planilha e confira de novo.');

    await app.node('acc-open-import').emit('click');
    assert.equal(app.node('acc-importar').hidden, false);
    assert.equal(app.node('acc-import-submit').disabled, true);
    const input = app.node('acc-import-file');
    input.files = [{ name: 'contas.csv', size: csv.length, arrayBuffer: async () => new Uint8Array(Buffer.from(csv)).buffer }];
    await input.emit('change');
    assert.deepEqual(posts[0], ['check', { arquivo: { nome: 'contas.csv', conteudo: Buffer.from(csv).toString('base64') } }]);
    assert.equal(app.node('acc-import-previa').hidden, false);
    const tabela = app.node('acc-import-linhas');
    assert.equal(tabela.children.length, 4);
    assert.match(text(tabela.children[0]), /3 .*Bia.*Já existe uma conta com este e-mail\./, 'linhas com problema primeiro, com a frase');
    assert.match(text(tabela), /<i>Caio<\/i>/, 'texto literal');
    assert.match(text(tabela), /3º A \(3A\)/);
    assert.equal(app.node('acc-import-submit').disabled, false);
    assert.equal(app.node('acc-import-submit').textContent, 'Importar 3 contas');
    assert.match(app.node('acc-import-preview').textContent, /Nada foi gravado/);

    await app.node('acc-import').emit('submit');
    const imports = posts.filter(p => p[0] === 'import').map(p => p[1]);
    assert.deepEqual(imports.map(b => b.linhas), [[2, 4], [5]], 'só as válidas, em partes do tamanho que o servidor indicou');
    assert.ok(imports.every(b => b.confirmacao === '1.x' && b.arquivo.conteudo === Buffer.from(csv).toString('base64')), 'mesmo arquivo e código em toda parte');
    const res = app.node('acc-import-results');
    assert.match(text(res), /2 contas criadas de 3 linhas válidas\. A linha com problema na conferência ficou de fora\./);
    assert.match(text(res), /Criada, na turma 3º A/);
    assert.match(text(res), /Não processada\./);
    assert.match(text(res), /A planilha não é a mesma que foi conferida/);
    const link = find(res, n => n.tagName === 'a' && n.attrs.download === 'senhas-temporarias.csv');
    assert.ok(link, 'senhas num CSV gerado na hora');
    // F3-R2 (M-4): nenhum endereço com as senhas existe antes do clique; o do clique é revogado logo depois.
    assert.equal(link.attrs.href, '#'); assert.deepEqual(app.urls.criados, []);
    link.emit('click');
    assert.equal(link.attrs.href, 'blob:1'); assert.match(app.urls.criados[0], /^﻿linha;nome;email;tipo;turma;senha_temporaria\r\n2;Ana Lima;/);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.deepEqual(app.urls.revogados, ['blob:1']); assert.equal(link.attrs.href, '#');
    link.emit('click');
    assert.equal(app.urls.criados.length, 2, 'um segundo clique gera o arquivo de novo (não um endereço já revogado)');
    assert.doesNotMatch(text(res), /não entrou na Auditoria/, 'resumo do lote registrado: sem aviso');
    assert.equal(app.node('acc-import-submit').disabled, true, 'depois de importar, é preciso escolher e conferir de novo');
    assert.equal(app.node('acc-importar-fechar').disabled, false);
});

test('F3-R2 (M-6): se o resumo do lote não entrar na Auditoria, a tela avisa (as senhas continuam no CSV)', async () => {
    const csv = 'nome;email;tipo\nAna;ana@example.test;aluno\n';
    const app = setup(accountsScript, (url, options) => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta]));
        if (url === '/api/accounts/import/check') return reply({ formato: 'csv', hash: 'h', total: 1, validas: 1, comErro: 0, limitePorPedido: 25, confirmacao: '1.x',
            linhas: [{ linha: 2, nome: 'Ana', email: 'ana@example.test', tipo: 'aluno', turma: null, turmaRotulo: null, ok: true, erros: [] }] });
        if (url === '/api/accounts/import') return reply({ resultados: [{ linha: 2, ok: true, conta: { nome: 'Ana', email: 'ana@example.test', tipo: 'aluno' }, senhaTemporaria: 'Abcd-Efgh-2345-Jkmn' }], criadas: 1, interrompida: false, auditada: false });
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    await app.node('acc-open-import').emit('click');
    const input = app.node('acc-import-file');
    input.files = [{ name: 'contas.csv', size: csv.length, arrayBuffer: async () => new Uint8Array(Buffer.from(csv)).buffer }];
    await input.emit('change');
    await app.node('acc-import').emit('submit');
    const res = app.node('acc-import-results');
    assert.match(text(res), /o resumo desta importação não entrou na Auditoria/);
    assert.ok(find(res, n => n.tagName === 'a' && n.attrs.download === 'senhas-temporarias.csv'), 'o arquivo de senhas continua disponível');
});

test('F3-B importação: arquivo acima do limite não é enviado; erro da conferência aparece no diálogo', async () => {
    const app = setup(accountsScript, url => {
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([conta], { limiteImportacao: { linhas: 500, kb: 16 } }));
        if (url === '/api/accounts/import/check') return { ok: false, status: 400, json: async () => ({ error: 'Falta a coluna "e-mail" no cabeçalho.' }) };
        throw new Error(`inesperado ${url}`);
    });
    await app.window.sgtcaAccountsReady;
    await app.node('acc-open-import').emit('click');
    const input = app.node('acc-import-file');
    input.files = [{ name: 'g.csv', size: 17 * 1024, arrayBuffer: async () => new ArrayBuffer(0) }];
    await input.emit('change');
    assert.equal(app.node('acc-importar-error').textContent, 'O arquivo é grande demais (máximo de 16 KB). Divida em arquivos menores.');
    assert.equal(app.calls.filter(c => c.url === '/api/accounts/import/check').length, 0);
    input.files = [{ name: 'a.csv', size: 10, arrayBuffer: async () => new Uint8Array([97]).buffer }];
    await input.emit('change');
    assert.equal(app.node('acc-importar-error').textContent, 'Falta a coluna "e-mail" no cabeçalho.');
    assert.equal(app.node('acc-import-submit').disabled, true);
});

test('F4-A: /accounts?conta=<id> (busca da paleta) abre a gaveta dessa conta; id inválido não pede nada', async () => {
    const pedidos = [];
    const handler = url => {
        pedidos.push(url);
        if (url.startsWith('/api/accounts/list?')) return reply(pagina([locked]));
        if (url === `/api/accounts/${id}/detail`) return reply(detalhe(conta, []));
        throw new Error(`inesperado ${url}`);
    };
    const app = setup(accountsScript, handler, { location: { href: '/accounts', search: `?conta=${id.toUpperCase()}` } });
    await app.window.sgtcaAccountsReady;
    assert.ok(pedidos.includes(`/api/accounts/${id}/detail`), 'conta fora da página atual também abre (detalhe pelo id)');
    assert.equal(app.node('acc-gaveta').hidden, false);
    assert.equal(app.node('acc-g-nome').textContent, '<b>Ana</b>');
    for (const search of ['?conta=../../x', '?conta=', '']) {
        pedidos.length = 0;
        const outra = setup(accountsScript, handler, { location: { href: '/accounts', search } });
        await outra.window.sgtcaAccountsReady;
        assert.ok(!pedidos.some(u => u.includes('/detail')), search);
    }
});
