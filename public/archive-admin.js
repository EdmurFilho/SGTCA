'use strict';

(async function () {
  const $ = id => document.getElementById(id);
  const workspace = $('catalog-workspace');
  const form = $('catalog-form');
  const filterForm = $('catalog-filter');
  const list = $('catalog-list');
  const status = $('catalog-status');
  const error = $('catalog-error');
  const pagination = $('catalog-pagination');
  const batchFile = $('catalog-batch-file');
  const batchStatus = $('catalog-batch-status');
  const batchPreview = $('catalog-batch-preview');
  let batchItems = [];
  const filesPanel = $('catalog-files');
  const filesList = $('catalog-files-list');
  const filesStatus = $('catalog-files-status');
  const filesInput = $('catalog-files-input');
  let filesItem = null;
  let filesEditable = false;
  let client;
  let owner = null;
  let blocked = false;
  let busy = false;
  let generation = 0;
  let controller = null;
  let editingId = null;
  let page = 1;
  let totalPages = 1;
  let filters = { q: '', year: '', area: '', state: '', origin: '' };
  let actionItem = null, actionKind = null;

  // randomUUID só existe em contexto seguro; getRandomValues existe sempre.
  function newRequestId() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  function node(tag, value, className) {
    const result = document.createElement(tag);
    if (value !== undefined && value !== null) result.textContent = String(value);
    if (className) result.className = className;
    return result;
  }
  // Com o diálogo de ação aberto, o erro aparece dentro dele (o aviso da página fica atrás do fundo escurecido).
  function alert(message) {
    const dialogError = actionItem ? $('catalog-action-error') : null;
    if (dialogError) { error.textContent = ''; error.hidden = true; dialogError.textContent = message || ''; if (message) dialogError.focus?.(); return; }
    const staleDialogError = $('catalog-action-error'); if (staleDialogError) staleDialogError.textContent = '';
    error.textContent = message || '';
    error.hidden = !message;
    if (message) error.focus();
  }
  function controls() {
    for (const control of form.querySelectorAll('input, textarea, button')) control.disabled = busy || blocked;
    $('catalog-refresh').disabled = busy || blocked;
    for (const control of filterForm.querySelectorAll('input, button, select')) control.disabled = busy || blocked;
    $('catalog-action-go').disabled = busy || blocked; $('catalog-action-cancel').disabled = busy || blocked;
    $('catalog-new').disabled = busy || blocked;
    $('catalog-prev').disabled = busy || blocked || page <= 1;
    $('catalog-next').disabled = busy || blocked || page >= totalPages;
    batchFile.disabled = busy || blocked;
    $('catalog-batch-submit').disabled = busy || blocked || !batchItems.length;
    $('catalog-batch-clear').disabled = busy || blocked;
    filesInput.disabled = busy || blocked || !filesEditable;
    $('catalog-files-send').disabled = busy || blocked || !filesEditable;
    for (const b of filesList.querySelectorAll('button')) b.disabled = busy || blocked;
    workspace.setAttribute('aria-busy', String(busy));
  }
  function clearPrivate(message) {
    generation++;
    controller?.abort();
    blocked = true;
    owner = null;
    editingId = null;
    page = 1;
    totalPages = 1;
    filters = { q: '', year: '', area: '', state: '', origin: '' };
    filterForm.reset();
    list.replaceChildren();
    closeAction(false);
    form.reset();
    clearBatch();
    filesItem = null; filesEditable = false; filesPanel.hidden = true; filesList.replaceChildren();
    $('catalog-ready-list').replaceChildren(); $('catalog-ready-status').textContent = '';
    workspace.hidden = true;
    pagination.hidden = true;
    status.textContent = '';
    alert(message);
    controls();
  }
  function fail(message) { throw new Error(message); }
  async function request(path, options = {}) {
    if (blocked) fail('Acesso indisponível. Entre novamente.');
    const stamp = generation;
    const auth = await client.auth.getSession();
    const session = auth.data?.session;
    if (auth.error || !session?.access_token || !session?.user?.id || (owner && owner !== session.user.id)) {
      clearPrivate('Sua sessão mudou ou expirou. Entre novamente para catalogar trabalhos.');
      fail('Sessão indisponível');
    }
    owner = session.user.id;
    const token = session.access_token;
    const signalController = new AbortController();
    controller = signalController;
    const timeout = setTimeout(() => signalController.abort(), options.timeoutMs || 15000);
    try {
      const response = await fetch(path, {
        method: options.method || 'GET',
        headers: { Authorization: `Bearer ${token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
        body: options.raw !== undefined ? options.raw : options.body ? JSON.stringify(options.body) : undefined,
        cache: 'no-store',
        signal: signalController.signal
      });
      if (response.status === 401 || response.status === 403) {
        clearPrivate(response.status === 403 ? 'Sua conta não possui permissão para catalogar o acervo.' : 'Sua sessão expirou. Entre novamente.');
        fail('Acesso indisponível');
      }
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const known = { 409: 'Este registro mudou ou a referência de origem já está cadastrada. Atualize a lista antes de tentar novamente.', 400: 'Confira os campos informados e tente novamente.' };
        if (options.serverMessage && typeof payload?.error === 'string' && [400, 404, 409, 413, 415, 429].includes(response.status)) fail(payload.error);
        fail(known[response.status] || 'Não foi possível concluir a operação. Tente novamente.');
      }
      const current = await client.auth.getSession();
      if (stamp !== generation || current.error || current.data?.session?.user?.id !== owner || !current.data?.session?.access_token) {
        clearPrivate('Sua sessão mudou. Entre novamente para catalogar trabalhos.');
        fail('Sessão alterada');
      }
      if (!payload || !Object.hasOwn(payload, 'data')) fail('A resposta do catálogo está incompleta.');
      return payload.data;
    } finally {
      clearTimeout(timeout);
      if (controller === signalController) controller = null;
    }
  }
  function parseLines(value, separator, maximum) {
    const values = String(value || '').split(separator).map(item => item.trim()).filter(Boolean);
    if (values.length > maximum) fail(`Informe no máximo ${maximum} itens neste campo.`);
    return values;
  }
  const batchColumns = ['sourceReference', 'title', 'theme', 'abstract', 'keywords', 'year', 'area', 'authors', 'advisor'];
  function clearBatch() {
    batchItems = [];
    batchFile.value = '';
    batchPreview.replaceChildren();
    batchPreview.hidden = true;
    batchStatus.textContent = '';
    controls();
  }
  function csvRows(source) {
    const rows = [];
    let row = [], field = '', quoted = false, afterQuote = false;
    let line = 1, start = 1;
    const value = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
    for (let i = 0; i < value.length; i++) {
      const c = value[i];
      if (quoted) {
        if (c === '"' && value[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') { quoted = false; afterQuote = true; }
        else { field += c; if (c === '\n') line++; }
      } else if (afterQuote) {
        if (c === ',') { row.push(field); field = ''; afterQuote = false; }
        else if (c === '\n' || c === '\r') { row.push(field); rows.push({ values: row, line: start }); row = []; field = ''; afterQuote = false; if (c === '\r' && value[i + 1] === '\n') i++; line++; start = line; }
        else if (c !== ' ' && c !== '\t') fail(`CSV inválido na linha ${line}: texto depois de aspas.`);
      } else if (c === '"') {
        if (field.trim()) fail(`CSV inválido na linha ${line}: aspas fora do início da célula.`);
        field = ''; quoted = true;
      } else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') { row.push(field); rows.push({ values: row, line: start }); row = []; field = ''; if (c === '\r' && value[i + 1] === '\n') i++; line++; start = line; }
      else field += c;
    }
    if (quoted) fail(`CSV inválido na linha ${start}: aspas sem fechamento.`);
    if (field || row.length || afterQuote) { row.push(field); rows.push({ values: row, line: start }); }
    return rows.filter(entry => entry.values.some(cell => cell.trim()));
  }
  function batchRecord(values, line) {
    const raw = Object.fromEntries(batchColumns.map((key, index) => [key, values[index]?.trim() || '']));
    const problems = [];
    if (values.length !== batchColumns.length) problems.push('quantidade de colunas incorreta');
    for (const [key, max] of [['sourceReference', 160], ['title', 300], ['theme', 300]]) {
      if (raw[key].length < 3 || raw[key].length > max) problems.push(`${key} deve ter entre 3 e ${max} caracteres`);
    }
    if (raw.abstract && (raw.abstract.length < 10 || raw.abstract.length > 5000)) problems.push('resumo deve ter entre 10 e 5000 caracteres');
    if (raw.area && (raw.area.length < 2 || raw.area.length > 120)) problems.push('área deve ter entre 2 e 120 caracteres');
    if (raw.advisor.length > 180) problems.push('orientação excede 180 caracteres');
    const year = Number(raw.year);
    if (!/^\d{4}$/.test(raw.year) || !Number.isInteger(year) || year < 1900 || year > 2100) problems.push('ano deve estar entre 1900 e 2100');
    const keywords = raw.keywords.split('|').map(x => x.trim()).filter(Boolean);
    const authors = raw.authors.split('|').map(x => x.trim()).filter(Boolean);
    if (keywords.length > 20) problems.push('máximo de 20 palavras-chave');
    if (authors.length > 20) problems.push('máximo de 20 autores');
    if (keywords.some(x => x.length < 2 || x.length > 100)) problems.push('palavras-chave devem ter de 2 a 100 caracteres');
    if (authors.some(x => x.length < 2 || x.length > 180)) problems.push('nomes de autores devem ter de 2 a 180 caracteres');
    if (raw.advisor && raw.advisor.length < 2) problems.push('orientação deve ter ao menos 2 caracteres');
    return { line, problems, item: { sourceReference: raw.sourceReference, title: raw.title, theme: raw.theme, abstract: raw.abstract || null, keywords, year, area: raw.area || null, authors, advisor: raw.advisor || null } };
  }
  function renderBatch(rows) {
    batchPreview.replaceChildren();
    const intro = node('p', 'Cada linha será criada como rascunho privado. Se uma referência já existir ou qualquer item falhar, o lote inteiro será recusado.', 'muted');
    batchPreview.append(intro);
    const table = node('table', undefined, 'table table--flow');
    const head = node('thead');
    const headerRow = node('tr');
    for (const title of ['Linha', 'Referência', 'Título', 'Tema', 'Ano', 'Conferência']) headerRow.append(node('th', title));
    head.append(headerRow); table.append(head);
    const body = node('tbody');
    for (const row of rows) {
      const tr = node('tr');
      for (const value of [row.line, row.item.sourceReference, row.item.title, row.item.theme, row.item.year || '', row.problems.join('; ') || 'Pronto']) tr.append(node('td', value));
      if (row.problems.length) tr.className = 'batch-invalid';
      body.append(tr);
    }
    table.append(body); batchPreview.append(table); batchPreview.hidden = false;
  }
  batchFile.addEventListener('change', async () => {
    batchItems = []; batchPreview.replaceChildren(); batchPreview.hidden = true; batchStatus.textContent = ''; controls();
    if (blocked || busy || !batchFile.files?.length) return;
    const selected = batchFile.files[0];
    if (selected.size > 1024 * 1024) { batchStatus.textContent = 'CSV excede 1 MiB.'; return; }
    const stamp = generation;
    try {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer());
      if (blocked || stamp !== generation || batchFile.files[0] !== selected) return;
      const rows = csvRows(content);
      if (!rows.length || rows[0].values.join(',') !== batchColumns.join(',')) fail(`Cabeçalho obrigatório: ${batchColumns.join(', ')}.`);
      if (rows.length < 2 || rows.length > 21) fail('Informe de 1 a 20 trabalhos por CSV.');
      const parsed = rows.slice(1).map(row => batchRecord(row.values, row.line));
      const seen = new Set();
      for (const row of parsed) {
        const reference = row.item.sourceReference.toLocaleLowerCase('pt-BR');
        if (seen.has(reference)) row.problems.push('referência repetida neste CSV');
        seen.add(reference);
      }
      renderBatch(parsed);
      if (parsed.some(row => row.problems.length)) fail('Corrija as linhas indicadas e selecione o CSV novamente.');
      const items = parsed.map(row => row.item);
      if (new TextEncoder().encode(JSON.stringify({ items })).length > 30000) fail('Metadados excedem 30 KiB. Divida o CSV em lotes menores.');
      batchItems = items;
      batchStatus.textContent = `${items.length} ${items.length === 1 ? 'trabalho pronto' : 'trabalhos prontos'} para confirmação.`;
      controls();
    } catch (failure) { batchStatus.textContent = failure.message || 'Não foi possível ler o CSV UTF-8.'; }
  });
  $('catalog-batch-clear').addEventListener('click', clearBatch);
  $('catalog-batch-submit').addEventListener('click', async () => {
    if (blocked || busy || !batchItems.length) return;
    busy = true; controls(); alert(''); status.textContent = 'Criando rascunhos do lote…';
    try {
      const result = await request('/api/archive/administration/batch', { method: 'POST', body: { items: batchItems } });
      if (blocked) return;
      if (!result || !Array.isArray(result.created) || result.count !== batchItems.length || result.created.length !== batchItems.length) fail('Resposta incompleta. Confira o inventário antes de repetir.');
      const count = result.count;
      clearBatch();
      busy = false;
      await load(1);
      if (!blocked && error.hidden) status.textContent = `${count} rascunhos criados. Inventário atualizado.`;
    } catch (failure) {
      if (!blocked) {
        status.textContent = '';
        alert('Resultado do lote não confirmado. Confira o inventário e as referências antes de tentar novamente.');
        busy = false;
        await load(1);
      }
    } finally { busy = false; controls(); }
  });
  function formData() {
    const values = new FormData(form);
    const year = Number(values.get('year'));
    if (!Number.isInteger(year) || year < 1900 || year > 2100) fail('Informe um ano entre 1900 e 2100.');
    return {
      sourceReference: String(values.get('sourceReference') || '').trim(),
      title: String(values.get('title') || '').trim(),
      theme: String(values.get('theme') || '').trim(),
      abstract: String(values.get('abstract') || '').trim() || null,
      keywords: parseLines(values.get('keywords'), ',', 20),
      year,
      area: String(values.get('area') || '').trim() || null,
      authors: parseLines(values.get('authors'), /\r?\n/, 20),
      advisor: String(values.get('advisor') || '').trim() || null
    };
  }
  function showNew() {
    editingId = null;
    form.reset();
    if (form.elements.sourceReference) form.elements.sourceReference.readOnly = false;
    $('catalog-form-title').textContent = 'Novo trabalho histórico';
    $('catalog-save').textContent = 'Salvar rascunho';
    $('catalog-cancel').hidden = true;
    $('catalog-new').hidden = true;
  }
  function showEdit(item) {
    if (busy || blocked || !item?.id || !['rascunho', 'retirado'].includes(item.state)) return;
    editingId = item.id;
    for (const field of ['sourceReference', 'title', 'theme', 'abstract', 'year', 'area', 'advisor']) form.elements[field].value = item[field] ?? '';
    form.elements.keywords.value = Array.isArray(item.keywords) ? item.keywords.join(', ') : '';
    form.elements.authors.value = Array.isArray(item.authors) ? item.authors.join('\n') : '';
    if (form.elements.sourceReference) form.elements.sourceReference.readOnly = true;
    $('catalog-form-title').textContent = `${item.state === 'retirado' ? 'Editar trabalho retirado' : 'Editar rascunho'}${item.origin === 'sgtca' ? ' (TCA do sistema)' : ''}`;
    $('catalog-save').textContent = 'Salvar alterações';
    $('catalog-cancel').hidden = false;
    $('catalog-new').hidden = false;
    form.elements.title.focus();
  }

  // J04/A1: arquivo PDF do trabalho (envio privado; a inspeção decide se ele vira o arquivo do item).
  const fileStates = { recebendo: 'Recebendo', quarentena: 'Em inspeção', aprovado: 'Aprovado', reprovado: 'Reprovado na inspeção',
    falhou: 'Falha na inspeção', descartado: 'Descartado', expirado: 'Envio expirado', substituido: 'Substituído' };
  const fileReasons = { conteudo_ativo: 'o PDF contém conteúdo ativo (scripts ou ações automáticas)', malware: 'o antivírus encontrou ameaça',
    estrutura_invalida: 'a estrutura do PDF é inválida', hash_divergente: 'o arquivo gravado não confere com o enviado',
    tipo_invalido: 'o arquivo não é um PDF', limite_documento: 'o PDF excede os limites de páginas ou objetos' };
  function sizeText(bytes) { return bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`; }
  function renderFiles(data) {
    if (!data || !Array.isArray(data.arquivos) || !Number.isSafeInteger(data.limite_bytes)) fail('A resposta dos arquivos está incompleta.');
    filesList.replaceChildren();
    $('catalog-files-limit').textContent = `Somente PDF, até ${sizeText(data.limite_bytes)}. O arquivo passa por inspeção antes de ser vinculado.`;
    filesInput.dataset.limit = String(data.limite_bytes);
    for (const file of data.arquivos) {
      const row = node('li', undefined, 'file-row');
      row.append(node('strong', file.nome));
      const text = `${fileStates[file.estado] || file.estado} · ${sizeText(file.tamanho)}${file.atual ? ' · arquivo atual do trabalho' : ''}`;
      row.append(node('span', text, 'meta'));
      if (file.estado === 'reprovado' && fileReasons[file.motivo]) row.append(node('span', `Motivo: ${fileReasons[file.motivo]}.`, 'meta'));
      if (['recebendo', 'quarentena'].includes(file.estado)) {
        const discard = node('button', 'Descartar envio', 'btn btn--sm'); discard.type = 'button';
        discard.addEventListener('click', () => discardFile(file.id));
        row.append(discard);
      }
      filesList.append(row);
    }
    if (!data.arquivos.length) filesList.append(node('li', 'Nenhum arquivo enviado para este trabalho.', 'muted'));
    filesEditable = ['rascunho', 'publicado', 'retirado'].includes(data.estado_item);
    if (data.estado_item === 'publicado') $('catalog-files-limit').textContent += ' Trabalho publicado: um novo PDF aprovado substitui o atual no acervo; o antigo fica guardado.';
    controls();
  }
  async function openFiles(item) {
    if (busy || blocked || !item?.id) return;
    filesItem = item.id; filesPanel.hidden = false; filesStatus.textContent = 'Carregando arquivos…';
    $('catalog-files-title').textContent = `Arquivo PDF — ${item.title || 'Trabalho'}`;
    try { renderFiles(await request(`/api/archive/administration/${encodeURIComponent(item.id)}/files`)); filesStatus.textContent = ''; }
    catch (failure) { filesStatus.textContent = ''; if (!blocked) alert(failure.message); }
  }
  async function discardFile(fileId) {
    const reason = $('catalog-files-reason').value.trim();
    if (reason.length < 10) { alert('Informe no campo de motivo, com pelo menos 10 caracteres, por que o envio será descartado.'); return; }
    busy = true; controls();
    try {
      await request(`/api/archive/administration/${encodeURIComponent(filesItem)}/files/${encodeURIComponent(fileId)}/discard`,
        { method: 'POST', body: { motivo: reason }, serverMessage: true });
      $('catalog-files-reason').value = '';
      renderFiles(await request(`/api/archive/administration/${encodeURIComponent(filesItem)}/files`)); filesStatus.textContent = 'Envio descartado.';
    } catch (failure) { if (!blocked) alert(failure.message); }
    finally { busy = false; controls(); }
  }
  $('catalog-files-send').addEventListener('click', async () => {
    const file = filesInput.files?.[0];
    if (!filesItem || !file) { alert('Selecione um arquivo PDF.'); return; }
    const limit = Number(filesInput.dataset.limit || 0);
    if (!/\.pdf$/i.test(file.name) || (file.type && file.type !== 'application/pdf')) { alert('O acervo aceita somente PDF.'); return; }
    if (limit && file.size > limit) { alert(`O arquivo tem ${sizeText(file.size)} e o limite é ${sizeText(limit)}. Comprima o PDF e tente novamente.`); return; }
    busy = true; controls(); filesStatus.textContent = 'Enviando arquivo…';
    try {
      await request(`/api/archive/administration/${encodeURIComponent(filesItem)}/files`, { method: 'POST', raw: file, timeoutMs: 120000,
        serverMessage: true, headers: { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(file.name), 'Idempotency-Key': newRequestId() } });
      filesInput.value = '';
      renderFiles(await request(`/api/archive/administration/${encodeURIComponent(filesItem)}/files`));
      filesStatus.textContent = 'Arquivo recebido. Ele será inspecionado antes de ser vinculado ao trabalho.';
    } catch (failure) { filesStatus.textContent = ''; if (!blocked) alert(failure.message); }
    finally { busy = false; controls(); }
  });
  $('catalog-files-close').addEventListener('click', () => { filesItem = null; filesPanel.hidden = true; filesList.replaceChildren(); });
  const STATE_CHIP = { rascunho: 'chip--plain', publicado: 'chip--ok', retirado: 'chip--warn', excluido: 'chip--danger' };
  const STATES = { rascunho: 'Rascunho interno', publicado: 'Publicado', retirado: 'Retirado (fora do acervo)', excluido: 'Excluído de vez' };
  const ACTIONS = {
    publish: item => [item.state === 'retirado' ? 'Republicar no acervo' : 'Publicar no acervo',
      'O trabalho passa a aparecer no acervo para todos os usuários registrados. Marque se a autoria e a orientação podem aparecer e registre o fundamento (por exemplo, a autorização recebida).'],
    withdraw: () => ['Retirar do acervo', 'O trabalho some do acervo para todos, mas o registro e o PDF ficam guardados. Depois é possível editar e republicar.'],
    delete: () => ['Excluir de vez', 'O trabalho some para sempre e todos os PDFs dele serão apagados do armazenamento. Fica apenas o registro na auditoria. Não tem volta.'],
  };
  // 126: motivo de a avaliação não poder ser exibida (regra da 064: no mínimo duas avaliações confirmadas e nota final).
  const NO_EVALUATION = {
    um_avaliador: 'Só uma pessoa da banca avaliou este trabalho. A nota final seria a nota individual dela, por isso a avaliação não pode ser exibida. O trabalho pode ser publicado sem ela.',
    sem_avaliacao: 'Este trabalho não tem uma avaliação de banca completa no sistema para exibir. O trabalho pode ser publicado sem ela.',
  };
  // Diálogo de ação (.scrim > .dialog, o id fica no .scrim): Esc e clique no fundo cancelam (menos durante uma operação);
  // Tab circula dentro; ao fechar, o foco volta para o botão que abriu.
  let dialogOpener = null;
  function closeAction(restoreFocus = true) {
    actionItem = null; actionKind = null;
    const panel = $('catalog-action'); if (panel) panel.hidden = true;
    const dialogError = $('catalog-action-error'); if (dialogError) dialogError.textContent = '';
    const opener = dialogOpener; dialogOpener = null;
    if (restoreFocus && opener && opener.isConnected !== false) opener.focus?.();
  }
  const actionDialog = $('catalog-action');
  actionDialog.addEventListener('click', event => { if (event.target === actionDialog && !busy) closeAction(); });
  actionDialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault?.(); if (!busy) closeAction(); return; }
    if (event.key !== 'Tab') return;
    const list = [...(actionDialog.querySelectorAll?.('button, input, select, textarea, a[href]') || [])].filter(item => !item.disabled && !item.hidden && item.offsetParent !== null);
    if (!list.length) return;
    const first = list[0], last = list[list.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault?.(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault?.(); first.focus(); }
  });
  function openAction(item, kind) {
    if (busy || blocked || !item?.id || !ACTIONS[kind]) return;
    dialogOpener = document.activeElement || null;
    actionItem = item; actionKind = kind;
    const [title, text] = ACTIONS[kind](item);
    const dialogError = $('catalog-action-error'); if (dialogError) dialogError.textContent = '';
    $('catalog-action-title').textContent = `${title} — ${item.title || 'Trabalho'}`;
    $('catalog-action-text').textContent = text;
    $('catalog-action-publish').hidden = kind !== 'publish';
    $('catalog-action-authors').checked = kind === 'publish' && Boolean(item.showAuthors);
    $('catalog-action-advisor').checked = kind === 'publish' && Boolean(item.showAdvisor);
    $('catalog-action-authors').disabled = !(Array.isArray(item.authors) && item.authors.length);
    $('catalog-action-advisor').disabled = !item.advisor;
    // 064: só TCAs do sistema têm avaliação; marcado por padrão na primeira publicação.
    const sys = item.origin === 'sgtca';
    $('catalog-action-evaluation-label').hidden = !sys;
    const why = sys && Object.hasOwn(NO_EVALUATION, item.evaluationStatus) ? NO_EVALUATION[item.evaluationStatus] : '';
    $('catalog-action-evaluation').disabled = Boolean(why);
    $('catalog-action-evaluation-why').textContent = why; $('catalog-action-evaluation-why').hidden = !why;
    $('catalog-action-evaluation').checked = kind === 'publish' && sys && !why && (item.publishedAt ? Boolean(item.showEvaluation) : true);
    $('catalog-action-confirm-label').hidden = kind !== 'delete';
    $('catalog-action-confirm').value = ''; $('catalog-action-reason').value = '';
    $('catalog-action-go').textContent = title;
    $('catalog-action-go').className = kind === 'delete' ? 'btn btn--danger' : 'btn btn--primary';
    $('catalog-action').hidden = false;
    $('catalog-action-reason').focus?.();
  }
  $('catalog-action-cancel').addEventListener('click', closeAction);
  $('catalog-action-go').addEventListener('click', async () => {
    if (busy || blocked || !actionItem) return;
    const reason = $('catalog-action-reason').value.trim();
    if (reason.length < 10) { alert('Informe o motivo com pelo menos 10 caracteres.'); return; }
    let body;
    if (actionKind === 'publish') body = { showAuthors: $('catalog-action-authors').checked, showAdvisor: $('catalog-action-advisor').checked,
      showEvaluation: actionItem?.origin === 'sgtca' && $('catalog-action-evaluation').checked, reason };
    else if (actionKind === 'withdraw') body = { reason };
    else {
      if ($('catalog-action-confirm').value !== 'EXCLUIR') { alert('Para excluir de vez, digite EXCLUIR no campo de confirmação.'); return; }
      body = { reason, confirmation: 'EXCLUIR' };
    }
    const done = { publish: 'Trabalho publicado no acervo.', withdraw: 'Trabalho retirado do acervo.', delete: 'Trabalho excluído de vez. Os PDFs serão apagados pela limpeza do armazenamento.' }[actionKind];
    busy = true; controls(); alert('');
    try {
      await request(`/api/archive/administration/${encodeURIComponent(actionItem.id)}/${actionKind}`, { method: 'POST', body, serverMessage: true });
      closeAction(); busy = false; await load(page);
      if (!blocked && error.hidden) status.textContent = done;
    } catch (failure) { if (!blocked) alert(failure.message); }
    finally { busy = false; controls(); }
  });
  const CONSENT = { autoriza: 'autoriza', nao_autoriza: 'não autoriza', revoga: 'revogou', pendente: 'pendente' };
  // 062: prontos para o acervo e cópia da versão final (o servidor confere tudo; aqui só texto e ações).
  function renderReady(data) {
    if (!data || !Array.isArray(data.items)) fail('A resposta dos prontos para o acervo está incompleta.');
    const box = $('catalog-ready-list'); box.replaceChildren();
    for (const r of data.items) {
      const row = node('li', undefined, 'list__item');
      const main = node('div', undefined, 'list__main');
      main.append(node('strong', r.title || 'Trabalho sem título'));
      main.append(node('small', [r.student, r.advisor ? `orientação: ${r.advisor}` : null, r.year, r.finalVersion ? `versão final ${r.finalVersion}` : null].filter(Boolean).join(' · '), 'meta'));
      row.append(main);
      const b = node('button', 'Preparar para o acervo', 'btn btn--sm'); b.type = 'button';
      b.addEventListener('click', () => prepare(r));
      row.append(b); box.append(row);
    }
    const total = Number.isInteger(data.total) ? data.total : data.items.length;
    $('catalog-ready-status').textContent = total ? `${total} ${total === 1 ? 'TCA pronto' : 'TCAs prontos'} para preparar${total > data.items.length ? ` (mostrando ${data.items.length})` : ''}.` : 'Nenhum TCA pronto para o acervo no momento.';
  }
  async function loadReady() {
    try { renderReady(await request('/api/archive/administration/ready?page=1')); }
    catch (failure) { if (!blocked) $('catalog-ready-status').textContent = 'Não foi possível carregar os prontos para o acervo.'; }
  }
  async function prepare(r) {
    if (busy || blocked || !r?.projectId) return;
    busy = true; controls(); alert('');
    try {
      await request(`/api/archive/administration/ready/${encodeURIComponent(r.projectId)}/prepare`, { method: 'POST', serverMessage: true });
      busy = false; await load(1); await loadReady();
      if (!blocked && error.hidden) status.textContent = 'Registro criado como rascunho. Agora copie a versão final e complete os dados.';
    } catch (failure) { if (!blocked) alert(failure.message); }
    finally { busy = false; controls(); }
  }
  async function copyFinal(item) {
    if (busy || blocked || !item?.id) return;
    busy = true; controls(); alert(''); status.textContent = 'Copiando a versão final…';
    try {
      await request(`/api/archive/administration/${encodeURIComponent(item.id)}/files/copy-final`, { method: 'POST', body: { id_requisicao: newRequestId() }, serverMessage: true, timeoutMs: 120000 });
      busy = false; await load(page);
      if (!blocked && error.hidden) status.textContent = 'Versão final copiada. Ela será inspecionada antes de ser vinculada ao trabalho.';
    } catch (failure) { status.textContent = ''; if (!blocked) alert(failure.message); }
    finally { busy = false; controls(); }
  }
  function render(data) {
    if (!data || !Array.isArray(data.items) || !Number.isInteger(data.page) || !Number.isInteger(data.totalPages)) fail('A resposta do catálogo está incompleta.');
    list.replaceChildren();
    page = data.page;
    totalPages = Math.max(1, data.totalPages);
    for (const item of data.items) {
      const card = node('article', undefined, 'card card__body record');
      card.append(node('h3', item.title || 'Trabalho sem título'));
      card.append(node('p', [item.year, item.area, item.theme].filter(Boolean).join(' · '), 'meta'));
      const situation = node('p', undefined, 'row row--wrap');
      situation.append(node('span', STATES[item.state] || item.state, `chip ${STATE_CHIP[item.state] || 'chip--plain'}`), node('span', item.hasFile ? 'PDF aprovado' : 'sem PDF aprovado', 'meta'));
      card.append(situation);
      if (item.state === 'retirado' && item.withdrawReason) card.append(node('p', `Retirado: ${item.withdrawReason}`, 'meta'));
      if (item.origin === 'sgtca') {
        card.append(node('p', `TCA do sistema · autorização do aluno: ${CONSENT[item.consent] || 'pendente'}`, 'meta'));
        const due = item.withdrawalRequestedFor ? new Date(item.withdrawalRequestedFor) : null;
        if (due && Number.isFinite(due.getTime())) card.append(node('p', `O autor pediu a retirada: vale a partir de ${due.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}, se não for cancelada.`, 'meta'));
      } else if (item.sourceReference) card.append(node('p', `Referência de origem: ${item.sourceReference}`, 'meta'));
      const actions = node('div', undefined, 'row row--wrap record__acts');
      const button = (label, fn, cls = 'btn btn--sm') => { const b = node('button', label, cls); b.type = 'button'; b.addEventListener('click', fn); actions.append(b); };
      if (['rascunho', 'retirado'].includes(item.state)) button(item.state === 'rascunho' ? 'Editar rascunho' : 'Editar', () => showEdit(item));
      if (item.state !== 'excluido') button(item.state === 'publicado' ? 'Substituir PDF' : 'Arquivo PDF', () => openFiles(item));
      if (item.origin === 'sgtca' && item.state !== 'excluido') button('Copiar versão final', () => copyFinal(item));
      if (item.state === 'rascunho') button('Publicar', () => openAction(item, 'publish'));
      if (item.state === 'retirado') button('Republicar', () => openAction(item, 'publish'));
      if (item.state === 'publicado') button('Retirar do acervo', () => openAction(item, 'withdraw'));
      if (item.state !== 'excluido') button('Excluir de vez', () => openAction(item, 'delete'), 'btn btn--sm btn--danger-soft');
      if (actions.children.length) card.append(actions);
      list.append(card);
    }
    if (!data.items.length) {
      const mark = node('div', undefined, 'empty__mark'); mark.append(node('i'), node('i'), node('i'));
      const empty = node('div', undefined, 'empty card');
      empty.append(mark, node('h3', 'Nenhum trabalho por aqui'), node('p', Object.values(filters).some(Boolean) ? 'Nenhum trabalho corresponde aos filtros informados.' : 'Nenhum trabalho cadastrado nesta página.'));
      list.append(empty);
    }
    const count = Number.isInteger(data.total) ? data.total : data.items.length;
    status.textContent = `${count} ${count === 1 ? 'registro encontrado' : 'registros encontrados'} no inventário privado.`;
    pagination.hidden = totalPages <= 1;
    $('catalog-page').textContent = `Página ${page} de ${totalPages}`;
    controls();
  }
  async function load(targetPage) {
    if (blocked || busy) return;
    busy = true;
    controls();
    alert('');
    status.textContent = 'Carregando inventário…';
    try {
      const params = new URLSearchParams({ page: String(targetPage) });
      for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
      const data = await request(`/api/archive/administration?${params}`);
      if (blocked) return;
      render(data);
      workspace.hidden = false;
    } catch (failure) {
      if (!blocked) { status.textContent = ''; alert(failure.name === 'AbortError' ? 'A consulta demorou mais que o esperado. Tente novamente.' : failure.message); }
    } finally { busy = false; controls(); }
  }
  filterForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || blocked || !filterForm.reportValidity()) return;
    const values = new FormData(filterForm);
    const q = String(values.get('q') || '').trim();
    const year = String(values.get('year') || '').trim();
    const area = String(values.get('area') || '').trim();
    if (q.length > 120 || area.length > 80 || (year && (!/^\d{4}$/.test(year) || Number(year) < 1900 || Number(year) > 2100))) {
      alert('Confira os filtros informados.');
      return;
    }
    const state = String(values.get('state') || '');
    const origin = String(values.get('origin') || '');
    filters = { q, year, area, state, origin };
    load(1);
  });
  $('catalog-filter-clear').addEventListener('click', () => {
    if (busy || blocked) return;
    filterForm.reset();
    filters = { q: '', year: '', area: '', state: '', origin: '' };
    load(1);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || blocked || !form.reportValidity()) return;
    let body;
    try { body = formData(); } catch (failure) { alert(failure.message); return; }
    busy = true;
    controls();
    alert('');
    status.textContent = 'Salvando rascunho…';
    const wasEditing = Boolean(editingId);
    try {
      await request(wasEditing ? `/api/archive/administration/${encodeURIComponent(editingId)}` : '/api/archive/administration', { method: wasEditing ? 'PATCH' : 'POST', body });
      if (blocked) return;
      showNew();
      busy = false;
      await load(wasEditing ? page : 1);
      if (!blocked && error.hidden) status.textContent = wasEditing ? 'Alterações salvas no rascunho interno. Inventário atualizado.' : 'Rascunho interno cadastrado. Inventário atualizado.';
    } catch (failure) {
      if (!blocked) { status.textContent = ''; alert(failure.name === 'AbortError' ? 'O salvamento demorou mais que o esperado. Atualize o inventário antes de repetir.' : failure.message); }
    } finally { busy = false; controls(); }
  });
  $('catalog-refresh').addEventListener('click', () => load(page));
  $('catalog-prev').addEventListener('click', () => { if (page > 1) load(page - 1); });
  $('catalog-next').addEventListener('click', () => { if (page < totalPages) load(page + 1); });
  $('catalog-new').addEventListener('click', showNew);
  $('catalog-cancel').addEventListener('click', showNew);
  try {
    // Dentro da moldura: cliente, sessão, menu da conta e Sair são da <metis-shell> (window.metis). Quem decide o acesso é o servidor.
    if (!window.metis) fail('Não foi possível iniciar a catalogação. Atualize para tentar de novo.');
    let ready = null;
    try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; return; } // a moldura mostra "sem acesso": não chama a API à toa
    client = window.metis.cliente;
    if (!client) fail('Não foi possível iniciar a catalogação. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, session) => {
      if (owner && (!session?.user?.id || session.user.id !== owner || event === 'SIGNED_OUT')) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.');
    });
    await load(1);
    if (!blocked) await loadReady();
  } catch (failure) { if (!blocked) { status.textContent = ''; alert(failure.message); } }
})();
