'use strict';
// F2-G (088): comunicado da coordenação fixado no Início (.callout). O servidor decide quem vê (público e alcance) e
// devolve no máximo 3 em exibição, sem autor. Tudo por textContent. Falha em silêncio: o Início continua sem o aviso.
(function (global) {
    const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
    const ICON = '/assets/metis-icons.svg#megaphone';
    const day = v => { const d = new Date(new Date(v).getTime() - 1000); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: 'numeric', month: 'long' }); };

    function callout(item) {
        const box = node('div', null, 'callout');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', ICON); svg.append(use);
        const body = node('div');
        body.append(node('strong', 'Comunicado da coordenação'), node('p', item.texto));
        const until = day(item.exibir_ate);
        if (until) body.append(node('p', `Fica aqui até ${until}.`, 'muted'));
        box.append(svg, body);
        return box;
    }
    function render(root, itens) {
        const list = Array.isArray(itens) ? itens.filter(i => i && typeof i.texto === 'string' && i.texto).slice(0, 3) : [];
        root.replaceChildren(...list.map(callout));
        root.hidden = list.length === 0;
    }
    async function start(client) {
        const root = document.getElementById('comunicados-inicio');
        if (!root || !client) return;
        try {
            const r = await client.auth.getSession(), s = r.data?.session;
            if (r.error || !s?.access_token) return;
            const res = await fetch('/api/comunicados', { cache: 'no-store', headers: { Authorization: `Bearer ${s.access_token}` } });
            if (!res.ok) return;
            const payload = await res.json();
            render(root, payload?.data?.itens);
        } catch { /* sem aviso; o resto do Início segue */ }
    }
    global.SgtcaNoticesHome = { start, render };
    // A moldura cria o cliente ao montar; espera ficar pronta (ou falhar) e usa o cliente dela.
    if (global.metis) Promise.resolve(global.metis.pronto).catch(() => null).then(() => start(global.metis.cliente));
})(window);
