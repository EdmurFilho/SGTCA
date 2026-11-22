'use strict';

// F3-E: abas do Acervo. "Consultar" é de todos. "Catalogar" (o antigo /archive-admin) só aparece para quem tem o item
// "Catalogação" no menu; é cortesia de interface, quem decide o acesso é o servidor em cada chamada.
// O script do catálogo (archive-admin.js) só é carregado na primeira vez que a aba abre: quem não cataloga nunca o baixa
// nem dispara as chamadas dele. A aba ativa fica no hash (#catalogar); /archive-admin abre direto nela.
(function () {
    const $ = id => document.getElementById(id);
    const tabs = { consultar: $('acervo-aba-consultar'), catalogar: $('acervo-aba-catalogar') };
    const panels = { consultar: $('acervo-painel-consultar'), catalogar: $('acervo-painel-catalogar') };
    if (!tabs.consultar || !tabs.catalogar || !panels.consultar || !panels.catalogar) return;
    const keys = ['consultar', 'catalogar'];
    let allowed = false, loaded = false;

    function visible() { return keys.filter(k => k === 'consultar' || allowed); }
    function loadCatalog() {
        if (loaded) return;
        loaded = true;
        const script = document.createElement('script');
        script.src = '/assets/archive-admin.js';
        document.body.append(script);
    }
    function select(key, { focus = false, hash = 'replace' } = {}) {
        if (!visible().includes(key)) key = 'consultar';
        for (const k of keys) {
            const on = k === key;
            tabs[k].setAttribute('aria-selected', on ? 'true' : 'false');
            tabs[k].setAttribute('tabindex', on ? '0' : '-1');
            panels[k].hidden = !on;
        }
        if (key === 'catalogar') loadCatalog();
        if (focus) tabs[key].focus?.();
        if (hash) {
            try {
                const url = window.location.pathname + window.location.search + (key === 'catalogar' ? '#catalogar' : '');
                if (hash === 'push') window.history.pushState(null, '', url); else window.history.replaceState(null, '', url);
            } catch { /* sem histórico: a aba muda do mesmo jeito */ }
        }
    }
    function wanted() {
        const path = String(window.location?.pathname || '');
        return path === '/archive-admin' || String(window.location?.hash || '') === '#catalogar' ? 'catalogar' : 'consultar';
    }
    for (const key of keys) {
        tabs[key].addEventListener('click', () => { if (tabs[key].getAttribute('aria-selected') !== 'true') select(key, { hash: 'push' }); });
        tabs[key].addEventListener('keydown', event => {
            const list = visible(), i = list.indexOf(key);
            let next = null;
            if (event.key === 'ArrowRight') next = list[(i + 1) % list.length];
            else if (event.key === 'ArrowLeft') next = list[(i - 1 + list.length) % list.length];
            else if (event.key === 'Home') next = list[0];
            else if (event.key === 'End') next = list[list.length - 1];
            if (next === null) return;
            event.preventDefault();
            select(next, { focus: true });
        });
    }
    function hasCatalogItem(ready) {
        const inMenu = (Array.isArray(ready?.menu) ? ready.menu : []).some(g => Array.isArray(g?.itens) && g.itens.some(i => i && i.id === 'catalogacao'));
        const inItems = (Array.isArray(ready?.itens) ? ready.itens : []).some(i => i && i.id === 'archive-catalog');
        return inMenu || inItems;
    }
    // Enquanto o menu não chega, só "Consultar". Quando chega e libera, a aba aparece e, se o endereço pediu, abre.
    select('consultar', { hash: false });
    (async () => {
        let ready = null;
        try { ready = await window.metis?.pronto; } catch { return; }
        allowed = hasCatalogItem(ready);
        tabs.catalogar.hidden = !allowed;
        if (allowed && wanted() === 'catalogar') select('catalogar', { hash: false });
    })();
    window.addEventListener?.('hashchange', () => select(wanted(), { hash: false }));
})();
