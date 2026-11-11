(() => {
  'use strict';
  window.SgtcaReviewComments = function ({ root, projectId, versionId, request, onLocate, onSelectRegion, isSessionValid = () => true }) {
    const base = `/api/review-comments/projects/${projectId}/versions/${versionId}`;
    let pdfAvailable = false, selecting = false, baseline = '', epoch = 0, busy = false, pending = null, conflict = false, model = null, selected = null, cursor = null, eventCursor = null;
    const eventLabels = { resposta: 'Resposta', publicacao: 'Publicação', resolucao: 'Resolução', reabertura: 'Reabertura' };
    let conversationButtons = [];
    const labels = { aberto: 'Aberto', respondido: 'Respondido', resolvido: 'Resolvido', reaberto: 'Reaberto' };
    const el = (tag, text, parent = root) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; parent.appendChild(n); return n; };
    root.className += ' review-comments';
    el('h2', 'Comentários de orientação');
    el('p', 'Acompanhe cada ajuste nesta versão. Rascunhos são privados; publicar torna o comentário visível ao aluno.');
    const status = el('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const filters = el('div'); filters.className = 'comment-actions';
    function field(parent, title, tag = 'input') { const label = el('label', title, parent), n = el(tag, undefined, label); return n; }
    const state = field(filters, 'Estado', 'select'); for (const [value, title] of [['', 'Todos'], ...Object.entries(labels)]) { const option = el('option', title, state); option.value = value; }
    const author = field(filters, 'Autor', 'select');
    const refresh = button(filters, 'Atualizar comentários', () => load());
    const list = el('div'); list.className = 'comment-list';
    const more = button(root, 'Mais comentários', () => load(true));
    const detail = el('section');
    const composer = el('section'); composer.className = 'comment-composer';
    const heading = el('h3', 'Novo comentário', composer);
    const text = field(composer, 'Comentário (5–2000 caracteres)', 'textarea'); text.maxLength = 2000; text.rows = 4;
    const anchorFields = el('fieldset', undefined, composer); el('legend', 'Localização opcional', anchorFields);
    const page = field(anchorFields, 'Página (vazio: comentário geral)'); page.type = 'number'; page.min = 1; page.max = 300;
    button(anchorFields, 'Usar página atual do PDF', async () => { if (busy || pending || selecting) return; const stamp = epoch; try { const current = await onLocate?.(null); if (stamp !== epoch || selecting) return; if (Number.isInteger(current)) page.value = String(current); else status.textContent = 'Abra o PDF para usar a página atual.'; } catch { if (stamp !== epoch) return; message('Não foi possível obter a página atual. Abra o PDF e tente novamente.'); } });
    const quote = field(anchorFields, 'Citação informada (opcional; sem seleção automática)'); quote.maxLength = 300;
    const region = el('div', undefined, anchorFields); region.className = 'comment-region';
    const coords = ['Posição horizontal (%)', 'Posição vertical (%)', 'Largura (%)', 'Altura (%)'].map(name => { const n = field(region, name + ' · opcional'); n.type = 'number'; n.min = 0; n.max = 100; n.step = '0.1'; return n; });
    const regionSelect = button(anchorFields, 'Selecionar região no PDF', async () => {
      if (busy || pending || selecting || !pdfAvailable) return; const stamp = epoch; selecting = true; controls(); message('Arraste sobre o PDF para marcar a região. Escape cancela.');
      try { const value = await onSelectRegion?.(); if (stamp !== epoch) return; if (value?.regiao) { page.value = String(value.pagina); const r = value.regiao, x = Math.max(0, Math.min(9999, Math.floor(r.x * 10000))), y = Math.max(0, Math.min(9999, Math.floor(r.y * 10000))); const values = [x, y, Math.max(1, Math.min(10000 - x, Math.floor(r.largura * 10000))), Math.max(1, Math.min(10000 - y, Math.floor(r.altura * 10000)))]; coords.forEach((n,i) => { n.value = (values[i] / 100).toFixed(2); }); message('Região marcada. Confira o comentário antes de salvar ou publicar.'); } else message('Seleção cancelada. Você também pode preencher as porcentagens por teclado.'); } catch { if (stamp === epoch) message('Não foi possível selecionar a região. Use os campos de porcentagem.'); } finally { if (stamp === epoch) { selecting = false; controls(); } }
    });
    el('p', 'Abra o PDF e selecione uma região, ou informe sua posição e tamanho em porcentagem usando o teclado.', anchorFields);
    const actions = el('div', undefined, composer); actions.className = 'comment-actions';
    const draft = button(actions, 'Salvar rascunho privado', () => save('rascunho'));
    const publish = button(actions, 'Publicar para o aluno', () => save('publicar')); publish.className = 'primary';
    const reply = button(actions, 'Enviar resposta', () => save('responder'));
    const cancel = button(actions, 'Novo comentário', () => { if (selecting) return; if (hasUnsavedChanges()) { status.textContent = 'Seu texto foi preservado. Salve ou apague o texto antes de trocar de comentário.'; return; } select(null); });
    const discard = button(actions, 'Descartar alterações', () => { if (busy || pending || selecting) return; select(selected); message('Alterações locais descartadas. O comentário salvo permanece no histórico.'); });
    const retry = button(root, 'Reenviar mesma tentativa', () => save(null, true));
    function button(parent, title, fn) { const n = el('button', title, parent); n.type = 'button'; n.addEventListener('click', () => fn()); return n; }
    function message(value) { status.textContent = value; }
    function fingerprint() { return JSON.stringify([text.value, page.value, quote.value, ...coords.map(n => n.value)]); }
    function hasUnsavedChanges() { return !!pending || !!model && fingerprint() !== baseline; }
    function controls() {
      const locked = busy || !!pending || conflict || selecting;
      draft.hidden = selected ? selected.acoes?.editar !== true : model?.acoes?.criar_rascunho !== true;
      publish.hidden = selected ? selected.acoes?.publicar !== true : model?.acoes?.criar_rascunho !== true;
      reply.hidden = selected?.acoes?.responder !== true;
      anchorFields.hidden = !!selected && selected.acoes?.editar !== true;
      composer.hidden = !model || (draft.hidden && publish.hidden && reply.hidden);
      for (const n of [draft, publish, reply, cancel, discard, text, page, quote, ...coords]) n.disabled = locked;
      refresh.disabled = busy || !!pending || selecting; state.disabled = busy || !!pending || selecting; author.disabled = busy || !!pending || selecting; for (const button of conversationButtons) button.disabled = busy || !!pending || selecting;
      regionSelect.disabled = locked || !pdfAvailable || !onSelectRegion;
      more.hidden = !cursor; more.disabled = busy || !!pending || selecting; retry.hidden = !pending; retry.disabled = busy;
    }
    function clear() { epoch++; selecting = false; pdfAvailable = false; busy = false; pending = null; conflict = false; model = selected = cursor = eventCursor = null; text.value = page.value = quote.value = ''; coords.forEach(n => { n.value = ''; }); list.replaceChildren(); detail.replaceChildren(); author.replaceChildren(); state.value = ''; message(''); baseline = fingerprint(); controls(); }
    async function valid(stamp) { if (stamp !== epoch) return false; const ok = await isSessionValid(); if (stamp !== epoch) return false; if (!ok) { clear(); return false; } return true; }
    async function get(url, stamp, options) { if (!await valid(stamp)) return null; const response = await request(url, options); if (!await valid(stamp)) return null; if (response.status === 401 || response.status === 403) { clear(); message('Acesso indisponível. Reabra a revisão.'); return null; } return response; }
    function query(next, detailOnly = false) { const params = new URLSearchParams(); if (!detailOnly && state.value) params.set('estado', state.value); if (!detailOnly && author.value) params.set('autor', author.value); if (next) { params.set('antes', next.antes); params.set('antes_id', next.antes_id); } return params.toString(); }
    function card(item) {
      const article = el('article', undefined, list); article.className = 'comment-card';
      el('p', `${item.publicado_em ? 'Visível ao aluno' : 'Rascunho privado'} · ${labels[item.estado] || 'Estado indisponível'}`, article).className = 'comment-badge';
      el('h3', item.nome_autor || 'Autor', article); el('p', item.texto, article).className = 'comment-body';
      const a = item.ancora;
      if (a?.pagina) button(article, `↗ Página ${a.pagina}${a.regiao ? ' · região indicada' : ''}`, async () => { const stamp = epoch; try { const ok = await onLocate?.(a); if (stamp !== epoch) return; if (ok === false) message('Abra o PDF para localizar este comentário.'); } catch { if (stamp !== epoch) return; message('Não foi possível localizar este comentário. Abra o PDF e tente novamente.'); } });
      else el('p', 'Comentário geral', article);
      if (a?.trecho) el('blockquote', a.trecho, article);
      conversationButtons.push(button(article, 'Abrir conversa', () => open(item.id)));
    }
    async function load(append = false) {
      if (busy || pending || selecting) return; const stamp = epoch; busy = true; controls();
      try {
        const response = await get(`${base}?${query(append ? cursor : null)}`, stamp); if (!response) return; if (!response.ok) throw Error('Não foi possível carregar os comentários.');
        const { data } = await response.json(); if (!await valid(stamp)) return;
        if (data?.projeto?.id !== projectId || data?.versao?.id !== versionId || data?.versao?.id_projeto !== projectId || !Array.isArray(data.itens)) throw Error('Resposta de comentários inválida.');
        model = data; cursor = data.proxima_pagina; if (!append) { list.replaceChildren(); conversationButtons = []; } data.itens.forEach(card);
        const oldAuthor = author.value, known = new Map(Array.from(author.children).filter(n => n.value).map(n => [n.value, n.textContent])); data.itens.forEach(n => known.set(n.id_autor, n.nome_autor)); author.replaceChildren(); const all = el('option', 'Todos os autores', author); all.value = ''; for (const [id, name] of known) { const o = el('option', name, author); o.value = id; } author.value = oldAuthor;
        conflict = false; message(data.motivo_indisponibilidade ? 'Comentários disponíveis para leitura. Escrita bloqueada nesta versão.' : data.itens.length ? hasUnsavedChanges() ? 'Comentários atualizados. Seu texto foi preservado.' : 'Comentários atualizados.' : 'Nenhum comentário neste filtro.');
        if (selected) await detailLoad(selected.id, false, stamp);
      } catch { if (stamp === epoch) message('Não foi possível atualizar os comentários. Seu texto foi preservado.'); }
      finally { if (stamp === epoch) { busy = false; controls(); } }
    }
    function select(item) { selected = item; heading.textContent = item ? item.acoes?.editar === true ? 'Editar rascunho privado' : 'Responder à conversa' : 'Novo comentário'; text.value = item?.acoes?.editar === true ? item.texto : ''; page.value = item?.ancora?.pagina || ''; quote.value = item?.ancora?.trecho || ''; coords.forEach((n, i) => { n.value = item?.ancora?.regiao ? item.ancora.regiao[['x','y','largura','altura'][i]] * 100 : ''; }); baseline = fingerprint(); controls(); }
    async function open(id) { if (busy || pending || selecting) return; if (hasUnsavedChanges()) { message('Salve ou apague seu texto antes de abrir outra conversa.'); return; } const stamp = epoch; busy = true; controls(); try { await detailLoad(id, false, stamp, true); } catch { if (stamp === epoch) message('Não foi possível abrir a conversa.'); } finally { if (stamp === epoch) { busy = false; controls(); } } }
    async function detailLoad(id, append, stamp, choose = false) {
      const response = await get(`${base}/${id}?${query(append ? eventCursor : null, true)}`, stamp); if (!response) return; if (!response.ok) throw Error();
      const { data } = await response.json(); if (!await valid(stamp)) return;
      if (data?.comentario?.id !== id || data.comentario.id_versao !== versionId || !Array.isArray(data.eventos)) throw Error();
      if (choose) select(data.comentario); else selected = data.comentario;
      eventCursor = data.proxima_pagina; if (!append) { detail.replaceChildren(); el('h3', 'Histórico da conversa', detail); for (const [action, title] of [['resolver','Marcar como resolvido'],['reabrir','Reabrir comentário']]) if (selected.acoes?.[action] === true) button(detail, title, () => save(action)); }
      for (const event of data.eventos) { const entry = el('article', undefined, detail); entry.className = 'comment-event'; el('p', `${event.nome_autor || 'Autor'} · ${eventLabels[event.tipo] || 'Evento'} · ${new Date(event.criado_em).toLocaleString('pt-BR')}`, entry); if (event.texto) el('p', event.texto, entry).className = 'comment-body'; }
      if (eventCursor) { const b = button(detail, 'Mais eventos', async () => { if (busy || pending || selecting) return; busy = true; controls(); const s = epoch; try { b.remove(); await detailLoad(id, true, s); } catch { message('Não foi possível carregar o histórico. Abra novamente a conversa.'); } finally { if (s === epoch) { busy = false; controls(); } } }); }
    }
    function anchor() {
      if (!page.value) { if (quote.value || coords.some(n => n.value)) throw Error('Informe a página para usar citação ou região.'); return { pagina: null, regiao: null, trecho: null }; }
      const number = Number(page.value); if (!Number.isInteger(number) || number < 1 || number > 300) throw Error('Informe uma página entre 1 e 300.');
      let regiao = null; if (coords.some(n => n.value !== '')) { if (coords.some(n => n.value === '')) throw Error('Preencha os quatro valores da região.'); const [x,y,largura,altura] = coords.map(n => Number(n.value) / 100); if (![x,y,largura,altura].every(Number.isFinite) || x < 0 || y < 0 || largura <= 0 || altura <= 0 || x + largura > 1 + 1e-12 || y + altura > 1 + 1e-12) throw Error('A região deve ficar dentro da página: posição e tamanho de 0 a 100%, com largura e altura positivas.'); regiao = {x,y,largura: Math.min(largura, 1 - x),altura: Math.min(altura, 1 - y)}; }
      return { pagina: number, regiao, trecho: quote.value.trim() || null };
    }
    async function save(action, replay = false) {
      if (busy || selecting || conflict || !model) return;
      if (!replay) {
        if (['resolver', 'reabrir'].includes(action) && hasUnsavedChanges()) { message('Seu texto e localização foram preservados. Envie, salve ou apague as alterações antes de mudar o estado da conversa.'); return; }
        if (pending || (selected ? selected.acoes?.[{rascunho:'editar'}[action] || action] !== true : !['rascunho','publicar'].includes(action) || model.acoes?.criar_rascunho !== true)) return;
        try { const body = ['rascunho','publicar','responder'].includes(action) ? text.value.trim() : null; if (body !== null && (body.length < 5 || body.length > 2000)) throw Error('Escreva de 5 a 2000 caracteres.'); pending = Object.freeze({id_comentario:selected?.id || null, acao:action, requisicao_cliente:crypto.randomUUID(), versao_esperada:selected?.versao_controle || 0, texto:body, ancora:['rascunho','publicar'].includes(action) ? anchor() : null}); } catch (error) { message(error.message); return; }
      }
      if (!pending) return; const stamp = epoch; busy = true; controls(); let reload = false;
      try {
        const response = await get(base, stamp, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(pending)}); if (!response) return;
        if (response.status === 409) { pending = null; conflict = true; message('A conversa mudou. Seu texto foi preservado. Atualize os comentários antes de enviar.'); return; }
        if (!response.ok) { if (response.status < 500) pending = null; throw Error(); }
        const payload = await response.json(); if (!await valid(stamp)) return; if (!payload.data?.id_comentario) throw Error();
        pending = null; text.value = ''; selected = null; detail.replaceChildren(); select(null); reload = true;
      } catch { if (stamp === epoch) message(pending ? 'Resultado não confirmado. Reenvie a mesma tentativa antes de alterar o conteúdo.' : 'A ação não foi concluída. Seu texto foi preservado.'); }
      finally { if (stamp === epoch) { busy = false; controls(); } }
      if (reload) await load();
    }
    state.addEventListener('change', () => load()); author.addEventListener('change', () => load());
    window.addEventListener('beforeunload', event => { if (hasUnsavedChanges()) { event.preventDefault(); event.returnValue = ''; } });
    window.addEventListener('pagehide', clear);
    clear(); return { load, clear, hasUnsavedChanges, setPdfAvailable: value => { pdfAvailable = value === true; controls(); } };
  };
})();
