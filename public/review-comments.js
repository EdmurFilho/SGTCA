(() => {
  'use strict';
  // Comentários de orientação do orientador (044). F1-I: cartões .corr no painel do leitor, com o número da correção
  // (ordem de publicação, a mesma que o aluno vê), trecho, página, a marca do aluno ("Feita"/"A fazer", lida da
  // API da F1-G) e as últimas respostas. A conversa e a caixa de resposta abrem dentro do cartão escolhido.
  // Quem decide tudo é o servidor: este arquivo só mostra o que a API devolve e envia as ações oferecidas.
  // UI-DOCS: com a margem (pdf-margem.js), os cartões da página aberta ficam ao lado do trecho, como no Google Docs;
  // selecionar texto no PDF abre um cartão novo ali mesmo (nome, campo, Cancelar e Comentar). Sem margem (celular,
  // testes), tudo segue como antes: lista no painel e a caixa "Novo comentário".
  window.SgtcaReviewComments = function ({ root, projectId, versionId, request, onLocate, onSelectRegion, onMarks = () => {}, isSessionValid = () => true, composerTools, margem = null, autor = () => '', onSelect = null, onPendente = null }) {
    const base = `/api/review-comments/projects/${projectId}/versions/${versionId}`;
    const followBase = `/api/review-followup/projects/${projectId}/versions/${versionId}`; // F1-I
    let pdfAvailable = false, selecting = false, baseline = '', epoch = 0, busy = false, pending = null, conflict = false, model = null, selected = null, cursor = null, eventCursor = null;
    const eventLabels = { resposta: 'Resposta', publicacao: 'Publicação', resolucao: 'Resolução', reabertura: 'Reabertura' };
    let conversationButtons = [], marks = new Map(), numbers = new Map(), marksOk = false, cards = new Map();
    let loaded = [], alvo = null; // UI-GRIFOS: comentários carregados (grifos no PDF) e o destacado pelo grifo
    let novo = null, origem = 'caixa'; // UI-DOCS: cartão novo na margem; de onde veio a escrita pendente (caixa, novo ou cartão)
    const labels = { aberto: 'Aberto', respondido: 'Respondido', resolvido: 'Resolvido', reaberto: 'Reaberto' };
    const fmtDia = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short' });
    const dia = v => { const d = new Date(v); return v && Number.isFinite(d.getTime()) ? fmtDia.format(d).replace('.', '') : ''; };
    // UI-DOCS: autor, hora e texto, como no Docs ("Hoje, 19:08" ou "21 nov, 19:08").
    const fmtHora = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const quando = v => { const d = new Date(v); if (!v || !Number.isFinite(d.getTime())) return ''; return `${d.toDateString() === new Date().toDateString() ? 'Hoje' : dia(v)}, ${fmtHora.format(d)}`; };
    const iniciais = nome => String(nome || '').trim().split(/\s+/).filter(Boolean).map(p => p[0]).filter((_, i, a) => i === 0 || i === a.length - 1).join('').toUpperCase() || '?';
    const el = (tag, text, parent = root) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (parent) parent.appendChild(n); return n; };
    const cls = (n, value) => { n.className = value; return n; };
    function attach(node, parent) { if (node.parentNode && node.parentNode !== parent) node.parentNode.removeChild(node); else if (node.parent && node.parent !== parent) node.remove(); if (node.parentNode !== parent && node.parent !== parent) parent.appendChild(node); }
    function detach(node) { if (node.parentNode) node.parentNode.removeChild(node); else if (node.parent) { node.remove(); node.parent = null; } }
    root.className += ' rc';
    const top = cls(el('div'), 'rc-top');
    cls(el('h2', 'Comentários', top), 'h-sec');
    const progress = cls(el('p', '', top), 'rc-progress');
    const status = cls(el('p'), 'rc-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const composerSlot = cls(el('div'), 'rc-slot');
    const filters = cls(el('div'), 'comment-actions rc-filtros');
    function field(parent, title, tag = 'input') { const label = cls(el('label', title, parent), 'rc-campo'), n = el(tag, undefined, label); n.className = tag === 'select' ? 'select' : tag === 'textarea' ? 'textarea' : 'input'; return n; }
    const state = field(filters, 'Estado', 'select'); for (const [value, title] of [['', 'Todos'], ...Object.entries(labels)]) { const option = el('option', title, state); option.value = value; }
    const author = field(filters, 'Autor', 'select');
    const refresh = button(filters, 'Atualizar comentários', () => load(), 'btn btn--ghost btn--sm');
    const list = cls(el('div'), 'comment-list stack stack--sm');
    const more = button(root, 'Mais comentários', () => load(true), 'btn btn--ghost btn--sm');
    const detail = cls(el('section', undefined, null), 'rc-conversa');
    const composer = cls(el('section', undefined, composerSlot), 'comment-composer card corr-nova');
    const heading = cls(el('h3', 'Novo comentário', composer), 'h-sub');
    const text = field(composer, 'Comentário (5–2000 caracteres)', 'textarea'); text.maxLength = 2000; text.rows = 4;
    const tools = cls(el('div', undefined, composer), 'rc-ferramentas'); // F1-I: comentários salvos
    const toolApi = typeof composerTools === 'function' ? composerTools(text, tools) : null;
    const where = cls(el('details', undefined, composer), 'rc-onde'); el('summary', 'Página, trecho e região (opcional)', where);
    const anchorFields = el('fieldset', undefined, where); cls(el('legend', 'Localização opcional', anchorFields), 'sr-only');
    const page = field(anchorFields, 'Página (vazio: comentário geral)'); page.type = 'number'; page.min = 1; page.max = 300;
    button(anchorFields, 'Usar página atual do PDF', async () => { if (busy || pending || selecting) return; const stamp = epoch; try { const current = await onLocate?.(null); if (stamp !== epoch || selecting) return; if (Number.isInteger(current)) page.value = String(current); else status.textContent = 'Abra o PDF para usar a página atual.'; } catch { if (stamp !== epoch) return; message('Não foi possível obter a página atual. Abra o PDF e tente novamente.'); } }, 'btn btn--ghost btn--sm');
    const quote = field(anchorFields, 'Trecho citado (opcional)'); quote.maxLength = 300;
    const region = el('div', undefined, anchorFields); region.className = 'comment-region';
    const coords = ['Posição horizontal (%)', 'Posição vertical (%)', 'Largura (%)', 'Altura (%)'].map(name => { const n = field(region, name + ' · opcional'); n.type = 'number'; n.min = 0; n.max = 100; n.step = '0.1'; return n; });
    const regionSelect = button(anchorFields, 'Selecionar região no PDF', async () => {
      if (busy || pending || selecting || !pdfAvailable) return; const stamp = epoch; selecting = true; controls(); message('Arraste sobre o PDF para marcar a região. Escape cancela.');
      try { const value = await onSelectRegion?.(); if (stamp !== epoch) return; if (value?.regiao) { page.value = String(value.pagina); const r = value.regiao, x = Math.max(0, Math.min(9999, Math.floor(r.x * 10000))), y = Math.max(0, Math.min(9999, Math.floor(r.y * 10000))); const values = [x, y, Math.max(1, Math.min(10000 - x, Math.floor(r.largura * 10000))), Math.max(1, Math.min(10000 - y, Math.floor(r.altura * 10000)))]; coords.forEach((n,i) => { n.value = (values[i] / 100).toFixed(2); }); where.open = true; message('Região marcada. Confira o comentário antes de salvar ou publicar.'); } else message('Seleção cancelada. Você também pode preencher as porcentagens por teclado.'); } catch { if (stamp === epoch) message('Não foi possível selecionar a região. Use os campos de porcentagem.'); } finally { if (stamp === epoch) { selecting = false; controls(); } }
    }, 'btn btn--ghost btn--sm');
    cls(el('p', 'Selecione o texto no PDF e use Comentar este trecho, ou marque uma região. Pelo teclado, informe página, trecho e região em porcentagem.', anchorFields), 'field__hint');
    const actions = el('div', undefined, composer); actions.className = 'comment-actions corr__acoes';
    const draft = button(actions, 'Salvar rascunho privado', () => save('rascunho'));
    const publish = button(actions, 'Publicar para o aluno', () => save('publicar'), 'btn btn--sm');
    const reply = button(actions, 'Enviar resposta', () => save('responder'), 'btn btn--sm');
    const cancel = button(actions, 'Fechar conversa', () => { if (selecting) return; if (hasUnsavedChanges()) { status.textContent = 'Seu texto foi preservado. Salve ou apague o texto antes de trocar de comentário.'; return; } select(null); }, 'btn btn--ghost btn--sm');
    const discard = button(actions, 'Descartar alterações', () => { if (busy || pending || selecting) return; select(selected); message('Alterações locais descartadas. O comentário salvo permanece no histórico.'); }, 'btn btn--ghost btn--sm');
    const retry = button(root, 'Reenviar mesma tentativa', () => save(null, true));
    function button(parent, title, fn, className = 'btn btn--sm') { const n = el('button', title, parent); n.type = 'button'; n.className = className; n.addEventListener('click', () => fn()); return n; }
    function message(value) { status.textContent = value; }
    function fingerprint() { return JSON.stringify([text.value, page.value, quote.value, ...coords.map(n => n.value)]); }
    function hasUnsavedChanges() { return !!pending || !!model && fingerprint() !== baseline; }
    function controls() {
      const locked = busy || !!pending || conflict || selecting;
      draft.hidden = selected ? selected.acoes?.editar !== true : model?.acoes?.criar_rascunho !== true;
      publish.hidden = selected ? selected.acoes?.publicar !== true : model?.acoes?.criar_rascunho !== true;
      reply.hidden = selected?.acoes?.responder !== true;
      cancel.hidden = !selected;
      anchorFields.hidden = !!selected && selected.acoes?.editar !== true; where.hidden = anchorFields.hidden;
      composer.hidden = !model || (draft.hidden && publish.hidden && reply.hidden);
      for (const n of [draft, publish, reply, cancel, discard, text, page, quote, ...coords]) n.disabled = locked;
      toolApi?.setDisabled?.(locked);
      refresh.disabled = busy || !!pending || selecting; state.disabled = busy || !!pending || selecting; author.disabled = busy || !!pending || selecting; for (const button of conversationButtons) button.disabled = busy || !!pending || selecting;
      regionSelect.disabled = locked || !pdfAvailable || !onSelectRegion;
      more.hidden = !cursor; more.disabled = busy || !!pending || selecting; retry.hidden = !pending; retry.disabled = busy;
      if (novo) { novo.comentar.disabled = busy || selecting || conflict || (!!pending && origem !== 'novo'); novo.cancelar.disabled = busy; novo.area.disabled = busy || (!!pending && origem === 'novo'); }
    }
    // UI-GRIFOS: rascunhos (só do próprio orientador, como a API devolve) e publicados com página viram grifos.
    function riscado(item) { return item.estado === 'resolvido' || (marksOk && !!item.publicado_em && marks.get(item.id)?.estado === 'feito'); }
    function rotulo(item) {
      const n = numbers.get(item.id), t = String(item.texto || '').replace(/\s+/g, ' ').trim(), curto = t.length > 80 ? t.slice(0, 79).trimEnd() + '…' : t;
      const nome = !item.publicado_em ? 'Rascunho de correção' : n ? `Correção ${n}` : 'Correção';
      return curto ? `${nome}: ${curto}` : nome;
    }
    function publishMarks() { onMarks(loaded.filter(i => i?.ancora?.pagina).map(i => ({ key: i.id, n: numbers.get(i.id) || null, pagina: i.ancora.pagina, trecho: i.ancora.trecho || null, regiao: i.ancora.regiao || null, rotulo: rotulo(i), feito: riscado(i) }))); }
    function cardClass(article, id) { return article.className.replace(/ is-alvo\b/g, '') + (alvo === id ? ' is-alvo' : ''); }
    const semMovimento = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    // Documento → comentário: destaca o cartão, rola até ele e leva o foco.
    function selecionarMarca(id) {
      const article = cards.get(id); if (!article) { message('Este comentário não aparece com os filtros atuais. Escolha Todos para vê-lo.'); return false; }
      alvo = id; for (const [key, a] of cards) a.className = cardClass(a, key);
      marcarAtual();
      if (margem?.contem?.(id)) { margem.selecionar(id); article.focus?.({ preventScroll: true }); return true; }
      if (globalThis.SgtcaGrifos?.rolarAte) globalThis.SgtcaGrifos.rolarAte(article, globalThis); else article.scrollIntoView?.({ block: 'nearest', behavior: semMovimento() ? 'auto' : 'smooth' }); article.focus?.({ preventScroll: true });
      return true;
    }
    function marcarAtual() { for (const [key, a] of cards) { if (alvo === key) a.setAttribute('aria-current', 'true'); else a.removeAttribute?.('aria-current'); } }
    // UI-DOCS: na margem, clicar no cartão só seleciona (o trecho já está ao lado): grifo forte, cartão elevado.
    function escolher(item) {
      alvo = item.id; for (const [key, c] of cards) c.className = cardClass(c, key);
      marcarAtual(); margem?.selecionar?.(item.id); onSelect?.(item.id);
    }
    async function locate(item) {
      const a = item.ancora, stamp = epoch; alvo = item.id; for (const [key, c] of cards) c.className = cardClass(c, key);
      marcarAtual(); if (margem?.contem?.(item.id)) margem.selecionar(item.id, { revelar: false }); // quem rola é o documento (trecho no centro)
      try { const ok = await onLocate?.(a, item.id); if (stamp !== epoch) return; if (ok === false) message('Abra o PDF para localizar este comentário.'); }
      catch { if (stamp !== epoch) return; message('Não foi possível localizar este comentário. Abra o PDF e tente novamente.'); }
    }
    // Trecho selecionado no PDF: preenche página, trecho e região da caixa de comentário (novo, ou o rascunho aberto).
    function usarTrecho(anchor) {
      if (!model || busy || pending || selecting || conflict || !anchor || !Number.isSafeInteger(anchor.pagina)) return false;
      if (selected && selected.acoes?.editar !== true) {
        if (hasUnsavedChanges()) { message('Seu texto foi preservado. Salve ou apague o texto da conversa antes de comentar outro trecho.'); return false; }
        select(null);
      }
      if (composer.hidden || anchorFields.hidden) return false;
      page.value = String(anchor.pagina); quote.value = typeof anchor.trecho === 'string' ? anchor.trecho.slice(0, 300) : '';
      const r = anchor.regiao;
      if (r && [r.x, r.y, r.largura, r.altura].every(Number.isFinite)) { const x = Math.max(0, Math.min(9999, Math.floor(r.x * 10000))), y = Math.max(0, Math.min(9999, Math.floor(r.y * 10000))); const values = [x, y, Math.max(1, Math.min(10000 - x, Math.floor(r.largura * 10000))), Math.max(1, Math.min(10000 - y, Math.floor(r.altura * 10000)))]; coords.forEach((n, i) => { n.value = (values[i] / 100).toFixed(2); }); }
      else coords.forEach(n => { n.value = ''; });
      where.open = true; controls(); text.focus?.();
      message(`Trecho da página ${anchor.pagina} marcado. Escreva o comentário e salve ou publique.`);
      return true;
    }
    // ── UI-DOCS: cartão novo na margem ────────────────────────────────────────────────────────────────────────
    function montarNovo() {
      const card = cls(el('article', undefined, null), 'card corr corr--novo'); card.setAttribute('aria-label', 'Novo comentário sobre o trecho selecionado');
      const quem = cls(el('div', undefined, card), 'corr__autor');
      const avatar = cls(el('span', '', quem), 'avatar avatar--sm avatar--b'); avatar.setAttribute('aria-hidden', 'true');
      const nome = el('strong', '', quem);
      // FIX-DOCS: o cartão novo fica no topo do leitor, longe do trecho: repete o trecho (texto puro) para ligar os dois.
      const trecho = cls(el('p', '', card), 'corr__trecho');
      const rotuloCampo = cls(el('label', 'Comentário sobre o trecho selecionado', card), 'sr-only');
      const area = cls(el('textarea', undefined, card), 'textarea corr__campo'); area.rows = 3; area.maxLength = 2000; area.placeholder = 'Escreva um comentário';
      area.id = `novo-comentario-${versionId}`; rotuloCampo.htmlFor = area.id;
      const ferramentas = cls(el('div', undefined, card), 'rc-ferramentas'); // comentários salvos, como na caixa
      const tools = typeof composerTools === 'function' ? composerTools(area, ferramentas) : null;
      cls(el('p', 'Fica como rascunho privado. O aluno só vê depois que você publicar.', card), 'field__hint');
      const erro = cls(el('p', '', card), 'corr__erro'); erro.setAttribute('role', 'alert');
      const acoes = cls(el('div', undefined, card), 'corr__acoes corr__acoes--novo');
      const cancelar = button(acoes, 'Cancelar', () => fecharNovo(), 'btn btn--ghost btn--sm');
      const comentar = button(acoes, 'Comentar', () => salvarNovo(), 'btn btn--primary btn--sm');
      // Esc cancela (o menu de comentários salvos fecha primeiro); Ctrl+Enter comenta.
      card.addEventListener('keydown', event => {
        if (event?.defaultPrevented) return;
        if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); fecharNovo(); }
        else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault?.(); void salvarNovo(); }
      });
      return { el: card, avatar, nome, trecho, area, erro, cancelar, comentar, tools, aberto: false, anchor: null };
    }
    function regiaoSegura(r) {
      if (!r || ![r.x, r.y, r.largura, r.altura].every(Number.isFinite) || r.largura <= 0 || r.altura <= 0) return null;
      const q = v => Math.round(v * 10000) / 10000, x = Math.max(0, Math.min(.9999, q(r.x))), y = Math.max(0, Math.min(.9999, q(r.y)));
      return { x, y, largura: Math.max(.0001, Math.min(1 - x, q(r.largura))), altura: Math.max(.0001, Math.min(1 - y, q(r.altura))) };
    }
    // Trecho selecionado no PDF → cartão novo na margem, preso ao topo do leitor (FIX-DOCS). Devolve false quando não há margem
    // (celular) ou a escrita não está liberada; aí a página usa a caixa "Novo comentário" (usarTrecho).
    function comentarNaMargem(anchor) {
      if (!margem?.ativo?.() || !model || model.acoes?.criar_rascunho !== true || conflict || busy || selecting || !anchor || !Number.isSafeInteger(anchor.pagina)) return false;
      if (pending && origem !== 'novo') return false;
      if (!novo) novo = montarNovo();
      const regiao = regiaoSegura(anchor.regiao);
      novo.anchor = { pagina: anchor.pagina, trecho: typeof anchor.trecho === 'string' && anchor.trecho.trim() ? anchor.trecho.trim().slice(0, 300) : null, regiao };
      const quem = String(autor?.() || '').trim() || 'Você';
      novo.nome.textContent = quem; novo.avatar.textContent = iniciais(quem); novo.erro.textContent = '';
      novo.trecho.textContent = novo.anchor.trecho ? `“${novo.anchor.trecho}”` : ''; novo.trecho.hidden = !novo.anchor.trecho;
      if (!margem.abrirNovo(novo.el, { pagina: anchor.pagina, y: regiao ? regiao.y : 0, h: regiao ? regiao.altura : 0 })) return false;
      novo.aberto = true; onPendente?.(novo.anchor); controls();
      novo.area.focus?.({ preventScroll: true });
      message(`Comentando o trecho da página ${anchor.pagina}. Esc cancela.`);
      return true;
    }
    function fecharNovo() {
      if (!novo?.aberto) return;
      if (pending && origem === 'novo') { novo.erro.textContent = 'Resultado não confirmado. Use Comentar para reenviar a mesma tentativa.'; return; }
      novo.aberto = false; novo.anchor = null; novo.area.value = ''; novo.erro.textContent = '';
      margem?.fecharNovo?.(); onPendente?.(null);
    }
    async function salvarNovo() {
      if (!novo?.aberto || busy || selecting || conflict || !model) return;
      if (pending) { if (origem === 'novo') await save(null, true); return; }
      if (model.acoes?.criar_rascunho !== true) return;
      const body = novo.area.value.trim();
      if (body.length < 5 || body.length > 2000) { novo.erro.textContent = 'Escreva de 5 a 2000 caracteres.'; novo.area.focus?.({ preventScroll: true }); return; }
      novo.erro.textContent = '';
      pending = Object.freeze({ id_comentario: null, acao: 'rascunho', requisicao_cliente: crypto.randomUUID(), versao_esperada: 0, texto: body, ancora: { pagina: novo.anchor.pagina, regiao: novo.anchor.regiao, trecho: novo.anchor.trecho } });
      origem = 'novo'; await save(null, true);
    }
    // Rascunho → publicado, direto do cartão (texto e âncora já salvos; o servidor confere a versão do comentário).
    async function publicarRascunho(item) {
      if (busy || pending || selecting || conflict || !model || item.publicado_em || item.acoes?.publicar !== true) return;
      pending = Object.freeze({ id_comentario: item.id, acao: 'publicar', requisicao_cliente: crypto.randomUUID(), versao_esperada: item.versao_controle, texto: null, ancora: null });
      origem = 'cartao'; alvo = item.id; await save(null, true);
    }
    // "Publicar junto" (125): quantos rascunhos MEUS há nesta versão, em todas as páginas e sem os filtros da tela.
    // Publicar o parecer publica esses rascunhos no servidor. null = não deu para contar (a tela diz sem número).
    async function rascunhosProprios() {
      const eu = model?.ator?.papel === 'orientador' ? model.ator.id : null; if (!eu) return null;
      const stamp = epoch; let next = null, total = 0;
      try {
        for (let n = 0; n < 10; n++) { // 200 comentários por versão no máximo (044): 4 páginas de 50
          const params = new URLSearchParams(); params.set('autor', eu); params.set('limite', '50'); if (next) { params.set('antes', next.antes); params.set('antes_id', next.antes_id); }
          const response = await get(`${base}?${params.toString()}`, stamp); if (!response?.ok) return null;
          const { data } = await response.json(); if (!await valid(stamp) || !Array.isArray(data?.itens)) return null;
          total += data.itens.filter(i => !i.publicado_em && i.id_autor === eu).length;
          next = data.proxima_pagina; if (!next) return total;
        }
      } catch { /* sem número: a confirmação avisa de forma genérica */ }
      return null;
    }
    const naoSalvo = () => hasUnsavedChanges() || !!(novo?.aberto && novo.area.value.trim());
    function clear() { if (novo?.aberto) { novo.aberto = false; novo.area.value = ''; margem?.fecharNovo?.(); onPendente?.(null); } origem = 'caixa'; loaded = []; alvo = null; onMarks([]); epoch++; selecting = false; pdfAvailable = false; busy = false; pending = null; conflict = false; model = selected = cursor = eventCursor = null; marks = new Map(); numbers = new Map(); marksOk = false; cards = new Map(); margem?.setCartoes?.(cards); text.value = page.value = quote.value = ''; coords.forEach(n => { n.value = ''; }); list.replaceChildren(); detail.replaceChildren(); author.replaceChildren(); state.value = ''; progress.textContent = ''; message(''); toolApi?.clear?.(); place(); baseline = fingerprint(); controls(); }
    async function valid(stamp) { if (stamp !== epoch) return false; const ok = await isSessionValid(); if (stamp !== epoch) return false; if (!ok) { clear(); return false; } return true; }
    async function get(url, stamp, options) { if (!await valid(stamp)) return null; const response = await request(url, options); if (!await valid(stamp)) return null; if (response.status === 401 || response.status === 403) { clear(); message('Acesso indisponível. Reabra a revisão.'); return null; } return response; }
    function query(next, detailOnly = false) { const params = new URLSearchParams(); if (!detailOnly && state.value) params.set('estado', state.value); if (!detailOnly && author.value) params.set('autor', author.value); if (next) { params.set('antes', next.antes); params.set('antes_id', next.antes_id); } return params.toString(); }
    // F1-I: o que o aluno marcou e respondeu (076). Falha aqui não impede a revisão: os cartões só ficam sem a marca.
    async function follow(stamp) {
      try {
        if (!await valid(stamp)) return; const response = await request(followBase); if (!await valid(stamp)) return;
        if (!response.ok) throw Error();
        const { data } = await response.json(); if (!await valid(stamp)) return;
        if (data?.papel !== 'orientador' || data.versao?.id !== versionId || !Array.isArray(data.marcas)) throw Error();
        marks = new Map(data.marcas.map(m => [m.id_comentario, m])); numbers = new Map(data.marcas.map((m, i) => [m.id_comentario, i + 1])); marksOk = true;
      } catch { if (stamp === epoch) { marks = new Map(); numbers = new Map(); marksOk = false; } }
      if (stamp !== epoch) return;
      const total = marks.size, feitas = [...marks.values()].filter(m => m.estado === 'feito').length;
      progress.textContent = marksOk && total ? `O aluno marcou ${feitas} de ${total} como feitas.` : '';
    }
    function bubble(parent, who, when, body, student) {
      const m = cls(el('div', undefined, parent), 'corr__msg');
      cls(el('span', iniciais(who), m), 'avatar avatar--sm ' + (student ? 'avatar--c' : 'avatar--b')).setAttribute('aria-hidden', 'true');
      const box = el('div', undefined, m), q = cls(el('p', undefined, box), 'corr__quem');
      el('strong', who, q); if (quando(when)) el('span', quando(when), q);
      cls(el('p', body, box), 'comment-body');
    }
    function card(item) {
      const n = numbers.get(item.id), mark = marksOk && item.publicado_em ? marks.get(item.id) : null, done = mark?.estado === 'feito';
      const article = el('article', undefined, list); article.className = 'card corr comment-card' + (riscado(item) ? ' is-done' : '') + (alvo === item.id ? ' is-alvo' : ''); article.tabIndex = 0;
      if (alvo === item.id) article.setAttribute('aria-current', 'true');
      const fora = event => { const t = event?.target; return !!(t && t !== article && t.closest?.('button, input, textarea, select, a, form, label, summary, details')); };
      if (item.ancora?.pagina) article.addEventListener('click', event => { if (fora(event)) return; if (String(globalThis.getSelection?.() || '').trim()) return; if (margem?.contem?.(item.id)) escolher(item); else void locate(item); });
      // Teclado: Enter ou Espaço no próprio cartão seleciona (na margem) ou leva ao trecho (na lista).
      if (item.ancora?.pagina) article.addEventListener('keydown', event => { if (event?.target !== article || (event.key !== 'Enter' && event.key !== ' ')) return; event.preventDefault?.(); if (margem?.contem?.(item.id)) escolher(item); else void locate(item); });
      article.setAttribute('aria-label', rotulo(item));
      cards.set(item.id, article);
      const head = cls(el('div', undefined, article), 'corr__head');
      cls(el('span', n ? String(n) : '·', head), 'corr__n');
      const a = item.ancora;
      cls(el('span', a?.pagina ? `Página ${a.pagina}` : 'Comentário geral', head), 'label');
      if (!item.publicado_em) cls(el('span', 'Rascunho privado', head), 'chip chip--plain comment-badge');
      else if (item.estado === 'resolvido') cls(el('span', 'Resolvido', head), 'chip chip--ok comment-badge');
      else if (labels[item.estado] && item.estado !== 'aberto') cls(el('span', labels[item.estado], head), 'chip chip--plain comment-badge');
      if (mark) cls(el('span', done ? 'Feita pelo aluno' : 'A fazer pelo aluno', head), 'chip ' + (done ? 'chip--ok' : 'chip--warn'));
      if (a?.trecho) cls(el('blockquote', `“${a.trecho}”`, article), 'corr__trecho');
      bubble(article, item.nome_autor || 'Autor', item.publicado_em || item.atualizado_em || item.criado_em, item.texto, false);
      for (const r of mark?.respostas || []) bubble(article, r.do_aluno ? (r.nome_autor || 'Aluno') : (r.nome_autor || 'Orientador'), r.criado_em, r.texto, r.do_aluno);
      const row = cls(el('div', undefined, article), 'corr__acoes');
      if (a?.pagina) button(row, a.trecho || a.regiao ? 'Ir para o trecho' : `Ver na página ${a.pagina}`, () => locate(item), 'btn btn--ghost btn--sm');
      conversationButtons.push(button(row, 'Abrir conversa', () => open(item.id), 'btn btn--ghost btn--sm'));
      // Rascunho: publicar direto do cartão (a mesma ação "publicar" do servidor, sem mudar texto nem âncora).
      if (!item.publicado_em && item.acoes?.publicar === true) conversationButtons.push(button(row, 'Publicar rascunho', () => publicarRascunho(item), 'btn btn--sm'));
    }
    // A conversa e a caixa de texto ficam dentro do cartão escolhido; sem escolha, a caixa volta ao topo (novo comentário).
    function place() {
      const host = selected ? cards.get(selected.id) : null;
      for (const [id, article] of cards) article.className = article.className.replace(/ is-(?:sel|alvo)\b/g, '') + (host && selected.id === id ? ' is-sel' : '') + (alvo === id ? ' is-alvo' : '');
      if (host) { attach(detail, host); attach(composer, host); composer.className = 'comment-composer corr-nova is-inline'; }
      else { detach(detail); attach(composer, composerSlot); composer.className = 'comment-composer card corr-nova'; }
    }
    async function load(append = false) {
      if (busy || pending || selecting) return; const stamp = epoch; busy = true; controls();
      try {
        if (!append) await follow(stamp);
        const response = await get(`${base}?${query(append ? cursor : null)}`, stamp); if (!response) return; if (!response.ok) throw Error('Não foi possível carregar os comentários.');
        const { data } = await response.json(); if (!await valid(stamp)) return;
        if (data?.projeto?.id !== projectId || data?.versao?.id !== versionId || data?.versao?.id_projeto !== projectId || !Array.isArray(data.itens)) throw Error('Resposta de comentários inválida.');
        model = data; cursor = data.proxima_pagina; if (!append) { list.replaceChildren(); conversationButtons = []; cards = new Map(); loaded = []; } loaded.push(...data.itens); data.itens.forEach(card); publishMarks();
        const oldAuthor = author.value, known = new Map(Array.from(author.children).filter(n => n.value).map(n => [n.value, n.textContent])); data.itens.forEach(n => known.set(n.id_autor, n.nome_autor)); author.replaceChildren(); const all = el('option', 'Todos os autores', author); all.value = ''; for (const [id, name] of known) { const o = el('option', name, author); o.value = id; } author.value = oldAuthor;
        conflict = false; message(data.motivo_indisponibilidade ? 'Comentários disponíveis para leitura. Escrita bloqueada nesta versão.' : data.itens.length ? hasUnsavedChanges() ? 'Comentários atualizados. Seu texto foi preservado.' : 'Comentários atualizados.' : 'Nenhum comentário neste filtro.');
        if (selected) await detailLoad(selected.id, false, stamp);
        place(); margem?.setCartoes?.(cards); if (alvo && margem?.contem?.(alvo)) margem.selecionar(alvo, { revelar: false });
      } catch { if (stamp === epoch) message('Não foi possível atualizar os comentários. Seu texto foi preservado.'); }
      finally { if (stamp === epoch) { busy = false; controls(); } }
    }
    function select(item) { selected = item; heading.textContent = item ? item.acoes?.editar === true ? 'Editar rascunho privado' : 'Responder à conversa' : 'Novo comentário'; text.value = item?.acoes?.editar === true ? item.texto : ''; page.value = item?.ancora?.pagina || ''; quote.value = item?.ancora?.trecho || ''; coords.forEach((n, i) => { n.value = item?.ancora?.regiao ? item.ancora.regiao[['x','y','largura','altura'][i]] * 100 : ''; }); where.open = !!item?.ancora?.pagina; baseline = fingerprint(); if (!item) detail.replaceChildren(); place(); controls(); }
    async function open(id) { if (busy || pending || selecting) return; if (hasUnsavedChanges()) { message('Salve ou apague seu texto antes de abrir outra conversa.'); return; } const stamp = epoch; busy = true; controls(); try { await detailLoad(id, false, stamp, true); place(); text.focus?.(); } catch { if (stamp === epoch) message('Não foi possível abrir a conversa.'); } finally { if (stamp === epoch) { busy = false; controls(); } } }
    async function detailLoad(id, append, stamp, choose = false) {
      const response = await get(`${base}/${id}?${query(append ? eventCursor : null, true)}`, stamp); if (!response) return; if (!response.ok) throw Error();
      const { data } = await response.json(); if (!await valid(stamp)) return;
      if (data?.comentario?.id !== id || data.comentario.id_versao !== versionId || !Array.isArray(data.eventos)) throw Error();
      if (choose) select(data.comentario); else selected = data.comentario;
      eventCursor = data.proxima_pagina; if (!append) { detail.replaceChildren(); cls(el('h3', 'Histórico da conversa', detail), 'rc-conversa__titulo'); const row = cls(el('div', undefined, detail), 'corr__acoes'); for (const [action, title] of [['resolver','Marcar como resolvido'],['reabrir','Reabrir comentário']]) if (selected.acoes?.[action] === true) button(row, title, () => save(action), 'btn btn--sm'); }
      for (const event of data.eventos) { const entry = el('article', undefined, detail); entry.className = 'comment-event'; cls(el('p', `${event.nome_autor || 'Autor'} · ${eventLabels[event.tipo] || 'Evento'} · ${new Date(event.criado_em).toLocaleString('pt-BR')}`, entry), 'corr__quem'); if (event.texto) el('p', event.texto, entry).className = 'comment-body'; }
      if (eventCursor) { const b = button(detail, 'Mais eventos', async () => { if (busy || pending || selecting) return; busy = true; controls(); const s = epoch; try { b.remove(); await detailLoad(id, true, s); } catch { message('Não foi possível carregar o histórico. Abra novamente a conversa.'); } finally { if (s === epoch) { busy = false; controls(); } } }, 'btn btn--ghost btn--sm'); }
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
        try { origem = 'caixa'; const body = ['rascunho','publicar','responder'].includes(action) ? text.value.trim() : null; if (body !== null && (body.length < 5 || body.length > 2000)) throw Error('Escreva de 5 a 2000 caracteres.'); pending = Object.freeze({id_comentario:selected?.id || null, acao:action, requisicao_cliente:crypto.randomUUID(), versao_esperada:selected?.versao_controle || 0, texto:body, ancora:['rascunho','publicar'].includes(action) ? anchor() : null}); } catch (error) { message(error.message); return; }
      }
      if (!pending) return; const stamp = epoch, de = origem; busy = true; controls(); let reload = false, salvo = null;
      try {
        const response = await get(base, stamp, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(pending)}); if (!response) return;
        if (response.status === 409) { pending = null; conflict = true; message('A conversa mudou. Seu texto foi preservado. Atualize os comentários antes de enviar.'); if (de === 'novo' && novo) novo.erro.textContent = 'Os comentários mudaram. Seu texto foi preservado: use Atualizar comentários e comente de novo.'; return; }
        if (!response.ok) { if (response.status < 500) pending = null; throw Error(); }
        const payload = await response.json(); if (!await valid(stamp)) return; if (!payload.data?.id_comentario) throw Error();
        pending = null; origem = 'caixa'; reload = true;
        if (de === 'caixa') { text.value = ''; selected = null; detail.replaceChildren(); select(null); }
        else { salvo = payload.data.id_comentario; alvo = salvo; if (de === 'novo') fecharNovo(); message(de === 'novo' ? 'Comentário salvo como rascunho privado. Publique quando quiser que o aluno veja.' : 'Rascunho publicado para o aluno.'); }
      } catch { if (stamp === epoch) { const t = pending ? 'Resultado não confirmado. Reenvie a mesma tentativa antes de alterar o conteúdo.' : 'A ação não foi concluída. Seu texto foi preservado.'; message(t); if (de === 'novo' && novo) novo.erro.textContent = pending ? 'Resultado não confirmado. Use Comentar para reenviar a mesma tentativa.' : 'Não foi possível salvar. Seu texto foi preservado.'; } }
      finally { if (stamp === epoch) { busy = false; controls(); } }
      if (reload) { await load(); if (salvo && stamp === epoch && cards.has(salvo)) { onSelect?.(salvo); selecionarMarca(salvo); } }
    }
    state.addEventListener('change', () => load()); author.addEventListener('change', () => load());
    window.addEventListener('beforeunload', event => { if (naoSalvo()) { event.preventDefault(); event.returnValue = ''; } });
    window.addEventListener('pagehide', clear);
    clear(); return { load, clear, hasUnsavedChanges: naoSalvo, rascunhosProprios, selecionarMarca, usarTrecho, comentarNaMargem, cancelarNovo: fecharNovo, setPdfAvailable: value => { pdfAvailable = value === true; controls(); } };
  };
})();
