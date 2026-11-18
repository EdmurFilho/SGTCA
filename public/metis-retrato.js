'use strict';
// METIS — componente .retrato (F1-B): foto do orientador ou, sem foto, as iniciais. A foto vem de
// GET /api/orientadores/:id/foto (com o token da sessão), vira ImageBitmap e é desenhada num <canvas> dentro do
// .retrato: nada de blob:/data: em atributo, a CSP não muda. Falhou ou não tem foto: ficam as iniciais (estado normal).
//
// Uso mínimo (a inscrição e as demais telas):
//   <div class="retrato retrato--sm" data-orientador="<id>" data-versao="<foto.versao>" data-nome="Renato Vasques"></div>
//   MetisRetrato.montar(elemento)  ou  MetisRetrato.criar({ id, nome, versao, tamanho: 'sm'|'md'|'xl', redondo })
(function (root) {
    const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const VERSAO = /^[0-9a-f]{16}$/;
    const cache = new Map();
    let obterToken = null;

    function iniciais(nome) {
        const partes = String(nome || '').trim().split(/\s+/).filter(p => p && !/^(da|de|do|das|dos|e)$/i.test(p));
        if (!partes.length) return '?';
        const a = partes[0][0], b = partes.length > 1 ? partes[partes.length - 1][0] : (partes[0][1] || '');
        return (a + b).toLocaleUpperCase('pt-BR');
    }
    // Quem dá o token: a página pode informar; sem isso, o cliente da moldura (window.metis.cliente).
    function configurar({ token } = {}) { obterToken = typeof token === 'function' ? token : null; }
    async function token() {
        if (obterToken) return obterToken();
        const cliente = root.metis?.cliente;
        const r = cliente ? await cliente.auth.getSession() : null;
        return r?.data?.session?.access_token || null;
    }
    function bitmap(id, versao) {
        const chave = `${id}:${versao}`;
        if (!cache.has(chave)) {
            const p = (async () => {
                const t = await token();
                if (!t) throw new Error('sem sessão');
                const r = await fetch(`/api/orientadores/${id}/foto?v=${versao}`, { headers: { Authorization: `Bearer ${t}` } });
                if (!r.ok) throw new Error(String(r.status));
                return createImageBitmap(await r.blob());
            })();
            p.catch(() => cache.delete(chave));
            cache.set(chave, p);
        }
        return cache.get(chave);
    }
    // Desenha a fonte (ImageBitmap ou canvas) cobrindo o retrato; o canvas fica por cima das iniciais.
    function desenhar(el, fonte) {
        const doc = el.ownerDocument || root.document;
        let tela = el.querySelector('canvas[data-retrato]');
        if (!tela) { tela = doc.createElement('canvas'); tela.setAttribute('data-retrato', ''); tela.setAttribute('aria-hidden', 'true'); el.append(tela); }
        const lado = Math.max(1, Math.round((el.clientWidth || 44) * (root.devicePixelRatio || 1)));
        tela.width = lado; tela.height = lado;
        const ctx = tela.getContext('2d'); ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(fonte, 0, 0, lado, lado);
        el.classList.add('tem-foto');
    }
    function limpar(el) { el.querySelector('canvas[data-retrato]')?.remove(); el.classList.remove('tem-foto'); }
    async function carregar(el, { id, versao }) {
        limpar(el);
        if (!ID.test(id || '') || !VERSAO.test(versao || '')) return false;
        el.dataset.carregando = `${id}:${versao}`;
        try {
            const img = await bitmap(id, versao);
            if (el.dataset.carregando !== `${id}:${versao}`) return false;   // trocou de pessoa no meio
            desenhar(el, img); return true;
        } catch { return false; }
    }
    function criar({ id, nome, versao = null, tamanho = 'sm', redondo = false, doc = root.document } = {}) {
        const el = doc.createElement('div');
        el.className = `retrato${tamanho ? ` retrato--${tamanho}` : ''}${redondo ? ' retrato--redondo' : ''}`;
        const span = doc.createElement('span'); span.setAttribute('aria-hidden', 'true'); span.textContent = iniciais(nome);
        el.append(span);
        if (versao) carregar(el, { id, versao });
        return el;
    }
    function montar(el) {
        if (!el.querySelector('span[aria-hidden]')) { const s = el.ownerDocument.createElement('span'); s.setAttribute('aria-hidden', 'true'); s.textContent = iniciais(el.dataset.nome); el.prepend(s); }
        return carregar(el, { id: el.dataset.orientador, versao: el.dataset.versao });
    }
    const api = Object.freeze({ iniciais, configurar, criar, montar, carregar, desenhar, limpar, esquecer: () => cache.clear() });
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MetisRetrato = api;
})(typeof window !== 'undefined' ? window : globalThis);
