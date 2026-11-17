'use strict';
(function () {
  const byId = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const element = (tag, value, className) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; if (className) node.className = className; return node; };
  const errorMessage = (payload, status) => status === 409 ? 'A banca mudou ou a ação não atende às regras atuais. Atualize a lista e confira o projeto.' : payload?.error || 'Não foi possível concluir a operação.';

  window.SgtcaBoardAdmin = { async start(client) {
    const error = byId('board-error'), status = byId('board-status');
    const list = byId('project-list'), workspace = byId('board-workspace');
    const prepareForm = byId('prepare-form'), releaseForm = byId('release-form');
    const rubricForm = byId('rubric-form'), publishForm = byId('rubric-publish-form');
    const scheduleForm = byId('schedule-form');
    let schedule = null;
    function clearSchedule() { schedule = null; scheduleForm.reset(); scheduleForm.hidden = true; byId('schedule-section').hidden = true; byId('schedule-status').textContent = ''; }
    const controls = [byId('projects-refresh'), byId('projects-more'), byId('candidates-more'), byId('board-refresh'), ...prepareForm.querySelectorAll('input,select,button'), ...releaseForm.querySelectorAll('input,select,textarea,button')];
    let owner = null, blocked = false, busy = false, selected = null, sessionEpoch = 0;
    let projects = [], projectCursor = null, candidates = [], candidateCursor = null, rubric = null, rubricDirty = false;
    function setBusy(value) { busy = value; for (const control of [...controls, byId('rubric-add'), ...rubricForm.querySelectorAll('input,textarea,button'), ...publishForm.querySelectorAll('input,textarea,button'), ...byId('model-apply-form').querySelectorAll('select,textarea,button'), ...scheduleForm.querySelectorAll('input,select,textarea,button')]) control.disabled = blocked || value; byId('projects-panel').setAttribute('aria-busy', String(value)); }
    function clearPrivate(message) {
      sessionEpoch++; blocked = true; clearSchedule();
      for (const form of [prepareForm,releaseForm,rubricForm,publishForm]) form.reset();
      prepareForm.elements.specialist.replaceChildren(); prepareForm.elements.third.replaceChildren();
      for (const id of ['selected-title','selected-meta','board-next-step','rubric-status','candidate-status']) byId(id).textContent = '';
      selected = null; rubric = null; rubricDirty = false; projects = []; candidates = []; projectCursor = null; candidateCursor = null;
      list.replaceChildren(); byId('rubric-criteria').replaceChildren();
      for (const node of [rubricForm,publishForm,prepareForm,releaseForm,byId('rubric-section'),byId('evaluation-window'),workspace,byId('model-apply-form')]) node.hidden = true;
      if (byId('result-link-box')) byId('result-link-box').hidden = true;
      error.textContent = message; status.textContent = ''; setBusy(false); error.focus?.();
    }
    async function request(path, options = {}) {
      const epoch = sessionEpoch;
      if (blocked) throw Object.assign(new Error(error.textContent), { handled: true });
      const auth = await client.auth.getSession(), session = auth.data?.session;
      if (blocked || epoch !== sessionEpoch || auth.error || !session?.access_token || !session.user?.id || (owner && owner !== session.user.id)) {
        clearPrivate('Sua sessão mudou ou expirou. Entre novamente.'); throw Object.assign(new Error(error.textContent), { handled: true });
      }
      owner = session.user.id;
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(path, { method: options.method || 'GET', headers: { Authorization: `Bearer ${session.access_token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, body: options.body ? JSON.stringify(options.body) : undefined, cache: 'no-store', signal: controller.signal });
        const payload = await response.json().catch(() => ({}));
        if (blocked || epoch !== sessionEpoch) throw Object.assign(new Error(error.textContent), { handled: true });
        if (response.status === 401) { await client.auth.signOut?.(); clearPrivate('Sua sessão expirou. Entre novamente.'); throw Object.assign(new Error(error.textContent), { handled: true }); }
        if (response.status === 403) { clearPrivate('Sua conta não possui acesso à coordenação desta banca.'); throw Object.assign(new Error(error.textContent), { handled: true }); }
        if (!response.ok) throw Object.assign(new Error(errorMessage(payload, response.status)), { status: response.status });
        const current = await client.auth.getSession();
        if (blocked || epoch !== sessionEpoch || current.error || current.data?.session?.user?.id !== owner) { clearPrivate('Sua sessão mudou. Entre novamente.'); throw Object.assign(new Error(error.textContent), { handled: true }); }
        return payload.data;
      } catch (failure) {
        if (blocked || epoch !== sessionEpoch) throw Object.assign(new Error(error.textContent), { handled: true });
        throw failure;
      } finally { clearTimeout(timer); }
    }
    function renderProjects() {
      list.replaceChildren();
      for (const project of projects) {
        const card = element('article', undefined, 'card card--item');
        card.append(element('p', project.estado_projeto || 'Estado indisponível', 'muted'), element('h3', project.tema === null ? 'Tema pendente' : project.tema), element('p', `Aluno: ${project.aluno_nome}`, 'muted'), element('p', `Orientador: ${project.orientador_nome}`, 'muted'));
        const button = element('button', project.id_banca ? 'Gerenciar banca' : 'Preparar banca', 'btn btn--sm'); button.type = 'button'; button.addEventListener('click', () => openProject(project)); card.append(button); list.append(card);
      }
      if (!projects.length) list.append(element('p', 'Nenhum projeto administrável foi liberado para sua conta.', 'muted'));
      byId('projects-more').hidden = !projectCursor;
      status.textContent = `${projects.length} projeto${projects.length === 1 ? '' : 's'} carregado${projects.length === 1 ? '' : 's'}.`;
    }
    async function loadProjects(more = false) {
      if (busy || blocked) return;
      setBusy(true); error.textContent = '';
      try {
        const cursor = more ? projectCursor : null;
        const data = await request(`/api/board/projects?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        if (!Array.isArray(data?.projetos) || (data.proximo_cursor !== null && !uuid.test(data.proximo_cursor))) throw new Error('A lista de projetos está incompleta.');
        if (!more) projects = [];
        const known = new Set(projects.map(item => item.id_projeto));
        for (const item of data.projetos) if (uuid.test(item.id_projeto) && !known.has(item.id_projeto)) { projects.push(item); known.add(item.id_projeto); }
        projectCursor = data.proximo_cursor;
        renderProjects();
      } catch (failure) { if (!failure.handled) { error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    }
    function fillCandidateOptions() {
      for (const field of [prepareForm.elements.specialist, prepareForm.elements.third]) {
        const previous = field.value; field.replaceChildren(); const placeholder = element('option', 'Selecione uma pessoa'); placeholder.value = ''; field.append(placeholder);
        for (const person of candidates) { const option = element('option', person.nome); option.value = person.id_usuario; field.append(option); }
        field.value = candidates.some(person => person.id_usuario === previous) ? previous : '';
      }
      byId('candidate-status').textContent = `${candidates.length} pessoa${candidates.length === 1 ? '' : 's'} carregada${candidates.length === 1 ? '' : 's'}. O servidor confirma as funções e os vínculos na preparação.`;
      byId('candidates-more').hidden = !candidateCursor;
    }
    async function loadCandidates(more = false) {
      if (busy || blocked || !selected || selected.id_banca) return;
      setBusy(true); error.textContent = '';
      try {
        const cursor = more ? candidateCursor : null;
        const data = await request(`/api/board/projects/${encodeURIComponent(selected.id_projeto)}/candidates?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        if (!Array.isArray(data?.candidatos) || (data.proximo_cursor !== null && !uuid.test(data.proximo_cursor))) throw new Error('A lista de pessoas está incompleta.');
        if (!more) candidates = [];
        const known = new Set(candidates.map(item => item.id_usuario));
        for (const item of data.candidatos) if (uuid.test(item.id_usuario) && !known.has(item.id_usuario)) { candidates.push(item); known.add(item.id_usuario); }
        candidateCursor = data.proximo_cursor;
        fillCandidateOptions();
      } catch (failure) { if (!failure.handled) { error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    }
    function rubricField(label, value, type, maxLength) {
      const wrapper = element('label', undefined, 'field'), field = document.createElement(type === 'textarea' ? 'textarea' : 'input');
      wrapper.append(element('span', label, 'label')); field.className = type === 'textarea' ? 'textarea' : 'input';
      if (type !== 'textarea') field.type = type;
      field.value = value == null ? '' : String(value);
      if (maxLength) field.maxLength = maxLength;
      field.addEventListener('input', () => { rubricDirty = true; publishForm.hidden = true; });
      wrapper.append(field); return { wrapper, field };
    }
    function addCriterion(item = {}, viewing = false) {
      const rows = byId('rubric-criteria');
      if (rows.children.length >= 20 || (rubric?.estado === 'publicada' && !viewing)) return;
      const row = element('div', undefined, 'crit-row');
      const name = rubricField('Nome do critério', item.nome, 'text', 160);
      const description = rubricField('Descrição', item.descricao, 'textarea', 1000);
      const weight = rubricField('Peso', item.peso, 'number'); weight.field.step = '0.0001'; weight.field.min = '0.0001';
      const remove = element('button', 'Remover critério', 'btn btn--sm btn--danger-soft'); remove.type = 'button';
      remove.addEventListener('click', () => { if (busy || blocked) return; rows.removeChild(row); rubricDirty = true; publishForm.hidden = true; });
      if (viewing && rubric?.estado === 'publicada') { name.field.readOnly = true; description.field.readOnly = true; weight.field.readOnly = true; remove.hidden = true; }
      row.append(name.wrapper, description.wrapper, weight.wrapper, remove);
      row.criterionFields = { name: name.field, description: description.field, weight: weight.field };
      rows.append(row);
      rubricDirty = true; publishForm.hidden = true;
    }
    function renderRubric(data) {
      if (data?.id_banca !== selected?.id_banca || !Number.isSafeInteger(data.versao) || data.versao < 0
          || !['ausente', 'rascunho', 'publicada'].includes(data.estado) || !Array.isArray(data.criterios)
          || !Number.isSafeInteger(data.quantidade_criterios) || data.quantidade_criterios !== data.criterios.length
          || typeof data.peso_total !== 'number' || !Number.isFinite(data.peso_total)) throw new Error('A resposta da rubrica está incompleta.');
      rubric = { versao: data.versao, estado: data.estado }; rubricDirty = false;
      byId('rubric-criteria').replaceChildren();
      for (const item of data.criterios) addCriterion(item, true);
      rubricDirty = false;
      const published = data.estado === 'publicada';
      rubricForm.hidden = published; publishForm.hidden = published || data.estado !== 'rascunho' || selected?.estado_banca !== 'enviada';
      byId('rubric-status').textContent = published ? `Rubrica publicada (versão ${data.versao}); ${data.quantidade_criterios} critérios, peso total ${data.peso_total}.` : data.estado === 'rascunho' ? `Rascunho versão ${data.versao}; ${data.quantidade_criterios} critérios, peso total ${data.peso_total}.` : 'Nenhuma rubrica salva. Adicione critérios para iniciar um rascunho.';
      byId('rubric-add').hidden = published;
    }
    // Modelo de avaliação: a banca recebe uma cópia; vale enquanto a rubrica estiver em rascunho.
    const modelForm = byId('model-apply-form');
    async function loadModels() {
      modelForm.hidden = true; byId('model-apply-status').textContent = '';
      if (!selected?.id_banca || rubric?.estado === 'publicada') return;
      const boardId = selected.id_banca;
      let models;
      try { models = await request('/api/board/evaluation-models'); } catch { return; }
      if (selected?.id_banca !== boardId || !Array.isArray(models)) return;
      const select = modelForm.elements.model; select.replaceChildren();
      for (const m of models) { const o = document.createElement('option'); o.value = m.id; o.textContent = `${m.nome} (v${m.versao}, ${m.criterios.length} critérios, nota máxima ${m.nota_maxima})`; select.append(o); }
      modelForm.hidden = models.length === 0;
    }
    modelForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || blocked || !selected?.id_banca) return;
      const boardId = selected.id_banca, reason = modelForm.elements.reason.value.trim(), modelId = modelForm.elements.model.value;
      if (reason.length < 10) { byId('model-apply-status').textContent = 'Informe o motivo (pelo menos 10 caracteres).'; return; }
      setBusy(true);
      try {
        await request(`/api/board/${encodeURIComponent(boardId)}/evaluation-model`, { method: 'POST',
          body: { id_modelo: modelId, versao_rubrica_esperada: rubric?.versao ?? 0, motivo: reason } });
        modelForm.reset();
        if (selected?.id_banca === boardId) { setBusy(false); await loadRubric(); byId('model-apply-status').textContent = 'Modelo aplicado. Confira os critérios e publique a rubrica.'; }
      } catch (failure) { if (!failure.handled) byId('model-apply-status').textContent = failure.message; }
      finally { setBusy(false); }
    });
    function showResultLink() {
      const box = byId('result-link-box'); if (!box) return;
      box.hidden = !selected?.id_banca;
      if (selected?.id_banca) byId('result-link').href = `/board-result?banca=${encodeURIComponent(selected.id_banca)}`;
    }
    async function loadRubric() {
      if (!selected?.id_banca || blocked) return;
      const boardId = selected.id_banca; rubric = null; rubricDirty = false;
      byId('rubric-section').hidden = false; rubricForm.hidden = true; publishForm.hidden = true;
      byId('rubric-status').textContent = 'Consultando a rubrica…';
      setBusy(true);
      try {
        const data = await request(`/api/board/${encodeURIComponent(boardId)}/rubric`);
        if (selected?.id_banca === boardId) { renderRubric(data); showResultLink(); }
        if (selected?.id_banca === boardId) { setBusy(false); await loadModels(); }
      } catch (failure) { if (!failure.handled) { byId('rubric-status').textContent = 'Não foi possível consultar a rubrica. Atualize os projetos para tentar novamente.'; error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    }
    function localDate(value) {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
      const date = new Date(value);
      if (!Number.isFinite(date.getTime()) || localInput(date) !== value) return null;
      return date;
    }
    function localInput(date) {
      const pad = value => String(value).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }
    function renderSchedule(data) {
      if (data?.id_banca !== selected?.id_banca || !Number.isSafeInteger(data.versao) || data.versao < 0) throw new Error('A resposta da agenda está incompleta.');
      const absent = data.versao === 0;
      const start = new Date(data.inicio), end = new Date(data.fim);
      if (absent ? [data.inicio, data.fim, data.local, data.formato].some(value => value !== null)
        : typeof data.inicio !== 'string' || typeof data.fim !== 'string' || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end || typeof data.local !== 'string' || !data.local.trim() || data.local.length > 300 || !['presencial', 'remoto', 'hibrido'].includes(data.formato)) throw new Error('A resposta da agenda está incompleta.');
      schedule = { versao: data.versao };
      scheduleForm.reset(); scheduleForm.hidden = false;
      if (!absent) { scheduleForm.elements.startsAt.value = localInput(start); scheduleForm.elements.endsAt.value = localInput(end); scheduleForm.elements.location.value = data.local; scheduleForm.elements.format.value = data.formato; }
      byId('schedule-status').textContent = absent ? 'Nenhuma apresentação agendada.' : `Agenda versão ${data.versao}: ${start.toLocaleString('pt-BR')} até ${end.toLocaleString('pt-BR')} · ${data.local} · ${data.formato}.`;
    }
    async function loadSchedule() {
      if (!selected?.id_banca || blocked) return;
      const boardId = selected.id_banca; schedule = null;
      byId('schedule-section').hidden = false; scheduleForm.hidden = true;
      byId('schedule-status').textContent = 'Consultando a agenda…'; setBusy(true);
      try { const data = await request(`/api/board/${encodeURIComponent(boardId)}/schedule`); if (selected?.id_banca === boardId) renderSchedule(data); }
      catch (failure) { if (!failure.handled) { byId('schedule-status').textContent = 'Agenda indisponível. Atualize os projetos para tentar novamente.'; error.textContent = failure.message; } }
      finally { setBusy(false); }
    }
    scheduleForm.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || blocked || !selected?.id_banca || !schedule) return;
      const start = localDate(scheduleForm.elements.startsAt.value), end = localDate(scheduleForm.elements.endsAt.value);
      const location = scheduleForm.elements.location.value.trim(), format = scheduleForm.elements.format.value, reason = scheduleForm.elements.reason.value.trim();
      if (!start || !end || start >= end || !location || location.length > 300 || !['presencial', 'remoto', 'hibrido'].includes(format) || reason.length < 10 || reason.length > 1000 || !scheduleForm.elements.confirm.checked) { error.textContent = 'Confira horários válidos, local, formato, justificativa e confirmação da agenda.'; error.focus?.(); return; }
      const expected = schedule.versao, boardId = selected.id_banca;
      setBusy(true); error.textContent = '';
      try {
        const data = await request(`/api/board/${encodeURIComponent(boardId)}/schedule`, { method: 'POST', body: { versao_esperada: expected, inicio: start.toISOString(), fim: end.toISOString(), local: location, formato: format, motivo: reason } });
        if (data?.versao !== expected + 1) throw new Error('A resposta da agenda está incompleta.');
        renderSchedule(data); status.textContent = 'Agenda salva. A leitura exige decisão separada e a avaliação precisa de nova liberação.'; status.focus?.();
      } catch (failure) { if (!failure.handled) { error.textContent = failure.status === 409 ? 'A agenda mudou ou há conflito de horário. Seus campos foram preservados. Confira a agenda atual ao reabrir o projeto antes de registrar outra decisão.' : failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    });
    async function openProject(project) {
      if (busy || blocked || !uuid.test(project.id_projeto)) return;
      clearSchedule();
      selected = project; error.textContent = ''; byId('selected-title').textContent = project.tema === null ? 'Tema pendente' : project.tema;
      byId('selected-meta').textContent = `${project.aluno_nome} · Orientador: ${project.orientador_nome} · Projeto: ${project.estado_projeto}${project.estado_banca ? ` · Banca: ${project.estado_banca}` : ''}. O estado de liberação não foi consultado nesta lista.`;
      byId('projects-panel').hidden = true; workspace.hidden = false;
      byId('composition-section').hidden = Boolean(project.id_banca); byId('release-section').hidden = project.estado_banca !== 'enviada';
      byId('rubric-section').hidden = !project.id_banca;
      byId('board-next-step').textContent = project.estado_banca === 'preparada' ? 'A banca está preparada. O orientador precisa enviar a versão inspecionada. Depois, atualize os projetos para conferir o novo estado.' : project.estado_banca === 'enviada' ? 'A versão foi enviada à banca. As liberações de leitura e avaliação exigem decisões explícitas.' : '';
      prepareForm.reset(); releaseForm.reset(); byId('evaluation-window').hidden = true;
      if (!project.id_banca) await loadCandidates(); else { await loadRubric(); await loadSchedule(); }
    }
    prepareForm.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || blocked || !selected || selected.id_banca) return;
      const specialist = prepareForm.elements.specialist.value, third = prepareForm.elements.third.value;
      if (!uuid.test(specialist) || !uuid.test(third) || specialist === third || !prepareForm.elements.confirm.checked || !candidates.some(p => p.id_usuario === specialist) || !candidates.some(p => p.id_usuario === third)) { error.textContent = 'Selecione duas pessoas distintas e confirme a composição.'; error.focus?.(); return; }
      setBusy(true); error.textContent = '';
      try {
        const data = await request(`/api/board/projects/${encodeURIComponent(selected.id_projeto)}/prepare`, { method: 'POST', body: { id_especialista: specialist, id_terceiro: third } });
        if (!uuid.test(data?.id) || data.id_projeto !== selected.id_projeto) throw new Error('A resposta da banca está incompleta.');
        selected.id_banca = data.id; selected.estado_banca = data.estado; candidates = []; candidateCursor = null; byId('composition-section').hidden = true; byId('release-section').hidden = true;
        byId('board-next-step').textContent = 'A banca está preparada. O orientador precisa enviar a versão inspecionada. Depois, atualize os projetos para conferir o novo estado.';
        status.textContent = 'Banca preparada. Aguarde o envio da versão pelo orientador antes de liberar acesso.'; status.focus?.();
        await loadRubric();
        await loadSchedule();
      } catch (failure) { if (!failure.handled) { error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    });
    releaseForm.elements.action.addEventListener('change', () => { byId('evaluation-window').hidden = releaseForm.elements.action.value !== 'evaluation'; });
    releaseForm.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || blocked || !selected?.id_banca || selected.estado_banca !== 'enviada') return;
      const action = releaseForm.elements.action.value, reason = releaseForm.elements.reason.value.trim();
      const allowed = ['reading', 'evaluation', 'stop-evaluation', 'stop-all'];
      if (!allowed.includes(action) || reason.length < 10 || reason.length > 1000 || !releaseForm.elements.confirm.checked) { error.textContent = 'Selecione uma decisão, justifique e confirme.'; error.focus?.(); return; }
      let startsAt = null, endsAt = null;
      if (action === 'evaluation') {
        const start = new Date(releaseForm.elements.startsAt.value), end = new Date(releaseForm.elements.endsAt.value);
        if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) { error.textContent = 'Informe uma janela de avaliação válida e finita.'; error.focus?.(); return; }
        startsAt = start.toISOString(); endsAt = end.toISOString();
      }
      const body = { leitura_liberada: action !== 'stop-all', avaliacao_liberada: action === 'evaluation', avaliacao_inicio: startsAt, avaliacao_fim: endsAt, motivo: reason };
      setBusy(true); error.textContent = '';
      try {
        const data = await request(`/api/board/${encodeURIComponent(selected.id_banca)}/releases`, { method: 'POST', body });
        if (data?.id !== selected.id_banca || data.leitura_liberada !== body.leitura_liberada || data.avaliacao_liberada !== body.avaliacao_liberada) throw new Error('A resposta da liberação está incompleta.');
        status.textContent = action === 'reading' ? 'Leitura liberada. A avaliação exige uma nova decisão.' : action === 'evaluation' ? 'Avaliação liberada na janela registrada.' : action === 'stop-evaluation' ? 'Avaliação encerrada; leitura mantida.' : 'Leitura e avaliação revogadas.';
        status.focus?.(); releaseForm.reset(); byId('evaluation-window').hidden = true;
      } catch (failure) { if (!failure.handled) { error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    });
    byId('rubric-add').addEventListener('click', () => { if (!busy && !blocked && rubric?.estado !== 'publicada') addCriterion(); });
    rubricForm.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || blocked || !selected?.id_banca || !rubric || rubric.estado === 'publicada') return;
      const rows = byId('rubric-criteria').children, reason = rubricForm.elements.reason.value.trim();
      if (rows.length < 1 || rows.length > 20 || reason.length < 10 || reason.length > 1000 || !rubricForm.elements.confirm.checked) { error.textContent = 'Informe de um a vinte critérios, justifique e confirme.'; error.focus?.(); return; }
      const criteria = [...rows].map((row, index) => ({ nome: row.criterionFields.name.value.trim(), descricao: row.criterionFields.description.value.trim() || null, ordem: index + 1, peso: Number(row.criterionFields.weight.value) }));
      if (criteria.some(item => !item.nome || item.nome.length > 160 || (item.descricao?.length || 0) > 1000 || !Number.isFinite(item.peso) || item.peso <= 0 || item.peso > 1000000)) { error.textContent = 'Confira nomes, descrições e pesos positivos de todos os critérios.'; error.focus?.(); return; }
      const expected = rubric.versao; setBusy(true); error.textContent = '';
      try {
        const data = await request(`/api/board/${encodeURIComponent(selected.id_banca)}/rubric`, { method: 'POST', body: { versao_esperada: expected, criterios: criteria, motivo: reason } });
        if (data?.id_banca !== selected.id_banca || data.estado !== 'rascunho' || data.versao !== expected + 1 || data.quantidade_criterios !== criteria.length) throw new Error('A resposta da rubrica está incompleta.');
        rubric = { versao: data.versao, estado: 'rascunho' }; rubricDirty = false; publishForm.hidden = selected.estado_banca !== 'enviada';
        byId('rubric-status').textContent = `Rascunho salvo na versão ${data.versao}; ${data.quantidade_criterios} critérios, peso total ${data.peso_total}.`;
        status.textContent = 'Rascunho da rubrica salvo. A publicação exige uma nova decisão.'; status.focus?.();
        rubricForm.elements.reason.value = ''; rubricForm.elements.confirm.checked = false;
      } catch (failure) { if (!failure.handled) { error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    });
    publishForm.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || blocked || !selected?.id_banca || rubric?.estado !== 'rascunho' || rubricDirty) return;
      const reason = publishForm.elements.reason.value.trim();
      if (reason.length < 10 || reason.length > 1000 || !publishForm.elements.confirm.checked) { error.textContent = 'Justifique e confirme a publicação.'; error.focus?.(); return; }
      const expected = rubric.versao; setBusy(true); error.textContent = '';
      try {
        const data = await request(`/api/board/${encodeURIComponent(selected.id_banca)}/rubric/publish`, { method: 'POST', body: { versao_esperada: expected, motivo: reason } });
        if (data?.id_banca !== selected.id_banca || data.estado !== 'publicada' || data.versao !== expected) throw new Error('A resposta da publicação está incompleta.');
        rubric = { versao: data.versao, estado: 'publicada' }; rubricForm.hidden = true; publishForm.hidden = true;
        byId('rubric-status').textContent = `Rubrica publicada (versão ${data.versao}); ${data.quantidade_criterios} critérios, peso total ${data.peso_total}.`;
        status.textContent = 'Rubrica publicada. Seus critérios agora são imutáveis.'; status.focus?.();
      } catch (failure) { if (!failure.handled) { error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    });
    byId('projects-refresh').addEventListener('click', () => loadProjects());
    byId('projects-more').addEventListener('click', () => loadProjects(true));
    byId('candidates-more').addEventListener('click', () => loadCandidates(true));
    byId('board-back').addEventListener('click', () => { if (busy || blocked) return; clearSchedule(); selected = null; candidates = []; candidateCursor = null; workspace.hidden = true; byId('projects-panel').hidden = false; renderProjects(); });
    byId('board-refresh').addEventListener('click', async () => { if (busy || blocked) return; clearSchedule(); selected = null; candidates = []; candidateCursor = null; workspace.hidden = true; byId('projects-panel').hidden = false; await loadProjects(); });
    client.auth.onAuthStateChange?.((_event, session) => { if (owner && session?.user?.id !== owner) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    await loadProjects();
  } };
  async function boot() {
    try {
      // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). A página não busca /api/config nem cria outro cliente.
      if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
      let ready = null; try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
      if (ready?.semAcesso) { byId('board-status').textContent = ''; return; }
      const client = window.metis.cliente; if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
      await window.SgtcaBoardAdmin.start(client);
    }
    catch (failure) { byId('board-error').textContent = failure.message; byId('board-status').textContent = ''; byId('board-error').focus?.(); }
  }
  if (byId('projects-panel')) window.sgtcaBoardAdminReady = boot();
})();
