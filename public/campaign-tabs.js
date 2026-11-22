'use strict';
// F2-C: abas da campanha (Inscrições, Orientadores, Turmas, Produção). A aba ativa fica no hash da URL.
// Os links antigos (#offers, #catalog...) continuam valendo: abrem a aba onde a seção está hoje e rolam até ela.
(function () {
    const KEYS = ['inscricoes', 'orientadores', 'turmas', 'producao'];
    const LEGACY = {
        configuration: 'inscricoes', enrollments: 'inscricoes', 'advisor-changes': 'inscricoes', archives: 'inscricoes',
        offers: 'orientadores', eligibility: 'turmas', catalog: 'turmas', checklist: 'producao', production: 'producao'
    };
    const $ = id => document.getElementById(id);
    const tabs = KEYS.map(k => $('camp-aba-' + k)), panels = KEYS.map(k => $('camp-painel-' + k));
    if (tabs.some(t => !t) || panels.some(p => !p)) return;

    function select(index, { focus = false, hash = 'replace' } = {}) {
        tabs.forEach((tab, i) => {
            const on = i === index;
            tab.setAttribute('aria-selected', on ? 'true' : 'false');
            tab.setAttribute('tabindex', on ? '0' : '-1');
            panels[i].hidden = !on;
        });
        if (focus) tabs[index].focus?.();
        if (hash) {
            try {
                const url = window.location.pathname + window.location.search + '#' + KEYS[index];
                if (hash === 'push') window.history.pushState(null, '', url); else window.history.replaceState(null, '', url);
            } catch { /* sem histórico: a aba muda do mesmo jeito */ }
        }
    }
    tabs.forEach((tab, i) => {
        tab.addEventListener('click', () => { if (tab.getAttribute('aria-selected') !== 'true') select(i, { hash: 'push' }); });
        tab.addEventListener('keydown', event => {
            const last = tabs.length - 1;
            let next = null;
            if (event.key === 'ArrowRight') next = i === last ? 0 : i + 1;
            else if (event.key === 'ArrowLeft') next = i === 0 ? last : i - 1;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = last;
            if (next === null) return;
            event.preventDefault();
            select(next, { focus: true });
        });
    });
    function fromHash() {
        const raw = String(window.location?.hash || '').replace(/^#/, '');
        let index = KEYS.indexOf(raw);
        const legacy = index === -1 ? LEGACY[raw] : null;
        if (legacy) index = KEYS.indexOf(legacy);
        select(index === -1 ? 0 : index, { hash: legacy ? 'replace' : false });
        if (legacy) {
            const target = $(raw);
            // A seção só tem tamanho depois que a campanha abre; tenta já e de novo daqui a pouco.
            const go = () => target?.scrollIntoView?.();
            go(); setTimeout(go, 600);
        }
    }
    fromHash();
    window.addEventListener?.('hashchange', fromHash);
    window.addEventListener?.('popstate', fromHash);
})();
