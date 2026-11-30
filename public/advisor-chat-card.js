(() => {
'use strict';
// UI-CHAT: cartão "Converse com seu orientador" no Meu TCA. Usa a MESMA API da página Mensagens
// (GET/POST /api/message-channel/:projeto/messages), com o mesmo token, limite de 2000 caracteres e o mesmo
// identificador de requisição. Não há API nova. Mostra só as últimas mensagens; o histórico completo fica em /messages.
// Mensagens vêm de outra pessoa: tudo entra por textContent, nunca como HTML.
const SHOWN = 5, MAX_LENGTH = 2000, TIMEOUT_MS = 12000, STALE_MS = 30000, MAX_WAIT_S = 60;
// Situações em que o servidor abre o canal (sgtca.modelo_canal_mensagens). Fora delas o servidor recusa; aqui só se explica antes.
const OPEN_STATUS = ['inscrito', 'em_producao', 'enviado_banca', 'aprovado', 'ajustes_requeridos'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

window.SgtcaAdvisorChatCard = function ({ root, status, retry, log, form, input, send, error, open, getSession, getOwner, apiBase = '', contextualUrl = (p) => p }) {
 let project = null, epoch = 0, shown = [], sending = false, loading = false, ready = false, stopped = false;
 const nodes = new Map(), rendered = new Map();
 let pending = null, waitTimer = null, waitUntil = 0, loadedAt = 0, firstRender = true;
 const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text) n.textContent = text; return n; };
 const isMine = (m) => m.enviado_por === getOwner();
 const hour = (d) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
 const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
 function when(date) {
  const now = new Date();
  return sameDay(date, now) ? `Hoje, ${hour(date)}` : `${date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}, ${hour(date)}`;
 }

 function say(text, { retryable = false } = {}) { status.textContent = text; status.hidden = !text; retry.hidden = !retryable; }
 function setError(text) { error.textContent = text || ''; error.hidden = !text; }
 function controls() {
  const waiting = Date.now() < waitUntil;
  input.disabled = !ready || sending || stopped;
  send.disabled = !ready || sending || stopped || waiting || !input.value.trim();
  send.textContent = sending ? 'Enviando…' : 'Enviar';
 }
 // Estado explicado em frase: sem botão desativado. Esconde conversa, campo e link.
 function explain(text, { retryable = false, link = false } = {}) {
  ready = false; log.hidden = true; form.hidden = true; open.hidden = !link;
  say(text, { retryable }); setError(''); controls();
 }
 function reset() {
  epoch++; shown = []; nodes.clear(); rendered.clear(); sending = false; loading = false; ready = false; pending = null; firstRender = true; loadedAt = 0;
  clearTimeout(waitTimer); waitUntil = 0;
  log.replaceChildren(); log.setAttribute('aria-live', 'off'); input.value = ''; setError(''); controls();
 }

 async function api(path, options = {}) {
  const session = await getSession();
  const owner = getOwner();
  if (!session?.access_token || (owner && session.user?.id !== owner)) throw Object.assign(new Error('Sua sessão mudou ou expirou. Entre novamente.'), { status: 401 });
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
   const response = await fetch(`${apiBase}${path}`, { ...options, headers: { ...options.headers, Authorization: `Bearer ${session.access_token}` }, signal: controller.signal, cache: 'no-store' });
   const payload = await response.json().catch(() => null);
   if (!response.ok) {
    const retryAfter = Number(response.headers?.get?.('Retry-After'));
    throw Object.assign(new Error(payload?.error || 'Não foi possível concluir a solicitação.'), { status: response.status, code: payload?.code, retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null });
   }
   if (!payload) throw new Error('O servidor retornou uma resposta inválida. Tente novamente.');
   return payload;
  } catch (e) {
   if (e.name === 'AbortError') throw new Error('O servidor demorou a responder. Tente novamente.');
   if (e instanceof TypeError) throw new Error('Não foi possível conectar. Verifique sua conexão e tente novamente.');
   throw e;
  } finally { clearTimeout(timer); }
 }

 function valid(m) {
  return m && UUID.test(m.id || '') && m.id_projeto === project.id && typeof m.conteudo === 'string' && m.conteudo.length
   && typeof m.ordem_canal === 'string' && /^[1-9][0-9]{0,18}$/.test(m.ordem_canal) && Number.isFinite(Date.parse(m.criado_em));
 }
 const byOrder = (a, b) => (BigInt(a.ordem_canal) < BigInt(b.ordem_canal) ? -1 : BigInt(a.ordem_canal) > BigInt(b.ordem_canal) ? 1 : 0);

 function item(m) {
  const mine = isMine(m), date = new Date(m.criado_em);
  const row = el('article', `advisor-chat__msg${mine ? ' is-mine' : ''}`);
  const head = el('p', 'advisor-chat__meta');
  head.append(el('strong', '', mine ? 'Você' : (m.autor?.nome || 'Orientador')));
  const time = el('time', 'muted', when(date)); time.dateTime = m.criado_em; head.append(time);
  row.append(head, el('p', 'advisor-chat__text', m.conteudo));
  nodes.set(m.id, row);
  return row;
 }
 // Atualização incremental: só o que chegou de novo entra na lista, para o leitor de tela anunciar somente mensagens novas.
 function render(messages) {
  shown = [...messages].sort(byOrder).slice(-SHOWN);
  log.hidden = false; form.hidden = false; open.hidden = false;
  if (!shown.length) {
   log.setAttribute('aria-live', 'off');
   nodes.clear(); rendered.clear(); log.replaceChildren(el('p', 'advisor-chat__vazio', 'Nenhuma mensagem ainda. Escreva para seu orientador.'));
   firstRender = true; return;
  }
  if (firstRender) {
   log.setAttribute('aria-live', 'off');
   nodes.clear(); rendered.clear(); for (const m of shown) rendered.set(m.id, BigInt(m.ordem_canal));
   log.replaceChildren(...shown.map(item));
   firstRender = false;
   setTimeout(() => log.setAttribute('aria-live', 'polite'), 0);
  } else {
   const keep = new Set(shown.map((m) => m.id));
   for (const [id, n] of [...nodes]) if (!keep.has(id)) { n.remove(); nodes.delete(id); rendered.delete(id); }
   // Mensagens novas sempre ao fim (a ordem do canal é crescente); o que já estava na tela não é refeito.
   const fresh = shown.filter((m) => !nodes.has(m.id));
   const lastKnown = [...nodes.keys()].map((id) => rendered.get(id)).filter((o) => o !== undefined).reduce((a, o) => (o > a ? o : a), 0n);
   for (const m of fresh) rendered.set(m.id, BigInt(m.ordem_canal));
   if (fresh.every((m) => BigInt(m.ordem_canal) > lastKnown)) for (const m of fresh) log.appendChild(item(m));
   else { for (const m of fresh) item(m); log.replaceChildren(...shown.map((m) => nodes.get(m.id))); } // chegou algo no meio da ordem: refaz só a disposição
  }
  log.scrollTop = log.scrollHeight;
 }

 function failure(e) {
  if (e.status === 401) { stopped = true; ready = false; explain('Sua sessão expirou. Entre novamente para conversar com seu orientador.'); return; }
  if ([403, 404].includes(e.status)) { explain('A conversa com o orientador ainda não está aberta para este projeto.'); return; }
  if (e.status === 409) { explain('Escolha um projeto no seletor da página para ver a conversa dele.'); return; }
  explain('Não foi possível carregar a conversa agora.', { retryable: true });
 }

 async function load() {
  if (!project || loading || stopped) return;
  const mine = epoch; loading = true; log.setAttribute('aria-busy', 'true');
  try {
   const payload = await api(`/api/message-channel/${project.id}/messages?limit=${SHOWN}`);
   if (mine !== epoch) return;
   const data = payload.data;
   if (!data || data.projeto?.id !== project.id || !Array.isArray(data.mensagens) || data.mensagens.length > 50 || !data.mensagens.every(valid)) throw new Error('O servidor retornou um histórico inválido.');
   ready = true; loadedAt = Date.now(); say('', {}); render(data.mensagens);
  } catch (e) {
   if (mine !== epoch) return;
   if (ready && ![401, 403, 404].includes(e.status)) setError('Não foi possível atualizar as mensagens. Tente de novo em instantes.');
   else failure(e);
  } finally { if (mine === epoch) { loading = false; log.setAttribute('aria-busy', 'false'); controls(); } }
 }

 function wait(seconds) {
  const s = Math.min(Math.max(Math.ceil(seconds), 1), MAX_WAIT_S);
  waitUntil = Date.now() + s * 1000; clearTimeout(waitTimer);
  waitTimer = setTimeout(() => { waitUntil = 0; setError(''); controls(); }, s * 1000);
  setError(`Você enviou muitas mensagens em pouco tempo. Aguarde ${s} segundo${s === 1 ? '' : 's'} para enviar de novo. Seu texto foi mantido.`);
 }

 async function submit() {
  const content = input.value.trim();
  if (!ready || sending || stopped || !content || Date.now() < waitUntil) return;
  if (content.length > MAX_LENGTH) { setError('A mensagem pode ter no máximo 2000 caracteres.'); return; }
  const mine = epoch;
  if (!pending || pending.content !== content) pending = { id: crypto.randomUUID(), content };
  sending = true; setError(''); controls();
  try {
   const payload = await api(`/api/message-channel/${project.id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_request_id: pending.id, conteudo: content }) });
   if (mine !== epoch) return;
   const sent = payload.data?.mensagem;
   if (!valid(sent)) throw new Error('Não foi possível confirmar o envio. Tente novamente com o mesmo texto.');
   pending = null; input.value = '';
   // A mensagem enviada aparece na hora; a busca seguinte só traz o que o orientador tiver escrito entretanto.
   render([...shown.filter((m) => m.id !== sent.id), sent]);
   void load();
  } catch (e) {
   if (mine !== epoch) return;
   if (e.status === 429) wait(e.retryAfter || 30);
   else if (e.status === 401) failure(e);
   else if ([403, 404].includes(e.status)) failure(e);
   else if (e.status === 400) setError('Não foi possível enviar: confira o texto e tente de novo.');
   else setError(e.message || 'Não foi possível enviar a mensagem. Seu texto foi mantido; tente de novo.');
  } finally { if (mine === epoch) { sending = false; controls(); if (!stopped) input.focus?.(); } }
 }

 form.addEventListener('submit', (event) => { event.preventDefault(); void submit(); });
 input.addEventListener('input', () => controls());
 // Enter envia; Shift + Enter quebra a linha (como na página Mensagens).
 input.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  if (event.shiftKey && !event.ctrlKey && !event.metaKey) return;
  event.preventDefault(); if (!send.disabled) form.requestSubmit ? form.requestSubmit() : void submit();
 });
 retry.addEventListener('click', () => { say('Carregando conversa…'); void load(); });
 // Sem temporizador: ao voltar para a aba, atualiza se a última busca já é antiga.
 document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ready && !sending && !loading && Date.now() - loadedAt > STALE_MS) void load();
 });

 return {
  clear() { reset(); project = null; say(''); log.hidden = true; form.hidden = true; open.hidden = true; },
  // projeto: { id, status, orientador } (orientador: nome ou verdadeiro quando há orientador definido).
  setProject(next) {
   reset(); stopped = false; project = next && UUID.test(next.id || '') ? { id: next.id.toLowerCase(), status: next.status, orientador: next.orientador } : null;
   open.href = contextualUrl('/messages');
   if (!project) { explain('Escolha um projeto para ver a conversa.'); return; }
   if (!project.orientador) { explain('Você ainda não tem orientador. A conversa abre quando houver um orientador no seu projeto.'); return; }
   if (!OPEN_STATUS.includes(project.status)) { explain('Este projeto não permite conversa no momento.'); return; }
   say('Carregando conversa…'); log.hidden = true; form.hidden = true; open.hidden = false; controls();
   return load();
  },
 };
};
})();
