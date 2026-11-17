'use strict';
// F0-G: tela de entrada METIS (index.html + login.js) e segundo passo (mfa.html + mfa.js).
// Os scripts reais rodam contra um DOM mínimo; nada aqui fala com serviço real.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ler = (...p) => readFileSync(join(__dirname, '..', ...p), 'utf8');
const guard = ler('public', 'login-guard.js');
const login = ler('public', 'login.js');
const mfa = ler('public', 'mfa.js');
const indexHtml = ler('index.html');
const mfaHtml = ler('mfa.html');

class El {
    constructor(doc, tag = 'div', id = null) {
        Object.assign(this, { doc, tagName: tag.toUpperCase(), id, value: '', type: 'text', hidden: false, disabled: false, textContent: '', className: '', children: [], attrs: {}, listeners: {} });
        this.classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
        this.style = {};
        if (id) doc.ids[id] = this;
    }
    add(child) { this.children.push(child); child.parent = this; return child; }
    append(child) { if (typeof child === 'string') { this.textContent += child; return; } if (child.parent) child.parent.children = child.parent.children.filter(c => c !== child); this.add(child); }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    async fire(type, event = {}) { const ev = { preventDefault() { ev.defaultPrevented = true; }, ...event }; for (const fn of this.listeners[type] || []) await fn(ev); return ev; }
    setAttribute(name, value) { this.attrs[name] = String(value); }
    getAttribute(name) { return this.attrs[name] ?? null; }
    removeAttribute(name) { delete this.attrs[name]; }
    focus() { this.doc.activeElement = this; }
    select() {}
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    querySelectorAll(sel) { return this.all().filter(c => c.tagName === sel.toUpperCase()); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const novoDoc = () => { const doc = { ids: {}, activeElement: null }; doc.getElementById = id => doc.ids[id] || null; return doc; };
const esperar = () => new Promise(r => setImmediate(r));

// ───────────────────────── entrada (senha) ─────────────────────────
function montarLogin({ signIn, me = { ok: true, status: 200, body: { data: { perfil: { funcao: 'aluno' } } } } } = {}) {
    const doc = novoDoc();
    for (const id of ['login-form', 'email-field', 'password-field', 'alert-box', 'alert-message', 'submit-label', 'toggle-password-text']) new El(doc, 'div', id);
    const email = new El(doc, 'input', 'email-input'), senha = new El(doc, 'input', 'password-input');
    senha.type = 'password';
    const botao = new El(doc, 'button', 'submit-btn'); botao.disabled = true;
    const toggle = new El(doc, 'button', 'toggle-password-btn'); toggle.setAttribute('aria-pressed', 'false');
    doc.ids['toggle-password-text'].textContent = 'mostrar';
    const icone = new El(doc, 'svg', 'alert-icon'); icone.add(new El(doc, 'use'));
    const chamadas = [];
    const auth = {
        async getSession() { return { data: { session: null } }; },
        async signInWithPassword(c) { chamadas.push(c); return signIn ? signIn(c) : { data: {}, error: { status: 400, message: 'Invalid login credentials' } }; },
        async signOut() {},
    };
    const window = { location: { protocol: 'http:', origin: 'http://local.test', href: '' }, supabase: { createClient: () => ({ auth }) } };
    const logs = [];
    const context = vm.createContext({
        window, document: doc, setTimeout: fn => fn(),
        fetch: async url => url.endsWith('/api/config')
            ? { ok: true, json: async () => ({ supabaseUrl: 'http://local.test', supabaseAnon: 'synthetic' }) }
            : { ok: me.ok, status: me.status, json: async () => me.body },
        console: { error: (...a) => logs.push(a), log: (...a) => logs.push(a), warn: (...a) => logs.push(a) },
    });
    vm.runInContext(guard, context);
    vm.runInContext(login, context);
    return { doc, email, senha, botao, toggle, chamadas, window, logs, form: doc.ids['login-form'], alerta: doc.ids['alert-box'], msg: doc.ids['alert-message'] };
}

test('mostrar/ocultar senha troca o tipo do campo, aria-pressed e o rótulo, sem copiar a senha', async () => {
    const t = montarLogin();
    t.senha.value = 'senha-sintetica';
    await t.toggle.fire('click');
    assert.equal(t.senha.type, 'text');
    assert.equal(t.toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(t.doc.ids['toggle-password-text'].textContent, 'ocultar');
    await t.toggle.fire('click');
    assert.equal(t.senha.type, 'password');
    assert.equal(t.toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(t.doc.ids['toggle-password-text'].textContent, 'mostrar');
    for (const el of Object.values(t.doc.ids)) {
        if (el === t.senha) continue;
        assert.doesNotMatch(JSON.stringify({ a: el.attrs, x: el.textContent }), /senha-sintetica/);
    }
    // marcação: botão de verdade, controla o campo, nasce não pressionado
    assert.match(indexHtml, /<button type="button" id="toggle-password-btn" aria-controls="password-input" aria-pressed="false">/);
});

test('nenhuma mensagem distingue e-mail inexistente de senha errada', async () => {
    const textos = new Set();
    for (const erro of [
        { status: 400, message: 'Invalid login credentials', code: 'invalid_credentials' },
        { status: 400, message: 'User not found', code: 'user_not_found' },
        { status: 400, message: 'Email not confirmed', code: 'email_not_confirmed' },
        { status: 400, message: 'User is banned', code: 'user_banned' },
        { message: 'E-mail ou senha de demonstração inválidos.' },
    ]) {
        const t = montarLogin({ signIn: async () => ({ data: {}, error: erro }) });
        t.email.value = 'pessoa@example.test'; t.senha.value = 'x';
        await t.form.fire('submit'); await esperar();
        assert.equal(t.alerta.hidden, false);
        assert.equal(t.alerta.className, 'field__error');
        textos.add(t.msg.textContent);
        assert.equal(t.botao.disabled, false, 'o botão volta a funcionar depois do erro');
    }
    assert.deepEqual([...textos], ['E-mail ou senha incorretos. Confira os dois e tente de novo.']);
    // nenhum texto de login/guard fala em conta inexistente
    for (const fonte of [login, guard, indexHtml]) assert.doesNotMatch(fonte, /n[ãa]o (existe|encontrad|cadastrad)|inexistente|desconhecido/i);
});

test('muitas tentativas (429) tem frase própria, que não depende da conta', async () => {
    const t = montarLogin({ signIn: async () => ({ data: {}, error: { status: 429, message: 'rate limit' } }) });
    t.email.value = 'pessoa@example.test'; t.senha.value = 'x';
    await t.form.fire('submit'); await esperar();
    assert.match(t.msg.textContent, /^Muitas tentativas de entrada seguidas\. Aguarde alguns minutos/);
});

test('enviando: botão ocupado e sem duplo envio; credenciais não vão para o console', async () => {
    let soltar;
    const t = montarLogin({ signIn: () => new Promise(r => { soltar = r; }) });
    t.email.value = 'pessoa@example.test'; t.senha.value = 'senha-sintetica';
    const primeiro = t.form.fire('submit');
    await esperar();
    assert.equal(t.botao.disabled, true);
    assert.equal(t.botao.getAttribute('aria-busy'), 'true');
    assert.equal(t.doc.ids['submit-label'].textContent, 'Entrando…');
    await t.form.fire('submit');
    assert.equal(t.chamadas.length, 1, 'segundo envio ignorado enquanto o primeiro não termina');
    soltar({ data: { session: { access_token: 'tok' } }, error: null });
    await primeiro; await esperar();
    assert.equal(t.window.location.href, '/home');
    assert.doesNotMatch(JSON.stringify(t.logs), /senha-sintetica|pessoa@example/);
});

test('falha ao inicializar o login: o guarda bloqueia o envio tradicional e explica em frase', async () => {
    const doc = novoDoc();
    const form = new El(doc, 'form', 'login-form');
    const alerta = new El(doc, 'p', 'alert-box'); alerta.hidden = true;
    const msg = new El(doc, 'span', 'alert-message');
    vm.runInContext(guard, vm.createContext({ window: {}, document: doc }));
    const ev = await form.fire('submit');
    assert.equal(ev.defaultPrevented, true);
    assert.equal(alerta.hidden, false);
    assert.equal(alerta.className, 'field__error');
    assert.match(msg.textContent, /Não foi possível inicializar o login\. Atualize a página/);
});

test('"esqueceu a senha" é texto discreto, não link para fluxo inexistente', () => {
    const m = indexHtml.match(/<p class="esqueci">([^<]*)<\/p>/);
    assert.ok(m, 'parágrafo de esqueci a senha presente');
    assert.equal(m[1], 'Esqueceu a senha? Procure a secretaria da escola, que redefine o seu acesso.');
    assert.doesNotMatch(indexHtml, /<a\b[^>]*>[^<]*(esquec|redefin)/i);
    assert.doesNotMatch(indexHtml, /href="[^"]*(forgot|recuper|reset|esquec)/i);
});

test('index.html: marca METIS, sem SGTCA visível, cabeça padrão do contrato e ids de que os scripts dependem', () => {
    assert.match(indexHtml, /<title>Entrar · METIS<\/title>/);
    const visivel = indexHtml.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
    assert.doesNotMatch(visivel, /SGTCA/);
    assert.match(indexHtml, /<script src="\/assets\/metis-theme\.js"><\/script>\s*<link rel="stylesheet" href="\/assets\/metis\.css">/);
    for (const id of ['login-form', 'email-input', 'password-input', 'email-field', 'password-field', 'submit-btn', 'alert-box', 'alert-message', 'alert-icon', 'toggle-password-btn']) {
        assert.match(indexHtml, new RegExp(`id="${id}"`), id);
    }
    assert.doesNotMatch(indexHtml, /fonts\.googleapis|https?:\/\//);
});

test('index.html e mfa.html não têm script embutido nem atributos on*=', () => {
    for (const [nome, html] of [['index.html', indexHtml], ['mfa.html', mfaHtml]]) {
        assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, nome);
        assert.doesNotMatch(html, /\son[a-z]+\s*=|javascript:/i, nome);
    }
});

// ───────────────────────── segundo passo (código) ─────────────────────────
function montarMfa({ nivel = 'aal1', fatores = [{ id: 'f-1', status: 'verified', factor_type: 'totp' }], me = { status: 200, data: { perfil: {} } }, verificar } = {}) {
    const doc = novoDoc();
    for (const id of ['mfa-status', 'mfa-erro-geral', 'mfa-verify', 'mfa-enroll', 'mfa-done', 'mfa-optional', 'mfa-topo', 'mfa-intro', 'mfa-qr', 'mfa-secret', 'mfa-start', 'mfa-sair', 'mfa-verify-erro', 'mfa-enroll-erro']) new El(doc, 'div', id);
    const error = doc.ids['mfa-erro-geral'].add(new El(doc, 'p', 'mfa-error'));
    const formularios = {};
    for (const nome of ['verify', 'enroll']) {
        const form = new El(doc, 'form', `mfa-${nome}-form`);
        const codigo = form.add(new El(doc, 'div', `mfa-${nome}-code`));
        for (let i = 0; i < 6; i += 1) codigo.add(new El(doc, 'input'));
        form.add(new El(doc, 'button'));
        formularios[nome] = form;
    }
    const log = [];
    const mfaApi = {
        async getAuthenticatorAssuranceLevel() { log.push('aal'); return { data: { currentLevel: nivel } }; },
        async listFactors() { log.push('list'); return { data: { totp: fatores, all: fatores } }; },
        async challengeAndVerify(args) { log.push(['verify', args]); return verificar ? verificar(args) : { data: {}, error: null }; },
        async enroll() { log.push('enroll'); return { data: { id: 'f-novo', totp: { qr_code: 'data:image/svg+xml;utf8,<svg/>', secret: 'S' } } }; },
        async unenroll() { log.push('unenroll'); return {}; },
    };
    const auth = { mfa: mfaApi, async getSession() { log.push('session'); return { data: { session: { access_token: 'tok' } } }; }, async signOut(o) { log.push(['signOut', o]); return { error: null }; } };
    const window = { location: { href: '' }, supabase: { createClient: () => ({ auth }) } };
    const context = vm.createContext({
        window, document: doc, setTimeout: fn => fn(),
        fetch: async url => { log.push(url); return url === '/api/config'
            ? { ok: true, status: 200, json: async () => ({ supabaseUrl: 'http://local.test', supabaseAnon: 'synthetic' }) }
            : { ok: me.status === 200, status: me.status, json: async () => ({ data: me.data }) }; },
    });
    vm.runInContext(mfa, context);
    const caixas = nome => doc.ids[`mfa-${nome}-code`].children;
    return { doc, error, formularios, log, window, caixas, pronto: window.sgtcaMfaReady };
}
// objetos criados dentro do vm têm outro protótipo: compara pela forma JSON
const verificacoes = log => JSON.parse(JSON.stringify(log.filter(x => Array.isArray(x) && x[0] === 'verify').map(x => x[1])));

test('código: confirmação usa as mesmas conferências de antes e começa na primeira caixa', async () => {
    const t = montarMfa();
    await t.pronto;
    assert.deepEqual(t.log, ['/api/config', 'session', '/api/me', 'aal', 'list']);
    assert.equal(t.doc.ids['mfa-verify'].hidden, false);
    assert.equal(t.doc.ids['mfa-topo'].hidden, false, 'Voltar e passos "Senha · Código" aparecem');
    assert.equal(t.doc.activeElement, t.caixas('verify')[0]);
    // sessão já em aal2, sem sessão e troca de senha pendente: os mesmos destinos de antes
    const aal2 = montarMfa({ nivel: 'aal2' }); await aal2.pronto;
    assert.equal(aal2.doc.ids['mfa-done'].hidden, false);
    const revogada = montarMfa({ me: { status: 401 } }); await revogada.pronto;
    assert.equal(revogada.window.location.href, '/');
    const troca = montarMfa({ me: { status: 200, data: { trocaSenhaPendente: true } } }); await troca.pronto;
    assert.equal(troca.window.location.href, '/password');
    assert.ok(!troca.log.includes('aal'));
});

test('código: colar distribui só dígitos, no máximo 6, e envia exatamente 6', async () => {
    const t = montarMfa();
    await t.pronto;
    const cx = t.caixas('verify');
    await cx[0].fire('paste', { clipboardData: { getData: () => ' 12-34 567 89' } });
    assert.deepEqual(cx.map(c => c.value), ['1', '2', '3', '4', '5', '6']);
    assert.equal(t.doc.activeElement, cx[5]);
    await t.formularios.verify.fire('submit');
    assert.deepEqual(verificacoes(t.log), [{ factorId: 'f-1', code: '123456' }]);
    assert.equal(t.window.location.href, '/home');
});

test('código: letras são recusadas, preenchimento automático distribui e código incompleto não chega ao servidor', async () => {
    const t = montarMfa();
    await t.pronto;
    const cx = t.caixas('verify');
    cx[0].value = 'a'; await cx[0].fire('input');
    assert.equal(cx[0].value, '');
    cx[0].value = '7'; await cx[0].fire('input');
    assert.equal(t.doc.activeElement, cx[1], 'avança para a caixa seguinte');
    cx[1].value = '8'; await cx[1].fire('input');
    await cx[2].fire('keydown', { key: 'Backspace' });
    assert.equal(t.doc.activeElement, cx[1]);
    assert.equal(cx[1].value, '');
    await t.formularios.verify.fire('submit');
    assert.equal(verificacoes(t.log).length, 0);
    assert.match(t.error.textContent, /Digite os 6 dígitos/);
    assert.equal(cx[0].getAttribute('aria-invalid'), 'true');
    // o celular entrega o código inteiro na primeira caixa (autocomplete="one-time-code")
    cx[0].value = '654321'; await cx[0].fire('input');
    assert.deepEqual(cx.map(c => c.value), ['6', '5', '4', '3', '2', '1']);
    assert.equal(cx[0].getAttribute('aria-invalid'), null, 'digitar limpa a marca de erro');
});

test('código inválido, tentativas esgotadas e sessão encerrada: frase certa, caixas limpas e foco na primeira', async () => {
    for (const [status, frase] of [[422, /^Código incorreto ou expirado\./], [429, /^Muitas tentativas seguidas\./], [401, /^A sua sessão foi encerrada\./]]) {
        const t = montarMfa({ verificar: async () => ({ data: null, error: { status } }) });
        await t.pronto;
        const cx = t.caixas('verify');
        await cx[0].fire('paste', { clipboardData: { getData: () => '111111' } });
        await t.formularios.verify.fire('submit');
        assert.match(t.error.textContent, frase);
        assert.equal(t.error.parent, t.doc.ids['mfa-verify-erro'], 'aviso logo abaixo das caixas');
        assert.deepEqual(cx.map(c => c.value), ['', '', '', '', '', '']);
        assert.equal(t.doc.activeElement, cx[0]);
        assert.equal(t.window.location.href, '');
        assert.equal(t.formularios.verify.querySelector('button').disabled, false);
    }
});

test('ativação: conta da equipe sem verificação recebe o QR e confirma o primeiro código', async () => {
    const t = montarMfa({ fatores: [], me: { status: 200, data: { mfaPendente: true } } });
    await t.pronto;
    assert.ok(t.log.includes('enroll'));
    assert.equal(t.doc.ids['mfa-enroll'].hidden, false);
    assert.equal(t.doc.ids['mfa-qr'].getAttribute('src'), 'data:image/svg+xml;utf8,<svg/>');
    const cx = t.caixas('enroll');
    await cx[0].fire('paste', { clipboardData: { getData: () => '246810' } });
    await t.formularios.enroll.fire('submit');
    assert.deepEqual(verificacoes(t.log), [{ factorId: 'f-novo', code: '246810' }]);
    assert.equal(t.doc.ids['mfa-secret'].textContent, '');
    assert.equal(t.doc.ids['mfa-qr'].getAttribute('src'), null);
});

test('Voltar encerra só a sessão deste navegador e leva para a senha', async () => {
    const t = montarMfa();
    await t.pronto;
    await t.doc.ids['mfa-sair'].fire('click');
    assert.deepEqual(JSON.parse(JSON.stringify(t.log.find(x => Array.isArray(x) && x[0] === 'signOut'))), ['signOut', { scope: 'local' }]);
    assert.equal(t.window.location.href, '/');
});

test('mfa.html: seis caixas numéricas com one-time-code, passos Senha · Código, sem SGTCA visível', () => {
    for (const nome of ['verify', 'enroll']) {
        const bloco = mfaHtml.match(new RegExp(`<div class="codigo" id="mfa-${nome}-code">([\\s\\S]*?)</div>`))[1];
        const caixas = bloco.match(/<input[^>]*>/g);
        assert.equal(caixas.length, 6);
        for (const c of caixas) assert.match(c, /inputmode="numeric"/);
        assert.match(caixas[0], /autocomplete="one-time-code"/);
    }
    assert.match(mfaHtml, /class="stepper stepper--inline"[\s\S]*Senha[\s\S]*is-current[\s\S]*Código/);
    const visivel = mfaHtml.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
    assert.doesNotMatch(visivel, /SGTCA/);
    assert.doesNotMatch(mfa, /localStorage|sessionStorage|console\./);
});
