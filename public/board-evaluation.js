'use strict';
// Avaliação da banca (F3-C): documento e rubrica lado a lado, nota calculada ao vivo pelo servidor e confirmação em dois passos.
// Regras de avaliação são do banco (053): portão do avaliador, janela, ausência, confirmação imutável. A tela só mostra a
// avaliação da própria conta; nada de outros membros é pedido nem exibido.
window.sgtcaBoardEvaluationReady = (async function () {
  const byId = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const MAX_BYTES = 15 * 1024 * 1024, CALC_DELAY = 600;
  const error = byId('eval-error'), status = byId('eval-status'), panel = byId('eval-panel');
  const form = byId('eval-form'), box = byId('eval-criteria'), opinion = byId('eval-opinion');
  const saveButton = byId('eval-save'), confirmButton = byId('eval-confirm');
  const confirmBox = byId('eval-confirm-box');
  const messages = {
    BANCA_AVALIACAO_NAO_LIBERADA: 'A avaliação não está aberta neste momento.',
    BANCA_ESCALA_NAO_DEFINIDA: 'A coordenação ainda não definiu a escala de notas.',
    BANCA_LEITURA_NAO_LIBERADA: 'A coordenação ainda não liberou esta banca.',
    BANCA_RUBRICA_NAO_PUBLICADA: 'Os critérios de avaliação ainda não foram publicados.',
    BANCA_MODELO_NAO_DEFINIDO: 'A coordenação ainda não aplicou um modelo de avaliação a esta banca.',
    BANCA_MEMBRO_AUSENTE: 'A coordenação registrou sua ausência ou impedimento nesta banca. Fale com a coordenação se isso não estiver certo.',
    BANCA_VERSAO_INVALIDA: 'A versão enviada à banca não está disponível. Avise a coordenação.',
    AVALIACAO_VERSAO_DIVERGENTE: 'A avaliação mudou em outra janela. Recarregue a página.',
    AVALIACAO_CONFIRMADA_IMUTAVEL: 'Esta avaliação já foi confirmada.',
    AVALIACAO_INCOMPLETA: 'Preencha a nota de todos os critérios antes de confirmar.',
    AVALIACAO_NAO_ENCONTRADA: 'Salve um rascunho antes de confirmar.',
    AVALIACAO_NOTA_INVALIDA: 'Há nota inválida. Confira a nota máxima de cada critério e as casas decimais permitidas.',
    AVALIACAO_CALCULO_INVALIDO: 'Com essas notas a fórmula do modelo não pode ser calculada. Avise a coordenação antes de confirmar.',
  };
  const POSITIONS = { orientador: 'orientador', especialista: 'especialista', terceiro: 'terceiro membro' };
  let client, owner, boardId, current = null, busy = false, epoch = 0, board = null, savedSnapshot = '', savedText = '';
  let calcTimer = null, calcBusy = false, calcAgain = false, lastKey = null, lastResult = null;
  let pdfViewer = null, documentBusy = false;
  const rows = new Map(), downloadUrls = new Set();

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
  const casas = () => (Number.isSafeInteger(current?.casas_decimais) ? current.casas_decimais : 2);
  const fmt = (value, fixed = false) => Number(value).toLocaleString('pt-BR', { minimumFractionDigits: fixed ? casas() : 0, maximumFractionDigits: casas() });
  const when = value => { const d = value ? new Date(value) : null; return d && Number.isFinite(d.getTime()) ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : ''; };
  function showError(message) { error.textContent = message; error.hidden = !message; if (message) error.focus?.(); }
  function closePdf() {
    pdfViewer?.clear();
    byId('document-viewer').hidden = true; byId('document-empty').hidden = false;
    for (const url of downloadUrls) URL.revokeObjectURL(url);
    downloadUrls.clear();
  }
  function clearPrivate(message) {
    epoch++; current = null; owner = null; board = null; rows.clear(); box.replaceChildren(); opinion.value = '';
    clearTimeout(calcTimer); calcTimer = null; lastKey = null; lastResult = null; savedSnapshot = ''; savedText = '';
    panel.hidden = true; confirmBox.hidden = true; closePdf();
    byId('eval-heading').textContent = 'Avaliação do trabalho'; byId('eval-meta').textContent = ''; byId('eval-state').hidden = true;
    byId('eval-confirm-summary').replaceChildren(); byId('eval-score').replaceChildren(); byId('eval-partial').textContent = '—';
    byId('eval-calc-note').textContent = ''; byId('eval-saved').textContent = ''; byId('document-message').textContent = '';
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
  // O documento vem pelo caminho de sempre da banca (/versions/:id/preview|file): só PDF, tamanho conferido, sem cache.
  async function readPdf(response) {
    const size = Number(response.headers?.get('content-length'));
    const mime = response.headers?.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (!Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES || mime !== 'application/pdf') {
      await response.body?.cancel?.().catch(() => {});
      throw new Error('O documento da banca só está disponível em PDF, dentro dos limites de segurança.');
    }
    if (!response.body?.getReader) { await response.body?.cancel?.().catch(() => {}); throw new Error('O arquivo não pôde ser lido com segurança.'); }
    const reader = response.body.getReader(), chunks = []; let received = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > MAX_BYTES || received > size) { await reader.cancel(); throw new Error('O arquivo recebido excede o tamanho esperado.'); }
        chunks.push(value);
      }
    } catch (failure) { await reader.cancel().catch(() => {}); throw failure; } finally { reader.releaseLock(); }
    const blob = new Blob(chunks, { type: mime });
    if (blob.size !== size) throw new Error('O arquivo recebido está incompleto.');
    return blob;
  }
  async function request(method, path, body, binary = false) {
    const data = await session(), userId = owner;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), binary ? 30000 : 15000);
    try {
      const response = await fetch(path, { method, cache: 'no-store', signal: controller.signal,
        headers: { Authorization: `Bearer ${data.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      if (response.status === 401) { clearPrivate('Sua sessão expirou. Entre novamente.'); throw new Error('Sessão expirada'); }
      if (!response.ok) {
        let payload = null; if (!binary) { try { payload = await response.json(); } catch { /* corpo ausente */ } }
        const known = messages[payload?.code];
        if (response.status === 403) { clearPrivate('Você não tem acesso a esta avaliação.'); throw new Error('Acesso negado'); }
        const failure = new Error(known || (response.status === 429 ? 'Muitas operações. Aguarde um minuto.' : 'Não foi possível concluir a operação. Tente novamente.'));
        failure.status = response.status; throw failure;
      }
      const result = binary ? await readPdf(response) : (await response.json()).data;
      const now = await client.auth.getSession();
      if (now.error || now.data?.session?.user?.id !== userId || owner !== userId) { clearPrivate('Sua sessão mudou. Entre novamente.'); throw new Error('Sessão alterada'); }
      return result;
    } finally { clearTimeout(timer); }
  }
  function validState(d) {
    return d && ['nao_iniciada', 'rascunho', 'confirmada'].includes(d.estado) && Number.isSafeInteger(d.versao_controle)
      && Number.isFinite(d.nota_maxima) && d.nota_maxima > 0 && Array.isArray(d.criterios) && Array.isArray(d.notas)
      && d.criterios.every(c => Number.isSafeInteger(c.ordem) && Number.isFinite(c.nota_maxima) && c.nota_maxima > 0);
  }
  const locked = () => current?.estado === 'confirmada';

  // ── notas: leitura, validação local (a mesma faixa e casas que o servidor confere) e régua ──
  function parse(ordem) {
    const row = rows.get(ordem), raw = row.input.value.trim();
    if (raw === '') return { empty: true };
    const text = raw.replace(',', '.'), value = Number(text), f = 10 ** casas();
    if (!/^\d+(\.\d+)?$/.test(text) || !Number.isFinite(value) || value < 0 || value > row.max || Math.round(value * f) / f !== value) {
      const decimals = casas() === 0 ? 'sem casas decimais' : `com no máximo ${casas()} casa${casas() === 1 ? '' : 's'} decimal${casas() === 1 ? '' : 'is'}`;
      return { error: `A nota do critério ${ordem} deve estar entre 0 e ${fmt(row.max)}, ${decimals}.` };
    }
    return { value };
  }
  function collect() {
    const notas = [];
    for (const [ordem, row] of rows) {
      const read = parse(ordem);
      if (read.error) throw new Error(read.error);
      if (read.empty) continue;
      const comentario = row.comment.value.trim();
      notas.push(comentario ? { ordem, nota: read.value, comentario } : { ordem, nota: read.value });
    }
    return notas;
  }
  function snapshot() {
    const parts = [];
    for (const [ordem, row] of rows) { const read = parse(ordem); parts.push([ordem, read.empty ? '' : read.error ? row.input.value.trim() : read.value, row.comment.value.trim()]); }
    return JSON.stringify([parts, opinion.value.trim()]);
  }
  const dirty = () => !!current && !locked() && snapshot() !== savedSnapshot;
  function gradesForCalc() {
    const notas = [];
    for (const [ordem] of rows) { const read = parse(ordem); if (read.error) return { error: read.error, ordem }; if (!read.empty) notas.push({ ordem, nota: read.value }); }
    return { notas };
  }
  function paintRuler(ordem) {
    const row = rows.get(ordem), read = parse(ordem);
    for (const button of row.ruler) {
      const v = Number(button.dataset.valor), on = !read.empty && !read.error && v <= read.value;
      button.className = [Number.isInteger(v) ? 'is-int' : '', on ? 'is-on' : '', !read.empty && !read.error && v === read.value ? 'is-val' : ''].filter(Boolean).join(' ');
    }
  }
  function showFieldError(ordem) {
    const row = rows.get(ordem), read = parse(ordem);
    row.error.textContent = read.error || '';
    row.input.setAttribute?.('aria-invalid', read.error ? 'true' : 'false');
  }
  function onGrade(ordem) {
    showFieldError(ordem); paintRuler(ordem); refreshSaved(); scheduleCalc(); updateButtons();
  }
  function stepGrade(ordem, direction) {
    const row = rows.get(ordem), read = parse(ordem), step = casas() >= 1 ? 0.5 : 1;
    const base = read.empty || read.error ? (direction > 0 ? -step : row.max + step) : read.value;
    const next = Math.min(row.max, Math.max(0, Math.round((base + direction * step) / step) * step));
    row.input.value = fmt(next); onGrade(ordem);
  }

  // ── nota ao vivo: o servidor calcula (093) com as notas da tela; espera a pessoa parar de digitar e não repete pedido ──
  function showScore(result) {
    const score = byId('eval-score'), partial = byId('eval-partial'), note = byId('eval-calc-note');
    score.replaceChildren();
    const has = result && result.completa && !result.calculo_invalido && Number.isFinite(result.nota_calculada);
    if (has) { score.append(`${fmt(result.nota_calculada, true)} `, node('small', `de ${fmt(current.nota_maxima)}`)); partial.textContent = fmt(result.nota_calculada, true); }
    else { score.append('—'); partial.textContent = '—'; }
    if (result?.calculo_invalido) { note.className = 'callout callout--warn'; note.textContent = messages.AVALIACAO_CALCULO_INVALIDO; }
    else if (result && !result.completa) { note.className = 'muted'; note.textContent = locked() ? '' : `Falta${result.faltam === 1 ? '' : 'm'} ${result.faltam} critério${result.faltam === 1 ? '' : 's'} para a sua nota sair.`; }
    else { note.className = 'muted'; note.textContent = ''; }
  }
  function showCalcProblem(message) {
    const note = byId('eval-calc-note');
    byId('eval-score').replaceChildren('—'); byId('eval-partial').textContent = '—';
    note.className = 'callout callout--warn'; note.textContent = message;
  }
  function scheduleCalc(immediate = false) {
    clearTimeout(calcTimer); calcTimer = null;
    if (!current || locked()) return;
    const grades = gradesForCalc();
    if (grades.error) { showCalcProblem(`Corrija a nota do critério ${grades.ordem} para ver a sua nota.`); return; }
    const key = JSON.stringify(grades.notas);
    if (key === lastKey && lastResult) { showScore(lastResult); return; }
    if (!grades.notas.length) { showScore({ completa: false, faltam: rows.size, nota_calculada: null, calculo_invalido: false }); return; }
    calcTimer = setTimeout(runCalc, immediate ? 0 : CALC_DELAY);
  }
  async function runCalc() {
    calcTimer = null;
    if (!current || locked()) return;
    if (calcBusy) { calcAgain = true; return; }
    const grades = gradesForCalc();
    if (grades.error) return;
    const key = JSON.stringify(grades.notas), generation = epoch;
    calcBusy = true; byId('eval-score').setAttribute?.('aria-busy', 'true');
    try {
      const r = await request('POST', `/api/board/${boardId}/evaluation/calculation`, { notas: grades.notas });
      if (generation !== epoch) return;
      if (!r || typeof r.completa !== 'boolean' || typeof r.calculo_invalido !== 'boolean' || !Number.isSafeInteger(r.faltam)
        || (r.nota_calculada !== null && !Number.isFinite(r.nota_calculada))) throw new Error('O cálculo veio incompleto. Tente de novo.');
      lastKey = key; lastResult = r;
      if (JSON.stringify(gradesForCalc().notas) === key) showScore(r);
    } catch (failure) {
      if (generation === epoch && current) {
        showCalcProblem(failure.status === 429 ? 'O cálculo ao vivo pausou por um minuto. Suas notas continuam na tela; salve o rascunho normalmente.'
          : failure.name === 'AbortError' ? 'O cálculo demorou mais que o esperado. Altere uma nota para tentar de novo.' : failure.message);
      }
    } finally {
      calcBusy = false; byId('eval-score').removeAttribute?.('aria-busy');
      if (generation === epoch) { updateButtons(); if (calcAgain) { calcAgain = false; scheduleCalc(); } }
    }
  }

  // ── desenho ──
  function updateButtons() {
    if (!current) return;
    const grades = gradesForCalc(), complete = !grades.error && grades.notas.length === rows.size && rows.size > 0;
    const key = complete ? JSON.stringify(grades.notas) : null, invalid = key && key === lastKey && lastResult?.calculo_invalido;
    saveButton.disabled = locked() || busy;
    confirmButton.disabled = locked() || busy || !complete || !!invalid;
    saveButton.hidden = locked(); confirmButton.hidden = locked(); // confirmada: nada mais a salvar nem a confirmar
  }
  function refreshSaved() {
    if (!current) return;
    byId('eval-saved').textContent = locked() ? '' : dirty() ? 'Alterações não salvas.' : savedText;
  }
  function renderHeader() {
    const d = current;
    byId('eval-heading').textContent = board?.theme || 'Avaliação do trabalho';
    const parts = [];
    if (board?.position) parts.push(`Você participa como ${POSITIONS[board.position]}`);
    if (d && locked()) parts.push(`Avaliação confirmada${d.confirmada_em && when(d.confirmada_em) ? ` em ${when(d.confirmada_em)}` : ''}. Não é possível alterar.`);
    else if (d?.avaliacao_fim && when(d.avaliacao_fim)) parts.push(`Prazo para avaliar: ${when(d.avaliacao_fim)}`);
    byId('eval-meta').textContent = parts.join(' · ');
  }
  function render() {
    const d = current, isLocked = locked();
    rows.clear(); box.replaceChildren();
    const grades = new Map(d.notas.map(n => [n.ordem, n]));
    const step = casas() >= 1 ? 0.5 : 1;
    for (const c of d.criterios) {
      const set = node('fieldset', null, 'crit');
      const legend = node('legend', `${c.nome}${Number.isFinite(c.peso) ? `, peso ${fmt(c.peso)}` : ''}`, 'sr-only');
      const head = node('div', null, 'crit__head');
      head.append(node('span', c.ordem, 'crit__n'), node('h3', c.nome, 'h-sub'));
      if (Number.isFinite(c.peso)) head.append(node('span', `Peso ${fmt(c.peso)}`, 'chip chip--plain crit__peso'));
      set.append(legend, head);
      if (c.descricao) set.append(node('p', c.descricao, 'crit__desc'));
      const gid = `eval-nota-${c.ordem}`, cid = `eval-com-${c.ordem}`, eid = `eval-erro-${c.ordem}`;
      const nota = node('div', null, 'crit__nota'), field = node('div', null, 'field');
      const label = node('label', 'Nota', 'label'); label.htmlFor = gid; label.append(node('span', `, de 0 a ${fmt(c.nota_maxima)}`, 'sr-only'));
      const input = node('input', null, 'input'); input.type = 'text'; input.id = gid; input.inputMode = 'decimal'; input.autocomplete = 'off';
      input.dataset.max = String(c.nota_maxima); input.disabled = isLocked;
      input.setAttribute?.('aria-describedby', `eval-grade-hint ${eid}`);
      if (grades.has(c.ordem)) input.value = fmt(grades.get(c.ordem).nota);
      const fieldError = node('p', '', 'field__error'); fieldError.id = eid;
      field.append(label, input, fieldError);
      const ruler = node('div', null, 'regua'); ruler.setAttribute?.('aria-hidden', 'true');
      const buttons = [];
      if (Number.isInteger(c.nota_maxima) && c.nota_maxima <= 20) {
        const unit = c.nota_maxima <= 10 ? step : 1;
        for (let v = 0; v <= c.nota_maxima + 1e-9; v += unit) {
          const value = Math.round(v * 100) / 100, button = node('button'); button.type = 'button'; button.tabIndex = -1; button.disabled = isLocked;
          button.dataset.valor = String(value);
          if (Number.isInteger(value)) button.append(node('span', fmt(value)));
          button.addEventListener('click', () => { if (locked()) return; input.value = fmt(value); onGrade(c.ordem); });
          buttons.push(button);
        }
      }
      ruler.append(...buttons);
      nota.append(field, ruler);
      const commentField = node('div', null, 'field');
      const clabel = node('label', 'Comentário (opcional)', 'label'); clabel.htmlFor = cid;
      const area = node('textarea', null, 'textarea'); area.id = cid; area.maxLength = 1000; area.rows = 2; area.disabled = isLocked;
      area.value = grades.get(c.ordem)?.comentario || '';
      commentField.append(clabel, area);
      set.append(nota, commentField); box.append(set);
      rows.set(c.ordem, { input, comment: area, ruler: buttons, error: fieldError, max: c.nota_maxima });
      input.addEventListener('input', () => onGrade(c.ordem));
      input.addEventListener('keydown', event => {
        if (locked() || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
        event.preventDefault?.(); stepGrade(c.ordem, event.key === 'ArrowUp' ? 1 : -1);
      });
      area.addEventListener('input', refreshSaved);
      paintRuler(c.ordem);
    }
    opinion.value = d.parecer || ''; opinion.disabled = isLocked;
    const state = byId('eval-state');
    state.textContent = { nao_iniciada: 'Não iniciada', rascunho: 'Rascunho', confirmada: 'Confirmada' }[d.estado];
    state.className = `chip ${{ nao_iniciada: 'chip--plain', rascunho: 'chip--warn', confirmada: 'chip--ok' }[d.estado]}`; state.hidden = false;
    const maxes = [...new Set(d.criterios.map(c => c.nota_maxima))];
    const decimals = casas() === 0 ? 'sem casas decimais' : `com até ${casas()} casa${casas() === 1 ? '' : 's'} decimal${casas() === 1 ? '' : 'is'}`;
    byId('eval-scale').textContent = `${d.criterios.length} critério${d.criterios.length === 1 ? '' : 's'} · ${maxes.length === 1 ? `notas de 0 a ${fmt(maxes[0])}` : 'nota máxima em cada critério'}, ${decimals}`;
    const formula = byId('eval-formula'); formula.replaceChildren();
    if (d.equacao_avaliador) {
      formula.append('O servidor calcula com a fórmula do modelo da banca (cN é a nota do critério N; pN, o peso dele):', node('code', d.equacao_avaliador));
    } else formula.textContent = 'O servidor calcula a sua nota com a fórmula do modelo da banca.';
    renderHeader();
    // A nota da resposta vale para as notas salvas; enquanto a tela não muda, não há o que recalcular.
    const saved = d.notas.map(n => ({ ordem: n.ordem, nota: n.nota }));
    lastKey = JSON.stringify(saved); lastResult = { completa: saved.length === d.criterios.length, faltam: Math.max(0, d.criterios.length - saved.length),
      nota_calculada: Number.isFinite(d.nota_calculada) ? d.nota_calculada : null, calculo_invalido: d.calculo_invalido === true };
    showScore(lastResult);
    savedSnapshot = snapshot();
    savedText = d.estado === 'rascunho' ? (savedText || 'Rascunho salvo.') : d.estado === 'nao_iniciada' ? 'Nada salvo ainda.' : '';
    refreshSaved();
    confirmBox.hidden = true; panel.hidden = false;
    for (const [ordem] of rows) showFieldError(ordem);
    updateButtons();
    scheduleCalc(true);
  }
  async function run(action, doneMessage) {
    if (busy || !current) return false;
    busy = true; saveButton.disabled = true; confirmButton.disabled = true; showError('');
    const generation = epoch;
    try {
      const data = await action();
      if (generation !== epoch) return false;
      if (!validState(data)) throw new Error('A resposta veio incompleta. Recarregue a página.');
      const at = new Date();
      savedText = `Rascunho salvo às ${String(at.getHours()).padStart(2, '0')}h${String(at.getMinutes()).padStart(2, '0')}.`;
      current = data; busy = false; render(); status.textContent = doneMessage;
      return true;
    } catch (failure) {
      if (generation === epoch) { status.textContent = ''; if (!error.textContent) showError(failure.name === 'AbortError' ? 'A operação demorou mais que o esperado.' : failure.message); }
      return false;
    } finally { busy = false; if (generation === epoch && current) updateButtons(); }
  }
  function save() {
    const notas = collect(), parecer = opinion.value.trim();
    return run(() => request('PUT', `/api/board/${boardId}/evaluation`,
      { id_requisicao: newRequestId(), versao_esperada: current.versao_controle, parecer: parecer || null, notas }), 'Rascunho salvo.');
  }
  form.addEventListener('submit', event => {
    event.preventDefault?.();
    if (!current || locked()) return;
    try { save(); } catch (failure) { showError(failure.message); }
  });

  // ── confirmação em diálogo (.scrim > .dialog): mostra o que o servidor guardou; Esc e clique no fundo voltam; Tab circula dentro ──
  let dialogOpener = null;
  function fillSummary() {
    const summary = byId('eval-confirm-summary'), grades = new Map(current.notas.map(n => [n.ordem, n]));
    summary.replaceChildren();
    for (const c of current.criterios) {
      const line = node('div');
      line.append(node('span', `${c.nome}${Number.isFinite(c.peso) ? ` · peso ${fmt(c.peso)}` : ''}`), node('span', grades.has(c.ordem) ? fmt(grades.get(c.ordem).nota) : '—'));
      summary.append(line);
    }
    const total = node('div');
    total.append(node('span', 'Sua nota'), node('span', Number.isFinite(current.nota_calculada) ? `${fmt(current.nota_calculada, true)} de ${fmt(current.nota_maxima)}` : '—'));
    summary.append(total);
  }
  function openConfirm() {
    dialogOpener = document.activeElement || null;
    fillSummary();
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
  confirmButton.addEventListener('click', async () => {
    if (!current || busy || locked()) return;
    let notas; try { notas = collect(); } catch (failure) { showError(failure.message); return; }
    if (notas.length !== current.criterios.length) { showError(messages.AVALIACAO_INCOMPLETA); return; }
    // O que se confirma é o que está salvo: se a tela mudou, salva antes e mostra no diálogo o que o servidor guardou.
    if (dirty() || current.estado !== 'rascunho') { if (!(await save()) || dirty()) return; }
    if (current.calculo_invalido) { showError(messages.AVALIACAO_CALCULO_INVALIDO); return; }
    openConfirm();
  });
  byId('eval-confirm-no').addEventListener('click', () => closeConfirm());
  byId('eval-confirm-yes').addEventListener('click', () => {
    closeConfirm(false);
    run(() => request('POST', `/api/board/${boardId}/evaluation/confirm`,
      { id_requisicao: newRequestId(), versao_esperada: current.versao_controle }), 'Avaliação confirmada.');
  });
  opinion.addEventListener('input', refreshSaved);

  // ── abas do celular: Documento / Sua avaliação (no computador as duas colunas aparecem juntas) ──
  const tabs = { documento: ['aba-documento', 'painel-documento'], avaliacao: ['aba-avaliacao', 'eval-form'] };
  function showTab(name, focus = false) {
    for (const [key, [tab, part]] of Object.entries(tabs)) {
      const on = key === name, t = byId(tab), p = byId(part);
      t.setAttribute?.('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
      if (on) p.removeAttribute?.('data-aba-oculta'); else p.setAttribute?.('data-aba-oculta', '');
      if (on && focus) t.focus?.();
    }
    // A coluna do documento estava oculta no celular: ao aparecer, a página volta a caber na largura.
    if (name === 'documento' && pdfViewer && byId('document-viewer').hidden === false) Promise.resolve(pdfViewer.fitWidth?.()).catch(() => {});
  }
  for (const [key, [tab]] of Object.entries(tabs)) {
    byId(tab).addEventListener('click', () => showTab(key));
    byId(tab).addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault?.(); showTab(key === 'documento' ? 'avaliacao' : 'documento', true);
    });
  }

  // ── documento: a versão congelada da banca, achada em Minhas bancas e aberta no leitor de PDF ──
  async function findBoard() {
    let cursor = null;
    for (let page = 0; page < 10; page++) {
      const data = await request('GET', `/api/board/mine?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (!Array.isArray(data?.bancas)) throw new Error('A lista de bancas veio incompleta.');
      const item = data.bancas.find(b => typeof b?.id_banca === 'string' && b.id_banca.toLowerCase() === boardId);
      if (item) {
        if (!POSITIONS[item.posicao]) throw new Error('A banca veio incompleta.');
        const released = ['leitura_liberada', 'avaliacao_liberada'].includes(item.estado_acesso) && uuid.test(item.id_versao || '') && typeof item.tema === 'string';
        return { position: item.posicao, theme: released ? item.tema : null, version: released ? item.id_versao.toLowerCase() : null };
      }
      if (!data.proximo_cursor || !uuid.test(data.proximo_cursor)) return null;
      cursor = data.proximo_cursor;
    }
    return null;
  }
  function documentMessage(text, retry = false) {
    byId('document-message').textContent = text; byId('document-open').hidden = !retry;
    byId('document-empty').hidden = false; byId('document-viewer').hidden = true;
  }
  async function openDocument() {
    if (documentBusy || !board?.version) return;
    if (!pdfViewer) { documentMessage('O leitor de documentos não carregou. Atualize a página.'); return; }
    documentBusy = true; const generation = epoch;
    documentMessage('Obtendo o documento autorizado…');
    try {
      const blob = await request('GET', `/api/board/${boardId}/versions/${board.version}/preview`, undefined, true);
      if (generation !== epoch) return;
      await pdfViewer.open(new Uint8Array(await blob.arrayBuffer()));
      if (generation !== epoch) { pdfViewer.clear(); return; }
      byId('document-empty').hidden = true; byId('document-viewer').hidden = false;
      await pdfViewer.fitWidth?.(); // ao lado da rubrica, a página cabe na largura da coluna
    } catch (failure) {
      if (generation === epoch && current) documentMessage(failure.name === 'AbortError' ? 'A entrega do documento demorou mais que o esperado.' : (failure.message || 'Não foi possível abrir o documento.'), true);
    } finally { documentBusy = false; }
  }
  async function downloadDocument() {
    if (documentBusy || !board?.version) return;
    documentBusy = true; const generation = epoch;
    try {
      const blob = await request('GET', `/api/board/${boardId}/versions/${board.version}/file`, undefined, true);
      if (generation !== epoch) return;
      const url = URL.createObjectURL(blob); downloadUrls.add(url);
      const link = node('a'); link.href = url; link.download = 'trabalho-banca.pdf'; document.body.append(link); link.click(); link.remove();
      setTimeout(() => { URL.revokeObjectURL(url); downloadUrls.delete(url); }, 30000);
    } catch (failure) {
      if (generation === epoch && current) byId('pdf-result').textContent = failure.message || 'Não foi possível baixar o documento.';
    } finally { documentBusy = false; }
  }
  byId('document-open').addEventListener('click', openDocument);
  byId('document-download').addEventListener('click', downloadDocument);

  window.addEventListener?.('pagehide', () => clearPrivate(''));
  window.addEventListener?.('beforeunload', event => { if (dirty()) { event.preventDefault?.(); event.returnValue = ''; } });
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
    pdfViewer = window.SgtcaPdfPreview?.({ root: byId('document-viewer'), canvas: byId('pdf-canvas'), previous: byId('pdf-previous'), next: byId('pdf-next'),
      indicator: byId('pdf-indicator'), zoomOut: byId('pdf-zoom-out'), zoomIn: byId('pdf-zoom-in'), fit: byId('pdf-fit'),
      query: byId('pdf-query'), search: byId('pdf-search'), result: byId('pdf-result') }) || null;
    const data = await request('GET', `/api/board/${boardId}/evaluation`);
    if (!validState(data)) throw new Error('A avaliação veio incompleta.');
    current = data; status.textContent = ''; render();
    // O documento é complemento: se não vier, a avaliação continua utilizável.
    const generation = epoch;
    try { board = await findBoard(); } catch (failure) { if (generation === epoch && current) documentMessage(failure.message || 'Não foi possível localizar o documento desta banca.'); return; }
    if (generation !== epoch || !current) return;
    renderHeader();
    if (!board?.version) { documentMessage('O documento desta banca não está disponível. Abra pela página Minhas bancas ou fale com a coordenação.'); return; }
    await openDocument();
  } catch (failure) { status.textContent = ''; if (!error.textContent) showError(failure.message); }
})();
