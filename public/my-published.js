'use strict';
// "Meus TCAs no acervo" (063/064): o aluno vê os TCAs concluídos e decide sobre o acervo. Publicado: pede a retirada
// (vale às 00:00 do dia seguinte, cancelável até lá). Não autorizado: permite pelo mesmo caminho. Autorizado e ainda não
// publicado: retira a autorização. Sempre: abrir, ler o aviso, marcar e confirmar.
window.sgtcaMyPublishedReady = (async function () {
  const $ = id => document.getElementById(id);
  const error = $('mp-error'), status = $('mp-status'), list = $('mp-list');
  let client, owner, busy = false, open = null;
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
  const when = v => { const d = new Date(v); return v == null || Number.isNaN(d.getTime()) ? '—'
    : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }); };
  function showError(m) { error.textContent = m || ''; error.hidden = !m; if (m) error.focus?.(); }
  function clearPrivate(m) { list.replaceChildren(); status.textContent = ''; open = null; showError(m); }
  async function request(method, path, body) {
    const r = await client.auth.getSession(), s = r.data?.session;
    if (r.error || !s?.access_token || (owner && owner !== s.user?.id)) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); throw new Error('sessão'); }
    owner = s.user.id;
    const res = await fetch(path, { method, cache: 'no-store', headers: { Authorization: `Bearer ${s.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
    if (res.status === 401) { clearPrivate('Sua sessão expirou. Entre novamente.'); throw new Error('sessão'); }
    if (!res.ok) throw new Error(typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'Não foi possível concluir. Tente novamente.');
    return payload.data;
  }
  const DECISION = { autoriza: 'você autorizou a publicação', nao_autoriza: 'você não autorizou a publicação', revoga: 'você retirou a autorização', pendente: 'você ainda não decidiu' };
  // Painel de confirmação: aviso + marcação explícita + botão (o caminho longo é de propósito).
  function confirmBox(text, checkText, goText, onGo) {
    const box = node('div', null, 'override');
    for (const part of [].concat(text)) box.append(node('p', part));
    const label = node('label'); const check = node('input'); check.type = 'checkbox';
    label.append(check, node('span', ` ${checkText}`));
    box.append(label);
    const go = node('button', goText, 'button'); go.type = 'button';
    go.addEventListener('click', () => act(() => {
      if (!check.checked) throw new Error('Marque que leu o aviso para confirmar.');
      return onGo();
    }, null));
    const back = node('button', 'Voltar', 'button secondary'); back.type = 'button';
    back.addEventListener('click', () => { open = null; render(); });
    box.append(go, back);
    return box;
  }
  function card(t) {
    const c = node('article', null, 'member');
    c.append(node('h3', t.titulo || 'TCA'));
    const it = t.item, p = t.pedido;
    const key = action => `${t.id_projeto}:${action}`;
    const opener = (label, action, cls = 'button secondary') => {
      const b = node('button', label, cls); b.type = 'button';
      b.addEventListener('click', () => { open = key(action); render(); });
      c.append(b);
    };
    if (it?.estado === 'publicado') c.append(node('p', `Publicado no acervo em ${when(it.publicado_em)}${t.ano ? ` · ${t.ano}` : ''}.`, 'muted'));
    else if (it?.estado === 'retirado') c.append(node('p', `Fora do acervo desde ${when(it.retirado_em)}.`, 'muted'));
    else c.append(node('p', `Ainda não publicado no acervo${t.ano ? ` · ${t.ano}` : ''}.`, 'muted'));
    c.append(node('p', `Situação: ${DECISION[t.autorizacao] || DECISION.pendente}.`));
    if (p?.estado === 'pendente') {
      c.append(node('p', `Pedido de retirada registrado. Ele vale a partir de ${when(p.efetivo_em)}.`));
      if (p.pode_cancelar) {
        const b = node('button', 'Cancelar o pedido de retirada', 'button'); b.type = 'button';
        b.addEventListener('click', () => act(() => request('POST', `/api/aluno/acervo/retiradas/${encodeURIComponent(p.id)}/cancelar`, {}),
          'Pedido cancelado. Seu TCA continua no acervo.'));
        c.append(b);
      }
      return c;
    }
    if (it?.estado === 'publicado') {
      if (open !== key('retirar')) { opener('Revogar permissão de publicação / retirar do acervo', 'retirar'); return c; }
      c.append(confirmBox('Ao confirmar, seu TCA sai do acervo às 00:00 de amanhã (horário de Brasília) e a sua autorização de publicação fica revogada. A coordenação será avisada. Até lá, você pode cancelar o pedido nesta página.',
        'Li o aviso e quero retirar este TCA do acervo.', 'Confirmar retirada', async () => {
          await request('POST', `/api/aluno/acervo/itens/${encodeURIComponent(it.id)}/retirada`, { confirmacao: 'RETIRAR' });
          status.textContent = 'Pedido de retirada registrado.';
        }));
      return c;
    }
    if (t.autorizacao === 'autoriza') {
      c.append(node('p', 'A coordenação decide quando publicar. Enquanto não estiver publicado, você pode retirar a autorização aqui.', 'muted'));
      if (open !== key('revogar')) { opener('Retirar a autorização de publicação', 'revogar'); return c; }
      c.append(confirmBox('Ao confirmar, a autorização deixa de valer agora e o TCA não será publicado. Você pode autorizar de novo depois.',
        'Li o aviso e quero retirar a autorização.', 'Confirmar', async () => {
          await request('POST', `/api/aluno/acervo/projetos/${encodeURIComponent(t.id_projeto)}/retirar-autorizacao`, {});
          status.textContent = 'Autorização retirada.';
        }));
      return c;
    }
    // Recusou no início, revogou ou nunca decidiu: permitir pelo mesmo caminho.
    if (open !== key('permitir')) { opener('Permitir a publicação no acervo', 'permitir', 'button'); return c; }
    const texts = [];
    if (termo?.minuta) texts.push('Minuta — o texto definitivo do termo será publicado pela coordenação.');
    texts.push(termo?.texto || 'Termo de autorização de publicação no acervo.');
    texts.push('Ao autorizar, a coordenação poderá publicar este TCA no acervo da escola, com a nota final e os pareceres da banca se ela optar por exibi-los. Você pode revogar depois por esta página.');
    c.append(confirmBox(texts, 'Li o termo e autorizo a publicação deste TCA no acervo.', 'Autorizar a publicação', async () => {
      await request('POST', `/api/aluno/acervo/projetos/${encodeURIComponent(t.id_projeto)}/permitir`, { versao_termo: termo.versao });
      status.textContent = 'Publicação autorizada. A coordenação foi avisada.';
    }));
    return c;
  }
  let items = [], termo = null;
  function render() {
    list.replaceChildren(...items.map(card));
    if (!items.length) list.append(node('p', 'Você ainda não tem TCA concluído.', 'empty'));
  }
  async function load() {
    const d = await request('GET', '/api/aluno/acervo/meus-tcas');
    if (!d || !Array.isArray(d.tcas)) throw new Error('Não foi possível carregar seus TCAs.');
    items = d.tcas; termo = d.termo || null; render();
  }
  async function act(fn, done) {
    if (busy) return; busy = true; showError('');
    for (const b of document.querySelectorAll('button')) b.disabled = true;
    try { const before = status.textContent; status.textContent = ''; await fn(); open = null; await load(); if (done) status.textContent = done; else if (!status.textContent) status.textContent = before; }
    catch (e) { if (!error.textContent && e.message !== 'sessão') showError(e.message); }
    finally { busy = false; for (const b of document.querySelectorAll('button')) b.disabled = false; }
  }
  window.addEventListener?.('pagehide', () => clearPrivate(''));
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) throw new Error('Não foi possível iniciar a página.');
    const config = await res.json();
    client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
    client.auth.onAuthStateChange?.((event, s) => { if (owner && (event === 'SIGNED_OUT' || s?.user?.id !== owner)) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    await load(); status.textContent = '';
  } catch (e) { status.textContent = ''; if (!error.textContent && e.message !== 'sessão') showError(e.message); }
})();
