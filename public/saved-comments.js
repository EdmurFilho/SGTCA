(() => {
  'use strict';
  // F1-I: comentários salvos do orientador, junto da caixa de comentário da revisão.
  // Botão "Comentários salvos" abre um .pop com busca e a lista (até 30 frases de até 300 caracteres); um clique
  // insere a frase na posição do cursor. Dá para criar, editar e remover, e "Salvar este comentário" guarda o texto
  // digitado (ou o trecho selecionado). Quem decide dono, limite e tamanho é o servidor (080); aqui só mostramos o
  // que a API devolve. Texto sempre por textContent.
  const API = '/api/saved-comments';
  const MAX = 300, LIMIT = 30;
  const SVG = 'http://www.w3.org/2000/svg';
  let seq = 0;
  const fold = v => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const chars = v => [...String(v)].length;

  window.SgtcaSavedComments = function ({ textarea, slot, request, isSessionValid = async () => true, doc = document, onInsert }) {
    const uid = `salvos-${++seq}`;
    let epoch = 0, items = null, loading = null, open = false, busy = false, editing = null, removing = null, useButtons = [];

    function el(tag, cls, text, parent) {
      const n = doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; if (parent) parent.appendChild(n); return n;
    }
    function btn(cls, text, parent, fn) { const b = el('button', cls, text, parent); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; }
    function icon(name, parent) {
      if (typeof doc.createElementNS !== 'function') return;
      const s = doc.createElementNS(SVG, 'svg'); s.setAttribute('class', 'i i--sm'); s.setAttribute('aria-hidden', 'true');
      const u = doc.createElementNS(SVG, 'use'); u.setAttribute('href', `/assets/metis-icons.svg#${name}`); s.appendChild(u); parent.appendChild(s);
    }

    const wrap = el('div', 'salvos', undefined, slot);
    const toggle = btn('btn btn--ghost btn--sm', undefined, wrap, () => (open ? close(true) : show()));
    icon('quote', toggle); el('span', '', 'Comentários salvos', toggle);
    toggle.id = `${uid}-abrir`; toggle.setAttribute('aria-haspopup', 'dialog'); toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', `${uid}-pop`);
    const keep = btn('btn btn--ghost btn--sm', undefined, wrap, () => saveTyped());
    icon('plus', keep); el('span', '', 'Salvar este comentário', keep);
    const status = el('p', 'salvos__status', '', wrap); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');

    const pop = el('div', 'pop salvos__pop', undefined, wrap); pop.id = `${uid}-pop`; pop.hidden = true;
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Comentários salvos');
    const head = el('div', 'salvos__head', undefined, pop);
    const searchLabel = el('label', 'sr-only', 'Pesquisar nos comentários salvos', head); searchLabel.htmlFor = `${uid}-busca`;
    const search = el('input', 'input salvos__busca', undefined, head); search.id = `${uid}-busca`; search.type = 'search';
    search.placeholder = 'Pesquisar nos salvos'; search.autocomplete = 'off'; search.maxLength = 100;
    search.setAttribute('aria-describedby', `${uid}-ajuda`);
    const help = el('p', 'salvos__ajuda', 'Clique numa frase para inserir onde está o cursor. Setas para percorrer, Esc para fechar.', pop); help.id = `${uid}-ajuda`;
    const list = el('ul', 'salvos__lista', undefined, pop); list.setAttribute('aria-label', 'Frases salvas');
    const foot = el('div', 'salvos__pe', undefined, pop);
    const count = el('span', 'salvos__conta num', '', foot);
    const add = btn('btn btn--ghost btn--sm', 'Novo comentário salvo', foot, () => { if (busy) return; editing = 'novo'; removing = null; render(); });

    function say(text) { status.textContent = text; }
    async function valid(stamp) { if (stamp !== epoch) return false; const ok = await isSessionValid(); return ok && stamp === epoch; }
    async function call(url, stamp, options) {
      if (!await valid(stamp)) return null;
      const response = await request(url, options);
      if (!await valid(stamp)) return null;
      return response;
    }
    async function errorText(response, fallback) {
      try { const body = await response.json(); if (typeof body?.error === 'string' && body.error.length < 200) return body.error; } catch { /* sem corpo */ }
      return fallback;
    }

    async function load() {
      if (loading) return loading;
      const stamp = epoch;
      loading = (async () => {
        try {
          const response = await call(API, stamp);
          if (!response) return false;
          if (!response.ok) throw new Error(await errorText(response, 'Não foi possível carregar os comentários salvos. Tente de novo.'));
          const { data } = await response.json(); if (stamp !== epoch) return false;
          if (!data || !Array.isArray(data.itens) || data.itens.some(i => !i || typeof i.id !== 'string' || typeof i.texto !== 'string')) throw new Error('Não foi possível carregar os comentários salvos. Tente de novo.');
          items = data.itens.map(i => ({ id: i.id, texto: i.texto })); return true;
        } catch (error) { if (stamp === epoch) { items = items || null; say(error.message); } return false; }
        finally { if (stamp === epoch) loading = null; }
      })();
      return loading;
    }

    function visible() { const q = fold(search.value.trim()); return (items || []).filter(i => !q || fold(i.texto).includes(q)); }

    function render() {
      list.replaceChildren(); useButtons = [];
      if (items === null) { el('li', 'salvos__vazio', 'Carregando…', list); count.textContent = ''; return; }
      count.textContent = `${items.length} de ${LIMIT}`;
      add.disabled = busy || items.length >= LIMIT || editing !== null;
      if (editing === 'novo') editor(null);
      const shown = visible();
      if (!items.length && editing !== 'novo') el('li', 'salvos__vazio', 'Nenhum comentário salvo ainda. Escreva um comentário e use “Salvar este comentário”.', list);
      else if (!shown.length && editing !== 'novo') el('li', 'salvos__vazio', 'Nenhum comentário salvo com esse texto.', list);
      for (const item of shown) {
        if (editing === item.id) { editor(item); continue; }
        const li = el('li', 'salvos__linha', undefined, list);
        if (removing === item.id) {
          li.classList?.add?.('is-confirm');
          el('p', 'salvos__texto', 'Remover este comentário salvo?', li);
          const row = el('div', 'salvos__acoes', undefined, li);
          const yes = btn('btn btn--danger btn--sm', 'Remover', row, () => remove(item)); yes.disabled = busy;
          btn('btn btn--ghost btn--sm', 'Cancelar', row, () => { removing = null; render(); toggleFocus(); });
          continue;
        }
        const use = btn('menu__item menu__item--multi salvos__usar', item.texto, li, () => insert(item.texto));
        use.title = 'Inserir no comentário'; use.disabled = busy; useButtons.push(use);
        const edit = btn('iconbtn salvos__mini', undefined, li, () => { if (busy) return; editing = item.id; removing = null; render(); });
        edit.setAttribute('aria-label', 'Editar comentário salvo'); icon('pencil', edit); edit.disabled = busy;
        const del = btn('iconbtn salvos__mini', undefined, li, () => { if (busy) return; removing = item.id; editing = null; render(); });
        del.setAttribute('aria-label', 'Remover comentário salvo'); icon('trash-2', del); del.disabled = busy;
      }
    }

    function editor(item) {
      const li = el('li', 'salvos__linha is-edit', undefined, list);
      const id = `${uid}-editar`;
      const label = el('label', 'label', item ? 'Editar comentário salvo' : 'Novo comentário salvo', li); label.htmlFor = id;
      const box = el('textarea', 'textarea salvos__campo', undefined, li); box.id = id; box.rows = 3; box.maxLength = MAX; box.value = item ? item.texto : '';
      const hint = el('p', 'field__hint', `Até ${MAX} caracteres.`, li);
      const row = el('div', 'salvos__acoes', undefined, li);
      const ok = btn('btn btn--sm', 'Salvar', row, () => persist(item, box.value, hint)); ok.disabled = busy;
      btn('btn btn--ghost btn--sm', 'Cancelar', row, () => { editing = null; render(); search.focus?.(); });
      box.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); editing = null; render(); search.focus?.(); } });
      setTimeout(() => box.focus?.(), 0);
    }

    async function show() {
      if (open) return; open = true; pop.hidden = false; toggle.setAttribute('aria-expanded', 'true'); editing = null; removing = null;
      render(); search.focus?.();
      if (items === null) { await load(); if (open) render(); }
    }
    function close(focusToggle) {
      if (!open) return; open = false; pop.hidden = true; toggle.setAttribute('aria-expanded', 'false'); editing = null; removing = null; search.value = '';
      if (focusToggle) toggle.focus?.();
    }
    function toggleFocus() { (useButtons[0] || search).focus?.(); }

    function insert(phrase) {
      if (busy || textarea.disabled) { say('A caixa de comentário está bloqueada agora. Tente de novo em instantes.'); return false; }
      const value = String(textarea.value || '');
      const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : value.length;
      const end = Number.isInteger(textarea.selectionEnd) ? Math.max(start, textarea.selectionEnd) : start;
      const before = value.slice(0, start), after = value.slice(end);
      const lead = before && !/\s$/.test(before) ? ' ' : '', tail = after && !/^\s/.test(after) ? ' ' : '';
      const next = before + lead + phrase + tail + after;
      const max = Number(textarea.maxLength) > 0 ? Number(textarea.maxLength) : Infinity;
      if (next.length > max) { say('Não cabe na caixa de comentário. Apague parte do texto e tente de novo.'); return false; }
      textarea.value = next;
      const caret = (before + lead + phrase).length;
      close(false);
      textarea.focus?.(); textarea.setSelectionRange?.(caret, caret);
      onInsert?.(phrase);
      say('Comentário salvo inserido.');
      return true;
    }

    async function persist(item, raw, hint) {
      const texto = String(raw || '').replace(/\r\n?/g, '\n').trim();
      if (!texto) { hint.textContent = 'Escreva o comentário antes de salvar.'; return; }
      if (chars(texto) > MAX) { hint.textContent = `Use até ${MAX} caracteres.`; return; }
      if (busy) return; const stamp = epoch; busy = true; render();
      let message = '';
      try {
        const response = await call(item ? `${API}/${item.id}` : API, stamp, { method: item ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texto }) });
        if (!response) return;
        if (!response.ok) throw new Error(await errorText(response, 'Não foi possível salvar. Tente de novo.'));
        const { data } = await response.json(); if (stamp !== epoch) return;
        if (!data || typeof data.id !== 'string' || data.texto !== texto) throw new Error('Não foi possível confirmar o salvamento. Atualize a lista.');
        editing = null; message = item ? 'Comentário salvo atualizado.' : data.ja_existia ? 'Este comentário já estava salvo.' : 'Comentário salvo.';
        items = null; await load();
      } catch (error) { message = error.message; }
      finally { if (stamp === epoch) { busy = false; say(message); render(); if (editing === null) toggleFocus(); } }
    }

    async function remove(item) {
      if (busy) return; const stamp = epoch; busy = true; render();
      let message = '';
      try {
        const response = await call(`${API}/${item.id}`, stamp, { method: 'DELETE' });
        if (!response) return;
        if (!response.ok) throw new Error(await errorText(response, 'Não foi possível remover. Tente de novo.'));
        removing = null; message = 'Comentário salvo removido.'; items = null; await load();
      } catch (error) { message = error.message; }
      finally { if (stamp === epoch) { busy = false; say(message); render(); toggleFocus(); } }
    }

    // "Salvar este comentário": o trecho selecionado na caixa, ou o texto inteiro.
    async function saveTyped() {
      if (busy) return;
      const value = String(textarea.value || '');
      const s = textarea.selectionStart, e = textarea.selectionEnd;
      const picked = Number.isInteger(s) && Number.isInteger(e) && e > s ? value.slice(s, e) : value;
      const texto = picked.replace(/\r\n?/g, '\n').trim();
      if (!texto) { say('Escreva o comentário antes de salvar.'); return; }
      if (chars(texto) > MAX) { say(`Comentários salvos têm até ${MAX} caracteres. Selecione um trecho menor ou encurte o texto.`); return; }
      const stamp = epoch; busy = true; keep.disabled = true; let message = '';
      try {
        const response = await call(API, stamp, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texto }) });
        if (!response) return;
        if (!response.ok) throw new Error(await errorText(response, 'Não foi possível salvar. Tente de novo.'));
        const { data } = await response.json(); if (stamp !== epoch) return;
        if (!data || data.texto !== texto) throw new Error('Não foi possível confirmar o salvamento. Tente de novo.');
        message = data.ja_existia ? 'Este comentário já estava salvo.' : 'Comentário salvo. Use “Comentários salvos” para inserir de novo.';
        if (items !== null) { items = null; await load(); }
      } catch (error) { message = error.message; }
      finally { if (stamp === epoch) { busy = false; keep.disabled = false; say(message); if (open) render(); } }
    }

    // Teclado: setas percorrem as frases a partir da busca; Esc fecha e devolve o foco ao botão.
    pop.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault?.(); close(true); return; }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      if (event.target && event.target.tagName === 'TEXTAREA') return;
      const at = useButtons.indexOf(doc.activeElement);
      if (!useButtons.length) return;
      event.preventDefault?.();
      if (event.key === 'ArrowDown') useButtons[at < 0 ? 0 : Math.min(useButtons.length - 1, at + 1)].focus?.();
      else if (at <= 0) search.focus?.();
      else useButtons[at - 1].focus?.();
    });
    search.addEventListener('input', () => render());
    search.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault?.(); const first = useButtons[0]; if (first) insert(visible()[0].texto); } });
    doc.addEventListener?.('pointerdown', event => { if (open && !wrap.contains?.(event.target)) close(false); });

    function setDisabled(value) { toggle.disabled = value; keep.disabled = value || busy; if (value) close(false); }
    function clear() { epoch++; items = null; loading = null; busy = false; editing = null; removing = null; close(false); say(''); list.replaceChildren(); keep.disabled = false; }
    return { open: show, close, clear, insert, setDisabled, saveTyped, get isOpen() { return open; } };
  };
})();
