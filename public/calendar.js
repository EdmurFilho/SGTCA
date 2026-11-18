'use strict';
window.sgtcaCalendarReady = (async function () {
  const byId = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const list = byId('calendar-list'), error = byId('calendar-error'), status = byId('calendar-status');
  const more = byId('calendar-more'), refresh = byId('calendar-refresh'), panel = byId('calendar-panel');
  const filterBox = byId('calendar-filter'), tabs = byId('agenda-abas');
  let view = 'next', viewChosen = false;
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
  // Apresentação: lista cronológica por mês, com a situação em palavra (Hoje, Amanhã, Em N dias, Realizada).
  const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
  const hour = (date, withZone) => date.toLocaleTimeString('pt-BR', withZone ? { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' } : { hour: '2-digit', minute: '2-digit' });
  function daysBetween(date, reference) { return Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(reference.getFullYear(), reference.getMonth(), reference.getDate())) / 86400000); }
  function situation(item, reference) {
    if (reference >= item.end) return { text: 'Realizada', tone: 'chip--plain', done: true };
    if (reference >= item.start) return { text: 'Em andamento', tone: 'chip--ok', done: false };
    const days = daysBetween(item.start, reference);
    if (days <= 0) return { text: 'Hoje', tone: 'chip--advance', done: false };
    if (days === 1) return { text: 'Amanhã', tone: 'chip--advance', done: false };
    return { text: `Em ${days} dias`, tone: 'chip--action', done: false };
  }
  function presentation(item, reference) {
    const state = situation(item, reference), row = node('article', '', `prazo${state.done ? ' is-feito' : ''}`);
    const day = node('p', String(item.start.getDate()), 'prazo__dia num'); day.append(node('small', item.start.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')));
    const sameDay = daysBetween(item.end, item.start) === 0;
    const range = `${hour(item.start)} – ${sameDay ? '' : `${item.end.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })}, `}${hour(item.end, true)}`;
    const text = node('div', '', 'prazo__txt');
    const title = node('strong', 'Apresentação da banca'); title.title = item.start.toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'long' });
    text.append(title, node('p', `${capital(item.start.toLocaleDateString('pt-BR', { weekday: 'long' }))}, ${range} · ${item.format === 'hibrido' ? 'Híbrido' : item.format === 'remoto' ? 'Remoto' : 'Presencial'}`, 'muted'), node('p', `Local: ${item.location}`));
    row.append(day, text, node('span', state.text, `chip ${state.tone}`)); return row;
  }
  function renderFilter(counts) {
    if (!filterBox) return;
    filterBox.hidden = !items.length; filterBox.replaceChildren();
    for (const [key, label] of [['next', 'Próximas'], ['past', 'Realizadas'], ['all', 'Todas']]) {
      const button = node('button', `${label} `); button.type = 'button'; button.setAttribute('aria-pressed', String(view === key));
      button.append(node('span', String(counts[key]), 'num')); button.addEventListener('click', () => { view = key; viewChosen = true; render(); }); filterBox.append(button);
    }
  }
  function render() {
    list.replaceChildren();
    const reference = new Date(), sorted = [...items].sort((a, b) => a.start - b.start);
    const upcoming = sorted.filter(item => item.end > reference), past = sorted.filter(item => item.end <= reference);
    if (!viewChosen) view = upcoming.length ? 'next' : 'all';
    renderFilter({ next: upcoming.length, past: past.length, all: sorted.length });
    const visible = view === 'next' ? upcoming : view === 'past' ? past : sorted;
    let section = null, month = null, count = 0, counter = null;
    for (const item of visible) {
      const key = `${item.start.getFullYear()}-${item.start.getMonth()}`;
      if (key !== month) {
        month = key; count = 0; section = node('section', '', 'agenda-mes card'); const head = node('div', '', 'card__head'); counter = node('span', '', 'conta');
        head.append(node('h3', capital(item.start.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })), 'h-sec'), counter); section.append(head); list.append(section);
      }
      count++; counter.textContent = `${count} ${count === 1 ? 'apresentação' : 'apresentações'}`; section.append(presentation(item, reference));
    }
    if (!items.length) {
      const empty = node('div', '', 'empty'), mark = node('div', '', 'empty__mark'); for (let i = 0; i < 3; i++) mark.append(node('i', ''));
      empty.append(mark, node('h3', 'Nenhuma apresentação agendada'), node('p', 'Quando a coordenação marcar uma banca com a sua participação, o dia e o local aparecem aqui.')); list.append(empty);
    } else if (!visible.length) list.append(node('p', view === 'past' ? 'Nenhuma apresentação realizada até agora.' : 'Nenhuma apresentação próxima.', 'muted'));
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
    // Abas só para quem tem as duas páginas na agenda (o servidor decide; aqui só se mostra o atalho).
    const ids = new Set((ready?.itens || []).map(entry => entry?.id));
    if (tabs && ids.has('calendar') && ids.has('my-deadlines')) tabs.hidden = false;
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a agenda. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, session) => { if (event === 'SIGNED_OUT' || ((owner || suspendedOwner) && session?.user?.id !== (owner || suspendedOwner))) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    await load(true);
  } catch (failure) { showError(failure.message); status.textContent = ''; }
})();
