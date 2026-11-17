'use strict';
// Configurações da conta (METIS): Conta, Segurança, Aparência e Meus dados numa página só, em abas.
// Também roda em /my-data (página mínima que leva a /settings#meus-dados). Preferências ficam em localStorage
// ('metis.tema' e 'metis.densidade'), sempre em try/catch. Exibição só por textContent.
(async function () {
    const $ = id => document.getElementById(id);
    const KEYS = ['conta', 'seguranca', 'aparencia', 'meus-dados'];
    const ROLES = { aluno: 'Aluno', professor: 'Professor', avaliador: 'Avaliador externo', admin: 'Administração' };
    const root = document.documentElement;

    // Endereço antigo: leva ao lugar novo (destino fixo, nada vem da URL).
    if (window.location?.pathname === '/my-data') { window.location.replace('/settings#meus-dados'); return; }
    if (!$('st-tab-conta')) return;

    function store() { try { return window.localStorage || null; } catch { return null; } }
    function read(key) { try { const s = store(); return s ? s.getItem(key) : null; } catch { return null; } }
    function write(key, value) { try { const s = store(); if (!s) return false; if (value == null) s.removeItem(key); else s.setItem(key, value); return true; } catch { return false; } }
    function systemTheme() { try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { return 'light'; } }

    // ───── abas ─────
    const tabs = KEYS.map(k => $('st-tab-' + k)), panels = KEYS.map(k => $('st-painel-' + k));
    function select(index, { focus = false, hash = true } = {}) {
        tabs.forEach((tab, i) => {
            const on = i === index;
            tab.setAttribute('aria-selected', on ? 'true' : 'false');
            tab.setAttribute('tabindex', on ? '0' : '-1');
            panels[i].hidden = !on;
        });
        if (focus) tabs[index].focus?.();
        if (hash) { try { window.history?.replaceState(null, '', '#' + KEYS[index]); } catch { /* sem histórico: segue */ } }
    }
    tabs.forEach((tab, i) => {
        tab.addEventListener('click', () => select(i));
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
        const index = KEYS.indexOf(String(window.location?.hash || '').replace(/^#/, ''));
        select(index === -1 ? 0 : index, { hash: false });
    }
    fromHash();
    window.addEventListener?.('hashchange', fromHash);

    // ───── aparência ─────
    const themeNote = $('st-theme-note');
    const themeButtons = { light: $('st-theme-light'), dark: $('st-theme-dark'), system: $('st-theme-system') };
    const densityButtons = { comfortable: $('st-density-comfortable'), compact: $('st-density-compact') };
    function pressed(group, key) { for (const [k, b] of Object.entries(group)) b.setAttribute('aria-pressed', k === key ? 'true' : 'false'); }
    function currentTheme() { const v = read('metis.tema'); return v === 'light' || v === 'dark' ? v : 'system'; }
    function currentDensity() { return read('metis.densidade') === 'compact' ? 'compact' : 'comfortable'; }
    function applyTheme(choice) {
        root.setAttribute('data-theme', choice === 'system' ? systemTheme() : choice);
        pressed(themeButtons, choice);
    }
    function applyDensity(choice) {
        if (choice === 'compact') root.setAttribute('data-density', 'compact'); else root.removeAttribute('data-density');
        pressed(densityButtons, choice);
    }
    function chooseTheme(choice) {
        const saved = write('metis.tema', choice === 'system' ? null : choice);
        applyTheme(choice);
        themeNote.textContent = saved ? '' : 'Não foi possível guardar a preferência neste navegador. Ela vale só enquanto esta página estiver aberta.';
    }
    function chooseDensity(choice) {
        const saved = write('metis.densidade', choice);
        applyDensity(choice);
        themeNote.textContent = saved ? '' : 'Não foi possível guardar a preferência neste navegador. Ela vale só enquanto esta página estiver aberta.';
    }
    for (const [key, button] of Object.entries(themeButtons)) button.addEventListener('click', () => chooseTheme(key));
    for (const [key, button] of Object.entries(densityButtons)) button.addEventListener('click', () => chooseDensity(key));
    pressed(themeButtons, currentTheme());
    applyDensity(currentDensity());

    // ───── conta ─────
    try {
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { $('st-who').textContent = ''; return; }
        const client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        const session = (await client.auth.getSession()).data?.session;
        if (!session?.access_token) { window.location.href = '/'; return; }
        const me = await fetch('/api/me', { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store' });
        const payload = await me.json().catch(() => null);
        if (me.status === 401) { window.location.href = '/'; return; }
        if (payload?.data?.trocaSenhaPendente === true) { window.location.href = '/password'; return; }
        if (payload?.data?.mfaPendente === true) { window.location.href = '/mfa'; return; }
        if (!me.ok || !payload?.data?.perfil) throw new Error('Não foi possível carregar a sua conta.');
        const perfil = payload.data.perfil;
        $('st-who').textContent = '';
        $('st-who').hidden = true;
        $('st-name').textContent = perfil.nome || '—';
        $('st-email').textContent = perfil.email || '—';
        $('st-role').textContent = ROLES[perfil.funcao] || '—';
        $('st-account').hidden = false;
        client.auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') window.location.href = '/'; });
    } catch (error) {
        $('st-who').textContent = '';
        $('st-error').textContent = error.message || 'Não foi possível carregar.';
    }
})();
