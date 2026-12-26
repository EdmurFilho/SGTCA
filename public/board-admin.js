'use strict';
(function () {
  const byId = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const element = (tag, value, className) => { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; if (className) node.className = className; return node; };
  const NOT_IN_PRODUCTION = 'Este trabalho ainda não está em produção. A banca só pode ser preparada depois que a coordenação iniciar a produção da campanha (aba Produção da campanha).';
  const CODE_MESSAGES = {
    BANCA_ESTADO_INVALIDO: NOT_IN_PRODUCTION,
    BANCA_MEMBROS_INVALIDOS: 'Os membros escolhidos não formam uma banca válida. Escolha o especialista e o terceiro membro de novo.',
    BANCA_MEMBROS_REPETIDOS: 'A mesma pessoa foi escolhida mais de uma vez. Escolha três pessoas diferentes, incluindo o orientador.',
    BANCA_MEMBRO_INATIVO: 'Uma das pessoas escolhidas está com a conta inativa. Escolha outra pessoa.',
    BANCA_MEMBRO_NAO_HABILITADO: 'Uma das pessoas escolhidas não está habilitada para integrar bancas. Escolha outra pessoa.',
    BANCA_JA_PREPARADA: 'Este trabalho já tem banca preparada. Atualize a lista para ver o estado atual.',
    BANCA_NAO_PREPARADA: 'A banca deste trabalho ainda não foi preparada.',
    BANCA_VERSAO_INVALIDA: 'A versão final ainda não foi enviada pelo orientador ou não foi aprovada pela inspeção.',
    BANCA_COMPOSICAO_INVALIDA: 'A composição da banca não atende às regras: orientador, especialista e terceiro membro, todos diferentes.',
    BANCA_ESTADO_ALTERADO: 'A banca mudou enquanto você trabalhava. Atualize a lista e confira o projeto.',
    BANCA_PROJETO_ARQUIVADO: 'Este projeto está arquivado e não aceita banca.',
    BANCA_NAO_AUTORIZADA: 'Sua conta não pode gerenciar esta banca.',
    BANCA_AGENDA_CONFLITO: 'Um participante já possui outra apresentação nesse horário.',
    BANCA_AGENDA_LOCAL_OCUPADO: 'Já existe outra apresentação nesse local e horário. Escolha outro local ou outro horário.',
    BANCA_AGENDA_VERSAO_DIVERGENTE: 'A agenda mudou. Consulte a versão atual antes de registrar outra decisão.',
    BANCA_MODELO_NAO_DEFINIDO: 'A coordenação ainda não aplicou um modelo de avaliação a esta banca.',
    BANCA_MODELO_IMUTAVEL: 'O modelo de avaliação desta banca não pode mais ser alterado.',
    MODELO_VERSAO_DIVERGENTE: 'O modelo foi alterado por outra pessoa. Recarregue antes de salvar.',
  };
  const errorMessage = (payload, status) => {
    const known = typeof payload?.code === 'string' && Object.prototype.hasOwnProperty.call(CODE_MESSAGES, payload.code) ? CODE_MESSAGES[payload.code] : null;
    if (known) return known;
    return status === 409 ? 'A banca mudou ou a ação não atende às regras atuais. Atualize a lista e confira o projeto.' : payload?.error || 'Não foi possível concluir a operação.';
  };
  const inProduction = project => project?.estado_projeto === 'em_producao';

  window.SgtcaBoardAdmin = { async start(client) {
    const error = byId('board-error'), status = byId('board-status');
    const list = byId('project-list'), workspace = byId('board-workspace');
    const prepareForm = byId('prepare-form'), releaseForm = byId('release-form');
    const rubricForm = byId('rubric-form'), publishForm = byId('rubric-publish-form');
    const scheduleForm = byId('schedule-form');
    let schedule = null;
    function clearSchedule() { schedule = null; scheduleForm.reset(); scheduleForm.hidden = true; byId('schedule-section').hidden = true; byId('schedule-status').textContent = ''; }
    const controls = [byId('projects-refresh'), byId('projects-more'), byId('board-refresh'), ...prepareForm.querySelectorAll('input,select,button'), ...releaseForm.querySelectorAll('input,select,textarea,button')];
    let owner = null, blocked = false, busy = false, opening = 0, selected = null, sessionEpoch = 0;
    let projects = [], projectCursor = null, rubric = null, rubricDirty = false;
    function applyPrepareLock() {
      const locked = Boolean(selected) && !selected.id_banca && !inProduction(selected);
      const notice = byId('composition-production-notice'), reason = byId('prepare-blocked-reason'), submit = prepareForm.querySelector?.('button[type="submit"]') || prepareForm.querySelectorAll('button')[0];
      if (notice) notice.hidden = !locked;
      if (reason) reason.hidden = !locked;
      if (locked && submit) submit.disabled = true;
    }
    // Enquanto uma banca abre (rubrica, modelos e agenda, em sequência), a página segue ocupada até o fim: sem isso, dava para
    // abrir outra banca no intervalo e a carga que chegasse depois apagava o que já estava digitado na agenda.
    function setBusy(requested) { const value = requested || opening > 0; busy = value; for (const control of [...controls, byId('board-back'), ...['agenda-refresh','agenda-more','results-refresh','results-more'].map(byId).filter(Boolean), ...(byId('agenda-filter')?.querySelectorAll?.('button') || []), byId('rubric-add'), ...rubricForm.querySelectorAll('input,textarea,button'), ...publishForm.querySelectorAll('input,textarea,button'), ...byId('model-apply-form').querySelectorAll('select,textarea,button'), ...scheduleForm.querySelectorAll('input,select,textarea,button')]) control.disabled = blocked || value; applyPrepareLock(); byId('projects-panel').setAttribute('aria-busy', String(value)); }
    function clearPrivate(message) {
      sessionEpoch++; blocked = true; clearSchedule();
      for (const form of [prepareForm,releaseForm,rubricForm,publishForm]) form.reset();
      clearPickers(); clearLists();
      for (const id of ['selected-title','selected-meta','board-next-step','rubric-status','composition-advisor']) if (byId(id)) byId(id).textContent = '';
      selected = null; rubric = null; rubricDirty = false; projects = []; projectCursor = null;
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
        // F3-R2 (I-2): pedidos que aceitam um 403 sem fechar a página (ex.: modelos da banca) recebem o erro com a situação.
        if (response.status === 403 && options.allowForbidden) throw Object.assign(new Error(errorMessage(payload, 403)), { status: 403 });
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
    // ---------- F2-F: seletores da composição, abas, Agenda e Resultados ----------
    const PROJECT_STATE = { inscrito: 'Inscrito', em_producao: 'Em produção', enviado_banca: 'Com a banca', ajustes_requeridos: 'Ajustes pós-banca', aprovado: 'Aprovado' };
    const POSITION = { orientador: 'Orientador', especialista: 'Especialista', terceiro: 'Terceiro membro' };
    const FORMAT = { presencial: 'Presencial', remoto: 'Remoto', hibrido: 'Híbrido' };
    const pickers = {};
    async function find(path, signal) {
      const auth = await client.auth.getSession(), session = auth.data?.session;
      if (blocked || auth.error || !session?.access_token || (owner && owner !== session.user?.id)) throw new Error('Sua sessão mudou ou expirou. Entre novamente.');
      const response = await fetch(path, { headers: { Authorization: `Bearer ${session.access_token}` }, signal, cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 429 ? 'Muitas buscas em pouco tempo. Aguarde um instante e tente de novo.' : response.status === 401 ? 'Sua sessão expirou. Entre novamente.' : typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'A busca está indisponível agora. Tente de novo em instantes.');
      return payload.data;
    }
    for (const [key, label] of [['specialist', 'Especialista'], ['third', 'Terceiro membro']]) {
      const root = byId(`${key}-picker`);
      if (!window.MetisPicker || !root?.querySelector) continue;
      pickers[key] = window.MetisPicker.attach(root, { label, listLabel: 'Pessoas encontradas',
        emptyText: text => `Ninguém que possa integrar esta banca com “${text.trim()}”. Confira a grafia.`,
        search: (text, { signal }) => find(`/api/busca/candidatos-banca?projeto=${encodeURIComponent(selected?.id_projeto || '')}&q=${encodeURIComponent(text)}`, signal),
        onSelect: item => { const other = pickers[key === 'specialist' ? 'third' : 'specialist']; if (other?.value() === item.id) { other.clear(); error.textContent = 'Essa pessoa já estava no outro lugar da banca; escolha outra para ele.'; } } });
    }
    function clearPickers() { for (const picker of Object.values(pickers)) picker.clear(); prepareForm.elements.specialist.value = ''; prepareForm.elements.third.value = ''; }

    let tab = null, agendaFilter = 'proximas', agendaItems = [], agendaNext = null, agendaLoaded = false, resultItems = [], resultNext = null, resultsLoaded = false, projectsLoaded = false;
    const PANELS = { agenda: 'agenda-panel', composicao: 'composition-panel', resultados: 'results-panel' };
    function tabFromUrl() { const value = new URLSearchParams(window.location?.search || '').get('aba'); return PANELS[value] ? value : 'agenda'; }
    async function showTab(name, push, load = true) {
      if (!PANELS[name] || blocked) return;
      tab = name;
      for (const [key, id] of Object.entries(PANELS)) if (byId(id)) byId(id).hidden = key !== name;
      for (const link of document.querySelectorAll?.('#board-tabs a[data-aba]') || []) { if (link.dataset.aba === name) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
      if (push && window.history?.pushState) window.history.pushState({ aba: name }, '', `/board-admin?aba=${name}`);
      if (!load) return;
      if (name === 'agenda' && !agendaLoaded) await loadAgenda();
      if (name === 'resultados' && !resultsLoaded) await loadResults();
      if (name === 'composicao' && !projectsLoaded) { projectsLoaded = true; await loadProjects(); }
    }
    function clearLists() { agendaItems = []; resultItems = []; agendaNext = null; resultNext = null; agendaLoaded = false; resultsLoaded = false; projectsLoaded = false;
      for (const id of ['agenda-body', 'results-body']) byId(id)?.replaceChildren();
      for (const id of ['agenda-empty', 'results-empty', 'agenda-pager', 'results-pager']) if (byId(id)) byId(id).hidden = true; }
    const pad = value => String(value).padStart(2, '0');
    const hour = date => `${date.getHours()}h${date.getMinutes() ? pad(date.getMinutes()) : ''}`;
    function whenCell(agenda) {
      const cell = element('td', undefined, 'when');
      const start = agenda?.inicio ? new Date(agenda.inicio) : null, end = agenda?.fim ? new Date(agenda.fim) : null;
      if (!start || !Number.isFinite(start.getTime())) { cell.append(element('span', 'Sem data'), element('small', 'a marcar')); return cell; }
      const day = start.toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, '');
      cell.append(element('span', day.charAt(0).toUpperCase() + day.slice(1)), element('small', end && Number.isFinite(end.getTime()) ? `${hour(start)} às ${hour(end)}` : hour(start)));
      return cell;
    }
    function personCell(item) { const cell = element('td'); cell.append(element('strong', item.aluno), element('span', item.tema === null ? 'Tema pendente' : item.tema, 't-sub')); return cell; }
    function membersCell(item) {
      const cell = element('td'), box = element('div', undefined, 'members');
      for (const position of ['orientador', 'especialista', 'terceiro']) {
        const member = item.membros.find(m => m.posicao === position);
        const line = element('span', `${POSITION[position]}: `);
        if (!member) line.append(element('em', 'falta escolher'));
        else if (member.ausencia) { line.append(element('s', member.nome), document.createTextNode(` (${member.ausencia === 'ausente' ? 'ausente' : 'impedido'})`)); }
        else line.append(document.createTextNode(member.nome));
        box.append(line);
      }
      cell.append(box); return cell;
    }
    // Uma frase de estado por banca, na ordem em que as decisões acontecem.
    function boardState(item) {
      const a = item.acesso || {}, r = item.resultado;
      if (item.membros.length < 3) return ['Falta compor', 'chip--danger'];
      if (item.estado_banca === 'preparada') return ['Aguardando a versão', 'chip--warn'];
      if (r?.liberado_aluno) return ['Nota liberada', 'chip--ok'];
      if (r?.completo && r.nota_final != null) return ['Notas completas', 'chip--ok'];
      if (!item.rubrica?.publicada) return ['Critérios não publicados', 'chip--warn'];
      if (!a.leitura_liberada) return ['Leitura não liberada', 'chip--warn'];
      if (!a.avaliacao_liberada) return ['Leitura liberada', 'chip--action'];
      if (a.suspensa) return ['Avaliação suspensa', 'chip--warn'];
      if (a.encerrada_em) return ['Avaliação encerrada', 'chip--plain'];
      return ['Avaliação liberada', 'chip--action'];
    }
    function chipCell(label, tone) { const cell = element('td'); cell.append(element('span', label, `chip ${tone}`)); return cell; }
    function asProject(item) {
      return { id_projeto: item.id_projeto, tema: item.tema, estado_projeto: item.estado_projeto, aluno_nome: item.aluno,
        orientador_nome: item.membros.find(m => m.posicao === 'orientador')?.nome || 'Orientador', id_banca: item.id_banca, estado_banca: item.estado_banca };
    }
    function actionCell(label, onClick) { const cell = element('td', undefined, 'c-acao t-right'), button = element('button', label, 'btn btn--sm'); button.type = 'button'; button.addEventListener('click', onClick); cell.append(button); return cell; }
    function renderAgenda() {
      const body = byId('agenda-body'); if (!body) return; body.replaceChildren();
      for (const item of agendaItems) {
        const row = element('tr'), [label, tone] = boardState(item);
        const place = element('td'); if (item.agenda?.local) place.append(element('span', item.agenda.local), element('span', FORMAT[item.agenda.formato] || '', 't-sub')); else place.append(element('span', '—', 'muted'));
        row.append(whenCell(item.agenda), personCell(item), membersCell(item), place, chipCell(label, tone), actionCell(item.agenda?.versao ? 'Abrir' : 'Marcar data', () => openProject(asProject(item))));
        row.item = item; body.append(row);
      }
      const empty = byId('agenda-empty');
      if (empty) { empty.hidden = agendaItems.length > 0; empty.textContent = agendaFilter === 'sem_data' ? 'Todas as bancas compostas já têm data.' : agendaFilter === 'proximas' ? 'Nenhuma banca marcada daqui para a frente. Marque as datas na aba Composição ou veja “Sem data”.' : 'Nenhuma banca com data.'; }
      if (byId('agenda-pager')) { byId('agenda-pager').hidden = !agendaItems.length; byId('agenda-more').hidden = !agendaNext; byId('agenda-count').textContent = `${agendaItems.length} banca${agendaItems.length === 1 ? '' : 's'}${agendaNext ? ' até aqui' : ''}`; }
    }
    function listPath(filter, next) {
      const params = new URLSearchParams({ filtro: filter === 'proximas' ? 'agendadas' : filter, limit: '50' });
      if (filter === 'proximas') { const today = new Date(); today.setHours(0, 0, 0, 0); params.set('desde', today.toISOString()); }
      if (next) { params.set('apos_quando', next.quando); params.set('apos_id', next.id); }
      return `/api/board/coordination?${params}`;
    }
    function validList(data) {
      if (!Array.isArray(data?.itens) || typeof data.mais !== 'boolean' || data.itens.some(item => !uuid.test(item?.id_banca) || !uuid.test(item?.id_projeto) || !Array.isArray(item.membros))) throw new Error('A lista de bancas está incompleta. Atualize para tentar de novo.');
      return data;
    }
    async function loadAgenda(more = false) {
      if (busy || blocked) return;
      setBusy(true); error.textContent = ''; const filter = agendaFilter;
      try {
        const data = validList(await request(listPath(filter, more ? agendaNext : null)));
        if (filter !== agendaFilter) return;
        if (!more) agendaItems = [];
        const known = new Set(agendaItems.map(item => item.id_banca));
        agendaItems.push(...data.itens.filter(item => !known.has(item.id_banca)));
        agendaNext = data.mais ? data.proximo : null; agendaLoaded = true; renderAgenda(); status.textContent = '';
      } catch (failure) { if (!failure.handled) { error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    }
    const grade = (value, places) => Number(value).toLocaleString('pt-BR', { minimumFractionDigits: places, maximumFractionDigits: places });
    function renderResults() {
      const body = byId('results-body'); if (!body) return; body.replaceChildren();
      for (const item of resultItems) {
        const r = item.resultado || {}, row = element('tr'), places = Number.isInteger(r.casas_decimais) ? r.casas_decimais : 1;
        const present = item.membros.length - (r.ausencias || 0);
        const delivered = element('td'); delivered.append(element('span', `${r.confirmadas || 0} de ${present}`, 'num'));
        if (r.ausencias) delivered.append(element('span', `${r.ausencias} ${r.ausencias === 1 ? 'ausência' : 'ausências'}`, 't-sub'));
        const final = element('td');
        if (!r.modelo_definido) final.append(element('span', 'Sem modelo', 'muted'));
        else if (r.nota_final != null) { final.append(element('span', grade(r.nota_final, places), 'grade')); if (r.nota_maxima != null) final.append(element('span', `de ${grade(r.nota_maxima, places)}`, 't-sub')); }
        else final.append(element('span', r.erro_calculo ? 'Não calculada' : 'Aguardando notas', 'muted'));
        const k = item.conclusao || {};
        const situation = r.situacao === 'reprovado' ? ['Reprovação registrada', 'chip--danger'] : r.situacao === 'revogado' ? ['Revogação registrada', 'chip--danger']
          : k.versao_final_confirmada_em ? ['Aprovado, versão final', 'chip--ok'] : k.aprovacao_registrada_em ? ['Aprovado, em ajustes', 'chip--advance'] : ['—', 'chip--plain'];
        const action = element('td', undefined, 'c-acao t-right'), link = element('a', 'Abrir resultado', 'btn btn--sm'); link.href = `/board-result?banca=${encodeURIComponent(item.id_banca)}`; action.append(link);
        row.append(personCell(item), whenCell(item.agenda), delivered, final, chipCell(r.liberado_aluno ? 'Nota liberada' : 'Não liberada', r.liberado_aluno ? 'chip--ok' : 'chip--plain'), situation[0] === '—' ? (() => { const cell = element('td'); cell.append(element('span', '—', 'muted')); return cell; })() : chipCell(...situation), action);
        row.item = item; body.append(row);
      }
      const empty = byId('results-empty'); if (empty) { empty.hidden = resultItems.length > 0; empty.textContent = 'Nenhuma banca recebeu a versão ainda. Os resultados aparecem aqui depois do envio pelo orientador.'; }
      if (byId('results-pager')) { byId('results-pager').hidden = !resultItems.length; byId('results-more').hidden = !resultNext; byId('results-count').textContent = `${resultItems.length} banca${resultItems.length === 1 ? '' : 's'}${resultNext ? ' até aqui' : ''}`; }
    }
    async function loadResults(more = false) {
      if (busy || blocked) return;
      setBusy(true); error.textContent = '';
      try {
        const data = validList(await request(listPath('enviadas', more ? resultNext : null)));
        if (!more) resultItems = [];
        const known = new Set(resultItems.map(item => item.id_banca));
        resultItems.push(...data.itens.filter(item => !known.has(item.id_banca)));
        resultNext = data.mais ? data.proximo : null; resultsLoaded = true; renderResults(); status.textContent = '';
      } catch (failure) { if (!failure.handled) { error.textContent = failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    }
    for (const button of byId('agenda-filter')?.querySelectorAll?.('button') || []) button.addEventListener('click', async () => {
      if (busy || blocked || button.dataset.filtro === agendaFilter) return;
      agendaFilter = button.dataset.filtro; agendaNext = null;
      for (const other of byId('agenda-filter').querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
      await loadAgenda();
    });
    byId('agenda-refresh')?.addEventListener('click', () => loadAgenda());
    byId('agenda-more')?.addEventListener('click', () => loadAgenda(true));
    byId('results-refresh')?.addEventListener('click', () => loadResults());
    byId('results-more')?.addEventListener('click', () => loadResults(true));
    // Composição: uma linha por trabalho (molde tabela). O botão abre a área de trabalho da banca daquele projeto.
    const BOARD_STATE = { preparada: ['Preparada, aguardando a versão', 'chip--warn'], enviada: ['Versão enviada à banca', 'chip--ok'] };
    function renderProjects() {
      list.replaceChildren();
      for (const project of projects) {
        const row = element('tr');
        const who = element('td'); who.append(element('strong', project.aluno_nome), element('span', project.tema === null ? 'Tema pendente' : project.tema, 't-sub'));
        const state = element('td'); const [label, tone] = BOARD_STATE[project.estado_banca] || ['Sem banca', 'chip--plain']; state.append(element('span', label, `chip ${tone}`));
        const action = element('td', undefined, 'c-acao t-right');
        const button = element('button', project.id_banca ? 'Gerenciar' : 'Compor banca', `btn btn--sm${project.id_banca ? '' : ' btn--primary'}`); button.type = 'button'; button.addEventListener('click', () => openProject(project)); action.append(button);
        row.append(who, element('td', project.orientador_nome), state, action); row.project = project; list.append(row);
      }
      if (!projects.length) { const row = element('tr'), cell = element('td', 'Nenhum trabalho com banca a compor foi liberado para sua conta.', 'muted'); cell.colSpan = 4; row.append(cell); list.append(row); }
      byId('projects-more').hidden = !projectCursor;
      status.textContent = `${projects.length} trabalho${projects.length === 1 ? '' : 's'} na lista.`;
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
    // F3-R2 (I-2): os modelos vêm de /api/board/:id/evaluation-models, conferidos no escopo desta banca (a coordenação de
    // ciclo ou de campanha também aplica). Recusa ou falha aparecem no aviso, nunca escondem o formulário em silêncio.
    const modelForm = byId('model-apply-form');
    function modelNotice(text) { const box = byId('model-apply-aviso'); if (box) { box.textContent = text; box.hidden = !text; } }
    async function loadModels() {
      modelForm.hidden = true; byId('model-apply-status').textContent = ''; modelNotice('');
      if (!selected?.id_banca || rubric?.estado === 'publicada') return;
      const boardId = selected.id_banca;
      let models;
      try { models = await request(`/api/board/${encodeURIComponent(boardId)}/evaluation-models`, { allowForbidden: true }); }
      catch (failure) {
        if (failure?.handled || selected?.id_banca !== boardId) return;
        modelNotice(failure?.status === 403
          ? 'Sua conta não pode aplicar modelos de avaliação a esta banca. Peça à coordenação geral para aplicar o modelo; sem ele, a banca não consegue avaliar.'
          : `Não foi possível carregar os modelos de avaliação. ${failure?.message || 'Tente de novo em instantes.'}`);
        return;
      }
      if (selected?.id_banca !== boardId || !Array.isArray(models)) return;
      const select = modelForm.elements.model; select.replaceChildren();
      for (const m of models) { const o = document.createElement('option'); o.value = m.id; o.textContent = `${m.nome} (v${m.versao}, ${m.criterios.length} critérios, nota máxima ${m.nota_maxima})`; select.append(o); }
      if (!models.length) modelNotice('Nenhum modelo de avaliação está cadastrado. A coordenação geral cria os modelos na aba Modelos de avaliação; sem modelo, a banca não consegue avaliar.');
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
    async function loadBoard() {
      opening++;
      try { await loadRubric(); await loadSchedule(); }
      finally { opening--; setBusy(false); }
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
      } catch (failure) { if (!failure.handled) { error.textContent = failure.status === 409 ? `${failure.message} O que você preencheu foi mantido.` : failure.message; error.focus?.(); } }
      finally { setBusy(false); }
    });
    async function openProject(project) {
      if (busy || blocked || !uuid.test(project.id_projeto)) return;
      clearSchedule();
      selected = project; error.textContent = ''; byId('selected-title').textContent = project.tema === null ? 'Tema pendente' : project.tema;
      byId('selected-meta').textContent = `${project.aluno_nome} · Orientador: ${project.orientador_nome} · ${PROJECT_STATE[project.estado_projeto] || project.estado_projeto}${project.estado_banca ? ` · ${(BOARD_STATE[project.estado_banca] || [project.estado_banca])[0]}` : ''}`;
      if (byId('composition-advisor')) byId('composition-advisor').textContent = project.orientador_nome;
      if (tab !== 'composicao') showTab('composicao', true, false);
      byId('projects-panel').hidden = true; workspace.hidden = false;
      byId('composition-section').hidden = Boolean(project.id_banca); byId('release-section').hidden = project.estado_banca !== 'enviada';
      byId('rubric-section').hidden = !project.id_banca;
      byId('board-next-step').textContent = project.estado_banca === 'preparada' ? 'A banca está preparada. O orientador precisa enviar a versão inspecionada. Depois, atualize os projetos para conferir o novo estado.' : project.estado_banca === 'enviada' ? 'A versão foi enviada à banca. As liberações de leitura e avaliação exigem decisões explícitas.' : '';
      // Todos os formulários, inclusive as caixas "Confirmei…": a confirmação de uma banca não vale para a seguinte.
      for (const form of [prepareForm, releaseForm, rubricForm, publishForm, modelForm]) form.reset();
      byId('evaluation-window').hidden = true;
      clearPickers(); applyPrepareLock();
      if (project.id_banca) await loadBoard();
    }
    prepareForm.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || blocked || !selected || selected.id_banca) return;
      if (!inProduction(selected)) { error.textContent = NOT_IN_PRODUCTION; error.focus?.(); return; }
      const specialist = prepareForm.elements.specialist.value, third = prepareForm.elements.third.value;
      if (!uuid.test(specialist) || !uuid.test(third) || specialist === third || !prepareForm.elements.confirm.checked) { error.textContent = specialist && specialist === third ? 'Escolha duas pessoas diferentes para especialista e terceiro membro.' : 'Escolha o especialista e o terceiro membro na lista e confirme a composição.'; error.focus?.(); return; }
      setBusy(true); error.textContent = '';
      try {
        const data = await request(`/api/board/projects/${encodeURIComponent(selected.id_projeto)}/prepare`, { method: 'POST', body: { id_especialista: specialist, id_terceiro: third } });
        if (!uuid.test(data?.id) || data.id_projeto !== selected.id_projeto) throw new Error('A resposta da banca está incompleta.');
        selected.id_banca = data.id; selected.estado_banca = data.estado; clearPickers(); agendaLoaded = false; resultsLoaded = false; byId('composition-section').hidden = true; byId('release-section').hidden = true;
        byId('board-next-step').textContent = 'A banca está preparada. O orientador precisa enviar a versão inspecionada. Depois, atualize os projetos para conferir o novo estado.';
        status.textContent = 'Banca preparada. Aguarde o envio da versão pelo orientador antes de liberar acesso.'; status.focus?.();
        await loadBoard();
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
    byId('board-back').addEventListener('click', async () => { if (busy || blocked) return; clearSchedule(); clearPickers(); selected = null; workspace.hidden = true; byId('projects-panel').hidden = false; if (projectsLoaded) renderProjects(); else { projectsLoaded = true; await loadProjects(); } });
    byId('board-refresh').addEventListener('click', async () => { if (busy || blocked) return; clearSchedule(); clearPickers(); selected = null; workspace.hidden = true; byId('projects-panel').hidden = false; await loadProjects(); });
    client.auth.onAuthStateChange?.((_event, session) => { if (owner && session?.user?.id !== owner) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    // Abas (Agenda, Composição, Resultados nesta página; Modelos em /evaluation-models). Links de verdade: sem script,
    // cada aba abre pelo endereço; com script, troca sem recarregar e o endereço acompanha (voltar do navegador funciona).
    for (const link of document.querySelectorAll?.('#board-tabs a[data-aba]') || []) link.addEventListener('click', event => {
      if (event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault(); showTab(link.dataset.aba, true);
    });
    window.addEventListener?.('popstate', () => showTab(tabFromUrl(), false));
    await showTab(tabFromUrl(), false);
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
