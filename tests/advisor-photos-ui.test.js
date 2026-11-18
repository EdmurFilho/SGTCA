'use strict';
// F1-B: scripts da tela Orientadores — recorte (limites, teclado, saída 512 × 512, WebP/JPEG), componente
// .retrato e a página (lista, erros em frase, envio, desfazer) contra um DOM falso.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const R = require('../public/metis-recorte.js');
const Retrato = require('../public/metis-retrato.js');

const PROF = '20000000-0000-4000-8000-0000000000a3', PROF2 = '20000000-0000-4000-8000-0000000000a1';

// ---------- DOM falso: o suficiente para os scripts (getElementById, createElement, classList, eventos).
class Ctx {
    constructor(canvas) { this.canvas = canvas; this.ops = []; }
    save() {} restore() {} translate() {} scale() {} rotate() {} setTransform() {} clearRect() {} beginPath() {} rect() {} roundRect() {} fill() {} stroke() {} arc() {} setLineDash() {}
    fillRect(...a) { this.ops.push(['fillRect', ...a]); }
    drawImage(...a) { this.ops.push(['drawImage', a[0], ...a.slice(1)]); }
}
class El {
    constructor(tag = 'div', doc = null) {
        this.tagName = tag.toUpperCase(); this.doc = doc; this.ownerDocument = doc; this.children = []; this.parent = null; this.attrs = {}; this.listeners = {};
        this._text = ''; this.hidden = false; this.disabled = false; this.value = ''; this.dataset = {}; this.style = { setProperty() {} };
        this.width = 300; this.height = 150; this.clientWidth = 44; this.isConnected = true;
        const cls = new Set();
        this.classList = { add: c => cls.add(c), remove: c => cls.delete(c), toggle: (c, on) => (on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c), contains: c => cls.has(c) };
        this._cls = cls;
    }
    set className(v) { this._cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => this._cls.add(c)); }
    get className() { return [...this._cls].join(' '); }
    set id(v) { this.attrs.id = v; this.doc?.ids.set(v, this); } get id() { return this.attrs.id; }
    set textContent(v) { this._text = String(v); this.children = []; } get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    setAttribute(k, v) { if (k === 'id') this.id = v; else if (k === 'class') this.className = v; else this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
    getAttribute(k) { return k === 'id' ? this.id : this.attrs[k] ?? null; }
    append(...n) { for (const c of n) { const x = typeof c === 'string' ? Object.assign(new El('#text', this.doc), { _text: c }) : c; x.parent = this; this.children.push(x); } }
    prepend(...n) { this.append(...n); this.children.unshift(this.children.pop()); }
    replaceChildren(...n) { this.children = []; this.append(...n); }
    replaceWith(n) { const p = this.parent; if (!p) return; const i = p.children.indexOf(this); p.children[i] = n; n.parent = p; this.isConnected = false; if (this.id) this.doc.ids.set(this.id, n); }
    remove() { const p = this.parent; if (p) p.children.splice(p.children.indexOf(this), 1); this.isConnected = false; }
    contains(n) { while (n) { if (n === this) return true; n = n.parent; } return false; }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    matches(sel) {
        if (sel === '.iconbtn') return this.classList.contains('iconbtn');
        if (sel === 'canvas[data-retrato]') return this.tagName === 'CANVAS' && 'data-retrato' in this.attrs;
        if (sel === 'span[aria-hidden]') return this.tagName === 'SPAN' && 'aria-hidden' in this.attrs;
        return false;
    }
    querySelector(sel) { return this.all().find(n => n.matches(sel)) || null; }
    querySelectorAll(sel) { return this.all().filter(n => sel.split(',').some(s => n.matches(s.trim()))); }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    async emit(name, extra = {}) { const ev = { preventDefault() {}, stopPropagation() {}, target: this, ...extra }; for (const fn of this.listeners[name] || []) await fn(ev); }
    click() { return this.emit('click'); }
    focus() { this.doc.activeElement = this; }
    getContext() { return (this._ctx ||= new Ctx(this)); }
    getBoundingClientRect() { return { width: 500, height: 400 }; }
    toBlob(cb, type, q) { (this.toBlobCalls ||= []).push([type, q]); cb(this.blobFor ? this.blobFor(type, q) : { type, size: 20000 }); }
}
function makeDoc() {
    const doc = { ids: new Map(), activeElement: null };
    doc.createElement = tag => new El(tag, doc);
    doc.createElementNS = (_ns, tag) => new El(tag, doc);
    doc.getElementById = id => { if (!doc.ids.has(id)) { const e = new El('div', doc); e.attrs.id = id; doc.ids.set(id, e); } return doc.ids.get(id); };
    return doc;
}
const reply = (data, status = 200, extra = {}) => ({ ok: status < 400, status, json: async () => ({ data, ...extra }), blob: async () => ({ type: 'image/webp', size: 100, bytes: 'antiga' }) });

// ---------- recorte
test('F1-B recorte: janela nunca sai da imagem; zoom de 1× a 4×; girar troca os lados; redefinir', () => {
    const st = R.criar(1600, 1200);
    assert.deepEqual([st.cx, st.cy, st.z], [800, 600, 1]);
    R.mover(st, -5000, -5000); assert.deepEqual([st.cx, st.cy], [600, 600], 'a janela de 1200 encosta no canto');
    R.mover(st, 5000, 0); assert.equal(st.cx, 1000);
    R.aproximar(st, 9); assert.equal(st.z, 4); R.aproximar(st, 0.2); assert.equal(st.z, 1); R.aproximar(st, NaN); assert.equal(st.z, 1);
    R.aproximar(st, 2); R.mover(st, 10000, 10000); assert.deepEqual([st.cx, st.cy], [1600 - 300, 1200 - 300]);
    R.girar(st); assert.equal(st.rot, 90); assert.deepEqual(R.lados(st), [1200, 1600]); assert.deepEqual([st.cx, st.cy], [600, 800]);
    for (let i = 0; i < 3; i++) R.girar(st); assert.equal(st.rot, 0);
    R.redefinir(st); assert.deepEqual([st.rot, st.z, st.cx, st.cy], [0, 1, 800, 600]);
    assert.throws(() => R.criar(0, 10));
});

test('F1-B recorte: teclado move com setas (Shift = passo maior), + e − aproximam, 0 redefine', () => {
    const st = R.criar(1600, 1200); R.aproximar(st, 2);
    assert.equal(R.tecla(st, 'ArrowRight', { lado: 300 }), true); assert.equal(st.cx, 800 + 12 / R.escala(st, 300));
    const x = st.cx; R.tecla(st, 'ArrowLeft', { shift: true, lado: 300 }); assert.equal(st.cx, x - 48 / R.escala(st, 300));
    R.tecla(st, 'ArrowDown', { lado: 300 }); assert.ok(st.cy > 600);
    R.tecla(st, '+'); assert.ok(Math.abs(st.z - 2.2) < 1e-9); R.tecla(st, '-'); assert.ok(Math.abs(st.z - 2) < 1e-9);
    for (let i = 0; i < 30; i++) R.tecla(st, '+'); assert.equal(st.z, 4);
    R.tecla(st, '0'); assert.equal(st.z, 1);
    assert.equal(R.tecla(st, 'a'), false);
});

test('F1-B recorte: saída é um canvas 512 × 512 com fundo branco; WebP e, sem WebP, JPEG; acima de 400 KB baixa a qualidade', async () => {
    const doc = makeDoc(), st = R.criar(1600, 1200), img = { width: 1600, height: 1200 };
    const out = R.saida(st, img, doc);
    assert.equal(out.width, 512); assert.equal(out.height, 512);
    assert.deepEqual(out.getContext().ops[0], ['fillRect', 0, 0, 512, 512]);
    assert.equal(out.getContext().ops[1][1], img);
    assert.equal((await R.exportar(out)).type, 'image/webp');
    out.blobFor = type => ({ type: type === 'image/webp' ? 'image/png' : type, size: 1000 }); out.toBlobCalls = [];
    assert.equal((await R.exportar(out)).type, 'image/jpeg', 'navegador sem WebP (devolve PNG): JPEG');
    out.blobFor = (type, q) => ({ type, size: q > 0.6 ? 500 * 1024 : 300 * 1024 }); out.toBlobCalls = [];
    const small = await R.exportar(out); assert.equal(small.size, 300 * 1024); assert.deepEqual(out.toBlobCalls.map(c => c[1]), [0.86, 0.75, 0.6]);
    out.blobFor = type => ({ type, size: 900 * 1024 });
    await assert.rejects(R.exportar(out), /Não foi possível preparar a foto/);
});

// ---------- retrato
test('F1-B .retrato: iniciais; sem foto ou com falha fica a reserva; com foto desenha em canvas (sem blob:/data:)', async () => {
    assert.equal(Retrato.iniciais('Renato Vasques'), 'RV'); assert.equal(Retrato.iniciais('Inês de Albuquerque'), 'IA');
    assert.equal(Retrato.iniciais('Ana'), 'AN'); assert.equal(Retrato.iniciais(''), '?');
    const doc = makeDoc(), calls = [];
    globalThis.fetch = async (url, o) => { calls.push([url, o.headers.Authorization]); return url.includes(PROF) ? { ok: true, blob: async () => 'b' } : { ok: false, status: 404 }; };
    globalThis.createImageBitmap = async () => ({ width: 512, height: 512 });
    Retrato.configurar({ token: async () => 'tok' }); Retrato.esquecer();
    const sem = Retrato.criar({ id: PROF2, nome: 'Helena Brandão', doc });
    assert.equal(sem.textContent, 'HB'); assert.equal(sem.className, 'retrato retrato--sm'); assert.equal(calls.length, 0);
    const com = Retrato.criar({ id: PROF, nome: 'Renato Vasques', versao: 'a'.repeat(16), tamanho: 'xl', redondo: true, doc });
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(calls[0], [`/api/orientadores/${PROF}/foto?v=${'a'.repeat(16)}`, 'Bearer tok']);
    const tela = com.querySelector('canvas[data-retrato]'); assert.ok(tela, 'canvas criado');
    assert.equal(tela.getContext().ops[0][0], 'drawImage'); assert.ok(com.classList.contains('tem-foto'));
    assert.equal(JSON.stringify(com.attrs).includes('blob:') || JSON.stringify(com.attrs).includes('data:'), false);
    const falha = Retrato.criar({ id: PROF2, nome: 'Helena Brandão', versao: 'b'.repeat(16), doc });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(falha.querySelector('canvas[data-retrato]'), null); assert.equal(falha.textContent, 'HB');
    assert.equal(await Retrato.carregar(com, { id: 'x', versao: 'y' }), false, 'id/versão inválidos não chegam à rede');
    Retrato.configurar({});
});

// ---------- página
function pagina(handler, { search = '' } = {}) {
    const doc = makeDoc(), calls = [];
    const lista = { campanha: { id: PROF, nome: 'TCA 2027' }, total: 2, limite: 1000, orientadores: [
        { id: PROF2, nome: 'Helena Brandão', linha_interesse: 'Ecologia urbana', foto: { versao: 'c'.repeat(16), tipo: 'image/webp', enviada_em: '2026-11-16T10:00:00Z' }, foto_em_verificacao: null, ultima_recusa: null, vagas: { total: 10, ocupadas: 3, area: 'Natureza' } },
        { id: PROF, nome: 'Renato Vasques', linha_interesse: null, foto: null, foto_em_verificacao: null, ultima_recusa: null, vagas: null },
    ] };
    const window = { document: doc, location: { href: '/orientadores', search }, devicePixelRatio: 1,
        metis: { pronto: Promise.resolve({}), cliente: { auth: { getSession: async () => ({ data: { session: { access_token: 'tok', user: { id: 'c' } } } }) } } } };
    const fetch = async (url, o = {}) => { calls.push({ url, ...o }); return handler(url, o, lista) ?? (url === '/api/orientadores' ? reply(lista) : reply(null, 404, { error: 'x' })); };
    const timers = [];
    const ctx = { window, document: doc, fetch, URLSearchParams, setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length; }, clearTimeout() {},
        createImageBitmap: async f => (f.bitmap || (typeof f.blob === 'function' ? { width: 512, height: 512 } : Promise.reject(new Error('x')))), ResizeObserver: undefined, console };
    vm.createContext(ctx);
    // Os três scripts da página, na ordem do HTML, no mesmo contexto (como no navegador).
    for (const f of ['public/metis-recorte.js', 'public/metis-retrato.js', 'public/orientadores.js']) vm.runInContext(fs.readFileSync(f, 'utf8'), ctx);
    return { $: id => doc.getElementById(id), doc, calls, window, ready: window.sgtcaOrientadoresReady, timers };
}

test('F1-B página: lista com resumo, filtro "Sem foto" e busca sem acento; nomes só como texto', async () => {
    const p = pagina(() => null); await p.ready;
    assert.equal(p.$('ori-erro-t').textContent, ''); assert.equal(p.$('resumo').textContent, '2 orientadores na campanha TCA 2027 · 1 sem foto');
    assert.equal(p.$('linhas').children.length, 2); assert.equal(p.$('n-sem').textContent, '1');
    await p.$('f-sem').click();
    assert.equal(p.$('linhas').children.length, 1); assert.match(p.$('linhas').textContent, /Renato/);
    assert.equal(p.$('f-sem').getAttribute('aria-pressed'), 'true');
    await p.$('f-todos').click(); p.$('busca').value = 'natureza'; await p.$('busca').emit('input');
    assert.equal(p.$('linhas').children.length, 1); assert.match(p.$('linhas').textContent, /Helena/);
    p.$('busca').value = 'Zé'; await p.$('busca').emit('input');
    assert.equal(p.$('vazio').hidden, false); assert.equal(p.$('vazio-t').textContent, 'Nenhum orientador com “Zé”');
});

test('F1-B página: 403 vira aviso em frase; troca de senha pendente leva a /password', async () => {
    const negado = pagina(url => url === '/api/orientadores' ? reply(null, 403, { code: 'SGTCA_ACESSO_NEGADO', error: 'x' }) : null); await negado.ready;
    assert.equal(negado.$('ori-erro').hidden, false); assert.match(negado.$('ori-erro-t').textContent, /não tem acesso aos orientadores/);
    const pend = pagina(() => reply(null, 403, { code: 'PASSWORD_CHANGE_REQUIRED', error: 'x' })); await pend.ready;
    assert.equal(pend.window.location.href, '/password');
});

test('F1-B página: erros de arquivo em frase (tipo, 8 MB, pequena, danificada)', async () => {
    const p = pagina(() => null, { search: `?ficha=${PROF}` }); const api = await p.ready;
    assert.equal(p.$('gaveta-ori').hidden, false); assert.equal(p.$('g-nome').textContent, 'Renato Vasques');
    await api.receber({ type: 'image/gif', size: 10 });
    assert.equal(p.$('foto-erro-t').textContent, 'Esse arquivo não pode ser usado como foto');
    await api.receber({ type: 'image/png', size: 9 * 1024 * 1024 });
    assert.equal(p.$('foto-erro-t').textContent, 'A imagem passa de 8 MB');
    await api.receber({ type: 'image/jpeg', size: 100, bitmap: { width: 200, height: 900 } });
    assert.equal(p.$('foto-erro-t').textContent, 'A imagem é pequena demais');
    await api.receber({ type: 'image/jpeg', size: 100 });
    assert.equal(p.$('foto-erro-t').textContent, 'Não foi possível abrir essa imagem');
    assert.equal(api.estado().st, null, 'o recorte não abre com arquivo ruim');
});

test('F1-B página: salvar envia só o quadrado (WebP) por PUT; Desfazer sem foto anterior remove; erro do servidor no recorte', async () => {
    let falhar = false;
    const p = pagina((url, o) => {
        if (url.endsWith('/foto') && o.method === 'PUT') return falhar ? reply(null, 422, { code: 'FOTO_DIMENSOES', error: 'A foto precisa ter exatamente 512 × 512 pixels. Use o recorte desta tela, que já prepara esse tamanho.' })
            : reply({ id: PROF, foto_em_verificacao: { enviada_em: '2026-11-17T10:00:00Z' }, tem_foto_atual: false }, 202);
        if (url.endsWith('/foto') && o.method === 'DELETE') return reply({ id: PROF, foto: null });
        return null;
    }, { search: `?ficha=${PROF}` });
    const api = await p.ready;
    await api.receber({ type: 'image/jpeg', size: 100, bitmap: { width: 1600, height: 1200 } });
    assert.equal(p.$('recorte').hidden, false); assert.equal(p.$('rc-nome').textContent, 'Renato Vasques');
    await p.$('palco').emit('keydown', { key: '+', shiftKey: false });
    assert.ok(Math.abs(api.estado().st.z - 1.1) < 1e-9);
    falhar = true; await p.$('rc-salvar').click();
    assert.match(p.$('rc-erro').textContent, /512 × 512/); assert.equal(p.$('recorte').hidden, false); assert.equal(p.$('rc-salvar').disabled, false);
    falhar = false; await p.$('rc-salvar').click();
    const put = p.calls.filter(c => c.method === 'PUT').at(-1);
    assert.equal(put.url, `/api/orientadores/${PROF}/foto`); assert.equal(put.headers['Content-Type'], 'image/webp');
    assert.equal(put.headers.Authorization, 'Bearer tok'); assert.equal(put.body.type, 'image/webp');
    assert.equal(p.$('recorte').hidden, true);
    assert.equal(p.$('aviso-txt').textContent, 'Foto de Renato Vasques salva'); assert.equal(p.$('aviso-desfazer').hidden, false);
    assert.equal(p.$('g-verificacao').hidden, false, 'chip Em verificação');
    assert.equal(p.$('resumo').textContent, '2 orientadores na campanha TCA 2027 · todos com foto');
    await p.$('aviso-desfazer').click();
    assert.ok(p.calls.some(c => c.method === 'DELETE' && c.url === `/api/orientadores/${PROF}/foto`), 'sem foto antes: desfazer remove o envio');
});

test('F1-B página: remover guarda a foto anterior e Desfazer a envia de novo; linha de interesse salva e desfaz', async () => {
    const p = pagina((url, o) => {
        if (url.includes('/foto?v=')) return reply(null);
        if (url.endsWith('/foto') && o.method === 'DELETE') return reply({ id: PROF2, foto: null });
        if (url.endsWith('/foto') && o.method === 'PUT') return reply({ id: PROF2, foto_em_verificacao: { enviada_em: '2026-11-17T10:00:00Z' } }, 202);
        if (o.method === 'PATCH') { const b = JSON.parse(o.body); return reply({ id: PROF2, linha_interesse: b.linha_interesse ? b.linha_interesse.trim() : null }); }
        return null;
    }, { search: `?ficha=${PROF2}` });
    await p.ready;
    assert.equal(p.$('remover').hidden, false);
    await p.$('remover').click();
    assert.equal(p.$('aviso-txt').textContent, 'Foto de Helena Brandão removida');
    await p.$('aviso-desfazer').click();
    const put = p.calls.find(c => c.method === 'PUT');
    assert.equal(put.body.bytes, 'antiga', 'a mesma foto de antes volta (e passa de novo pela verificação)');
    p.$('g-linha').value = 'Hortas e água'; await p.$('g-linha').emit('input');
    assert.equal(p.$('g-conta').textContent, '13 de 60'); assert.equal(p.$('salvar-ficha').disabled, false);
    await p.$('salvar-ficha').click();
    assert.deepEqual(JSON.parse(p.calls.filter(c => c.method === 'PATCH')[0].body), { linha_interesse: 'Hortas e água' });
    await p.$('aviso-desfazer').click();
    assert.deepEqual(JSON.parse(p.calls.filter(c => c.method === 'PATCH')[1].body), { linha_interesse: 'Ecologia urbana' });
});

test('F1-B tela: HTML na moldura, sem script embutido, sem on*=, sem recurso externo; rota e arquivos liberados', () => {
    const html = fs.readFileSync('orientadores.html', 'utf8');
    assert.match(html, /<metis-shell atual="orientadores" trilha="Orientadores">/);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i); assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
    assert.doesNotMatch(html, /(?:src|href)="(?:https?:)?\/\//i); assert.doesNotMatch(html, /blob:|data:/);
    assert.doesNotMatch(html, /SGTCA/);
    const app = fs.readFileSync('src/app.js', 'utf8');
    for (const s of ["['/orientadores', 'orientadores.html']", "'orientadores.js'", "'metis-recorte.js'", "'metis-retrato.js'"]) assert.ok(app.includes(s), s);
    const js = fs.readFileSync('public/orientadores.js', 'utf8');
    assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|toDataURL|createObjectURL/);
});
