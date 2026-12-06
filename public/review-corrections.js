(() => {
  'use strict';
  // F1-G: correções do orientador na visão do aluno (cartões .corr), com a marca pessoal "A fazer"/"Feita",
  // resposta curta e o registro da primeira abertura do parecer. Quem decide tudo é o servidor: este arquivo só
  // mostra o que a API devolve e envia as ações do próprio aluno. Texto sempre por textContent.
  const MAX_REPLY = 500, MIN_REPLY = 5, PAGE = 50, MAX_PAGES = 4;
  const SVG = 'http://www.w3.org/2000/svg';
  const fmtDia = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short' });
  const fmtHora = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const dia = v => { const d = new Date(v); return Number.isFinite(d.getTime()) ? fmtDia.format(d).replace('.', '') : ''; };
  const hora = v => { const d = new Date(v); return Number.isFinite(d.getTime()) ? fmtHora.format(d).replace('.', '') : ''; };
  // UI-DOCS: autor, hora e texto, como no Docs ("Hoje, 19:08" ou "21 nov, 19:08").
  const fmtSoHora = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const quando = v => { const d = new Date(v); if (!v || !Number.isFinite(d.getTime())) return ''; return `${d.toDateString() === new Date().toDateString() ? 'Hoje' : dia(v)}, ${fmtSoHora.format(d)}`; };
  const iniciais = nome => String(nome || '').trim().split(/\s+/).filter(Boolean).map(p => p[0]).filter((_, i, a) => i === 0 || i === a.length - 1).join('').toUpperCase() || '?';
  const uuid = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : null);

  // F1-R2 (achado 3): o "visto pelo aluno" só sai quando o texto do parecer fica de fato na tela. O alvo é o conteúdo
  // do <details>: não tem caixa quando o painel está na aba oculta (celular) e o observador só o dá como visível quando
  // ele entra na tela; `pronto` confere o que o observador não vê (parecer recolhido). As trocas de aba e o abrir do
  // parecer conferem de novo. Sem IntersectionObserver, vale ter caixa (getClientRects) e estar pronto.
  window.SgtcaQuandoVisivel = function ({ target, onVisible, pronto = () => true, triggers = [], Observer = window.IntersectionObserver }) {
    let ativo = true, naTela = false, observer = null;
    const temCaixa = () => typeof target?.getClientRects === 'function' && target.getClientRects().length > 0;
    const conferir = () => { if (ativo && (observer ? naTela : temCaixa()) && pronto()) onVisible(); };
    if (typeof Observer === 'function') {
      observer = new Observer(entries => { const e = entries[entries.length - 1]; naTela = Boolean(e && e.isIntersecting && e.intersectionRect?.height > 0); conferir(); }, { threshold: 0 });
      observer.observe(target);
    }
    for (const [el, evento] of triggers) el?.addEventListener?.(evento, () => setTimeout(conferir, 0));
    if (!observer) conferir();
    return { stop() { ativo = false; observer?.disconnect(); } };
  };

  // UI-GRIFOS: rótulo do grifo e do cartão, "Correção 3: início do comentário…" (texto puro).
  function rotuloCorrecao(n, texto) {
    const t = String(texto || '').replace(/\s+/g, ' ').trim(), curto = t.length > 80 ? t.slice(0, 79).trimEnd() + '…' : t;
    return curto ? `Correção ${n}: ${curto}` : `Correção ${n}`;
  }
  window.SgtcaCorrecaoRotulo = rotuloCorrecao;

  // UI-DOCS: com a margem (pdf-margem.js), os cartões da página aberta ficam ao lado do trecho, como no Google Docs, só
  // com as ações que o aluno já tem (responder, marcar como feita, ver). Sem margem (celular), a lista de sempre.
  window.SgtcaStudentCorrections = function ({ root, projectId, versionId, request, onLocate, onMarks = () => {}, isSessionValid = async () => true, doc = document, win = (typeof window !== 'undefined' ? window : null), margem = null, onSelect = null }) {
    const commentsBase = `/api/review-comments/projects/${projectId}/versions/${versionId}`;
    const followBase = `/api/review-followup/projects/${projectId}/versions/${versionId}`;
    const $ = id => doc.getElementById(id);
    const ui = { status: $('corr-status'), filterRow: $('corr-filtro-linha'), filter: $('corr-filtro'), progress: $('corr-progresso'),
      done: $('corr-feitas'), meter: $('corr-meter'), tabCount: $('aba-correcoes-n'), notice: $('seen-notice') };
    let epoch = 0, items = [], marks = new Map(), marksOk = false, filter = 'a_fazer', busy = new Set(), seenSent = false;
    let sel = null, cartoes = new Map(); // UI-GRIFOS: correção destacada (grifo ↔ cartão) e cartões na tela
    const riscada = item => estadoDe(item) === 'feito' || item.estado === 'resolvido';
    const semMovimento = () => !!win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    function el(tag, cls, text, parent) {
      const n = doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; if (parent) parent.appendChild(n); return n;
    }
    function icon(name, parent) {
      if (typeof doc.createElementNS !== 'function') return null;
      const s = doc.createElementNS(SVG, 'svg'); s.setAttribute('class', 'i i--sm'); s.setAttribute('aria-hidden', 'true');
      const u = doc.createElementNS(SVG, 'use'); u.setAttribute('href', `/assets/metis-icons.svg#${name}`); s.appendChild(u); parent.appendChild(s); return s;
    }
    function say(text) { if (ui.status) ui.status.textContent = text; }
    async function valid(stamp) { if (stamp !== epoch) return false; const ok = await isSessionValid(); if (stamp !== epoch) return false; if (!ok) { clear(); return false; } return true; }
    async function call(url, stamp, options) {
      if (!await valid(stamp)) return null;
      const response = await request(url, options);
      if (!await valid(stamp)) return null;
      return response;
    }
    const estadoDe = item => marks.get(item.id)?.estado === 'feito' ? 'feito' : 'a_fazer';

    function counts() {
      const feitas = items.filter(i => estadoDe(i) === 'feito').length, total = items.length;
      for (const [k, v] of [['a_fazer', total - feitas], ['feito', feitas], ['todas', total]]) { const n = $(`corr-n-${k}`); if (n) n.textContent = ` ${v}`; }
      if (ui.done) ui.done.textContent = `${feitas} de ${total}`;
      if (ui.meter) { ui.meter.setAttribute('aria-valuemax', String(total)); ui.meter.setAttribute('aria-valuenow', String(feitas));
        const bar = ui.meter.firstElementChild || ui.meter.children?.[0]; bar?.style?.setProperty?.('--v', total ? `${Math.round(feitas / total * 100)}%` : '0%'); }
      if (ui.progress) ui.progress.hidden = !total || !marksOk;
      if (ui.filterRow) ui.filterRow.hidden = !total || !marksOk;
      if (ui.tabCount) ui.tabCount.textContent = total ? String(total - (marksOk ? feitas : 0)) : '';
    }

    // Grifos no PDF: todas as correções publicadas com página (inclusive as feitas, que aparecem riscadas).
    function publicarGrifos() {
      onMarks(items.filter(i => i.ancora?.pagina).map(i => ({ key: i.id, n: i.n, pagina: i.ancora.pagina, trecho: i.ancora.trecho || null, regiao: i.ancora.regiao || null, rotulo: rotuloCorrecao(i.n, i.texto), feito: riscada(i) })));
    }
    function classeCartao(item) { return 'card corr' + (riscada(item) ? ' is-done' : '') + (sel === item.id ? ' is-sel' : ''); }
    function marcarSel() { for (const item of items) { const c = cartoes.get(item.id); if (c) { c.className = classeCartao(item) + (/(?:^|\s)corr--margem(?=\s|$)/.test(c.className) ? ' corr--margem' : ''); if (sel === item.id) c.setAttribute('aria-current', 'true'); else c.removeAttribute?.('aria-current'); } } }
    // Documento → correção: destaca o cartão, rola até ele e leva o foco (o filtro passa a "Todas" se ele estiver oculto).
    function selecionar(id, { focar = true } = {}) {
      const item = items.find(i => i.id === id); if (!item) return false;
      sel = id;
      if (!cartoes.has(id)) { filter = 'todas'; render(); } else marcarSel();
      const c = cartoes.get(id);
      if (c && margem?.contem?.(id)) { margem.selecionar(id); if (focar) c.focus?.({ preventScroll: true }); return true; }
      if (c && focar) { if (win?.SgtcaGrifos?.rolarAte) win.SgtcaGrifos.rolarAte(c, win); else c.scrollIntoView?.({ block: 'nearest', behavior: semMovimento() ? 'auto' : 'smooth' }); c.focus?.({ preventScroll: true }); }
      return true;
    }
    // Na margem, clicar no cartão só seleciona: o trecho já está ao lado (grifo forte, cartão elevado).
    function escolher(item) { sel = item.id; marcarSel(); margem?.selecionar?.(item.id); onSelect?.(item.id); }
    async function localizar(item) {
      const a = item.ancora || {}, stamp = epoch; sel = item.id; marcarSel(); if (margem?.contem?.(item.id)) margem.selecionar(item.id, { revelar: false }); // quem rola é o documento (trecho no centro)
      try { const ok = await onLocate(a, item.id); if (stamp === epoch && ok === false) say('Abra o documento para ver o trecho desta correção.'); }
      catch { if (stamp === epoch) say('Não foi possível mostrar o trecho. Abra o documento e tente de novo.'); }
    }

    function render() {
      root.replaceChildren(); cartoes = new Map(); counts(); publicarGrifos();
      for (const b of ui.filter ? Array.from(ui.filter.querySelectorAll ? ui.filter.querySelectorAll('[data-filtro]') : []) : []) b.setAttribute('aria-pressed', String(b.dataset.filtro === filter));
      if (!items.length) { margem?.setCartoes?.(cartoes); return; }
      const shown = items.filter(i => !marksOk || filter === 'todas' || estadoDe(i) === filter);
      if (!shown.length) {
        el('p', 'muted', filter === 'a_fazer' ? 'Nada a fazer nesta versão: todas as correções estão marcadas como feitas.' : 'Nenhuma correção marcada como feita ainda.', root);
        margem?.setCartoes?.(cartoes); return;
      }
      for (const item of shown) card(item);
      margem?.setCartoes?.(cartoes); if (sel && margem?.contem?.(sel)) margem.selecionar(sel, { revelar: false });
    }

    function card(item) {
      const feito = estadoDe(item) === 'feito';
      const art = el('article', classeCartao(item), undefined, root);
      art.setAttribute('aria-label', rotuloCorrecao(item.n, item.texto)); art.dataset.id = item.id; art.tabIndex = 0; cartoes.set(item.id, art);
      if (sel === item.id) art.setAttribute('aria-current', 'true');
      // UI-GRIFOS: clicar no cartão (fora dos botões e campos) leva ao grifo no documento.
      if (item.ancora?.pagina && onLocate) art.addEventListener('click', event => {
        const t = event?.target; if (t && t !== art && t.closest?.('button, input, textarea, a, form, label, summary')) return;
        if (String(doc.getSelection?.() || '').trim()) return;
        if (margem?.contem?.(item.id)) escolher(item); else void localizar(item);
      });
      // Teclado: Enter ou Espaço no próprio cartão seleciona (na margem) ou leva ao trecho (na lista).
      if (item.ancora?.pagina && onLocate) art.addEventListener('keydown', event => {
        if (event?.target !== art || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault?.(); if (margem?.contem?.(item.id)) escolher(item); else void localizar(item);
      });
      const head = el('div', 'corr__head', undefined, art);
      el('span', 'corr__n', String(item.n), head);
      const a = item.ancora || {};
      el('span', 'label', a.pagina ? `Página ${a.pagina}` : 'Comentário geral', head);
      if (marksOk) el('span', 'chip ' + (feito ? 'chip--ok' : 'chip--warn'), feito ? 'Feita' : 'A fazer', head);
      if (a.trecho) el('blockquote', 'corr__trecho', `“${a.trecho}”`, art);
      message(art, item.nome_autor || 'Orientador', item.publicado_em, item.texto, false);
      for (const r of marks.get(item.id)?.respostas || []) message(art, r.do_aluno ? 'Você' : (r.nome_autor || 'Orientador'), r.criado_em, r.texto, r.do_aluno);
      if (item.estado === 'resolvido') el('p', 'muted', 'O orientador marcou esta correção como resolvida.', art);
      const actions = el('div', 'corr__acoes', undefined, art);
      if (marksOk) {
        const b = el('button', 'btn btn--sm' + (feito ? ' btn--ghost' : ''), undefined, actions); b.type = 'button';
        icon(feito ? 'rotate-ccw' : 'check', b); el('span', '', feito ? 'Voltar para a fazer' : 'Marcar como feita', b);
        b.dataset.acao = 'marcar'; b.disabled = busy.has(item.id);
        b.addEventListener('click', () => mark(item, feito ? 'a_fazer' : 'feito'));
      }
      if (a.pagina && onLocate) {
        const b = el('button', 'btn btn--ghost btn--sm', a.trecho || a.regiao ? 'Ir para o trecho' : `Ver na página ${a.pagina}`, actions); b.type = 'button'; b.dataset.acao = 'localizar';
        b.addEventListener('click', event => { event?.stopPropagation?.(); return localizar(item); });
      }
      const error = el('p', 'corr__erro', '', undefined);
      if (item.acoes?.responder === true) {
        const form = el('form', 'corr__resp', undefined, art);
        const id = `resp-${item.id}`;
        const label = el('label', 'sr-only', `Responder sobre a correção ${item.n}`, form); label.htmlFor = id;
        const input = el('input', 'input', undefined, form); input.id = id; input.maxLength = MAX_REPLY; input.placeholder = 'Responder ao orientador'; input.autocomplete = 'off';
        const send = el('button', 'iconbtn', undefined, form); send.type = 'submit'; send.setAttribute('aria-label', 'Enviar resposta'); icon('send', send);
        send.disabled = busy.has(item.id);
        form.addEventListener('submit', event => { event.preventDefault?.(); return reply(item, input, error); });
      }
      art.appendChild(error);
    }

    function message(parent, who, when, text, mine) {
      const m = el('div', 'corr__msg', undefined, parent);
      el('span', 'avatar avatar--sm' + (mine ? ' avatar--c' : ' avatar--b'), mine ? 'EU' : iniciais(who), m).setAttribute('aria-hidden', 'true');
      const body = el('div', '', undefined, m);
      const q = el('p', 'corr__quem', undefined, body); el('strong', '', who, q); el('span', '', quando(when), q);
      el('p', '', text, body);
    }

    async function mark(item, estado) {
      if (busy.has(item.id)) return; const stamp = epoch; busy.add(item.id); render();
      try {
        const response = await call(`${followBase}/comments/${item.id}`, stamp, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ estado }) });
        if (!response) return;
        if (!response.ok) throw new Error();
        const { data } = await response.json(); if (stamp !== epoch) return;
        if (data?.id_comentario !== item.id || data.estado !== estado) throw new Error();
        marks.set(item.id, { ...(marks.get(item.id) || { respostas: [] }), estado: data.estado, marcado_em: data.marcado_em });
        say(estado === 'feito' ? `Correção ${item.n} marcada como feita.` : `Correção ${item.n} voltou para a fazer.`);
      } catch { if (stamp === epoch) say('Não foi possível salvar a marcação. Tente de novo.'); }
      finally { if (stamp === epoch) { busy.delete(item.id); render(); } }
    }

    async function reply(item, input, error) {
      const text = String(input.value || '').trim();
      if (text.length < MIN_REPLY || text.length > MAX_REPLY) { error.textContent = `Escreva de ${MIN_REPLY} a ${MAX_REPLY} caracteres.`; return; }
      const requisicao = uuid(); if (!requisicao) { error.textContent = 'Este navegador não consegue enviar a resposta. Atualize o navegador.'; return; }
      if (busy.has(item.id)) return; const stamp = epoch; busy.add(item.id); error.textContent = '';
      try {
        const response = await call(commentsBase, stamp, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id_comentario: item.id, acao: 'responder', requisicao_cliente: requisicao, versao_esperada: item.versao_controle, texto: text, ancora: null }) });
        if (!response) return;
        if (response.status === 409) { error.textContent = 'A correção mudou enquanto você escrevia. Seu texto foi mantido: atualize a página e envie de novo.'; return; }
        if (!response.ok) throw new Error();
        busy.delete(item.id); await load(); say(`Resposta enviada na correção ${item.n}.`); return;
      } catch { if (stamp === epoch) error.textContent = 'Não foi possível enviar a resposta. Seu texto foi mantido; tente de novo.'; }
      finally { if (stamp === epoch) busy.delete(item.id); }
    }

    async function load() {
      const stamp = ++epoch; busy = new Set();
      try {
        const all = []; let cursor = null;
        for (let page = 0; page < MAX_PAGES; page++) {
          const params = new URLSearchParams({ limite: String(PAGE) });
          if (cursor) { params.set('antes', cursor.antes); params.set('antes_id', cursor.antes_id); }
          const response = await call(`${commentsBase}?${params}`, stamp);
          if (!response) return;
          if (!response.ok) throw new Error();
          const { data } = await response.json(); if (stamp !== epoch) return;
          if (data?.projeto?.id !== projectId || data?.versao?.id !== versionId || !Array.isArray(data.itens)) throw new Error();
          all.push(...data.itens); cursor = data.proxima_pagina; if (!cursor) break;
        }
        items = all.filter(i => i && i.publicado_em).sort((x, y) => String(x.publicado_em).localeCompare(String(y.publicado_em)) || String(x.id).localeCompare(String(y.id)))
          .map((i, k) => ({ ...i, n: k + 1 }));
      } catch { if (stamp === epoch) { items = []; render(); say('Não foi possível carregar as correções. Atualize a página para tentar de novo.'); } return; }
      marksOk = false; marks = new Map();
      try {
        const response = await call(followBase, stamp);
        if (!response) return;
        if (!response.ok) throw new Error();
        const { data } = await response.json(); if (stamp !== epoch) return;
        if (data?.papel !== 'aluno' || data.versao?.id !== versionId || !Array.isArray(data.marcas)) throw new Error();
        for (const m of data.marcas) marks.set(m.id_comentario, m);
        marksOk = true;
      } catch { if (stamp !== epoch) return; }
      render();
      say(!items.length ? 'O orientador ainda não publicou correções nesta versão.' : marksOk ? '' : 'As correções aparecem abaixo, mas não foi possível carregar o que você já marcou como feito.');
    }

    // Primeira abertura do parecer: o servidor grava só a primeira vez (e só para o aluno dono). Uma chamada por página.
    async function seen() {
      if (seenSent) return; seenSent = true; const stamp = epoch;
      if (ui.notice) ui.notice.hidden = false;
      try { const response = await call(`${followBase}/seen`, stamp, { method: 'POST' }); if (response && !response.ok) seenSent = false; }
      catch { seenSent = false; }
    }

    function clear() {
      epoch++; items = []; marks = new Map(); marksOk = false; busy = new Set(); seenSent = false; sel = null; cartoes = new Map();
      root.replaceChildren(); margem?.setCartoes?.(cartoes); counts(); onMarks([]); say(''); if (ui.notice) ui.notice.hidden = true;
    }

    if (ui.filter?.querySelectorAll) for (const b of ui.filter.querySelectorAll('[data-filtro]')) b.addEventListener('click', () => { filter = b.dataset.filtro; render(); });
    return { load, clear, seen, selecionar, setPdfAvailable() {}, get filter() { return filter; }, get selecionada() { return sel; } };
  };
})();
