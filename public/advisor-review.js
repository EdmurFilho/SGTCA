(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const params = new URLSearchParams(window.location.search), project = params.get('project'), version = params.get('version');
  const path = `/api/professor/projetos/${project}/versoes/${version}`;
  let client, owner, epoch = 0, model = null, busy = false, conflict = false, pending = null, blocked = false, suspended = false, locateEpoch = 0;
  // "Publicar junto" (125): contando = lendo quantos rascunhos meus vão junto; confirmando = etapa aberta (só com
  // rascunhos ou quando a contagem falha; com 0 rascunhos a publicação segue direto, em um clique).
  let confirming = false, counting = false, confirmEpoch = 0, draftsToPublish = null;
  const downloads = new Set();
  // UI-DOCS: margem de comentários alinhada ao trecho (só no computador; no celular ficam as abas).
  let nomeAutor = '';
  const margem = window.SgtcaMargem && $('margem') && $('review-viewer')?.querySelector ? window.SgtcaMargem.criar({ ws: $('margem').closest?.('.ws') || $('margem').parentElement?.parentElement, margem: $('margem'), mesa: $('review-viewer').querySelector('.leitor__mesa'), win: window, vazio: 'Selecione um trecho do documento para comentar ao lado dele.', onFoco: key => { comments?.selecionarMarca?.(key); void pdfViewer.selectMark?.(key, { scroll: false }); } }) : null;
  const pdfViewer = window.SgtcaPdfPreview({ root: $('review-viewer'), canvas: $('pdf-canvas'), previous: $('pdf-previous'), next: $('pdf-next'), indicator: $('pdf-indicator'), zoomOut: $('pdf-zoom-out'), zoomIn: $('pdf-zoom-in'), fit: $('pdf-fit'), query: $('pdf-query'), search: $('pdf-search'), result: $('pdf-result'),
    // UI-GRIFOS: clicar no grifo destaca o comentário; selecionar texto oferece "Comentar este trecho".
    onMarkActivate: key => { if (!margem?.contem(key)) showTab('revisao'); comments?.selecionarMarca?.(key); },
    // UI-DOCS: no computador, o cartão novo abre na margem, ao lado do trecho; no celular, a caixa da aba Revisão.
    selectionAction: { label: 'Comentar este trecho', short: 'Comentar', onChoose: anchor => { if (comments?.comentarNaMargem?.(anchor)) return; showTab('revisao'); comments?.usarTrecho?.(anchor); } },
    onLayout: info => margem?.setGrifos(info) });
  const comments = window.SgtcaReviewComments?.({ root: $('review-comments'), projectId: project, versionId: version, request, isSessionValid: async () => { try { await session(); return true; } catch { return false; } }, onSelectRegion: async () => { showTab('documento'); $('review-viewer').scrollIntoView?.({ block: 'start' }); return pdfViewer.selectRegion(); }, composerTools: (textarea, slot) => window.SgtcaSavedComments?.({ textarea, slot, request, isSessionValid: async () => { try { await session(); return true; } catch { return false; } } }), onMarks: marks => pdfViewer.setMarks?.(marks),
    margem, autor: () => nomeAutor, onSelect: key => { void pdfViewer.selectMark?.(key, { scroll: false }); }, onPendente: anchor => pdfViewer.setPendente?.(anchor), onLocate: async (anchor, key) => { if (!anchor) return pdfViewer.getCurrentPage(); if ($('review-viewer').hidden) return false; showTab('documento'); const navigation = ++locateEpoch, stamp = epoch; $('pdf-result').textContent = 'Localizando o comentário na página ' + anchor.pagina + '…'; /* UI-DOCS: a linha de aviso já ocupa o lugar antes de centralizar */ let modo = key && pdfViewer.selectMark ? await pdfViewer.selectMark(key) : false; const ok = modo === false ? await pdfViewer.goToPage(anchor.pagina) : true; if (modo === false) modo = null; if (navigation !== locateEpoch || stamp !== epoch || blocked || suspended) return false; if (ok) { if (!modo) pdfViewer.showRegion(anchor.regiao); $('pdf-result').textContent = modo === 'texto' ? 'Trecho do comentário destacado na página ' + anchor.pagina : modo === 'regiao' ? 'Região do comentário destacada na página ' + anchor.pagina : 'Comentário localizado na página ' + anchor.pagina + (anchor.regiao ? ' · Região destacada no documento' : ''); } return ok; } });
  let lastServerFeedback = '', lastSavedJustification = '';
  // F1-I: no celular, abas Documento / Parecer e comentários (no computador as duas colunas aparecem juntas).
  const tabs = { documento: ['aba-documento', 'painel-documento'], revisao: ['aba-revisao', 'painel-revisao'] };
  function showTab(name) {
    for (const [key, [tab, panel]] of Object.entries(tabs)) {
      const on = key === name, t = $(tab), p = $(panel);
      t.setAttribute?.('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
      if (on) p.removeAttribute?.('data-aba-oculta'); else p.setAttribute?.('data-aba-oculta', '');
    }
  }
  for (const [key, [tab]] of Object.entries(tabs)) {
    $(tab).addEventListener('click', () => showTab(key));
    $(tab).addEventListener('keydown', event => { if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return; event.preventDefault?.(); const other = key === 'documento' ? 'revisao' : 'documento'; showTab(other); $(tabs[other][0]).focus?.(); });
  }
  showTab('documento');
  // F1-I: "visto pelo aluno" (076), lido da mesma revisão do orientador. null = sem parecer publicado.
  const fmtSeen = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  function seen(value) {
    const box = $('review-seen'), text = $('review-seen-text');
    const when = value?.visto_em ? new Date(value.visto_em) : null;
    if (!value || (when && !Number.isFinite(when.getTime()))) { box.hidden = true; text.textContent = ''; return; }
    box.hidden = false;
    box.className = 'visto-aviso' + (when ? '' : ' is-pendente');
    text.textContent = when ? `Visto pelo aluno em ${fmtSeen.format(when).replace('.', '')}` : 'Ainda não visto pelo aluno';
  }
  function hasUnsavedChanges() {
    return !blocked && !suspended && !!model && (!!pending ||
      $('review-feedback').value.trim() !== lastServerFeedback.trim() ||
      $('review-justification').value.trim() !== lastSavedJustification.trim());
  }
  const status = message => { $('review-status').textContent = message; };
  function clearBlob() { comments?.setPdfAvailable?.(false); pdfViewer.clear(); $('document-empty').hidden = false; for (const url of downloads) URL.revokeObjectURL(url); downloads.clear(); }
  function controls() {
    const actions = model?.acoes || {}, locked = busy || blocked || suspended || conflict || !!pending;
    $('review-draft').disabled = locked || actions.salvar_rascunho !== true;
    $('review-publish').disabled = locked || !(actions.publicar === true || actions.corrigir_publicado === true);
    $('review-preview').disabled = busy || blocked || actions.visualizar_pdf !== true;
    $('review-download').disabled = busy || blocked || actions.baixar !== true;
    $('review-feedback').disabled = busy || blocked || !(actions.salvar_rascunho === true || actions.publicar === true || actions.corrigir_publicado === true);
    $('review-refresh').disabled = busy || blocked || suspended || !!pending;
    $('review-retry').hidden = !pending; $('review-retry').disabled = busy || blocked || suspended || !model;
    if ((confirming || counting) && (locked || !(actions.publicar === true || actions.corrigir_publicado === true))) closeConfirm();
    if (counting) { $('review-publish').disabled = true; $('review-draft').disabled = true; }
    $('review-confirm-ok').disabled = locked || !confirming;
  }
  function invalidate() { comments?.clear(); epoch++; blocked = true; model = null; pending = null; clearBlob(); $('review-feedback').value = ''; $('review-justification').value = ''; $('review-history').replaceChildren(); seen(null); $('parecer-estado').textContent = ''; $('review-title').textContent = 'Revisão de versão'; $('review-meta').textContent = ''; controls(); status('A sessão mudou. Entre novamente para abrir a revisão.'); }
  async function session(stamp = epoch) {
    const { data: { session: value } } = await client.auth.getSession();
    if (stamp !== epoch || blocked || suspended) throw new Error('Operação encerrada.');
    if (!value?.access_token || !value.user?.id || (owner && owner !== value.user.id)) { invalidate(); throw new Error('Entre novamente para continuar.'); }
    owner ||= value.user.id; return value;
  }
  async function request(url, options = {}) {
    const stamp = epoch, auth = await session(stamp);
    const response = await fetch(url, { ...options, cache: 'no-store', headers: { ...options.headers, Authorization: `Bearer ${auth.access_token}` } });
    await session(stamp);
    if (response.status === 401 || response.status === 403) { invalidate(); throw new Error('Acesso indisponível. Entre novamente ou consulte o responsável.'); }
    return response;
  }
  function render(data, preserve) {
    if (!data || data.projeto?.id !== project || data.versao?.id !== version || data.versao?.id_projeto !== project || !data.acoes || !Array.isArray(data.revisoes)) throw new Error('Resposta incompleta. Atualize os dados.');
    if (data.acoes.visualizar_pdf !== true) clearBlob();
    model = data;
    lastServerFeedback = data.revisao_atual?.parecer || '';
    $('review-title').textContent = data.projeto.tema || 'Projeto sem tema';
    $('review-meta').textContent = `Versão ${data.versao.numero_versao} · ${data.versao.nome_original || 'Documento'} · ${data.revisao_atual?.concluida ? 'Parecer publicado' : 'Em revisão'}`;
    // F4-B: a partir da versão 2, atalho para comparar com a anterior (o servidor decide o acesso).
    const compare = $('review-compare');
    if (compare) { compare.hidden = !(Number(data.versao.numero_versao) > 1); compare.href = `/compare?de=orientador&project=${encodeURIComponent(project)}&b=${encodeURIComponent(version)}`; }
    if (!preserve) { $('review-feedback').value = lastServerFeedback; $('review-justification').value = ''; lastSavedJustification = ''; }
    $('correction-field').hidden = data.acoes.corrigir_publicado !== true;
    $('parecer-estado').textContent = data.revisao_atual?.concluida ? 'Publicado para o aluno' : data.revisao_atual ? 'Rascunho privado' : 'Ainda não escrito';
    seen(data.visto_pelo_aluno);
    $('review-publish').textContent = data.acoes.corrigir_publicado === true ? 'Publicar correção do parecer' : 'Publicar parecer';
    const unavailableMessages = { DOCUMENTO_NAO_DISPONIVEL: 'O documento ainda não está disponível para visualização. Aguarde a validação ou consulte o responsável.', REVISAO_BLOQUEADA: 'A revisão desta versão está bloqueada no momento. Consulte o responsável.' };
    $('document-message').textContent = unavailableMessages[data.motivo_indisponibilidade] || (data.motivo_indisponibilidade ? 'Documento indisponível no momento. Atualize os dados ou consulte o responsável.' : 'Use Abrir o documento para carregar a prévia autorizada.');
    $('review-history').replaceChildren();
    for (const item of data.revisoes) {
      const entry = document.createElement('article'); entry.className = 'history-entry';
      for (const text of [`Revisão ${item.numero_revisao} · ${item.concluida ? 'Publicado' : 'Rascunho privado'}`, item.parecer || '', item.justificativa_correcao ? `Justificativa: ${item.justificativa_correcao}` : '']) { if (!text) continue; const p = document.createElement('p'); p.textContent = text; entry.appendChild(p); }
      $('review-history').appendChild(entry);
    }
  }
  async function load(preserve = true, reconcile = false) {
    if (busy || blocked || suspended || (pending && !reconcile)) return;
    const stamp = epoch; busy = true; controls();
    try { const response = await request(`${path}/revisao`); if (!response.ok) throw new Error('Não foi possível atualizar o parecer. Seu texto foi preservado.'); const payload = await response.json(); await session(stamp); render(payload.data, preserve); conflict = false; status(preserve ? 'Dados atualizados. Confira seu texto antes de enviar.' : 'Revisão carregada.'); return true; }
    catch (error) { if (!blocked) status(error.message); return false; }
    finally { if (stamp === epoch) { busy = false; controls(); } }
  }
  function closeConfirm() { if (confirming || counting) confirmEpoch++; confirming = false; counting = false; $('review-confirm').hidden = true; $('review-confirm-drafts').textContent = ''; }
  function draftsMessage(n) {
    if (n === 1) return '1 comentário em rascunho será publicado junto com o parecer.';
    if (Number.isInteger(n) && n > 1) return `${n} comentários em rascunho serão publicados junto com o parecer.`;
    return 'Os seus comentários em rascunho nesta versão também serão publicados junto com o parecer.';
  }
  function validFields() {
    const feedback = $('review-feedback').value.trim(), justification = $('review-justification').value.trim();
    if (feedback.length < 5 || feedback.length > 5000) { status('Escreva um parecer de 5 a 5000 caracteres.'); return false; }
    if (model.acoes.corrigir_publicado === true && (justification.length < 10 || justification.length > 1000)) { status('Informe uma justificativa de 10 a 1000 caracteres para a correção.'); return false; }
    return true;
  }
  // Publicar o parecer publica junto, no servidor e na mesma operação, os comentários que você deixou em rascunho
  // nesta versão (125). A confirmação mostra quantos são; o número vem da API de comentários, não da lista filtrada.
  async function askPublish() {
    if (busy || blocked || suspended || conflict || pending || counting || !model || !(model.acoes.publicar === true || model.acoes.corrigir_publicado === true)) return;
    if (!validFields()) return;
    closeConfirm();
    const stamp = epoch, mine = ++confirmEpoch;
    counting = true; draftsToPublish = null; controls(); status('Conferindo seus comentários em rascunho…');
    let n = null; try { n = await comments?.rascunhosProprios?.() ?? null; } catch { n = null; }
    if (stamp !== epoch || mine !== confirmEpoch || !counting) return;
    counting = false; draftsToPublish = n;
    // Sem rascunhos: publica direto, como antes da 125.
    if (n === 0) { status(''); controls(); await save(true); return; }
    confirming = true;
    $('review-confirm-text').textContent = model.acoes.corrigir_publicado === true ? 'Publicar a correção do parecer para o aluno?' : 'Publicar o parecer para o aluno?';
    const unsaved = comments?.hasUnsavedChanges?.() ? ' Texto de comentário ainda não salvo fica de fora.' : '';
    $('review-confirm-drafts').textContent = draftsMessage(n) + unsaved;
    $('review-confirm').hidden = false; status(''); controls(); $('review-confirm-ok').focus?.();
  }
  async function confirmPublish() {
    if (!confirming) return;
    closeConfirm(); await save(true);
  }
  async function save(completed, retry = false) {
    if (busy || blocked || suspended || conflict || !model) return;
    if (!retry) {
      if (pending || (completed ? !(model.acoes.publicar === true || model.acoes.corrigir_publicado === true) : model.acoes.salvar_rascunho !== true)) return;
      const feedback = $('review-feedback').value.trim(), justification = $('review-justification').value.trim();
      if (feedback.length < 5 || feedback.length > 5000) { status('Escreva um parecer de 5 a 5000 caracteres.'); return; }
      if (model.acoes.corrigir_publicado === true && (justification.length < 10 || justification.length > 1000)) { status('Informe uma justificativa de 10 a 1000 caracteres para a correção.'); return; }
      pending = Object.freeze({ parecer: feedback, concluida: completed, versao_esperada: model.revisao_atual?.versao_controle || 0, requisicao_cliente: crypto.randomUUID(), justificativa_correcao: model.acoes.corrigir_publicado === true ? justification : null });
    }
    if (!pending) return;
    const stamp = epoch; busy = true; controls(); let refresh = false;
    try {
      const response = await request(`${path}/revisao`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pending) });
      if (response.status === 409) { pending = null; conflict = true; status('O parecer mudou em outra sessão. Seu texto foi preservado. Atualize os dados antes de enviar novamente.'); return; }
      if (!response.ok) { if (response.status < 500) pending = null; throw new Error(response.status >= 500 ? 'Resultado não confirmado. Reenvie a mesma tentativa antes de outra alteração.' : 'O parecer não foi salvo. Confira o conteúdo e as permissões.'); }
      await response.json(); await session(stamp); lastServerFeedback = pending.parecer; lastSavedJustification = pending.justificativa_correcao || ''; pending = null; refresh = true; status('Parecer salvo. Atualizando histórico…');
    } catch (error) { if (!blocked) status(pending ? 'Resultado não confirmado. Reenviar mesma tentativa conserva o conteúdo original, mesmo que o campo tenha sido editado.' : error.message); }
    finally { if (stamp === epoch) { busy = false; controls(); } }
    if (refresh) {
      const loaded = await load(true);
      if (completed) { await comments?.load?.(); if (loaded && stamp === epoch) status(draftsToPublish === 0 ? 'Parecer publicado para o aluno.' : 'Parecer publicado para o aluno, junto com os seus comentários em rascunho desta versão.'); }
    }
  }
  async function file(previewMode) {
    if (busy || blocked || !model || model.acoes[previewMode ? 'visualizar_pdf' : 'baixar'] !== true) return;
    const stamp = epoch; busy = true; controls();
    try {
      const response = await request(`${path}/${previewMode ? 'previa' : 'arquivo'}`); if (!response.ok) throw new Error('Documento indisponível. Atualize os dados.');
      const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase(), expected = 'application/pdf'; // orientador: previa e download sempre em PDF (DOCX bruto so para o aluno)
      const limit = 15 * 1024 * 1024;
      if (!['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(expected) || mime !== expected || Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('Arquivo inválido.'); }
      if (!response.body?.getReader) throw new Error('Leitura segura indisponível neste navegador.');
      const reader = response.body.getReader(), chunks = []; let size = 0;
      try { while (true) { const { done, value } = await reader.read(); if (stamp !== epoch || blocked) throw new Error('Sessão alterada.'); if (done) break; size += value.byteLength; if (size > limit) throw new Error('Arquivo acima do limite.'); chunks.push(value); } } catch (error) { await reader.cancel().catch(() => {}); throw error; } finally { reader.releaseLock(); }
      await session(stamp); if (!size) throw new Error('Arquivo vazio.');
      const blob = new Blob(chunks, { type: mime });
      if (previewMode) { clearBlob(); const bytes = new Uint8Array(await blob.arrayBuffer()); await session(stamp); await pdfViewer.open(bytes); $('document-empty').hidden = true; comments?.setPdfAvailable?.(true); await session(stamp); }
      else { const url = URL.createObjectURL(blob); downloads.add(url); const a = document.createElement('a'); a.href = url; a.download = (model.versao.nome_original || 'documento').replace(/\.(?:docx|pdf)$/i, '') + '.pdf'; a.click(); setTimeout(() => { URL.revokeObjectURL(url); downloads.delete(url); }, 1000); }
    } catch (error) { if (!blocked) status(error.message); }
    finally { if (stamp === epoch) { busy = false; controls(); } }
  }
  $('review-refresh').addEventListener('click', () => load(true));
  $('review-draft').addEventListener('click', () => save(false)); $('review-publish').addEventListener('click', () => askPublish());
  $('review-confirm-ok').addEventListener('click', () => confirmPublish()); $('review-confirm-cancel').addEventListener('click', () => { closeConfirm(); controls(); $('review-publish').focus?.(); }); $('review-retry').addEventListener('click', () => save(pending?.concluida, true));
  $('review-preview').addEventListener('click', () => file(true)); $('review-download').addEventListener('click', () => file(false));
  window.addEventListener('beforeunload', event => { if (hasUnsavedChanges() || comments?.hasUnsavedChanges()) { event.preventDefault(); event.returnValue = ''; } });
  window.addEventListener('pagehide', () => { comments?.clear(); epoch++; suspended = true; busy = false; clearBlob(); model = null; $('review-history').replaceChildren(); seen(null); $('review-feedback').value = ''; $('review-justification').value = ''; $('review-title').textContent = 'Revisão de versão'; $('review-meta').textContent = ''; controls(); });
  window.addEventListener('pageshow', event => { if (event.persisted && !blocked && client) { suspended = false; void comments?.load(); return load(false, true); } });
  window.sgtcaAdvisorReviewReady = (async () => {
    if (!UUID.test(project || '') || !UUID.test(version || '')) { blocked = true; controls(); status('Projeto ou versão inválidos. Abra a revisão pelo painel.'); return; }
    try {
      // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). Quem decide o acesso é o servidor.
      if (!window.metis) throw new Error('Não foi possível iniciar a revisão. Atualize para tentar de novo.');
      let moldura = null; try { moldura = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
      if (moldura?.semAcesso) return;
      nomeAutor = typeof moldura?.perfil?.nome === 'string' ? moldura.perfil.nome.slice(0, 80) : '';
      client = window.metis.cliente;
      if (!client) throw new Error('Não foi possível iniciar a revisão. Atualize para tentar de novo.');
      client.auth.onAuthStateChange((event, value) => { if (event === 'SIGNED_OUT' || (owner && value?.user?.id !== owner)) invalidate(); }); await session(); await load(false); if (model?.acoes?.visualizar_pdf === true) void file(true); /* F1-I: o leitor já abre o documento */ await comments?.load(); }
    catch (error) { if (!blocked) status(error.message); }
  })();
})();
