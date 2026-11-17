'use strict';
window.sgtcaCalendarReady = (async function () {
  const byId = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const list = byId('calendar-list'), error = byId('calendar-error'), status = byId('calendar-status');
  const more = byId('calendar-more'), refresh = byId('calendar-refresh'), panel = byId('calendar-panel');
  let client, owner = null, suspendedOwner = null, items = [], cursor = null, busy = false, blocked = false, epoch = 0, controller = null;
  function node(tag, text, className) { const item = document.createElement(tag); item.textContent = text; if (className) item.className = className; return item; }
  function showError(message) { error.textContent = message; error.hidden = !message; if (message) error.focus?.(); }
  function clearPrivate(message) { epoch++; blocked = true; controller?.abort(); controller = null; owner = null; suspendedOwner = null; items = []; cursor = null; list.replaceChildren(); more.hidden = true; status.textContent = ''; busy = false; refresh.disabled = true; more.disabled = true; panel.setAttribute('aria-busy', 'false'); showError(message); }
  function setBusy(value) { busy = value; refresh.disabled = more.disabled = blocked || value; panel.setAttribute('aria-busy', String(value)); }
  function normalize(item) {
    const start = new Date(item?.inicio), end = new Date(item?.fim);
    if (!item || !uuid.test(item.id_banca) || !Number.isSafeInteger(item.versao) || item.versao < 1 || typeof item.inicio !== 'string' || typeof item.fim !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(item.inicio) || !/(Z|[+-]\d{2}:\d{2})$/.test(item.fim) || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end || typeof item.local !== 'string' || !item.local.trim() || item.local.length > 300 || !['presencial','remoto','hibrido'].includes(item.formato)) throw new Error('A agenda recebida está incompleta.');
    return { id: item.id_banca, start, end, location: item.local, format: item.formato };
  }
  function render() {
    list.replaceChildren();
    for (const item of items) {
      const card = node('article', '', 'presentation-card card card__body');
      card.append(node('h3', item.start.toLocaleString('pt-BR', { timeZoneName: 'short' })), node('p', `Fim: ${item.end.toLocaleString('pt-BR', { timeZoneName: 'short' })}`, 'muted'), node('p', `Local: ${item.location}`), node('p', `Formato: ${item.format === 'hibrido' ? 'Híbrido' : item.format === 'remoto' ? 'Remoto' : 'Presencial'}`)); list.append(card);
    }
    if (!items.length) list.append(node('p', 'Nenhuma apresentação agendada para sua participação.', 'muted'));
    more.hidden = !cursor; status.textContent = `${items.length} ${items.length === 1 ? 'apresentação carregada' : 'apresentações carregadas'}.`;
  }
  async function load(reset = false) {
    if (busy || blocked || (!reset && !cursor)) return;
    setBusy(true); if (reset) { epoch++; items = []; cursor = null; list.replaceChildren(); more.hidden = true; }
    const generation = epoch; showError(''); status.textContent = 'Carregando apresentações…';
    try {
      const auth = await client.auth.getSession(), session = auth.data?.session;
      if (generation !== epoch) return;
      if (auth.error || !session?.access_token || !session.user?.id || (owner && owner !== session.user.id)) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); return; }
      owner = session.user.id; const userId = owner;
      const active = new AbortController(); controller = active; const timer = setTimeout(() => active.abort(), 15000);
      let response, data;
      try { response = await fetch(`/api/board/calendar?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store', signal: active.signal }); if (generation !== epoch) return; if (response.status === 401 || response.status === 403) { clearPrivate('Sua sessão expirou ou o acesso à agenda terminou. Entre novamente.'); return; } if (!response.ok) throw new Error(response.status === 429 ? 'Muitas consultas. Aguarde e tente novamente.' : 'Não foi possível consultar a agenda. Tente atualizar novamente.'); data = (await response.json()).data; }
      finally { clearTimeout(timer); if (controller === active) controller = null; }
      if (generation !== epoch) return;
      const current = await client.auth.getSession();
      if (generation !== epoch) return;
      if (current.error || !current.data?.session?.access_token || current.data?.session?.user?.id !== userId) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); return; }
      if (!Array.isArray(data?.apresentacoes) || data.apresentacoes.length > 20 || (data.proximo_cursor !== null && !uuid.test(data.proximo_cursor)) || (cursor && data.proximo_cursor === cursor)) throw new Error('A agenda recebida está incompleta.');
      const incoming = data.apresentacoes.map(normalize), known = new Set(items.map(item => item.id));
      for (const item of incoming) { if (known.has(item.id)) throw new Error('A agenda contém apresentações repetidas.'); known.add(item.id); }
      items.push(...incoming); cursor = data.proximo_cursor; render();
    } catch (failure) { if (generation === epoch) { status.textContent = ''; showError(failure.name === 'AbortError' ? 'A consulta demorou mais que o esperado. Tente novamente.' : failure.message); } }
    finally { if (generation === epoch) setBusy(false); }
  }
  refresh.addEventListener('click', () => load(true)); more.addEventListener('click', () => load(false));
  window.addEventListener?.('pagehide', () => {
    const previousOwner = blocked ? null : owner;
    clearPrivate(''); suspendedOwner = previousOwner;
  });
  window.addEventListener?.('pageshow', async event => {
    if (!event.persisted || !suspendedOwner || !client) return;
    const previousOwner = suspendedOwner, generation = epoch;
    try {
      const auth = await client.auth.getSession(), session = auth.data?.session;
      if (generation !== epoch || suspendedOwner !== previousOwner) return;
      if (auth.error || !session?.access_token || session.user?.id !== previousOwner) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); return; }
      suspendedOwner = null; owner = previousOwner; blocked = false;
      await load(true);
    } catch (_) { if (generation === epoch) clearPrivate('Não foi possível validar sua sessão. Entre novamente.'); }
  });
  try {
    // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). Quem decide o acesso é o servidor.
    if (!window.metis) throw new Error('Não foi possível iniciar a agenda. Atualize para tentar de novo.');
    let ready = null;
    try { ready = await window.metis.pronto; } catch (_) { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; return; }
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a agenda. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, session) => { if (event === 'SIGNED_OUT' || ((owner || suspendedOwner) && session?.user?.id !== (owner || suspendedOwner))) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    await load(true);
  } catch (failure) { showError(failure.message); status.textContent = ''; }
})();
