'use strict';
window.sgtcaBoardEvaluationReady = (async function () {
  const byId = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const error = byId('eval-error'), status = byId('eval-status'), panel = byId('eval-panel');
  const form = byId('eval-form'), box = byId('eval-criteria'), opinion = byId('eval-opinion');
  const saveButton = byId('eval-save'), confirmButton = byId('eval-confirm');
  const confirmBox = byId('eval-confirm-box');
  const messages = {
    BANCA_AVALIACAO_NAO_LIBERADA: 'A avaliação não está aberta neste momento.',
    BANCA_ESCALA_NAO_DEFINIDA: 'A coordenação ainda não definiu a escala de notas.',
    BANCA_LEITURA_NAO_LIBERADA: 'A coordenação ainda não liberou esta banca.',
    BANCA_RUBRICA_NAO_PUBLICADA: 'Os critérios de avaliação ainda não foram publicados.',
    AVALIACAO_VERSAO_DIVERGENTE: 'A avaliação mudou em outra janela. Recarregue a página.',
    AVALIACAO_CONFIRMADA_IMUTAVEL: 'Esta avaliação já foi confirmada.',
    AVALIACAO_INCOMPLETA: 'Preencha a nota de todos os critérios antes de confirmar.',
    AVALIACAO_NOTA_INVALIDA: 'Há nota inválida. Confira a faixa permitida e use no máximo duas casas decimais.',
  };
  let client, owner, boardId, current = null, busy = false, epoch = 0;
  const inputs = new Map(), comments = new Map();

  // randomUUID só existe em contexto seguro; getRandomValues existe sempre.
  function newRequestId() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  function node(tag, value, className) {
    const item = document.createElement(tag);
    if (value != null) item.textContent = String(value);
    if (className) item.className = className;
    return item;
  }
  function showError(message) { error.textContent = message; error.hidden = !message; if (message) error.focus?.(); }
  function clearPrivate(message) {
    epoch++; current = null; owner = null; inputs.clear(); comments.clear();
    box.replaceChildren(); opinion.value = ''; panel.hidden = true; confirmBox.hidden = true;
    saveButton.disabled = true; confirmButton.disabled = true; status.textContent = '';
    showError(message);
  }
  async function session() {
    const result = await client.auth.getSession(), data = result.data?.session;
    if (result.error || !data?.access_token || !data.user?.id || (owner && owner !== data.user.id)) {
      clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); throw new Error('Sessão indisponível');
    }
    owner = data.user.id; return data;
  }
  async function request(method, path, body) {
    const data = await session(), userId = owner;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(path, { method, cache: 'no-store', signal: controller.signal,
        headers: { Authorization: `Bearer ${data.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      if (response.status === 401) { clearPrivate('Sua sessão expirou. Entre novamente.'); throw new Error('Sessão expirada'); }
      if (!response.ok) {
        let payload = null; try { payload = await response.json(); } catch { /* corpo ausente */ }
        const known = messages[payload?.code];
        if (response.status === 403) { clearPrivate('Você não tem acesso a esta avaliação.'); throw new Error('Acesso negado'); }
        throw new Error(known || (response.status === 429 ? 'Muitas operações. Aguarde um minuto.' : 'Não foi possível concluir a operação. Tente novamente.'));
      }
      const payload = await response.json();
      const now = await client.auth.getSession();
      if (now.error || now.data?.session?.user?.id !== userId || owner !== userId) { clearPrivate('Sua sessão mudou. Entre novamente.'); throw new Error('Sessão alterada'); }
      return payload.data;
    } finally { clearTimeout(timer); }
  }
  function validState(d) {
    return d && ['nao_iniciada', 'rascunho', 'confirmada'].includes(d.estado) && Number.isSafeInteger(d.versao_controle)
      && Number.isFinite(d.nota_maxima) && d.nota_maxima > 0 && Array.isArray(d.criterios) && Array.isArray(d.notas)
      && d.criterios.every(c => Number.isFinite(c.nota_maxima) && c.nota_maxima > 0);
  }
  function render() {
    const d = current, locked = d.estado === 'confirmada';
    inputs.clear(); comments.clear(); box.replaceChildren();
    const grades = new Map(d.notas.map(n => [n.ordem, n]));
    for (const c of d.criterios) {
      const wrap = node('div', null, 'criterion');
      wrap.append(node('h3', `${c.ordem}. ${c.nome}`, 'h-sub'));
      if (c.descricao) wrap.append(node('p', c.descricao, 'muted'));
      const grid = node('div', null, 'grid');
      const left = node('div', null, 'field'), right = node('div', null, 'field');
      const gid = `eval-nota-${c.ordem}`, cid = `eval-com-${c.ordem}`;
      const label = node('label', `Nota (0 a ${c.nota_maxima.toLocaleString('pt-BR')})`, 'label'); label.htmlFor = gid;
      const input = node('input', null, 'input'); input.type = 'number'; input.id = gid; input.min = '0'; input.max = String(c.nota_maxima); input.step = d.casas_decimais === 0 ? '1' : d.casas_decimais === 1 ? '0.1' : '0.01';
      input.dataset.max = String(c.nota_maxima);
      input.inputMode = 'decimal'; input.disabled = locked;
      if (grades.has(c.ordem)) input.value = String(grades.get(c.ordem).nota);
      const clabel = node('label', 'Comentário (opcional)', 'label'); clabel.htmlFor = cid;
      const area = node('textarea', null, 'textarea'); area.id = cid; area.maxLength = 1000; area.rows = 2; area.disabled = locked;
      area.value = grades.get(c.ordem)?.comentario || '';
      left.append(label, input); right.append(clabel, area); grid.append(left, right); wrap.append(grid); box.append(wrap);
      inputs.set(c.ordem, input); comments.set(c.ordem, area);
    }
    opinion.value = d.parecer || ''; opinion.disabled = locked;
    byId('eval-state').textContent = { nao_iniciada: 'Não iniciada', rascunho: 'Rascunho', confirmada: 'Confirmada' }[d.estado];
    byId('eval-state').className = `chip ${{ nao_iniciada: 'chip--plain', rascunho: 'chip--warn', confirmada: 'chip--ok' }[d.estado]}`;
    const end = d.avaliacao_fim ? new Date(d.avaliacao_fim) : null;
    const score = d.calculo_invalido ? ' Com essas notas a equação do modelo não pode ser calculada. Avise a coordenação antes de confirmar.' : Number.isFinite(d.nota_calculada) ? ` Sua nota calculada: ${d.nota_calculada.toLocaleString('pt-BR', { minimumFractionDigits: d.casas_decimais, maximumFractionDigits: d.casas_decimais })} de ${d.nota_maxima.toLocaleString('pt-BR')}.` : '';
    byId('eval-meta').textContent = (locked ? 'Avaliação confirmada. Não é possível alterar.'
      : end && Number.isFinite(end.getTime()) ? `Prazo para avaliar: ${end.toLocaleString('pt-BR')}.` : '') + score;
    saveButton.disabled = locked || busy; confirmButton.disabled = locked || busy || d.estado === 'nao_iniciada';
    confirmBox.hidden = true; panel.hidden = false;
  }
  function collect() {
    const notas = [];
    for (const [ordem, input] of inputs) {
      const raw = input.value.trim();
      if (raw === '') continue;
      const nota = Number(raw);
      const max = Number(input.dataset.max);
      const casas = Number.isSafeInteger(current.casas_decimais) ? current.casas_decimais : 2, f = 10 ** casas;
      if (!Number.isFinite(nota) || nota < 0 || nota > max || Math.round(nota * f) / f !== nota) {
        throw new Error(`A nota do critério ${ordem} deve estar entre 0 e ${max.toLocaleString('pt-BR')}, com no máximo ${casas} casa(s) decimal(is).`);
      }
      const comentario = comments.get(ordem).value.trim();
      notas.push(comentario ? { ordem, nota, comentario } : { ordem, nota });
    }
    return notas;
  }
  async function run(action, doneMessage) {
    if (busy || !current) return;
    busy = true; saveButton.disabled = true; confirmButton.disabled = true; showError('');
    const generation = epoch;
    try {
      const data = await action();
      if (generation !== epoch) return;
      if (!validState(data)) throw new Error('A resposta veio incompleta. Recarregue a página.');
      current = data; busy = false; render(); status.textContent = doneMessage;
    } catch (failure) {
      if (generation === epoch) { status.textContent = ''; if (!error.textContent) showError(failure.name === 'AbortError' ? 'A operação demorou mais que o esperado.' : failure.message); }
    } finally { busy = false; if (generation === epoch && current) { const locked = current.estado === 'confirmada'; saveButton.disabled = locked; confirmButton.disabled = locked || current.estado === 'nao_iniciada'; } }
  }
  form.addEventListener('submit', event => {
    event.preventDefault?.();
    let notas; try { notas = collect(); } catch (failure) { showError(failure.message); return; }
    const parecer = opinion.value.trim();
    run(() => request('PUT', `/api/board/${boardId}/evaluation`,
      { id_requisicao: newRequestId(), versao_esperada: current.versao_controle, parecer: parecer || null, notas }), 'Rascunho salvo.');
  });
  // Confirmação final em diálogo (.scrim > .dialog, o id fica no .scrim): Esc e clique no fundo voltam; Tab circula dentro; o foco volta ao botão que abriu.
  let dialogOpener = null;
  function openConfirm() {
    dialogOpener = document.activeElement || null;
    confirmBox.hidden = false;
    byId('eval-confirm-no').focus?.();
  }
  function closeConfirm(restoreFocus = true) {
    confirmBox.hidden = true;
    const opener = dialogOpener; dialogOpener = null;
    if (restoreFocus && opener && opener.isConnected !== false) opener.focus?.();
  }
  confirmBox.addEventListener('click', event => { if (event.target === confirmBox) closeConfirm(); });
  confirmBox.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault?.(); closeConfirm(); return; }
    if (event.key !== 'Tab') return;
    const first = byId('eval-confirm-no'), last = byId('eval-confirm-yes');
    if (event.shiftKey && document.activeElement === first) { event.preventDefault?.(); last.focus?.(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault?.(); first.focus?.(); }
  });
  confirmButton.addEventListener('click', () => {
    if (!current || current.estado !== 'rascunho') { showError('Salve o rascunho antes de confirmar.'); return; }
    openConfirm();
  });
  byId('eval-confirm-no').addEventListener('click', () => closeConfirm());
  byId('eval-confirm-yes').addEventListener('click', () => {
    closeConfirm(false);
    run(() => request('POST', `/api/board/${boardId}/evaluation/confirm`,
      { id_requisicao: newRequestId(), versao_esperada: current.versao_controle }), 'Avaliação confirmada.');
  });
  window.addEventListener?.('pagehide', () => clearPrivate(''));
  try {
    boardId = new URLSearchParams(window.location.search).get('banca');
    if (!uuid.test(boardId || '')) throw new Error('Banca inválida. Abra a avaliação pela página Minhas bancas.');
    boardId = boardId.toLowerCase();
    // Dentro da moldura: cliente, sessão, menu da conta e Sair são da <metis-shell> (window.metis). Quem decide o acesso é o servidor.
    if (!window.metis) throw new Error('Não foi possível iniciar a avaliação. Atualize para tentar de novo.');
    let ready = null;
    try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; return; } // a moldura mostra "sem acesso": não chama a API à toa
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a avaliação. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, s) => { if (owner && (event === 'SIGNED_OUT' || s?.user?.id !== owner)) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    const data = await request('GET', `/api/board/${boardId}/evaluation`);
    if (!validState(data)) throw new Error('A avaliação veio incompleta.');
    current = data; status.textContent = ''; render();
  } catch (failure) { status.textContent = ''; if (!error.textContent) showError(failure.message); }
})();
