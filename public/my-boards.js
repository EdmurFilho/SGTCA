'use strict';
window.sgtcaMyBoardsReady = (async function () {
  const byId = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const states = new Set(['aguardando_envio', 'aguardando_leitura', 'leitura_liberada', 'avaliacao_liberada']);
  // 126: a situação vem do servidor. Sem ela (leitura ainda não liberada), vale a frase do estado de acesso.
  const evaluations = {
    nao_aberta: 'Leitura liberada. A avaliação ainda não está disponível.',
    aberta: 'Leitura e janela de avaliação liberadas. Use o botão Avaliar para preencher suas notas.',
    suspensa: 'A coordenação pausou a avaliação desta banca. A leitura continua liberada.',
    encerrada: 'Prazo de avaliação encerrado. A leitura continua liberada.',
  };
  const absences = {
    ausente: 'A coordenação registrou sua ausência nesta banca, por isso você não avalia este trabalho. Se isso não estiver certo, fale com a coordenação.',
    impedido: 'A coordenação registrou seu impedimento nesta banca, por isso você não avalia este trabalho. Se isso não estiver certo, fale com a coordenação.',
  };
  const maxBytes = 15 * 1024 * 1024;
  const list = byId('boards-list'), error = byId('board-error'), status = byId('board-status');
  const more = byId('boards-more'), refresh = byId('boards-refresh');
  const panel = byId('document-panel'), frame = byId('document-frame');
  let client, owner, boards = [], cursor = null, busy = false, epoch = 0, objectUrl = null, activeController = null;
  let documentBusy = false, documentEpoch = 0;
  const downloadUrls = new Set();

  function node(tag, value, className) {
    const item = document.createElement(tag);
    if (value != null) item.textContent = String(value);
    if (className) item.className = className;
    return item;
  }
  function showError(message) { error.textContent = message; error.hidden = !message; if (message) error.focus?.(); }
  function closePreview() {
    documentEpoch++;
    frame.hidden = true;
    frame.removeAttribute('src');
    panel.hidden = true;
    byId('document-status').textContent = '';
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
  }
  function clearPrivate(message) {
    epoch++;
    activeController?.abort(); activeController = null;
    boards = []; cursor = null; owner = null;
    list.replaceChildren(); closePreview(); more.hidden = true;
    for (const url of downloadUrls) URL.revokeObjectURL(url);
    downloadUrls.clear();
    refresh.disabled = true; more.disabled = true; busy = false;
    status.textContent = '';
    showError(message);
  }
  async function currentSession() {
    const result = await client.auth.getSession(), session = result.data?.session;
    if (result.error || !session?.access_token || !session.user?.id || (owner && owner !== session.user.id)) {
      clearPrivate('Sua sessão mudou ou terminou. Entre novamente.');
      throw new Error('Sessão indisponível');
    }
    owner = session.user.id;
    return session;
  }
  async function request(path, binary = false) {
    const session = await currentSession();
    const userId = owner, token = session.access_token;
    const controller = new AbortController(); activeController = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal });
      if (response.status === 401 || response.status === 403) {
        clearPrivate('Seu acesso a esta banca terminou ou a sessão expirou. Entre novamente.');
        throw new Error('Acesso indisponível');
      }
      if (!response.ok) throw new Error(response.status === 429 ? 'Muitas consultas. Aguarde e tente novamente.' : 'Não foi possível consultar esta banca. Atualize a página e tente novamente.');
      let result;
      if (binary) {
        const size = Number(response.headers.get('content-length'));
        const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
        if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes || mime !== 'application/pdf') {
          await response.body?.cancel().catch(() => {});
          throw new Error('O arquivo recebido não atende aos limites de segurança.');
        }
        if (!response.body?.getReader) { await response.body?.cancel?.().catch(() => {}); throw new Error('O arquivo não pôde ser lido com segurança.'); }
        const reader = response.body.getReader();
        const chunks = []; let received = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            received += value.byteLength;
            if (received > maxBytes || received > size) { await reader.cancel(); throw new Error('O arquivo recebido excede o tamanho esperado.'); }
            chunks.push(value);
          }
        } catch (failure) { await reader.cancel().catch(() => {}); throw failure; }
        finally { reader.releaseLock(); }
        const blob = new Blob(chunks, { type: mime });
        if (blob.size !== size || blob.size > maxBytes || blob.size < 1) throw new Error('O arquivo recebido está incompleto.');
        result = { blob, mime };
      } else {
        const payload = await response.json(); result = payload.data;
      }
      const current = await client.auth.getSession();
      if (current.error || !current.data?.session?.access_token || current.data?.session?.user?.id !== userId || owner !== userId) {
        clearPrivate('Sua sessão mudou. Entre novamente.'); throw new Error('Sessão alterada');
      }
      return result;
    } catch (failure) { controller.abort(); throw failure; }
    finally { clearTimeout(timer); if (activeController === controller) activeController = null; }
  }
  function normalized(item) {
    if (!item || !uuid.test(item.id_banca) || !states.has(item.estado_acesso)
      || !['orientador', 'especialista', 'terceiro'].includes(item.posicao)) throw new Error('A lista de bancas veio incompleta.');
    const released = item.estado_acesso === 'leitura_liberada' || item.estado_acesso === 'avaliacao_liberada';
    if (released && (!uuid.test(item.id_versao) || typeof item.tema !== 'string')) throw new Error('A versão da banca veio incompleta.');
    if ((item.situacao_avaliacao != null && !Object.hasOwn(evaluations, item.situacao_avaliacao))
      || (item.ausencia != null && !Object.hasOwn(absences, item.ausencia))) throw new Error('A lista de bancas veio incompleta.');
    return { id: item.id_banca, position: item.posicao, state: item.estado_acesso, evaluation: item.situacao_avaliacao || null, absence: item.ausencia || null,
      theme: released ? item.tema : null, version: released ? item.id_versao : null };
  }
  function render() {
    list.replaceChildren();
    for (const board of boards) {
      const card = node('article', null, 'card card__body board-card');
      card.append(node('p', `Participação: ${board.position === 'orientador' ? 'orientador' : board.position === 'especialista' ? 'especialista' : 'terceiro membro'}`, 'chip chip--plain'));
      card.append(node('h3', board.theme || 'Trabalho da banca'));
      const descriptions = {
        aguardando_envio: 'Aguardando o envio da versão pelo orientador.',
        aguardando_leitura: 'Versão enviada. A coordenação ainda não liberou a leitura.',
        leitura_liberada: evaluations.nao_aberta,
        avaliacao_liberada: evaluations.aberta,
      };
      card.append(node('p', absences[board.absence] || evaluations[board.evaluation] || descriptions[board.state], 'muted'));
      if (board.version) {
        const actions = node('div', null, 'actions');
        const preview = node('button', 'Visualizar PDF', 'btn btn--sm'); preview.type = 'button';
        preview.addEventListener('click', () => openDocument(board, true));
        const download = node('button', 'Baixar PDF', 'btn btn--sm'); download.type = 'button';
        download.addEventListener('click', () => openDocument(board, false));
        actions.append(preview, download);
        if (board.position === 'orientador') {
          const result = node('a', 'Notas e resultado', 'btn btn--sm'); result.href = `/board-result?banca=${encodeURIComponent(board.id)}`;
          actions.append(result);
        }
        if (board.state === 'avaliacao_liberada' && !board.absence) {
          const evaluate = node('a', 'Avaliar', 'btn btn--sm'); evaluate.href = `/board-evaluation?banca=${encodeURIComponent(board.id)}`;
          actions.append(evaluate);
        }
        card.append(actions);
      }
      list.append(card);
    }
    if (!boards.length) {
      const mark = node('div', null, 'empty__mark'); mark.append(node('i'), node('i'), node('i'));
      const empty = node('div', null, 'empty card'); empty.append(mark, node('h3', 'Nenhuma banca por aqui'), node('p', 'Nenhuma banca foi atribuída à sua conta.'));
      list.append(empty);
    }
    more.hidden = !cursor;
    status.textContent = `${boards.length} banca${boards.length === 1 ? '' : 's'} carregada${boards.length === 1 ? '' : 's'}.`;
  }
  async function load(reset = false) {
    if (busy) return;
    busy = true; refresh.disabled = true; more.disabled = true;
    if (reset) { epoch++; activeController?.abort(); boards = []; cursor = null; closePreview(); list.replaceChildren(); }
    const generation = epoch;
    showError(''); status.textContent = 'Carregando bancas…';
    try {
      const data = await request(`/api/board/mine?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (generation !== epoch) return;
      if (!Array.isArray(data?.bancas) || (data.proximo_cursor != null && !uuid.test(data.proximo_cursor))) throw new Error('A lista de bancas veio incompleta.');
      const incoming = data.bancas.map(normalized);
      if (incoming.some(item => boards.some(board => board.id === item.id))) throw new Error('A lista de bancas contém itens repetidos.');
      boards.push(...incoming); cursor = data.proximo_cursor || null; render();
    } catch (failure) {
      if (generation === epoch) { status.textContent = ''; if (!error.textContent) showError(failure.name === 'AbortError' ? 'A consulta demorou mais que o esperado.' : failure.message); }
    } finally { busy = false; if (generation === epoch && owner) { refresh.disabled = false; more.disabled = false; } }
  }
  async function openDocument(board, preview) {
    if (busy || documentBusy || !boards.some(item => item.id === board.id && item.version === board.version)) return;
    closePreview(); showError('');
    documentBusy = true;
    const generation = epoch;
    const documentGeneration = documentEpoch;
    byId('document-status').textContent = 'Obtendo arquivo autorizado…';
    if (preview) panel.hidden = false;
    try {
      const path = `/api/board/${encodeURIComponent(board.id)}/versions/${encodeURIComponent(board.version)}/${preview ? 'preview' : 'file'}`;
      const result = await request(path, true);
      if (generation !== epoch || documentGeneration !== documentEpoch) return;
      // A banca recebe sempre PDF (original PDF legado ou PDF derivado inspecionado do DOCX); o DOCX bruto nunca é aceito.
      if (result.mime !== 'application/pdf') throw new Error('O documento da banca só está disponível em PDF.');
      const url = URL.createObjectURL(result.blob);
      if (preview) { objectUrl = url; frame.src = url; frame.hidden = false; byId('document-status').textContent = 'Prévia privada. Feche-a quando terminar.'; }
      else { downloadUrls.add(url); const link = node('a'); link.href = url; link.download = 'trabalho-banca.pdf'; document.body.append(link); link.click(); link.remove(); setTimeout(() => { URL.revokeObjectURL(url); downloadUrls.delete(url); }, 30000); byId('document-status').textContent = ''; }
    } catch (failure) { closePreview(); if (generation === epoch && !error.textContent) showError(failure.name === 'AbortError' ? 'A entrega demorou mais que o esperado.' : failure.message); }
    finally { documentBusy = false; }
  }
  window.addEventListener?.('pagehide', () => { closePreview(); for (const url of downloadUrls) URL.revokeObjectURL(url); downloadUrls.clear(); });
  refresh.addEventListener('click', () => load(true));
  more.addEventListener('click', () => load(false));
  byId('document-close').addEventListener('click', closePreview);
  try {
    // Dentro da moldura: cliente, sessão, menu da conta e Sair são da <metis-shell> (window.metis). Quem decide o acesso é o servidor.
    if (!window.metis) throw new Error('Não foi possível iniciar a área de bancas. Atualize para tentar de novo.');
    let ready = null;
    try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; refresh.disabled = true; return; } // a moldura mostra "sem acesso": não chama a API à toa
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a área de bancas. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, session) => { if (owner && (event === 'SIGNED_OUT' || session?.user?.id !== owner)) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    await load(true);
  } catch (failure) { if (!error.textContent) showError(failure.message); status.textContent = ''; }
})();
