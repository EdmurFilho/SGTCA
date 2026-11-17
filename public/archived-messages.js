'use strict';
// Mensagens arquivadas após troca de orientador: somente leitura, apenas coordenação (o servidor decide o acesso).
// Conteúdo sempre inserido como texto; nada é guardado no navegador.
window.sgtcaArchivedMessagesReady = (async function () {
  const $ = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const error = $('arc-error'), status = $('arc-status'), panel = $('arc-panel'), changes = $('arc-changes-panel'), older = $('arc-older');
  const ROLE = { aluno: 'Aluno', professor: 'Orientador', admin: 'Coordenação', avaliador: 'Avaliador' };
  let client, owner, projectId, cursor = null, shown = [], busy = false;
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
  const when = v => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); };
  function showError(m) { error.textContent = m || ''; error.hidden = !m; if (m) error.focus?.(); }
  function clearPrivate(m) { shown = []; cursor = null; $('arc-messages').replaceChildren(); $('arc-changes').replaceChildren(); panel.hidden = true; changes.hidden = true; status.textContent = ''; showError(m); }
  async function request(path) {
    const r = await client.auth.getSession(), s = r.data?.session;
    if (r.error || !s?.access_token || (owner && owner !== s.user?.id)) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); throw new Error('sessão'); }
    owner = s.user.id;
    const res = await fetch(path, { method: 'GET', cache: 'no-store', headers: { Authorization: `Bearer ${s.access_token}` } });
    let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
    if (res.status === 401) { clearPrivate('Sua sessão expirou. Entre novamente.'); throw new Error('sessão'); }
    if (res.status === 403) { clearPrivate('Sua conta não pode consultar as mensagens arquivadas deste projeto.'); throw new Error('acesso'); }
    if (!res.ok) throw new Error(typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'Não foi possível carregar. Tente novamente.');
    return payload.data;
  }
  function valid(d) {
    return d && d.id_projeto === projectId && Array.isArray(d.trocas) && Array.isArray(d.mensagens) && d.mensagens.length <= 50
      && (d.cursor_anterior === null || /^[1-9][0-9]{0,15}$/.test(String(d.cursor_anterior)));
  }
  function render(d) {
    const list = $('arc-changes'); list.replaceChildren();
    for (const t of d.trocas) {
      const what = t.tipo === 'cancelamento' ? 'Inscrição cancelada (projeto arquivado)' : t.tipo === 'reativacao' ? 'Reinscrição no mesmo projeto' : t.tipo === 'nova_inscricao' ? 'Reinscrição com projeto novo' : `Troca de orientador: ${t.orientador_anterior || '—'} → ${t.orientador_novo || '—'}`;
      list.append(node('p', `${when(t.trocado_em)} — ${what}. Motivo: ${t.justificativa || '—'}`));
    }
    changes.hidden = false;
    const box = $('arc-messages'); box.replaceChildren();
    if (!shown.length) box.append(node('p', 'Nenhuma mensagem arquivada.', 'muted'));
    for (const m of shown) {
      const card = node('article', null, 'member card card__body stack stack--sm');
      card.append(node('p', `${m.autor?.nome || 'Autor indisponível'} · ${ROLE[m.autor?.funcao] || m.autor?.funcao || ''} · ${when(m.criado_em)}`, 'muted'), node('p', m.conteudo));
      box.append(card);
    }
    older.hidden = !cursor; panel.hidden = false;
  }
  async function load(before) {
    if (busy) return; busy = true; older.disabled = true; showError('');
    try {
      const d = await request(`/api/campaigns/projects/${projectId}/archived-messages?limit=30${before ? `&before=${encodeURIComponent(before)}` : ''}`);
      if (!valid(d)) throw new Error('A resposta do arquivo está incompleta.');
      shown = [...d.mensagens, ...shown]; cursor = d.cursor_anterior; render(d); status.textContent = `${shown.length} mensagem(ns) arquivada(s) exibida(s).`;
    } catch (e) { status.textContent = ''; if (!error.textContent && e.message !== 'sessão' && e.message !== 'acesso') showError(e.message); }
    finally { busy = false; older.disabled = false; }
  }
  older.addEventListener('click', () => load(cursor));
  window.addEventListener?.('pagehide', () => clearPrivate(''));
  try {
    projectId = new URLSearchParams(window.location.search).get('project');
    if (!uuid.test(projectId || '')) throw new Error('Projeto inválido.');
    projectId = projectId.toLowerCase();
    // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). Quem decide o acesso é o servidor.
    if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    let ready = null;
    try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; return; }
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, s) => { if (owner && (event === 'SIGNED_OUT' || s?.user?.id !== owner)) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    await load(null);
  } catch (e) { status.textContent = ''; if (!error.textContent && e.message !== 'sessão' && e.message !== 'acesso') showError(e.message); }
})();
