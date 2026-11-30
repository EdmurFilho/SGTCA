'use strict';

// F1-K: fuso fixo para o agrupamento por dia ser reproduzível (hoje, ontem, mês).
process.env.TZ = 'America/Sao_Paulo';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const html = readFileSync(join(__dirname, '..', 'mensagens.html'), 'utf8');
const script = readFileSync(join(__dirname, '..', 'public', 'messages.js'), 'utf8');

// Exerce o script entregue na página, com DOM/HTTP mínimos e dados sintéticos.
// Layout e interação real são avaliados separadamente no navegador pelo crítico.
class Element {
    constructor() {
        this.listeners = {}; this.children = []; this.value = ''; this.textContent = '';
        this.disabled = false; this.hidden = false; this.readOnly = false;
        this.scrollHeight = 100; this.scrollTop = 0; this.clientHeight = 100; this.attributes = {};
        this.replacements = 0;
    }
    // Mensagens são conteúdo de usuário: qualquer tentativa de montar HTML falha o teste.
    set innerHTML(value) { throw new Error('innerHTML não pode ser usado'); }
    get innerHTML() { return ''; }
    insertAdjacentHTML() { throw new Error('insertAdjacentHTML não pode ser usado'); }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    emit(name, event = {}) { return this.listeners[name]?.({ preventDefault() {}, ...event }); }
    replaceChildren(...children) { this.children = children; this.replacements++; }
    appendChild(child) { this.children.push(child); }
    append(...children) { this.children.push(...children); }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key] ?? null; }
    removeAttribute(key) { delete this.attributes[key]; }
    focus() { this.focused = true; }
    requestSubmit() { return this.emit('submit'); }
}
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
async function settle() { for(let i = 0; i < 8; i++) await new Promise(setImmediate); }
function setup(t, overrides = {}) {
    const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(match => [match[1], new Element()]));
    const timers = new Map(); let nextTimer = 1;
    const calls = [];
    const session = { access_token: 'synthetic-token-1', user: { id: 'student-1' } };
    const state = { session, messages: [], ...overrides };
    const project='123e4567-e89b-42d3-a456-426614174002';
    const professor='123e4567-e89b-42d3-b456-426614174001';
    const messageIds=new Map();let nextOrder=0;const receipts=new Set();
    function normalizedMessages(){return state.messages.map(row=>{
        if(!messageIds.has(row.id))messageIds.set(row.id,{id:/^[0-9a-f-]{36}$/i.test(row.id)?row.id:randomUUID(),order:String(++nextOrder)});
        const stored=messageIds.get(row.id);return {...row,id:stored.id,id_projeto:project,id_versao:null,enviado_por:row.enviado_por||professor,ordem_canal:row.ordem_canal||stored.order,autor:row.autor||{id:professor,nome:'Docente sintético',funcao:'professor'}};
    }).sort((a,b)=>BigInt(a.ordem_canal)<BigInt(b.ordem_canal)?-1:1);}
    const document = new Element();
    Object.assign(document, { visibilityState: 'visible', getElementById: id => nodes[id], createElement: () => new Element() });
    const window = new Element();
    const cliente = { auth: { getSession: async () => ({ data: { session: state.session } }), onAuthStateChange(callback) { state.authChanged=callback; } } };
    state.clientesCriados = 0;
    Object.assign(window, { location: { origin: 'http://local.test', pathname: '/messages', search: state.search || '' }, supabase: { createClient: () => { state.clientesCriados++; return cliente; } } });
    // UI-MENSAGENS-2: a troca de conversa muda ?project= na barra de endereço (pushState), sem recarregar.
    window.history = { pushState: (_data, _title, url) => { (state.pushed ??= []).push(url); window.location.search = new URL(url, 'http://local.test').search; } };
    // Dentro da moldura: window.metis traz o cliente e a promessa `pronto`; a página não cria cliente nem busca /api/config.
    const modo = state.metis ?? 'ok';
    if(modo === 'ok') window.metis = { pronto: Promise.resolve({ perfil: { nome: 'Aluno' }, menu: [], itens: [] }), cliente };
    if(modo === 'falha') { const pronto = Promise.reject(new Error('menu')); pronto.catch(() => {}); window.metis = { pronto, cliente }; }
    if(modo === 'sem-cliente') window.metis = { pronto: Promise.resolve({}), cliente: null };
    if(modo === 'sem-acesso') window.metis = { pronto: Promise.resolve({ semAcesso: true }), cliente };
    if(modo === 'professor') window.metis = { pronto: Promise.resolve({ perfil: { nome: 'Docente', funcao: 'professor' }, menu: [], itens: [] }), cliente };
    const context = vm.createContext({
        window, document, URL, URLSearchParams, AbortController, crypto: { randomUUID }, ...(state.DateImpl ? { Date: state.DateImpl } : {}),
        setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
        clearTimeout: id => timers.delete(id),
        fetch: async (url, options = {}) => {
            calls.push({ url, ...options });
            let status = 200, payload;
            if(url.endsWith('/api/config')) payload = { supabaseUrl: 'http://local.test', supabaseAnon: 'synthetic' };
            else if(new URL(url).pathname==='/api/message-channel/channels') {
                // UI-MENSAGENS-2: lista de conversas. Padrão: uma conversa, a do projeto sintético.
                if(state.channelsGate)await state.channelsGate.promise;
                status=state.channelsStatus||200;
                const query=new URL(url).searchParams;(state.channelQueries??=[]).push(Object.fromEntries(query));
                const all=state.channels||[{projeto:{id:project,tema:'Tema sintético do trabalho',estado:'em_producao'},contraparte:{nome:'Docente sintético'},ultima_mensagem:null,nao_lidas:0,estado_canal:'aberto'}];
                const only=query.get('project');const start=query.get('cursor')?Number(query.get('cursor').slice(1)):0;const limit=Number(query.get('limit')||30);
                const rows=only?all.filter(row=>row.projeto.id===only):all.slice(start,start+limit);
                payload=status>=400?{error:'Lista indisponível.'}:{data:{canais:structuredClone(rows),proximo_cursor:!only&&start+limit<all.length?`c${start+limit}`:null}};
                state.channelsMutator?.(payload.data);
            }
            else if(new URL(url).pathname==='/api/message-channel/model') {
                if(state.modelGate)await state.modelGate.promise;
                status=state.modelStatus||200;
                const asked=new URL(url).searchParams.get('project')||project; // UI-MENSAGENS-2: o modelo segue o projeto pedido
                payload=status>=400?{error:'Canal indisponível.',...(state.modelCode?{code:state.modelCode}:{})}:{data:{projeto:{id:asked},acoes:['listar_mensagens','confirmar_leitura','enviar_mensagem'],retorno:{href:`/project?project=${asked}`,rotulo:'Voltar ao projeto'},limites:{pagina:30,confirmacao:50,conteudo:2000}}};
                state.modelMutator?.(payload.data);
            }
            else if(new URL(url).pathname.endsWith('/read')) {
                const ids=JSON.parse(options.body).message_ids;
                assert.ok(ids.length>0&&ids.length<=30&&ids.every(id=>receipts.has(id)));
                const messages=normalizedMessages();
                assert.ok(ids.every(id=>nodes.messages.children.some(node=>node.children[1]?.textContent===messages.find(row=>row.id===id)?.conteudo)),'ACK contém somente mensagens renderizadas');
                (state.acknowledgements??=[]).push(ids);
                if(state.markGate)await state.markGate.promise;
                status = state.markStatus || 200; payload = { success: true };
            } else if(options.method === 'POST') {
                if(state.hangSend) await new Promise((resolve, reject) => {
                    options.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
                });
                if(state.sendGate) await state.sendGate.promise;
                status = state.sendStatus || 201;
                payload = status >= 400 ? { error: 'Envio não confirmado.' } : { data: { mensagem: { id: 'message-1' } } };
            } else {
                if(state.readGate) await state.readGate.promise;
                const query=new URL(url).searchParams;const before=query.get('antes'),after=query.get('apos');
                if(before&&state.previousGate)await state.previousGate.promise;
                if(after&&state.afterGate)await state.afterGate.promise;
                status = (before?state.previousStatus:after?state.afterStatus:null)||state.readStatus||200;
                if(after){state.afterCalls=(state.afterCalls||0)+1;if(state.afterFailureAt===state.afterCalls)status=503;}
                const all=normalizedMessages();let available=all;
                if(before||after){const boundary=all.find(row=>row.id===(before||after));assert.ok(boundary,'cursor deve existir na simulação');available=all.filter(row=>before?BigInt(row.ordem_canal)<BigInt(boundary.ordem_canal):BigInt(row.ordem_canal)>BigInt(boundary.ordem_canal));}
                const selected=after?available.slice(0,30):available.slice(-30);for(const row of selected)receipts.add(row.id);
                const first=selected[0],last=selected.at(-1);
                const pid=new URL(url).pathname.split('/')[3]||project; // UI-MENSAGENS-2: a página vem do projeto do caminho
                payload = status >= 400 ? { error: 'Leitura indisponível.' } : { data: {projeto:{id:pid},mensagens:selected.map(row=>({...row,id_projeto:pid})),cursor_anterior:first&&all.some(row=>BigInt(row.ordem_canal)<BigInt(first.ordem_canal))?first.id:null,cursor_posterior:last&&all.some(row=>BigInt(row.ordem_canal)>BigInt(last.ordem_canal))?last.id:null,limite_superior:all.at(-1)?.id||null,nao_lidas:0} };
                if(state.onListed)state.onListed(selected,query);
                if(state.pageMutator&&status<400)state.pageMutator(payload.data,query);
            }
            return { ok: status < 400, status, headers: { get: name => (name === 'Retry-After' && state.retryAfter ? String(state.retryAfter) : null) }, json: async () => {if(new URL(url).pathname==='/api/message-channel/model'&&state.modelJsonGate)await state.modelJsonGate.promise;return payload;} };
        },
    });
    vm.runInContext(script, context, { filename: 'public/messages.js' });
    t.after(() => timers.clear());
    const type = text => { nodes['message-input'].value = text; nodes['message-input'].emit('input'); };
    return { nodes, calls, state, timers, document, window, type, normalizedMessages, submit: () => nodes['message-form'].emit('submit') };
}

test('canal aguarda carga inicial, recupera leitura e ignora envio duplicado em voo', async t => {
    const gate = deferred(); const app = setup(t, { readGate: gate });
    assert.equal(app.nodes['send-button'].disabled, true);
    app.type('Rascunho sintético'); await app.submit();
    assert.equal(app.calls.filter(c => c.method === 'POST').length, 0);
    gate.resolve(); await settle();
    const sendGate = deferred(); app.state.sendGate = sendGate;
    const sending = app.submit(); await settle();
    assert.equal(app.nodes['message-input'].disabled, true);
    await app.submit();
    assert.equal(app.calls.filter(c => c.method === 'POST' && !c.url.endsWith('/read')).length, 1);
    sendGate.resolve(); await sending;
    assert.equal(app.nodes['message-input'].value, '');
    assert.equal(app.nodes['send-button'].disabled, true);
});

test('M01 usa modelo unificado e recusa ações, limites, retorno externo e projeto adulterados',async t=>{
    const mutations=[model=>model.acoes.push('gerenciar'),model=>model.acoes.pop(),model=>model.acoes[2]='listar_mensagens',model=>model.limites.pagina=50,model=>model.limites.confirmacao=51,model=>model.limites.conteudo=4000,model=>model.retorno.href='https://example.test',model=>model.retorno.href='//example.test',model=>model.retorno.href='/project',model=>model.projeto.id='123e4567-e89b-42d3-a456-426614174009'];
    for(const modelMutator of mutations){
        const app=setup(t,{search:'?project=123e4567-e89b-42d3-a456-426614174002',modelMutator});await settle();
        assert.equal(app.nodes['send-button'].disabled,true);assert.ok(app.nodes.error.textContent);
        assert.equal(app.calls.filter(call=>new URL(call.url).pathname.endsWith('/messages')||new URL(call.url).pathname.endsWith('/read')).length,0);
        assert.ok(!app.calls.some(call=>new URL(call.url).pathname==='/api/me'));
        assert.ok(!app.nodes['back-link'].href||app.nodes['back-link'].href==='/home');
    }
});

test('M01 JSON tardio do modelo após troca de titular não abre histórico; renovação conserva titular',async t=>{
    const gate=deferred();const app=setup(t,{modelJsonGate:gate});await settle();
    app.state.session={access_token:'changed',user:{id:'another-owner'}};gate.resolve();await settle();
    assert.equal(app.nodes.messages.children.length,0);assert.equal(app.nodes['send-button'].disabled,true);
    assert.equal(app.calls.filter(call=>new URL(call.url).pathname.endsWith('/messages')).length,0);
    const renewed=deferred();const same=setup(t,{modelJsonGate:renewed});await settle();
    same.state.session={access_token:'renewed-model-token',user:{id:'student-1'}};renewed.resolve();await settle();
    assert.ok(same.calls.some(call=>new URL(call.url).pathname.endsWith('/messages')&&call.headers.Authorization==='Bearer renewed-model-token'));
});

test('M01 modelo recusado 401/403/404 conserva canal vazio e bloqueia envio',async t=>{
    for(const status of [401,403,404]){
        const app=setup(t,{modelStatus:status});await settle();
        assert.equal(app.nodes.messages.children.length,0);assert.equal(app.nodes['send-button'].disabled,true);
        assert.equal(app.calls.filter(call=>new URL(call.url).pathname.endsWith('/messages')).length,0);
    }
});

test('falha ambígua preserva texto e chave no reenvio; texto novo recebe chave nova', async t => {
    const app = setup(t, { sendStatus: 503 }); await settle();
    app.type('Primeira mensagem'); await app.submit();
    assert.equal(app.nodes['message-input'].value, 'Primeira mensagem');
    await app.submit();
    app.type('Mensagem diferente'); await app.submit();
    const sent = app.calls.filter(c => c.method === 'POST' && !c.url.endsWith('/read')).map(c => JSON.parse(c.body));
    assert.equal(sent[0].client_request_id, sent[1].client_request_id);
    assert.notEqual(sent[1].client_request_id, sent[2].client_request_id);
    app.state.sendStatus = 201; await app.submit();
    assert.equal(app.nodes['message-input'].value, '');
    assert.equal(app.nodes.error.textContent, '');
});

test('usa sessão renovada em cada chamada e interrompe escrita quando a conta muda', async t => {
    const app = setup(t); await settle();
    app.state.session.access_token = 'synthetic-token-renewed';
    app.type('Com token renovado'); await app.submit();
    const sent = app.calls.find(c => c.method === 'POST' && !c.url.endsWith('/read'));
    assert.equal(sent.headers.Authorization, 'Bearer synthetic-token-renewed');
    const count = app.calls.length;
    app.state.session = { access_token: 'synthetic-other', user: { id: 'other-user' } };
    app.type('Texto para copiar'); await app.submit();
    assert.equal(app.calls.length, count);
    assert.equal(app.nodes['message-input'].value, 'Texto para copiar');
    assert.equal(app.nodes['message-input'].readOnly, true);
    assert.equal(app.nodes['message-input'].disabled, false);
    assert.equal(app.nodes['send-button'].disabled, true);
    assert.equal(app.nodes.messages.children.length, 0);
});

test('recusa HTTP 403 limpa histórico, preserva rascunho copiável e encerra polling', async t => {
    const app = setup(t); await settle(); app.type('Rascunho privado'); app.state.readStatus = 403;
    app.nodes['refresh-button'].emit('click'); await settle();
    assert.equal(app.nodes['send-button'].disabled, true);
    assert.equal(app.nodes['message-input'].value, 'Rascunho privado');
    assert.equal(app.nodes['message-input'].readOnly, true);
    assert.equal(app.timers.size, 0);
    const count = app.calls.length; await app.submit(); assert.equal(app.calls.length, count);
});

test('falha de leitura recupera sem recarregar e não apaga erro de envio pendente', async t => {
    const app = setup(t, { readStatus: 503 }); await settle();
    assert.equal(app.nodes['send-button'].disabled, true);
    assert.equal(app.nodes['refresh-button'].disabled, false);
    app.state.readStatus = 200; app.nodes['refresh-button'].emit('click'); await settle();
    assert.equal(app.nodes['message-input'].disabled, false);
    assert.equal(app.nodes.error.textContent, '');
    app.type('Manter texto'); app.state.sendStatus = 503; await app.submit();
    app.document.emit('visibilitychange'); await settle();
    assert.equal(app.nodes.error.textContent, 'Envio não confirmado.');
});

test('atualizações simultâneas são agrupadas e histórico inalterado mantém DOM', async t => {
    const app = setup(t, { messages: [{ id: 'm1', conteudo: '<img src=x onerror=alert(1)>', criado_em: '2026-09-10T12:00:00Z' }] });
    await settle();
    const rendered = app.nodes.messages.children.find(node => /^message/.test(node.className)); // o primeiro filho agora é o separador do dia
    assert.equal(rendered.children[1].textContent, '<img src=x onerror=alert(1)>');
    const before = app.nodes.messages.replacements;
    const count = app.calls.length; const gate = deferred(); app.state.readGate = gate;
    app.document.emit('visibilitychange'); app.document.emit('visibilitychange'); await settle();
    assert.equal(app.calls.length, count + 1);
    gate.resolve(); await settle();
    assert.equal(app.nodes.messages.replacements, before);
});

test('aba oculta não consulta API; falha de confirmação de leitura é visível', async t => {
    const app = setup(t, { markStatus: 503,messages:[{id:'m1',conteudo:'Mensagem listada',criado_em:'2026-09-10T12:00:00Z'}] }); await settle();
    assert.match(app.nodes['channel-status'].textContent, /Não foi possível confirmar a leitura/);
    app.document.visibilityState = 'hidden'; const count = app.calls.length;
    const poll = [...app.timers.values()].find(timer => timer.ms === 20000); poll.fn(); await settle();
    assert.equal(app.calls.length, count);
});

test('timeout de rede não mantém o formulário travado e preserva texto', async t => {
    const app = setup(t); await settle();
    app.state.hangSend = true;
    app.type('Texto importante'); const sending = app.submit(); await settle();
    const timeout = [...app.timers.values()].find(timer => timer.ms === 12000);
    assert.ok(timeout); timeout.fn(); await sending;
    assert.equal(app.nodes['message-input'].value, 'Texto importante');
    assert.equal(app.nodes['message-input'].disabled, false);
    assert.match(app.nodes.error.textContent, /demorou a responder/);
    assert.equal(app.calls.find(c => c.method === 'POST' && !c.url.endsWith('/read')).signal.aborted, true);
    app.state.hangSend = false; await app.submit();
    const attempts = app.calls.filter(c => c.method === 'POST' && !c.url.endsWith('/read'));
    assert.equal(JSON.parse(attempts[0].body).client_request_id, JSON.parse(attempts[1].body).client_request_id);
});

test('falha ao atualizar após envio confirmado não oferece reenviar mensagem já salva', async t => {
    const app = setup(t); await settle(); app.type('Entrega confirmada');
    app.state.readStatus = 503; await app.submit();
    assert.equal(app.nodes['message-input'].value, '');
    assert.equal(app.nodes['send-button'].disabled, true);
    assert.match(app.nodes.error.textContent, /Mensagem enviada, mas o histórico/);
    app.state.readStatus = 200; app.nodes['refresh-button'].emit('click'); await settle();
    assert.equal(app.nodes.error.textContent, '');
});

test('histórico novo mantém leitura anterior e oferece ação para ir ao fim', async t => {
    const app = setup(t); await settle();
    app.nodes.messages.scrollHeight = 1000; app.nodes.messages.clientHeight = 100; app.nodes.messages.scrollTop = 150;
    app.state.messages = [{ id: 'm2', conteudo: 'Nova mensagem', criado_em: '2026-09-10T12:00:00Z' }];
    app.nodes['refresh-button'].emit('click'); await settle();
    assert.equal(app.nodes.messages.scrollTop, 150);
    assert.equal(app.nodes['new-messages'].hidden, false);
    app.nodes['new-messages'].emit('click');
    assert.equal(app.nodes.messages.scrollTop, 1000);
    assert.equal(app.nodes['new-messages'].hidden, true);
});

// ───── UI-MENSAGENS: chat em tela cheia, campo fixo embaixo ─────
const fatiaCss = seletor => { const i = html.indexOf(seletor + ' {'); assert.ok(i >= 0, seletor); return html.slice(i, html.indexOf('}', i)); };

test('UI-MENSAGENS o campo de escrever fica no fim da coluna, a lista rola acima dele e a moldura não rola', () => {
    // Ordem no painel: barra do topo, carregar anteriores, área da lista, campo. O campo é o último bloco do painel.
    const ordem = ['class="msg__head"', 'class="msg__mais"', 'class="msg__rolagem"', 'id="message-form"'].map(marca => html.indexOf(marca));
    assert.ok(ordem.every(i => i > 0) && ordem.every((i, k) => k === 0 || i > ordem[k - 1]), 'ordem do painel');
    assert.match(html, /<\/form>\s*<\/div>\s*<\/section>/, 'nada vem depois do campo dentro da conversa');
    // O painel é uma coluna: só a área da lista estica (e rola); barra do topo e campo têm a altura do conteúdo, mesmo se "Carregar anteriores" sumir.
    assert.match(fatiaCss('.msg__painel'), /display: flex; flex-direction: column/);
    assert.match(fatiaCss('.msg__rolagem'), /flex: 1 1 0; min-height: 0/);
    assert.match(fatiaCss('.msg__painel > :not(.msg__rolagem)'), /flex: none/);
    assert.match(fatiaCss('.messages'), /overflow-y: auto/);
    assert.match(fatiaCss('.msg'), /height: calc\(100dvh - var\(--msg-chrome\)\)/);
    assert.match(fatiaCss('.msg'), /overflow: hidden/);
    // Largura da coluna inteira e teto de crescimento do campo.
    assert.match(fatiaCss('.composer .textarea'), /max-height: 160px/);
    // Conversa curta encosta no campo: o primeiro item da lista pega a folga.
    assert.match(html, /\.messages > :first-child \{ margin-top: auto; \}/);
    // Celular: dvh para o teclado virtual, uma tela só e o viewport que encolhe com o teclado.
    assert.match(html, /interactive-widget=resizes-content/);
    const celular = html.slice(html.indexOf('@media (max-width: 860px)'));
    assert.match(celular, /--msg-chrome: calc\(var\(--top-h\) \+ 60px/);
    assert.match(celular, /\.msg__lista \{ display: none; \}/);
});

test('UI-MENSAGENS campo cresce até o teto e mantém o fim da conversa à vista', async t => {
    const app = setup(t); await settle();
    const campo = app.nodes['message-input']; campo.style = {};
    campo.scrollHeight = 90; app.type('uma linha');
    assert.equal(campo.style.height, '90px');
    Object.assign(app.nodes.messages, { scrollHeight: 500, clientHeight: 100, scrollTop: 400 });
    campo.scrollHeight = 900; app.type('muitas\nlinhas\nseguidas');
    assert.equal(campo.style.height, '160px', 'teto de crescimento');
    assert.equal(app.nodes.messages.scrollTop, 500, 'quem lia o fim continua no fim quando o campo cresce');
    Object.assign(app.nodes.messages, { scrollHeight: 1500, clientHeight: 100, scrollTop: 100 });
    app.type('texto lido em cima'); assert.equal(app.nodes.messages.scrollTop, 100, 'quem lia mensagens antigas não é puxado');
});

test('UI-MENSAGENS ao enviar a rolagem vai para o fim, sem aviso, e o foco volta ao campo', async t => {
    const app = setup(t, { messages: [{ id: 'm1', conteudo: 'Antiga', criado_em: '2026-09-10T12:00:00Z' }] }); await settle();
    // a pessoa está lendo o começo da conversa quando envia
    Object.assign(app.nodes.messages, { scrollHeight: 1000, clientHeight: 100, scrollTop: 50 });
    app.state.messages.push({ id: 'm2', conteudo: 'Minha resposta', criado_em: '2026-09-10T12:05:00Z', enviado_por: 'student-1' });
    app.nodes['message-input'].focused = false;
    app.type('Minha resposta'); await app.submit(); await settle();
    assert.equal(app.nodes.messages.scrollTop, 1000);
    assert.equal(app.nodes['new-messages'].hidden, true);
    assert.equal(app.nodes['message-input'].focused, true);
    assert.equal(app.nodes['new-message-live'].textContent, '', 'a própria mensagem não é anunciada');
});

test('UI-MENSAGENS chegada de mensagem com a pessoa lendo o histórico mostra o aviso e anuncia só a nova', async t => {
    const app = setup(t, { messages: [{ id: 'm1', conteudo: 'Já existia', criado_em: '2026-09-10T12:00:00Z' }] }); await settle();
    assert.equal(app.nodes['new-messages'].hidden, true);
    assert.equal(app.nodes['new-message-live'].textContent, '', 'histórico inicial não é anunciado');
    Object.assign(app.nodes.messages, { scrollHeight: 1000, clientHeight: 100, scrollTop: 200 });
    app.state.messages.push({ id: 'm2', conteudo: 'Chegou agora', criado_em: '2026-09-10T12:10:00Z' });
    app.nodes['refresh-button'].emit('click'); await settle();
    assert.equal(app.nodes.messages.scrollTop, 200, 'não puxa para baixo');
    assert.equal(app.nodes['new-messages'].hidden, false);
    assert.match(html, /id="new-messages"[^>]*>Novas mensagens ↓<\/button>/);
    assert.equal(app.nodes['new-message-live'].textContent, 'Nova mensagem de Docente sintético');
    // quem está no fim recebe a mensagem sem aviso visual e a conversa acompanha
    app.nodes['new-messages'].emit('click');
    Object.assign(app.nodes.messages, { scrollHeight: 1200, scrollTop: 1100 });
    app.state.messages.push({ id: 'm3', conteudo: 'Mais uma', criado_em: '2026-09-10T12:11:00Z' });
    app.nodes['refresh-button'].emit('click'); await settle();
    assert.equal(app.nodes['new-messages'].hidden, true); assert.equal(app.nodes.messages.scrollTop, 1200);
});

test('UI-MENSAGENS agrupa mensagens seguidas da mesma pessoa e separa quando muda a pessoa ou passa de cinco minutos', async t => {
    const app = setup(t, { DateImpl: DataFixa, messages: [
        { id: 'a1', conteudo: 'A1', criado_em: '2026-11-16T12:00:00Z' },
        { id: 'a2', conteudo: 'A2', criado_em: '2026-11-16T12:01:00Z' },
        { id: 'a3', conteudo: 'A3', criado_em: '2026-11-16T12:02:00Z' },
        { id: 'b1', conteudo: 'B1', criado_em: '2026-11-16T12:03:00Z', enviado_por: 'student-1' },
        { id: 'b2', conteudo: 'B2', criado_em: '2026-11-16T12:03:30Z', enviado_por: 'student-1' },
        { id: 'a4', conteudo: 'A4', criado_em: '2026-11-16T12:04:00Z' },
        { id: 'a5', conteudo: 'A5 depois de uma pausa', criado_em: '2026-11-16T12:20:00Z' },
    ] });
    await settle();
    const caixas = app.nodes.messages.children.filter(n => /^message/.test(n.className));
    const marca = caixas.map(n => (n.className.includes('seq') ? 's' : 'n') + (n.className.includes('mine') ? 'M' : 'O'));
    assert.deepEqual(marca, ['nO', 'sO', 'sO', 'nM', 'sM', 'nO', 'nO']);
    // O nome aparece só na primeira do grupo (e nunca nas suas); as demais o trazem só para leitor de tela.
    assert.deepEqual(caixas.map(n => n.children[0].className), ['author', 'author sr-only', 'author sr-only', 'author sr-only', 'author sr-only', 'author', 'author']);
    assert.ok(caixas.every(n => n.children[2].textContent.length === 5), 'toda mensagem tem hora');
});

test('UI-MENSAGENS o separador de dia segue o dia do navegador, também na virada da meia-noite', async t => {
    // 02:30Z e 03:30Z são 23:30 e 00:30 em São Paulo: uma hora de diferença, dois dias.
    const app = setup(t, { DateImpl: DataFixa, messages: [
        { id: 'd1', conteudo: 'Antes da meia-noite', criado_em: '2026-11-16T02:30:00Z' },
        { id: 'd2', conteudo: 'Depois da meia-noite', criado_em: '2026-11-16T03:30:00Z' },
        { id: 'd3', conteudo: 'Mesmo dia', criado_em: '2026-11-16T03:31:00Z' },
    ] });
    await settle();
    const filhos = app.nodes.messages.children;
    assert.deepEqual(filhos.map(n => (n.className === 'msg-day' ? 'dia:' + n.textContent : 'msg')), ['dia:Ontem', 'msg', 'dia:Hoje', 'msg', 'msg']);
    assert.equal(filhos[3].className, 'message'); assert.equal(filhos[4].className, 'message seq');
});

test('UI-MENSAGENS texto hostil (mensagem, nome do autor) aparece como texto e nunca vira HTML', async t => {
    const hostil = '<img src=x onerror=alert(1)><script>alert(2)</script>&amp; "aspas"';
    const nome = '<b onmouseover=alert(3)>Prof</b>';
    const app = setup(t, { messages: [{ id: 'h1', conteudo: hostil, criado_em: '2026-09-10T12:00:00Z', autor: { id: '123e4567-e89b-42d3-b456-426614174001', nome, funcao: 'professor' } }] });
    await settle(); // o Element de teste lança erro em innerHTML e insertAdjacentHTML
    const caixa = app.nodes.messages.children.find(n => /^message/.test(n.className));
    assert.equal(caixa.children[1].textContent, hostil);
    assert.equal(caixa.children[0].textContent, nome);
    assert.equal(app.nodes['head-name'].textContent, nome);
    assert.equal(app.nodes['conversation-name'].textContent, nome);
    assert.equal(app.nodes['conversation-preview'].textContent, hostil);
    assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    assert.match(html, /script-src|<script src="\/vendor\/supabase\.js">/);
    assert.doesNotMatch(html, /<script>|\son[a-z]+=/);
});

test('UI-MENSAGENS 429 mantém o texto, pede espera e libera o envio quando o prazo acaba', async t => {
    let agora = HOJE;
    class Relogio extends Date { constructor(...args) { super(...(args.length ? args : [agora])); } static now() { return agora; } }
    const app = setup(t, { DateImpl: Relogio, sendStatus: 429, retryAfter: 20 }); await settle();
    app.type('Texto que fica'); await app.submit(); await settle();
    assert.equal(app.nodes['message-input'].value, 'Texto que fica');
    assert.match(app.nodes.error.textContent, /Aguarde 20 s/);
    assert.equal(app.nodes['send-button'].disabled, true);
    const tique = [...app.timers.values()].find(timer => timer.ms === 1000); assert.ok(tique);
    agora += 21000; tique.fn();
    assert.equal(app.nodes['send-button'].disabled, false); assert.equal(app.nodes.error.textContent, '');
    app.state.sendStatus = 201; await app.submit(); await settle();
    assert.equal(app.nodes['message-input'].value, '');
});

test('UI-MENSAGENS acessibilidade: lista com role=log, campo com rótulo e aviso falado educado só para mensagem nova', () => {
    assert.match(html, /<div class="messages" id="messages" role="log" aria-live="off" aria-label="Histórico de mensagens"/);
    assert.match(html, /<label class="sr-only" for="message-input">Nova mensagem<\/label><textarea[^>]*id="message-input"/);
    assert.match(html, /id="new-message-live" role="status" aria-live="polite"/);
    assert.equal((html.match(/aria-live="polite"/g) || []).length, 1, 'um único aviso falado');
    assert.doesNotMatch(html, /id="channel-status" role=/);
});

test('projeto selecionado acompanha consulta, envio, leitura e retorno', async t => {
    const project='123e4567-e89b-42d3-a456-426614174002';
    const app=setup(t,{search:'?project='+project,messages:[{id:'m1',conteudo:'Mensagem contextual',criado_em:'2026-09-10T12:00:00Z'}]});
    await settle(); app.type('Resposta contextual'); await app.submit();
    // A lista de conversas (/channels) não é do projeto: fica de fora desta conferência.
    const calls=app.calls.filter(call=>new URL(call.url).pathname.startsWith('/api/message-channel/')&&!new URL(call.url).pathname.endsWith('/model')&&!new URL(call.url).pathname.endsWith('/channels'));
    assert.ok(calls.some(call=>call.method==='POST'));
    assert.ok(calls.some(call=>new URL(call.url).pathname.endsWith('/read')));
    assert.ok(calls.every(call=>new URL(call.url).pathname.includes('/'+project+'/')));
    assert.equal(app.nodes['back-link'].href,'/project?project='+project);
});

test('resposta tardia e troca de identidade limpam canal; renovação da conta preserva', async t => {
    const app=setup(t,{messages:[{id:'m1',conteudo:'Privado',criado_em:'2026-09-10T12:00:00Z'}]}); await settle();
    assert.ok(app.nodes.messages.children.length);
    app.state.session={access_token:'renewed',user:{id:'student-1'}}; app.state.authChanged('TOKEN_REFRESHED',app.state.session);
    assert.ok(app.nodes.messages.children.length);
    const gate=deferred(); app.state.readGate=gate;
    app.nodes['refresh-button'].emit('click'); await settle();
    app.state.session={access_token:'other',user:{id:'student-2'}}; app.state.authChanged('SIGNED_IN',app.state.session);
    gate.resolve(); await settle();
    assert.equal(app.nodes.messages.children.length,0);
    assert.equal(app.nodes['send-button'].disabled,true);
});

function seedMessages(count,start=0){return Array.from({length:count},(_,index)=>({id:randomUUID(),conteudo:'Mensagem '+(start+index+1),criado_em:'2026-10-02T12:00:00.123456Z',ordem_canal:String(9007199254740993n+BigInt(start+index))}));}
const contents=app=>app.nodes.messages.children.map(node=>node.children[1]?.textContent).filter(Boolean);
test('mais de100 mensagens são carregadas em ordem segura sem perder anteriores no polling',async t=>{
    const app=setup(t,{messages:seedMessages(125)});await settle();
    assert.equal(contents(app).length,30);assert.equal(contents(app)[0],'Mensagem 96');
    app.type('Rascunho preservado');
    while(!app.nodes['previous-button'].hidden)await app.nodes['previous-button'].emit('click');
    assert.deepEqual(contents(app),Array.from({length:125},(_,index)=>'Mensagem '+(index+1)));
    app.document.emit('visibilitychange');await settle();
    assert.equal(contents(app).length,125);assert.equal(app.nodes['message-input'].value,'Rascunho preservado');
    assert.equal(app.state.acknowledgements.flat().length,125);
});
test('polling drena125 novidades sem pular para snapshot e confirma cada página exibida',async t=>{
    const app=setup(t,{messages:seedMessages(125)});await settle();
    const initialLast=app.normalizedMessages().at(-1).id;app.state.messages.push(...seedMessages(125,125));
    const afterStart=app.calls.length;app.nodes['refresh-button'].emit('click');await settle();
    const recent=app.calls.slice(afterStart).filter(call=>new URL(call.url).searchParams.has('apos'));
    assert.equal(recent.length,5);assert.equal(new URL(recent[0].url).searchParams.get('apos'),initialLast);
    const all=app.normalizedMessages();assert.equal(new URL(recent[1].url).searchParams.get('apos'),all[154].id);assert.equal(new URL(recent[2].url).searchParams.get('apos'),all[184].id);
    assert.deepEqual(contents(app),Array.from({length:155},(_,index)=>'Mensagem '+(index+96)));
    assert.deepEqual(app.state.acknowledgements.map(ids=>ids.length),[30,30,30,30,30,5]);
    assert.equal(new Set(app.state.acknowledgements.flat()).size,155);
});
test('falha em página intermediária preserva cursor e retoma sem saltar ou ACK de página perdida',async t=>{
    const app=setup(t,{messages:seedMessages(125)});await settle();app.state.messages.push(...seedMessages(75,125));app.state.afterFailureAt=2;
    app.type('Texto mantido');app.nodes['refresh-button'].emit('click');await settle();
    assert.equal(contents(app).length,60);assert.deepEqual(app.state.acknowledgements.map(ids=>ids.length),[30,30]);
    const failed=app.calls.filter(call=>new URL(call.url).searchParams.has('apos')).at(-1).url;
    app.nodes['refresh-button'].emit('click');await settle();
    const after=app.calls.filter(call=>new URL(call.url).searchParams.has('apos'));
    assert.equal(after[2].url,failed);assert.equal(contents(app).length,105);assert.equal(new Set(contents(app)).size,105);
    assert.deepEqual(app.state.acknowledgements.map(ids=>ids.length),[30,30,30,15]);assert.equal(app.nodes['message-input'].value,'Texto mantido');
});
test('página anterior aguarda polling em curso, preserva âncora e falha mantém histórico e rascunho',async t=>{
    const app=setup(t,{messages:seedMessages(125)});await settle();
    Object.defineProperty(app.nodes.messages,'scrollHeight',{get(){return this.children.length*60;}});app.nodes.messages.scrollTop=400;
    const gate=deferred();app.state.afterGate=gate;app.state.messages.push(...seedMessages(40,125));app.type('Continuo digitando');
    app.nodes['refresh-button'].emit('click');await settle();const earlier=app.nodes['previous-button'].emit('click');
    assert.equal(app.calls.filter(call=>new URL(call.url).searchParams.has('antes')).length,0);
    gate.resolve();await earlier;await settle();
    assert.deepEqual(contents(app),Array.from({length:100},(_,index)=>'Mensagem '+(index+66)));
    assert.equal(new Set(contents(app)).size,100);assert.equal(app.nodes.messages.scrollTop,2200);
    assert.equal(app.nodes['message-input'].value,'Continuo digitando');
    const previousContents=contents(app);app.state.previousStatus=503;await app.nodes['previous-button'].emit('click');
    assert.deepEqual(contents(app),previousContents);assert.equal(app.nodes['message-input'].value,'Continuo digitando');
    app.state.previousStatus=200;await app.nodes['previous-button'].emit('click');assert.equal(contents(app).length,130);
});
test('mensagem recebida depois da listagem não entra no ACK até ser buscada; lista vazia não confirma',async t=>{
    const empty=setup(t);await settle();assert.equal(empty.calls.filter(call=>new URL(call.url).pathname.endsWith('/read')).length,0);
    const app=setup(t,{messages:seedMessages(1)});await settle();
    app.state.messages.push(...seedMessages(1,1));let added=false;
    app.state.onListed=()=>{if(!added){added=true;app.state.messages.push(...seedMessages(1,2));}};
    app.nodes['refresh-button'].emit('click');await settle();
    assert.deepEqual(contents(app),['Mensagem 1','Mensagem 2']);assert.equal(app.state.acknowledgements.flat().length,2);
    app.state.onListed=null;app.nodes['refresh-button'].emit('click');await settle();
    assert.deepEqual(contents(app),['Mensagem 1','Mensagem 2','Mensagem 3']);assert.equal(app.state.acknowledgements.flat().length,3);
});

test('ACK503 permanece pendente e retenta os mesmos IDs exibidos após renovação de token',async t=>{
    const app=setup(t,{messages:seedMessages(2),markStatus:503});await settle();const failed=app.state.acknowledgements[0];
    app.type('Rascunho');app.state.markStatus=200;app.state.session={access_token:'renewed',user:{id:'student-1'}};app.state.authChanged('TOKEN_REFRESHED',app.state.session);
    app.nodes['refresh-button'].emit('click');await settle();
    assert.deepEqual(app.state.acknowledgements,[failed,failed]);
    const ack=app.calls.filter(call=>new URL(call.url).pathname.endsWith('/read')).at(-1);assert.equal(ack.headers.Authorization,'Bearer renewed');
    assert.equal(app.nodes['message-input'].value,'Rascunho');assert.doesNotMatch(app.nodes['channel-status'].textContent,/Não foi possível confirmar/);
    app.nodes['refresh-button'].emit('click');await settle();assert.equal(app.state.acknowledgements.length,2);
});
test('troca de sessão durante página anterior ou ACK pendente impede conteúdo e novas confirmações',async t=>{
    for(const phase of ['previous','ack']){
        const app=setup(t,{messages:seedMessages(65),markStatus:phase==='ack'?503:200});await settle();app.type('Rascunho copiável');
        const gate=deferred();if(phase==='previous')app.state.previousGate=gate;else{app.state.markGate=gate;app.state.markStatus=200;}
        const action=phase==='previous'?app.nodes['previous-button'].emit('click'):app.nodes['refresh-button'].emit('click');await settle();
        app.state.session={access_token:'other',user:{id:'student-2'}};app.state.authChanged('SIGNED_IN',app.state.session);const count=app.calls.length;
        gate.resolve();await action;await settle();
        assert.equal(app.calls.length,count);assert.equal(app.nodes.messages.children.length,0);assert.equal(app.nodes['previous-button'].hidden,true);
        assert.equal(app.nodes['message-input'].value,'Rascunho copiável');assert.equal(app.nodes['message-input'].readOnly,true);assert.equal(app.timers.size,0);
    }
});
test('página negada limpa histórico; falha anterior preserva chave de envio idempotente',async t=>{
    const app=setup(t,{messages:seedMessages(65)});await settle();app.type('Envio pendente');app.state.sendStatus=503;await app.submit();
    app.state.previousStatus=503;await app.nodes['previous-button'].emit('click');app.state.sendStatus=201;await app.submit();
    const sent=app.calls.filter(call=>call.method==='POST'&&!new URL(call.url).pathname.endsWith('/read'));assert.equal(sent.length,2);assert.equal(JSON.parse(sent[0].body).client_request_id,JSON.parse(sent[1].body).client_request_id);
    app.type('Novo rascunho');app.state.previousStatus=403;await app.nodes['previous-button'].emit('click');
    assert.equal(app.nodes.messages.children.length,0);assert.equal(app.nodes['message-input'].value,'Novo rascunho');assert.equal(app.timers.size,0);
});
test('página estrangeira, repetida ou com ordem duplicada não mistura histórico nem envia ACK',async t=>{
    for(const corruption of ['project','repeat','order']){
        const app=setup(t,{messages:seedMessages(2)});await settle();const existing=app.normalizedMessages().at(-1);app.state.messages.push(...seedMessages(1,2));
        app.state.pageMutator=(data)=>{if(corruption==='project'){data.projeto.id='123e4567-e89b-42d3-a456-426614174007';for(const row of data.mensagens)row.id_projeto=data.projeto.id;}else if(corruption==='repeat'){data.mensagens=[existing];data.cursor_anterior=existing.id;}else data.mensagens[0].ordem_canal=existing.ordem_canal;};
        const ackCount=app.state.acknowledgements.length;app.nodes['refresh-button'].emit('click');await settle();
        assert.deepEqual(contents(app),['Mensagem 1','Mensagem 2']);assert.equal(app.state.acknowledgements.length,ackCount);
    }
    const malformed=setup(t,{search:'?project='});await settle();assert.equal(malformed.calls.length,0);
});

test('na moldura: usa o cliente de window.metis, não cria outro nem busca /api/config; menu indisponível não impede', async t => {
    const app = setup(t); await settle();
    assert.equal(app.state.clientesCriados, 0);
    assert.ok(!app.calls.some(call => call.url.endsWith('/api/config')));
    assert.equal(app.nodes['message-input'].disabled, false);
    const falha = setup(t, { metis: 'falha' }); await settle();
    assert.equal(falha.nodes['message-input'].disabled, false);
});

test('na moldura: sem cliente ou sem moldura mostra erro em frase e não consulta o canal', async t => {
    for (const metis of ['sem-cliente', 'nenhuma']) {
        const app = setup(t, { metis }); await settle();
        assert.equal(app.calls.length, 0);
        assert.match(app.nodes.error.textContent, /Atualize para tentar de novo/);
        assert.equal(app.nodes['send-button'].disabled, true);
    }
});

test('na moldura: com semAcesso a página não chama a API', async t => {
    const app = setup(t, { metis: 'sem-acesso' }); await settle();
    assert.equal(app.calls.length, 0);
    assert.equal(app.nodes['channel-status'].textContent, '');
});

test('mensagens: página dentro da moldura, com os ids do canal e sem navegação própria', () => {
    assert.match(html, /<metis-shell atual="mensagens" trilha="Mensagens" largura="total">/);
    assert.doesNotMatch(html, /SGTCA|<header|<main|<script>|\son[a-z]+=|--purple/);
    assert.equal((html.match(/btn--primary/g) || []).length, 1);
});

// ───── F1-K: duas colunas, dia agrupado, Enter e Shift + Enter ─────
const HOJE = Date.parse('2026-11-16T15:00:00Z');
class DataFixa extends Date { constructor(...args) { super(...(args.length ? args : [HOJE])); } static now() { return HOJE; } }

test('F1-K mensagens são agrupadas por dia (Hoje, Ontem, data), com o autor só no começo da sequência', async t => {
    const app = setup(t, { DateImpl: DataFixa, messages: [
        { id: 'm1', conteudo: 'Primeira', criado_em: '2026-11-13T12:00:00Z' },
        { id: 'm2', conteudo: 'Segunda, logo depois', criado_em: '2026-11-13T12:02:00Z' },
        { id: 'm3', conteudo: 'Ontem à tarde', criado_em: '2026-11-15T12:00:00Z' },
        { id: 'm4', conteudo: 'Resposta de hoje', criado_em: '2026-11-16T12:00:00Z', enviado_por: 'student-1' },
    ] });
    await settle();
    const filhos = app.nodes.messages.children;
    assert.deepEqual(filhos.filter(n => n.className === 'msg-day').map(n => n.textContent), ['Sexta-feira, 13 de novembro', 'Ontem', 'Hoje']);
    assert.deepEqual(filhos.map(n => (n.className === 'msg-day' ? 'dia' : 'msg')), ['dia', 'msg', 'msg', 'dia', 'msg', 'dia', 'msg']);
    const [, m1, m2, , m3, , m4] = filhos;
    assert.equal(m1.className, 'message'); assert.equal(m1.children[0].className, 'author');
    assert.equal(m2.className, 'message seq'); assert.match(m2.children[0].className, /sr-only/);
    assert.equal(m3.className, 'message'); assert.equal(m3.children[0].className, 'author');
    assert.match(m4.className, /mine/); assert.match(m4.children[0].className, /sr-only/);
    assert.equal(m1.children[2].title.length > 0, true, 'a data completa fica no title da hora');
    // coluna da esquerda: interlocutor, iniciais e prévia da última mensagem
    assert.equal(app.nodes['conversation-name'].textContent, 'Docente sintético');
    assert.equal(app.nodes['head-name'].textContent, 'Docente sintético');
    assert.equal(app.nodes['conversation-avatar'].textContent, 'DS');
    assert.equal(app.nodes['conversation-preview'].textContent, 'Você: Resposta de hoje');
});

test('F1-K sem mensagens mostra estado vazio com frase, sem separador de dia', async t => {
    const app = setup(t, { DateImpl: DataFixa }); await settle();
    const [vazio] = app.nodes.messages.children;
    assert.equal(app.nodes.messages.children.length, 1);
    assert.match(vazio.className, /empty/);
    assert.equal(vazio.children[1].textContent, 'Nenhuma mensagem ainda');
    assert.equal(app.nodes['conversation-preview'].textContent, 'Nenhuma mensagem ainda.');
});

test('F1-K Enter envia, Shift + Enter só quebra a linha e Enter durante a composição não envia', async t => {
    const app = setup(t); await settle(); app.type('Olá, professor');
    const enviados = () => app.calls.filter(c => c.method === 'POST' && !c.url.endsWith('/read')).length;
    let impedidos = 0; const impedir = () => { impedidos++; };
    await app.nodes['message-input'].emit('keydown', { key: 'Enter', shiftKey: true, preventDefault: impedir }); await settle();
    assert.equal(enviados(), 0); assert.equal(impedidos, 0, 'Shift + Enter deixa o navegador quebrar a linha');
    await app.nodes['message-input'].emit('keydown', { key: 'Enter', isComposing: true, preventDefault: impedir }); await settle();
    assert.equal(enviados(), 0);
    await app.nodes['message-input'].emit('keydown', { key: 'a', preventDefault: impedir }); await settle();
    assert.equal(enviados(), 0);
    await app.nodes['message-input'].emit('keydown', { key: 'Enter', preventDefault: impedir }); await settle();
    assert.equal(enviados(), 1); assert.equal(impedidos, 1);
    assert.equal(app.nodes['message-input'].value, '');
    // campo vazio: Enter não envia nada
    await app.nodes['message-input'].emit('keydown', { key: 'Enter', preventDefault: impedir }); await settle();
    assert.equal(enviados(), 1);
});

test('F1-K contador avisa perto do limite de 2000 caracteres', async t => {
    const app = setup(t); await settle();
    app.type('a'.repeat(1799)); assert.equal(app.nodes['character-count'].className, 'num');
    app.type('a'.repeat(1800)); assert.equal(app.nodes['character-count'].className, 'num is-near');
    assert.equal(app.nodes['character-count'].textContent, '1800 / 2000');
});

test('F1-K página em duas colunas: lista de conversas, link de voltar, campo fixo e ajuda de teclado', () => {
    for (const id of ['conversation-name', 'conversation-preview', 'conversation-avatar', 'head-name', 'back-link', 'message-form', 'messages']) assert.ok(html.includes(`id="${id}"`), id);
    assert.match(html, /<aside class="msg__lista"/);
    assert.match(html, /Enter envia · Shift \+ Enter quebra a linha/);
    assert.match(html, /<label class="sr-only" for="message-input">/);
});

test('F1-R2 (achado 8): orientadora sem projeto escolhido vê como abrir a conversa, sem pedir o canal (sem 400)', async t => {
    const app = setup(t, { metis: 'professor' }); await settle();
    // UI-MENSAGENS-2: só a lista de conversas é pedida; o canal não (o servidor recusaria /model sem projeto).
    assert.deepEqual(app.calls.map(c => new URL(c.url).pathname), ['/api/message-channel/channels']);
    const vazio = app.nodes.messages.children[0];
    assert.equal(vazio.className, 'empty msg-vazio');
    assert.equal(vazio.children[1].textContent, 'Escolha um orientando');
    assert.match(vazio.children[2].textContent, /Escolha um orientando na lista de conversas ou abra Orientandos/);
    assert.equal(vazio.children[3].href, '/teacher'); assert.equal(vazio.children[3].textContent, 'Ir para Orientandos');
    assert.equal(app.nodes['message-input'].disabled, true); assert.equal(app.nodes['send-button'].disabled, true);
    assert.equal(app.nodes['back-link'].href, '/teacher'); assert.equal(app.nodes.error.textContent, '');
    // Com projeto na URL, a orientadora abre o canal normalmente.
    const comProjeto = setup(t, { metis: 'professor', search: '?project=123e4567-e89b-42d3-a456-426614174002' }); await settle();
    assert.ok(comProjeto.calls.some(c => new URL(c.url).pathname === '/api/message-channel/model'));
    // Sem o papel na moldura, a recusa do servidor (PROJECT_REQUIRED) vira o mesmo estado vazio, não erro.
    const semPapel = setup(t, { modelStatus: 400, modelCode: 'PROJECT_REQUIRED' }); await settle();
    assert.equal(semPapel.nodes.messages.children[0].children[1].textContent, 'Escolha um orientando');
    assert.equal(semPapel.nodes.error.textContent, '');
    // Outro 400 continua sendo erro.
    const outro = setup(t, { modelStatus: 400 }); await settle();
    assert.equal(outro.nodes.error.textContent, 'Canal indisponível.');
});

// ---------------------------------------------------------------------------------------------------------------
// UI-MENSAGENS-2: lista de conversas na coluna esquerda e tema do trabalho na barra do topo.
const P1 = '123e4567-e89b-42d3-a456-426614174002', P2 = '123e4567-e89b-42d3-a456-426614174012', P3 = '123e4567-e89b-42d3-a456-426614174013';
const canal = (id, nome, tema, extra = {}) => ({ projeto: { id, tema, estado: 'em_producao' }, contraparte: { nome }, ultima_mensagem: null, nao_lidas: 0, estado_canal: 'aberto', ...extra });
const tresCanais = () => [
    canal(P2, 'Bruno Sintético', 'Leitura literária nos anos finais', { ultima_mensagem: { trecho: 'Posso trocar o capítulo?', em: new Date().toISOString(), minha: false }, nao_lidas: 3 }),
    canal(P1, 'Docente sintético', 'Tema sintético do trabalho'),
    canal(P3, 'Carla Sintética', 'Um tema bem longo sobre robótica com sucata como apoio ao ensino de frações', { ultima_mensagem: { trecho: 'Obrigada!', em: '2026-09-01T12:00:00Z', minha: true } }),
];
const itens = app => app.nodes['conversation-list'].children.map(li => li.children[0]);
const partes = a => { const [avatar, body] = a.children; const [top, tema, previa] = body.children; return { avatar, nome: top.children[0], hora: top.children[1], selo: top.children[2], falado: top.children[3], tema, previa }; };

test('UI-MENSAGENS-2 professor vê todos os orientandos na lista: nome, tema numa linha, trecho, hora e selo de não lidas', async t => {
    const app = setup(t, { metis: 'professor', search: '?project=' + P1, channels: tresCanais() }); await settle();
    const lista = itens(app);
    assert.equal(lista.length, 3);
    const b = partes(lista[0]);
    assert.equal(b.nome.textContent, 'Bruno Sintético'); assert.equal(b.tema.textContent, 'Leitura literária nos anos finais'); assert.equal(b.tema.className, 'msg__tema-item');
    assert.equal(b.previa.textContent, 'Posso trocar o capítulo?'); assert.match(b.hora.textContent, /^\d{2}:\d{2}$/);
    assert.equal(b.selo.textContent, '3'); assert.equal(b.selo.attributes['aria-hidden'], 'true'); assert.equal(b.falado.textContent, ', 3 mensagens não lidas');
    assert.match(lista[0].className, /tem-novas/); assert.equal(b.avatar.textContent, 'BS');
    assert.equal(partes(lista[2]).previa.textContent, 'Você: Obrigada!'); assert.equal(partes(lista[2]).selo, undefined);
    assert.equal(lista[0].href, '/messages?project=' + P2);
    // Só a conversa aberta tem aria-current; o item fixo de reserva some quando a conversa está na lista.
    assert.deepEqual(lista.map(a => a.attributes['aria-current'] ?? null), [null, 'page', null]);
    assert.equal(app.nodes['conversation-current'].hidden, true);
    // Barra do topo: nome e tema (o corte com reticências é do CSS; o texto inteiro fica no title).
    assert.equal(app.nodes['head-topic'].textContent, 'Tema sintético do trabalho');
    assert.equal(app.nodes['head-topic'].attributes.title, 'Tema sintético do trabalho');
    assert.equal(app.nodes['messages-layout'].attributes['data-view'], 'conversa');
    assert.deepEqual(app.state.channelQueries[0], { limit: '30' });
});

test('UI-MENSAGENS-2 clicar abre a conversa sem recarregar, muda ?project= e guarda o rascunho de cada conversa', async t => {
    const app = setup(t, { metis: 'professor', search: '?project=' + P1, channels: tresCanais(), messages: [{ id: 'm1', conteudo: 'Oi', criado_em: '2026-09-10T12:00:00Z' }] }); await settle();
    app.type('Rascunho para o Docente');
    let prevented = false;
    itens(app)[2].emit('click', { preventDefault() { prevented = true; } }); await settle();
    assert.equal(prevented, true);
    assert.deepEqual(app.state.pushed, ['/messages?project=' + P3]);
    const model = app.calls.filter(c => new URL(c.url).pathname === '/api/message-channel/model').at(-1);
    assert.equal(new URL(model.url).searchParams.get('project'), P3);
    assert.deepEqual(itens(app).map(a => a.attributes['aria-current'] ?? null), [null, null, 'page']);
    assert.equal(partes(itens(app)[0]).selo.textContent, '3', 'as outras conversas mantêm o selo');
    assert.equal(partes(itens(app)[2]).selo, undefined, 'a conversa aberta e carregada não mostra selo');
    assert.equal(app.nodes['head-topic'].textContent, tresCanais()[2].projeto.tema);
    assert.equal(app.nodes['message-input'].value, '', 'o rascunho de outra conversa não vem junto');
    // Voltar ao primeiro: o rascunho reaparece.
    itens(app)[1].emit('click'); await settle();
    assert.equal(app.nodes['message-input'].value, 'Rascunho para o Docente');
    assert.equal(app.state.pushed.at(-1), '/messages?project=' + P1);
    // Ctrl/Cmd + clique fica com o navegador (abre outra aba).
    const antes = app.calls.length; let impedido = false;
    itens(app)[0].emit('click', { ctrlKey: true, preventDefault() { impedido = true; } }); await settle();
    assert.equal(impedido, false); assert.equal(app.calls.length, antes);
});

test('UI-MENSAGENS-2 lista navegável pelo teclado: setas, Home e End movem o foco entre as conversas', async t => {
    const app = setup(t, { metis: 'professor', search: '?project=' + P1, channels: tresCanais() }); await settle();
    const lista = itens(app);
    let prevented = false;
    lista[0].emit('keydown', { key: 'ArrowDown', preventDefault() { prevented = true; } });
    assert.equal(lista[1].focused, true); assert.equal(prevented, true);
    lista[1].emit('keydown', { key: 'End' }); assert.equal(lista[2].focused, true);
    lista[2].emit('keydown', { key: 'ArrowDown' }); // no fim, fica no último
    lista[2].emit('keydown', { key: 'Home' }); assert.equal(lista[0].focused, true);
    lista[0].emit('keydown', { key: 'ArrowUp' });
    let outra = false; lista[0].emit('keydown', { key: 'a', preventDefault() { outra = true; } }); assert.equal(outra, false);
    assert.match(html, /<nav class="msg__convs" aria-labelledby="conversations-title">\s*<ul class="msg__itens" id="conversation-list"/);
    assert.match(html, /a\.msg__conv:focus-visible \{ outline: none; box-shadow: inset var\(--focus\); \}/);
});

test('UI-MENSAGENS-2 nomes, temas e trechos hostis aparecem como texto (nunca HTML)', async t => {
    const hostil = '<img src=x onerror=alert(1)>';
    const app = setup(t, { metis: 'professor', search: '?project=' + P1, channels: [canal(P1, hostil, hostil), canal(P2, hostil, hostil, { ultima_mensagem: { trecho: hostil, em: '2026-09-10T12:00:00Z', minha: false }, nao_lidas: 1 })] }); await settle();
    const p = partes(itens(app)[1]);
    assert.equal(p.nome.textContent, hostil); assert.equal(p.tema.textContent, hostil); assert.equal(p.previa.textContent, hostil);
    assert.equal(app.nodes['head-topic'].textContent, hostil);
    assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
});

test('UI-MENSAGENS-2 celular: sem ?project= a lista é a primeira tela; Voltar da conversa leva à lista', async t => {
    const aluno = setup(t, { channels: [canal(P1, 'Docente sintético', 'Tema sintético do trabalho')] }); await settle();
    assert.equal(aluno.nodes['messages-layout'].attributes['data-view'], 'lista', 'o aluno também começa pela lista no celular');
    assert.ok(aluno.calls.some(c => new URL(c.url).pathname.endsWith('/messages')), 'no computador a conversa do aluno já abre ao lado');
    itens(aluno)[0].emit('click'); await settle();
    assert.equal(aluno.nodes['messages-layout'].attributes['data-view'], 'conversa');
    assert.equal(aluno.calls.filter(c => new URL(c.url).pathname === '/api/message-channel/model').length, 1, 'mesma conversa: não reabre');
    let prevented = false; aluno.nodes['list-back'].emit('click', { preventDefault() { prevented = true; } });
    assert.equal(prevented, true); assert.equal(aluno.nodes['messages-layout'].attributes['data-view'], 'lista'); assert.equal(aluno.state.pushed.at(-1), '/messages');
    // Com ?project= na URL a conversa abre direto.
    const direto = setup(t, { search: '?project=' + P1 }); await settle();
    assert.equal(direto.nodes['messages-layout'].attributes['data-view'], 'conversa');
    const celular = html.slice(html.indexOf('@media (max-width: 860px)'));
    assert.match(celular, /\.msg\[data-view="lista"\] \.msg__painel \{ display: none; \}/);
    assert.match(celular, /\.msg\[data-view="conversa"\] \.msg__lista \{ display: none; \}/);
    assert.match(celular, /#list-back \{ display: inline-flex; \}/); assert.match(celular, /#back-link \{ display: none; \}/);
});

test('UI-MENSAGENS-2 tema longo corta com reticências; conversa fora da página carregada busca o tema pelo filtro do projeto', async t => {
    assert.match(html, /\.msg__tema-topo \{ flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/);
    assert.match(html, /\.msg__tema-item \{ display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/);
    const muitos = Array.from({ length: 31 }, (_, n) => canal(`123e4567-e89b-42d3-a456-4266141740${String(n + 20).padStart(2, '0')}`, `Aluno ${n}`, `Tema ${n}`));
    const app = setup(t, { metis: 'professor', search: '?project=' + P1, channels: [...muitos, canal(P1, 'Docente sintético', 'Tema do projeto aberto')] }); await settle();
    assert.equal(itens(app).length, 30); assert.equal(app.nodes['channels-more'].hidden, false);
    assert.equal(app.nodes['head-topic'].textContent, 'Tema do projeto aberto');
    assert.ok(app.state.channelQueries.some(q => q.project === P1));
    app.nodes['channels-more'].emit('click'); await settle();
    assert.equal(itens(app).length, 32); assert.equal(app.nodes['channels-more'].hidden, true);
    assert.equal(app.state.channelQueries.at(-1).cursor, 'c30');
});

test('UI-MENSAGENS-2 a lista atualiza junto com a atualização de 20 s (sem relógio extra), não confirma leitura e falha sem derrubar a conversa', async t => {
    const app = setup(t, { search: '?project=' + P1, channels: [canal(P1, 'Docente sintético', 'Tema')], messages: [{ id: 'm1', conteudo: 'Oi', criado_em: '2026-09-10T12:00:00Z' }] }); await settle();
    assert.equal([...app.timers.values()].filter(timer => timer.ms === 20000).length, 1, 'um só relógio de 20 s');
    const antes = app.state.channelQueries.length;
    app.state.channels = [canal(P1, 'Docente sintético', 'Tema', { nao_lidas: 0, ultima_mensagem: { trecho: 'Nova', em: '2026-09-10T12:05:00Z', minha: false } }), canal(P2, 'Bruno Sintético', 'Outro tema', { nao_lidas: 2 })];
    [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    assert.equal(app.state.channelQueries.length, antes + 1);
    assert.equal(itens(app).length, 2); assert.equal(partes(itens(app)[1]).selo.textContent, '2');
    assert.ok(app.calls.filter(c => new URL(c.url).pathname.endsWith('/channels')).every(c => !c.method), 'a lista só lê (GET)');
    // Aba oculta: nada.
    app.document.visibilityState = 'hidden'; const n = app.calls.length;
    [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle(); assert.equal(app.calls.length, n);
    // Falha da lista: aviso discreto; a conversa segue.
    app.document.visibilityState = 'visible'; app.state.channelsStatus = 503;
    [...app.timers.values()].find(timer => timer.ms === 20000).fn(); await settle();
    assert.match(app.nodes['conversation-note'].textContent, /Não foi possível atualizar a lista de conversas/);
    assert.equal(itens(app).length, 2, 'a lista anterior fica'); assert.equal(app.nodes['send-button'].disabled, true);
    app.type('Ainda envio'); assert.equal(app.nodes['send-button'].disabled, false);
});

test('UI-MENSAGENS-2 orientador sem projeto: lista ao lado, relógio próprio de 20 s e escolha abre a conversa; lista adulterada é recusada', async t => {
    const app = setup(t, { metis: 'professor', channels: tresCanais() }); await settle();
    assert.equal(itens(app).length, 3); assert.ok(itens(app).every(a => !a.attributes['aria-current']));
    assert.equal(app.nodes['conversation-current'].hidden, true);
    assert.equal(app.nodes['messages-layout'].attributes['data-view'], 'lista');
    assert.equal([...app.timers.values()].filter(timer => timer.ms === 20000).length, 1);
    itens(app)[0].emit('click'); await settle();
    assert.ok(app.calls.some(c => new URL(c.url).pathname === `/api/message-channel/${P2}/messages`));
    assert.equal(app.nodes['head-name'].textContent, 'Bruno Sintético', 'sem mensagens, o nome vem da lista');
    assert.equal(app.nodes['head-topic'].textContent, 'Leitura literária nos anos finais');
    assert.equal(app.nodes['send-button'].disabled, true); app.type('Olá, Bruno'); assert.equal(app.nodes['send-button'].disabled, false);
    for (const channelsMutator of [d => { d.canais[0].projeto.id = 'x'; }, d => { d.canais[0].nao_lidas = -1; }, d => { d.canais[0].ultima_mensagem = { trecho: 1 }; }, d => { d.proximo_cursor = 'a|b'; }, d => { d.canais.push(d.canais[0]); }]) {
        const bad = setup(t, { metis: 'professor', channels: tresCanais(), channelsMutator }); await settle();
        assert.equal(itens(bad).length, 0); assert.match(bad.nodes['conversation-note'].textContent, /Não foi possível/);
    }
});

// R8-FIX I-1: no celular, com a lista na tela, a conversa carregada atrás não é lida de verdade e não pode confirmar leitura.
const celular = app => { app.window.matchMedia = query => ({ matches: query === '(max-width: 860px)' }); };
const relogio = app => [...app.timers.values()].find(timer => timer.ms === 20000);
const caminho = c => new URL(c.url).pathname;
test('R8-FIX I-1 celular: com a lista na tela a conversa de trás não confirma leitura, não se atualiza e mantém o selo; ao voltar, atualiza e confirma', async t => {
    const app = setup(t, { search: '?project=' + P1, channels: [canal(P1, 'Docente sintético', 'Tema')], messages: [{ id: 'm1', conteudo: 'Oi', criado_em: '2026-09-10T12:00:00Z' }] });
    celular(app); await settle();
    assert.equal(app.state.acknowledgements.length, 1, 'conversa à vista: confirma a leitura');
    assert.equal(partes(itens(app)[0]).selo, undefined);
    // Volta para a lista. Chega mensagem nova do orientador; o servidor conta 1 não lida.
    app.state.messages.push({ id: 'm2', conteudo: 'Nova escondida', criado_em: '2026-09-10T12:05:00Z' });
    app.state.channels = [canal(P1, 'Docente sintético', 'Tema', { nao_lidas: 1, ultima_mensagem: { trecho: 'Nova escondida', em: '2026-09-10T12:05:00Z', minha: false } })];
    app.nodes['list-back'].emit('click'); await settle();
    assert.equal(app.nodes['messages-layout'].attributes['data-view'], 'lista');
    const antes = app.calls.length;
    relogio(app).fn(); await settle();
    app.document.emit('visibilitychange'); app.window.emit('online'); await settle();
    const novas = app.calls.slice(antes);
    assert.ok(novas.some(c => caminho(c) === '/api/message-channel/channels'), 'a lista segue atualizando');
    assert.ok(novas.every(c => !caminho(c).endsWith('/messages') && !caminho(c).endsWith('/read')), 'nem busca nem confirma a conversa escondida');
    assert.equal(app.state.acknowledgements.length, 1);
    assert.equal(partes(itens(app)[0]).selo.textContent, '1', 'o selo da conversa fica na lista');
    assert.equal(partes(itens(app)[0]).previa.textContent, 'Nova escondida');
    // Voltar para a conversa: atualiza e confirma só agora.
    itens(app)[0].emit('click'); await settle();
    assert.equal(app.nodes['messages-layout'].attributes['data-view'], 'conversa');
    assert.equal(app.state.acknowledgements.length, 2);
    assert.ok(app.state.acknowledgements[1].length === 1, 'confirma a mensagem recém-exibida');
    assert.equal(partes(itens(app)[0]).selo, undefined, 'conversa à vista: selo zerado');
    assert.ok(app.nodes.messages.children.some(node => node.children?.[1]?.textContent === 'Nova escondida'));
});

test('R8-FIX I-1 celular: Voltar do navegador para a lista também suspende; no computador (duas colunas) nada muda', async t => {
    const movel = setup(t, { search: '?project=' + P1, channels: [canal(P1, 'Docente sintético', 'Tema')], messages: [{ id: 'm1', conteudo: 'Oi', criado_em: '2026-09-10T12:00:00Z' }] });
    celular(movel); await settle();
    movel.window.location.search = ''; movel.window.emit('popstate'); await settle();
    assert.equal(movel.nodes['messages-layout'].attributes['data-view'], 'lista');
    const antes = movel.calls.length; movel.state.messages.push({ id: 'm2', conteudo: 'Escondida', criado_em: '2026-09-10T12:05:00Z' });
    relogio(movel).fn(); await settle();
    assert.ok(movel.calls.slice(antes).every(c => !caminho(c).endsWith('/messages') && !caminho(c).endsWith('/read')));
    // Computador: a lista na tela não esconde a conversa, que continua atualizando e confirmando.
    const desktop = setup(t, { search: '?project=' + P1, channels: [canal(P1, 'Docente sintético', 'Tema')], messages: [{ id: 'm1', conteudo: 'Oi', criado_em: '2026-09-10T12:00:00Z' }] });
    desktop.window.matchMedia = () => ({ matches: false }); await settle();
    desktop.nodes['list-back'].emit('click'); await settle();
    desktop.state.messages.push({ id: 'm2', conteudo: 'À vista', criado_em: '2026-09-10T12:05:00Z' });
    relogio(desktop).fn(); await settle();
    assert.equal(desktop.state.acknowledgements.length, 2);
});

test('R8-FIX M-3 o aviso ao sair considera o rascunho de todas as conversas na memória, não só o do campo', async t => {
    const app = setup(t, { metis: 'professor', search: '?project=' + P1, channels: tresCanais(), messages: [{ id: 'm1', conteudo: 'Oi', criado_em: '2026-09-10T12:00:00Z' }] }); await settle();
    const sair = () => { const event = { prevented: false }; event.preventDefault = () => { event.prevented = true; }; app.window.emit('beforeunload', event); return event; };
    assert.equal(sair().prevented, false, 'sem rascunho: sem aviso');
    app.type('Rascunho para o Docente');
    assert.equal(sair().prevented, true, 'rascunho no campo');
    itens(app)[2].emit('click'); await settle();
    assert.equal(app.nodes['message-input'].value, '');
    assert.equal(sair().prevented, true, 'rascunho de outra conversa ainda na memória');
    itens(app)[1].emit('click'); await settle();
    app.type('   ');
    assert.equal(sair().prevented, false, 'voltou, o campo ficou em branco e não sobra rascunho');
});
