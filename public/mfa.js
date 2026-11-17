'use strict';
// 070: cadastro e confirmação da verificação em duas etapas (TOTP do Supabase Auth, pelo proxy /auth/v1/factors).
// F0-G (METIS): só a apresentação mudou (seis caixas de dígito, passos "Senha · Código", Voltar). As chamadas e as
// conferências são as mesmas de antes: getSession → /api/me (401 → '/', troca de senha → '/password') →
// getAuthenticatorAssuranceLevel → listFactors → challengeAndVerify. O servidor continua decidindo tudo.
window.sgtcaMfaReady = (async function () {
    const $ = id => document.getElementById(id);
    const error = $('mfa-error'), status = $('mfa-status');
    const SECOES = ['mfa-verify', 'mfa-enroll', 'mfa-done', 'mfa-optional'];
    let client, factorId = null, busy = false, atual = null;

    // Seis caixas de um dígito (.codigo). Aceitam só algarismos; colar ou o preenchimento automático do
    // celular (autocomplete="one-time-code") distribuem até 6 dígitos a partir da caixa em uso.
    const caixas = id => Array.from($(id)?.querySelectorAll('input') || []);
    function distribuir(lista, inicio, digitos) {
        let i = inicio;
        for (const d of digitos) { if (i >= lista.length) break; lista[i].value = d; i += 1; }
        lista[Math.min(i, lista.length - 1)].focus?.();
    }
    function montarCodigo(id) {
        const lista = caixas(id);
        lista.forEach((caixa, i) => {
            caixa.addEventListener('input', () => {
                const digitos = String(caixa.value || '').replace(/\D/g, '');
                marcarInvalido(id, false);
                if (digitos.length > 1) { caixa.value = ''; distribuir(lista, i, digitos.slice(0, lista.length - i)); return; }
                caixa.value = digitos;
                if (digitos && lista[i + 1]) lista[i + 1].focus?.();
            });
            caixa.addEventListener('paste', event => {
                const texto = String(event.clipboardData?.getData('text') || '').replace(/\D/g, '');
                event.preventDefault?.();
                if (!texto) return;
                // Código inteiro colado em qualquer caixa vai para o começo; pedaço continua de onde está.
                const inicio = texto.length >= lista.length ? 0 : i;
                distribuir(lista, inicio, texto.slice(0, lista.length - inicio));
            });
            caixa.addEventListener('keydown', event => {
                if (event.key === 'Backspace' && !caixa.value && lista[i - 1]) { lista[i - 1].value = ''; lista[i - 1].focus?.(); event.preventDefault?.(); }
                else if (event.key === 'ArrowLeft' && lista[i - 1]) { lista[i - 1].focus?.(); event.preventDefault?.(); }
                else if (event.key === 'ArrowRight' && lista[i + 1]) { lista[i + 1].focus?.(); event.preventDefault?.(); }
            });
        });
    }
    function marcarInvalido(id, invalido) {
        for (const c of caixas(id)) { if (invalido) c.setAttribute('aria-invalid', 'true'); else c.removeAttribute('aria-invalid'); }
    }
    const codeOf = id => caixas(id).map(c => String(c.value || '')).join('').replace(/\s+/g, '');
    const limpar = id => { for (const c of caixas(id)) c.value = ''; };
    const focar = id => { const lista = caixas(id); (lista.find(c => !c.value) || lista[0])?.focus?.(); };
    const campoAtual = () => (atual === 'mfa-verify' ? 'mfa-verify-code' : atual === 'mfa-enroll' ? 'mfa-enroll-code' : null);

    function showError(message) {
        error.textContent = message || '';
        const campo = campoAtual();
        if (campo) marcarInvalido(campo, Boolean(message));
        if (!message) return;
        // Com o campo de código na tela, o foco volta para a primeira caixa (o aviso é lido por role="alert").
        if (campo) focar(campo); else error.focus?.();
    }
    function show(id) {
        atual = id;
        for (const s of SECOES) $(s).hidden = s !== id;
        $('mfa-topo').hidden = !(id === 'mfa-verify' || id === 'mfa-enroll');
        // O aviso fica logo abaixo das caixas do passo em uso.
        ($(id + '-erro') || $('mfa-erro-geral')).append(error);
    }
    function ocupado(formId, sim) {
        const botao = $(formId)?.querySelector('button');
        if (!botao) return;
        botao.disabled = sim;
        botao.setAttribute('aria-busy', String(sim));
    }
    async function verify(id, code) {
        if (!/^\d{6}$/.test(code)) { showError('Digite os 6 dígitos do código que aparece no aplicativo.'); return false; }
        const result = await client.auth.mfa.challengeAndVerify({ factorId: id, code });
        if (result.error) {
            const s = result.error.status;
            showError(s === 429 ? 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo com o código que estiver no aplicativo.'
                : s === 401 || s === 403 ? 'A sua sessão foi encerrada. Use "Voltar" e entre de novo.'
                : 'Código incorreto ou expirado. Digite o código que aparece agora no aplicativo.');
            return false;
        }
        return true;
    }
    async function enroll() {
        status.textContent = 'Preparando a ativação…';
        const listed = await client.auth.mfa.listFactors();
        for (const f of listed.data?.all || []) if (f.factor_type === 'totp' && f.status !== 'verified') await client.auth.mfa.unenroll({ factorId: f.id });
        const result = await client.auth.mfa.enroll({ factorType: 'totp', issuer: 'METIS', friendlyName: `METIS ${new Date().toISOString().slice(0, 10)}` });
        if (result.error || !result.data?.id) throw new Error('Não foi possível iniciar a ativação. Atualize a página e tente de novo.');
        factorId = result.data.id;
        const qr = String(result.data.totp?.qr_code || '');
        if (qr.startsWith('data:image/svg+xml')) $('mfa-qr').setAttribute('src', qr); else $('mfa-qr').hidden = true;
        $('mfa-secret').textContent = String(result.data.totp?.secret || '');
        show('mfa-enroll'); status.textContent = ''; focar('mfa-enroll-code');
    }
    async function finish() {
        // A sessão agora é aal2: o servidor libera as operações de equipe.
        show('mfa-done'); status.textContent = 'Verificação confirmada. Abrindo o METIS…';
        setTimeout(() => { window.location.href = '/home'; }, 1200);
    }
    montarCodigo('mfa-verify-code');
    montarCodigo('mfa-enroll-code');
    $('mfa-verify-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return; busy = true; showError(''); ocupado('mfa-verify-form', true);
        try { if (await verify(factorId, codeOf('mfa-verify-code'))) await finish(); }
        catch { showError('O serviço de entrada não respondeu. Tente de novo.'); }
        finally { busy = false; limpar('mfa-verify-code'); ocupado('mfa-verify-form', false); }
    });
    $('mfa-enroll-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return; busy = true; showError(''); ocupado('mfa-enroll-form', true);
        try { if (await verify(factorId, codeOf('mfa-enroll-code'))) { $('mfa-secret').textContent = ''; $('mfa-qr').removeAttribute('src'); await finish(); } }
        catch { showError('O serviço de entrada não respondeu. Tente de novo.'); }
        finally { busy = false; limpar('mfa-enroll-code'); ocupado('mfa-enroll-form', false); }
    });
    $('mfa-start').addEventListener('click', async () => {
        if (busy) return; busy = true; showError('');
        try { await enroll(); } catch (e) { showError(e.message); } finally { busy = false; }
    });
    // Voltar: encerra só a sessão deste navegador e volta para a senha (sem isso, '/' traria a pessoa de volta aqui).
    $('mfa-sair').addEventListener('click', async () => {
        if (busy) return; busy = true;
        try {
            const result = client ? await client.auth.signOut({ scope: 'local' }) : { error: null };
            if (result?.error) { showError('Não foi possível voltar agora. Tente de novo.'); return; }
            window.location.href = '/';
        } catch { showError('Não foi possível voltar agora. Tente de novo.'); }
        finally { busy = false; }
    });
    try {
        const response = await fetch('/api/config', { cache: 'no-store' });
        if (!response.ok) throw new Error('Não foi possível abrir a verificação. Atualize a página.');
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
        if (verified.length) { factorId = verified[0].id; show('mfa-verify'); status.textContent = ''; focar('mfa-verify-code'); return; }
        if (mePayload?.data?.mfaPendente === true) { $('mfa-intro').append(' A sua conta é da equipe: ative agora para continuar.'); await enroll(); return; }
        show('mfa-optional'); status.textContent = '';
    } catch (e) { status.textContent = ''; showError(e.message || 'Não foi possível abrir a verificação. Atualize a página.'); }
})();
