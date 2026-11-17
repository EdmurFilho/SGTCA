'use strict';
// 066: troca de senha (obrigatória no primeiro acesso com senha temporária, ou voluntária). A política e a
// conferência da senha atual são do servidor; aqui só a confirmação de digitação.
window.sgtcaPasswordReady = (async function () {
  const $ = id => document.getElementById(id);
  const error = $('pw-error'), status = $('pw-status'), submit = $('pw-submit');
  let client, owner;
  function showError(message) { error.textContent = message || ''; if (message) error.focus?.(); }
  async function session() {
    const result = await client.auth.getSession(), value = result.data?.session;
    if (result.error || !value?.access_token || (owner && owner !== value.user?.id)) { window.location.href = '/'; throw new Error('sessão'); }
    owner = value.user.id; return value;
  }
  $('pw-form').addEventListener('submit', async event => {
    event.preventDefault();
    showError(''); status.textContent = '';
    const atual = $('pw-current').value, nova = $('pw-new').value, repetida = $('pw-confirm').value;
    if (!atual || !nova) { showError('Preencha a senha atual e a nova senha.'); return; }
    if (nova !== repetida) { showError('A confirmação não confere com a nova senha.'); return; }
    submit.disabled = true; status.textContent = 'Salvando…';
    try {
      const auth = await session();
      const response = await fetch('/api/account/password', { method: 'POST', cache: 'no-store',
        headers: { Authorization: `Bearer ${auth.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ senhaAtual: atual, novaSenha: nova }) });
      let payload = null; try { payload = await response.json(); } catch { /* sem corpo */ }
      if (response.status === 401) { window.location.href = '/'; return; }
      if (!response.ok) throw new Error(typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'Não foi possível trocar a senha. Tente novamente.');
      for (const id of ['pw-current', 'pw-new', 'pw-confirm']) $(id).value = '';
      // A troca encerra todas as sessões anteriores (inclusive esta): entra de novo com a senha nova.
      status.textContent = 'Senha alterada. Entrando de novo…';
      const relogin = await client.auth.signInWithPassword({ email: auth.user.email, password: nova });
      if (relogin.error || !relogin.data?.session) { await client.auth.signOut().catch(() => {}); window.location.href = '/'; return; }
      owner = relogin.data.session.user.id;
      window.location.href = '/home';
    } catch (e) { status.textContent = ''; if (e.message !== 'sessão') showError(e.message); submit.disabled = false; }
  });
  try {
    // Dentro da <metis-shell>: cliente, sessão e Sair (menu da conta) são da moldura. Com troca pendente a moldura
    // mostra só este destino. A troca em si (chamadas, regras e mensagens de segurança) continua aqui, sem mudança.
    if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    let ready = null;
    try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) return; // a moldura mostra "sem acesso": não chama a API à toa
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    const auth = await session();
    const response = await fetch('/api/account/state', { cache: 'no-store', headers: { Authorization: `Bearer ${auth.access_token}` } });
    const payload = await response.json().catch(() => null);
    if (response.ok && payload?.data?.trocaSenhaPendente === true) {
      $('pw-intro').textContent = 'Sua conta usa uma senha temporária. Troque-a para continuar usando o METIS.';
    }
    submit.disabled = false;
  } catch (e) { if (e.message !== 'sessão') showError(e.message); }
})();
