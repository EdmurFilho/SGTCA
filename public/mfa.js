'use strict';
// 070: cadastro e confirmação da verificação em duas etapas (TOTP do Supabase Auth, pelo proxy /auth/v1/factors).
window.sgtcaMfaReady = (async function () {
    const $ = id => document.getElementById(id);
    const error = $('mfa-error'), status = $('mfa-status');
    let client, factorId = null, busy = false;
    function showError(message) { error.textContent = message || ''; if (message) error.focus?.(); }
    function show(id) { for (const s of ['mfa-verify', 'mfa-enroll', 'mfa-done', 'mfa-optional']) $(s).hidden = s !== id; }
    const codeOf = id => $(id).value.replace(/\s+/g, '');
    async function verify(id, code) {
        if (!/^\d{6}$/.test(code)) { showError('Digite os 6 dígitos do aplicativo.'); return false; }
        const result = await client.auth.mfa.challengeAndVerify({ factorId: id, code });
        if (result.error) { showError(result.error.status === 429 ? 'Muitas tentativas. Aguarde alguns minutos.' : 'Código incorreto ou expirado. Tente o código seguinte do aplicativo.'); return false; }
        return true;
    }
    async function enroll() {
        status.textContent = 'Preparando…';
        const listed = await client.auth.mfa.listFactors();
        for (const f of listed.data?.all || []) if (f.factor_type === 'totp' && f.status !== 'verified') await client.auth.mfa.unenroll({ factorId: f.id });
        const result = await client.auth.mfa.enroll({ factorType: 'totp', issuer: 'SGTCA', friendlyName: `SGTCA ${new Date().toISOString().slice(0, 10)}` });
        if (result.error || !result.data?.id) throw new Error('Não foi possível iniciar a ativação. Tente novamente.');
        factorId = result.data.id;
        const qr = String(result.data.totp?.qr_code || '');
        if (qr.startsWith('data:image/svg+xml')) $('mfa-qr').setAttribute('src', qr); else $('mfa-qr').hidden = true;
        $('mfa-secret').textContent = String(result.data.totp?.secret || '');
        show('mfa-enroll'); status.textContent = ''; $('mfa-enroll-code').focus?.();
    }
    async function finish() {
        // A sessão agora é aal2: o servidor libera as operações de equipe.
        show('mfa-done'); status.textContent = 'Verificação confirmada.';
        setTimeout(() => { window.location.href = '/home'; }, 1200);
    }
    $('mfa-verify-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return; busy = true; showError('');
        try { if (await verify(factorId, codeOf('mfa-verify-code'))) await finish(); }
        catch { showError('O serviço de login não respondeu. Tente novamente.'); }
        finally { busy = false; $('mfa-verify-code').value = ''; }
    });
    $('mfa-enroll-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return; busy = true; showError('');
        try { if (await verify(factorId, codeOf('mfa-enroll-code'))) { $('mfa-secret').textContent = ''; $('mfa-qr').removeAttribute('src'); await finish(); } }
        catch { showError('O serviço de login não respondeu. Tente novamente.'); }
        finally { busy = false; $('mfa-enroll-code').value = ''; }
    });
    $('mfa-start').addEventListener('click', async () => {
        if (busy) return; busy = true; showError('');
        try { await enroll(); } catch (e) { showError(e.message); } finally { busy = false; }
    });
    try {
        const response = await fetch('/api/config', { cache: 'no-store' });
        if (!response.ok) throw new Error('Não foi possível iniciar a página.');
        const config = await response.json();
        client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
        const session = (await client.auth.getSession()).data?.session;
        if (!session?.access_token) { window.location.href = '/'; return; }
        const me = await fetch('/api/me', { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store' });
        const mePayload = await me.json().catch(() => null);
        if (me.status === 401) { window.location.href = '/'; return; }
        if (mePayload?.data?.trocaSenhaPendente === true) { window.location.href = '/password'; return; }
        const level = (await client.auth.mfa.getAuthenticatorAssuranceLevel()).data;
        const verified = ((await client.auth.mfa.listFactors()).data?.totp || []).filter(f => f.status === 'verified');
        if (level?.currentLevel === 'aal2') { show('mfa-done'); status.textContent = ''; return; }
        if (verified.length) { factorId = verified[0].id; show('mfa-verify'); status.textContent = ''; $('mfa-verify-code').focus?.(); return; }
        if (mePayload?.data?.mfaPendente === true) { $('mfa-intro').append(' A sua conta é da equipe: ative agora para continuar.'); await enroll(); return; }
        show('mfa-optional'); status.textContent = '';
    } catch (e) { status.textContent = ''; showError(e.message || 'Não foi possível carregar.'); }
})();
