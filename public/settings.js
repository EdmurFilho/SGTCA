'use strict';
// Configurações da conta (13/11/2026): página de atalhos (trocar senha, verificação em duas etapas, meus dados).
(async function () {
    const $ = id => document.getElementById(id);
    try {
        const response = await fetch('/api/config', { cache: 'no-store' });
        if (!response.ok) throw new Error('Não foi possível iniciar a página.');
        const config = await response.json();
        const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
        const session = (await client.auth.getSession()).data?.session;
        if (!session?.access_token) { window.location.href = '/'; return; }
        const me = await fetch('/api/me', { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store' });
        const payload = await me.json().catch(() => null);
        if (me.status === 401) { window.location.href = '/'; return; }
        if (payload?.data?.trocaSenhaPendente === true) { window.location.href = '/password'; return; }
        if (payload?.data?.mfaPendente === true) { window.location.href = '/mfa'; return; }
        if (!me.ok || !payload?.data?.perfil) throw new Error('Não foi possível carregar a sua conta.');
        const perfil = payload.data.perfil;
        $('st-who').textContent = [perfil.nome, perfil.email].filter(Boolean).join(' · ');
        window.SgtcaProfileMenu?.mount($('profile-menu'), { nome: perfil.nome, email: perfil.email, onLogout: () => client.auth.signOut() });
        client.auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') window.location.href = '/'; });
    } catch (error) {
        $('st-who').textContent = '';
        $('st-error').textContent = error.message || 'Não foi possível carregar.';
    }
})();
