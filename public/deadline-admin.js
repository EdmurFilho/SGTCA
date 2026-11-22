'use strict';
// 067: prazos gerais e prorrogações (coordenação). O servidor decide a permissão; aqui só pedidos e exibição em texto.
window.sgtcaDeadlineAdminReady = (async function () {
    const $ = id => document.getElementById(id);
    const TYPE = { entrega_versao: 'Entrega de versão', versao_final: 'Versão final', informativo: 'Informativo' };
    const STATE = { pendente: 'Pendente', atrasado: 'Atrasado', cumprido: 'Cumprido', cumprido_com_atraso: 'Cumprido com atraso', encerrado: 'Encerrado', cancelado: 'Cancelado' };
    const HISTORY = { prazo_criado: 'Prazo criado', prazo_alterado: 'Prazo alterado', prazo_cancelado: 'Prazo cancelado',
        prorrogacao_concedida: 'Prorrogação concedida', prorrogacao_alterada: 'Prorrogação alterada', prorrogacao_revogada: 'Prorrogação revogada' };
    const CHIP = { pendente: 'chip--warn', atrasado: 'chip--danger', cumprido: 'chip--ok', cumprido_com_atraso: 'chip--warn' };
    const error = $('dl-error'), status = $('dl-status');
    let client, owner, campaign = null, deadlines = [], current = null, editing = null, rows = [], busy = false;

    const fmt = value => value ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '—';
    // datetime-local ⇄ ISO sempre no horário de Brasília (UTC−3, sem horário de verão desde 2019),
    // qualquer que seja o fuso do computador da coordenação.
    const toIso = value => {
        if (!value) return null;
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return undefined;
        const d = new Date(`${value}:00-03:00`);
        return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
    };
    const toLocal = iso => { if (!iso) return ''; const d = new Date(new Date(iso).getTime() - 3 * 3600000); return d.toISOString().slice(0, 16); };
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (key === 'className') node.className = value; else if (key === 'text') node.textContent = value; else node.setAttribute(key, value);
        }
        for (const child of children) if (child != null) node.append(child);
        return node;
    }
    // Diálogos (.scrim > .dialog, o id fica no .scrim): novo prazo, alterar prazo e prorrogar. Um aberto por vez.
    // Esc e clique no fundo fecham; Tab circula; o foco volta para quem abriu; o erro aparece dentro do diálogo aberto
    // (o aviso geral ficaria atrás do fundo escuro).
    let active = null;
    function showError(message) {
        const target = active ? active.error : error;
        error.textContent = ''; for (const node of dialogErrors) node.textContent = '';
        target.textContent = message || ''; if (message) target.focus?.();
    }
    function openScrim(scrim, errorNode, focusNode) {
        closeScrim(false);
        active = { scrim, error: errorNode, opener: document.activeElement || null };
        scrim.hidden = false; focusNode?.focus?.();
    }
    function closeScrim(restoreFocus = true) {
        const was = active; active = null;
        if (!was) return;
        was.scrim.hidden = true; was.error.textContent = '';
        if (restoreFocus && was.opener && was.opener.isConnected !== false) was.opener.focus?.();
    }
    const dialogErrors = [$('dl-new-error'), $('dl-extend-error'), $('dl-edit-error')];
    for (const scrim of [$('dl-new-dialog'), $('dl-extend-dialog'), $('dl-edit')]) {
        scrim.addEventListener('click', event => { if (event.target === scrim) closeScrim(); });
        scrim.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); closeScrim(); return; }
            if (event.key !== 'Tab') return;
            const items = [...(scrim.querySelectorAll?.('button, input, select, textarea, a[href]') || [])].filter(node => !node.disabled && !node.hidden);
            if (!items.length) return;
            const first = items[0], last = items[items.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        });
    }
    async function token() {
        const result = await client.auth.getSession(), value = result.data?.session;
        if (result.error || !value?.access_token || (owner && owner !== value.user?.id)) { window.location.href = '/'; throw new Error('sessão'); }
        owner = value.user.id; return value.access_token;
    }
    async function request(path, { method = 'GET', body, raw = false } = {}) {
        const headers = { Authorization: `Bearer ${await token()}` };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(path, { method, headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
        if (raw && response.ok) return response;
        let payload = null; try { payload = await response.json(); } catch { /* sem corpo */ }
        if (response.status === 401) { window.location.href = '/'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'MFA_REQUIRED') { window.location.href = '/mfa'; throw new Error('sessão'); }
        if (!response.ok) {
            const failure = new Error(typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'O serviço está indisponível. Tente novamente.');
            failure.status = response.status; throw failure;
        }
        return payload?.data;
    }
    function guard(task) {
        return async (...args) => {
            if (busy) return;
            busy = true; showError('');
            try { await task(...args); } catch (e) { if (e.message !== 'sessão') { status.textContent = ''; showError(e.message); } }
            finally { busy = false; }
        };
    }

    const BR_NOW = () => Date.now();
    function openNew() { if (!campaign) return; openScrim($('dl-new-dialog'), $('dl-new-error'), $('dl-new-title-input')); }
    function deadlineTable() {
        const table = el('table', { className: 'table table--flow dl-list-table' }, el('caption', { className: 'sr-only', text: 'Prazos gerais da campanha' }),
            el('thead', {}, el('tr', {}, ...['Prazo', 'Tipo', 'Abertura', 'Vencimento', 'Situação', 'Prorrogações'].map(t => el('th', { scope: 'col', text: t })), el('th', { scope: 'col', className: 't-min' }, el('span', { className: 'sr-only', text: 'Ações' })))));
        const body = el('tbody');
        for (const d of deadlines) {
            const actions = el('div', { className: 'dl-acoes' });
            if (!d.cancelado) {
                const see = el('button', { className: 'btn btn--sm', type: 'button', text: 'Ver alunos e prorrogar' });
                see.addEventListener('click', guard(() => openOverview(d.id)));
                const edit = el('button', { className: 'btn btn--sm', type: 'button', text: 'Alterar' });
                edit.addEventListener('click', () => openEdit(d));
                actions.append(see, edit);
            }
            const vencido = !d.cancelado && d.vence_em && new Date(d.vence_em).getTime() < BR_NOW();
            const chip = d.cancelado ? el('span', { className: 'chip chip--plain', text: 'Cancelado' })
                : el('span', { className: `chip ${vencido ? '' : 'chip--action'}`.trim(), text: vencido ? 'Vencido' : 'Em andamento' });
            body.append(el('tr', {}, el('td', { className: 'dl-titulo', text: d.titulo }), el('td', { text: TYPE[d.tipo] || d.tipo }),
                el('td', { className: 'num', text: d.abre_em ? fmt(d.abre_em) : '—' }), el('td', { className: 'num', text: fmt(d.vence_em) }), el('td', {}, chip),
                el('td', { className: 'num', text: d.cancelado ? '—' : String(d.prorrogacoes) }), el('td', { className: 't-min' }, actions)));
        }
        table.append(body); return table;
    }
    async function loadDeadlines() {
        $('dl-overview').hidden = true; closeScrim(false); current = null; editing = null; updateBulk();
        deadlines = campaign ? await request(`/api/deadlines/campaigns/${encodeURIComponent(campaign)}`) : [];
        const list = $('dl-list'); list.replaceChildren();
        if (!deadlines.length) {
            const add = el('button', { className: 'btn', type: 'button', text: 'Novo prazo' }); add.addEventListener('click', openNew);
            list.append(el('div', { className: 'empty' }, el('h3', { text: 'Nenhum prazo cadastrado nesta campanha' }),
                el('p', { text: 'Crie o primeiro prazo geral; alunos e orientadores são avisados.' }), add));
        } else list.append(deadlineTable());
        for (const id of ['dl-new-submit', 'dl-export', 'dl-export-xlsx', 'dl-new-dialog-open']) $(id).disabled = !campaign;
        status.textContent = '';
    }

    $('dl-campaign').addEventListener('change', guard(async () => { campaign = $('dl-campaign').value || null; status.textContent = 'Carregando…'; await loadDeadlines(); }));

    $('dl-new-dialog-open').addEventListener('click', openNew);
    $('dl-new-close').addEventListener('click', () => closeScrim());
    $('dl-new').addEventListener('submit', guard(async event => {
        event.preventDefault();
        const titulo = $('dl-new-title-input').value.trim(), abreEm = toIso($('dl-new-open').value), venceEm = toIso($('dl-new-due').value);
        if (titulo.length < 3 || !venceEm || abreEm === undefined) { showError('Informe título (3 a 120 caracteres) e vencimento válidos.'); return; }
        if (abreEm && abreEm >= venceEm) { showError('A abertura precisa ser antes do vencimento.'); return; }
        await request(`/api/deadlines/campaigns/${encodeURIComponent(campaign)}`, { method: 'POST', body: { tipo: $('dl-new-type').value, titulo, abreEm, venceEm } });
        $('dl-new-title-input').value = ''; $('dl-new-open').value = ''; $('dl-new-due').value = '';
        closeScrim(false); await loadDeadlines(); status.textContent = 'Prazo criado. Alunos e orientadores foram avisados.';
    }));

    function openEdit(d) {
        editing = d;
        $('dl-edit-name').value = d.titulo; $('dl-edit-open').value = toLocal(d.abre_em); $('dl-edit-due').value = toLocal(d.vence_em); $('dl-edit-reason').value = '';
        openScrim($('dl-edit'), $('dl-edit-error'), $('dl-edit-name'));
    }
    $('dl-edit-close').addEventListener('click', () => closeScrim());
    $('dl-edit-form').addEventListener('submit', guard(async event => {
        event.preventDefault();
        const motivo = $('dl-edit-reason').value.trim(), abreEm = toIso($('dl-edit-open').value), venceEm = toIso($('dl-edit-due').value);
        if (motivo.length < 8) { showError('Escreva uma justificativa com pelo menos 8 caracteres.'); return; }
        if (!venceEm || abreEm === undefined) { showError('Datas inválidas.'); return; }
        await request(`/api/deadlines/${encodeURIComponent(editing.id)}`, { method: 'PATCH',
            body: { revisao: editing.revisao, titulo: $('dl-edit-name').value.trim(), abreEm, venceEm, motivo } });
        closeScrim(false); await loadDeadlines(); status.textContent = 'Prazo alterado.';
    }));
    $('dl-edit-cancel-deadline').addEventListener('click', guard(async () => {
        const motivo = $('dl-edit-reason').value.trim();
        if (motivo.length < 8) { showError('Para cancelar, escreva a justificativa (pelo menos 8 caracteres).'); return; }
        if (!window.confirm(`Cancelar o prazo "${editing.titulo}"? Alunos e orientadores serão avisados.`)) return;
        await request(`/api/deadlines/${encodeURIComponent(editing.id)}/cancel`, { method: 'POST', body: { revisao: editing.revisao, motivo } });
        closeScrim(false); await loadDeadlines(); status.textContent = 'Prazo cancelado.';
    }));

    // Seleção em massa: a barra aparece com pelo menos um aluno marcado; "Prorrogar selecionados" abre o diálogo.
    const boxes = () => [...($('dl-rows').querySelectorAll?.('input[type=checkbox]') || [])];
    function updateBulk() {
        const marked = boxes().filter(box => box.checked).length;
        $('dl-bulk').hidden = marked === 0;
        $('dl-bulk-n').textContent = marked === 1 ? '1 selecionado' : `${marked} selecionados`;
        $('dl-select-all').checked = marked > 0 && marked === boxes().length;
    }
    function renderRows() {
        const turma = $('dl-filter-class').value, body = $('dl-rows'); body.replaceChildren(); $('dl-select-all').checked = false;
        for (const r of rows.filter(x => !turma || (x.turma || '').split(', ').includes(turma))) {
            const box = el('input', { type: 'checkbox', 'aria-label': `Selecionar ${r.aluno}` }); box.dataset.project = r.id_projeto;
            box.addEventListener('change', updateBulk);
            const ext = el('td');
            if (r.prorrogacao) {
                ext.append(el('div', { text: `até ${fmt(r.prorrogacao.nova_data)} — ${r.prorrogacao.motivo}` }),
                    el('div', { className: 'muted', text: `por ${r.prorrogacao.concedida_por || '—'} em ${fmt(r.prorrogacao.concedida_em)}` }));
                const revoke = el('button', { className: 'btn btn--sm', type: 'button', text: 'Revogar' });
                revoke.addEventListener('click', guard(async () => {
                    const motivo = window.prompt?.(`Justificativa para revogar a prorrogação de ${r.aluno} (8 a 1000 caracteres):`);
                    if (motivo == null) return;
                    if (motivo.trim().length < 8) { showError('Escreva uma justificativa com pelo menos 8 caracteres.'); return; }
                    await request(`/api/deadlines/extensions/${encodeURIComponent(r.prorrogacao.id)}/revoke`, { method: 'POST', body: { motivo: motivo.trim() } });
                    await openOverview(current.id); status.textContent = 'Prorrogação revogada.';
                }));
                ext.append(revoke);
            } else ext.textContent = '—';
            body.append(el('tr', {}, el('td', { className: 't-min c-check' }, el('label', { className: 'check' }, box)), el('td', { className: 'c-aluno' }, el('span', { className: 'dl-titulo', text: r.aluno }), r.titulo_projeto ? el('span', { className: 'dl-sub', text: r.titulo_projeto }) : null), el('td', { text: r.turma || '—' }), el('td', { text: r.orientador }),
                el('td', { className: 'num', text: fmt(r.vence_efetivo) }), el('td', {}, el('span', { className: `chip ${CHIP[r.situacao] || 'chip--plain'}`, text: STATE[r.situacao] || r.situacao })), ext));
        }
        if (!body.children.length) body.append(el('tr', {}, el('td', { colspan: '7', className: 'muted', text: 'Nenhum aluno nesta seleção.' })));
        updateBulk();
    }
    async function openOverview(id) {
        status.textContent = 'Carregando…';
        const [data, history] = await Promise.all([request(`/api/deadlines/${encodeURIComponent(id)}/overview`), request(`/api/deadlines/${encodeURIComponent(id)}/history`)]);
        current = data.prazo; rows = data.projetos; closeScrim(false);
        $('dl-overview-title').textContent = `Situação por aluno — ${current.titulo} (geral: ${fmt(current.vence_em)})`;
        const classes = [...new Set(rows.flatMap(r => (r.turma || '').split(', ').filter(Boolean)))].sort();
        const keep = $('dl-filter-class').value;
        $('dl-filter-class').replaceChildren(el('option', { value: '', text: 'Todas' }), ...classes.map(c => el('option', { value: c, text: c })));
        if (classes.includes(keep)) $('dl-filter-class').value = keep;
        renderRows();
        const table = el('table', { className: 'table table--flow' }, el('thead', {}, el('tr', {}, ...['Quando', 'O quê', 'Aluno', 'De', 'Para', 'Justificativa', 'Por'].map(t => el('th', { text: t })))));
        const tbody = el('tbody');
        for (const h of history) tbody.append(el('tr', {}, el('td', { text: fmt(h.ocorrido_em) }), el('td', { text: HISTORY[h.acao] || h.acao }), el('td', { text: h.aluno || '—' }),
            el('td', { text: fmt(h.data_anterior) }), el('td', { text: fmt(h.data_nova) }), el('td', { text: h.motivo || '—' }), el('td', { text: h.ator })));
        table.append(tbody); $('dl-history').replaceChildren(table);
        $('dl-overview').hidden = false; status.textContent = '';
    }
    $('dl-filter-class').addEventListener('change', renderRows);
    $('dl-select-all').addEventListener('change', () => { for (const box of boxes()) box.checked = $('dl-select-all').checked; updateBulk(); });
    $('dl-bulk-clear').addEventListener('click', () => { for (const box of boxes()) box.checked = false; updateBulk(); });
    $('dl-extend-open').addEventListener('click', () => {
        const n = boxes().filter(box => box.checked).length; if (!n) return;
        $('dl-extend-quem').textContent = n === 1 ? 'A nova data vale para 1 aluno.' : `A nova data vale para ${n} alunos.`;
        openScrim($('dl-extend-dialog'), $('dl-extend-error'), $('dl-extend-date'));
    });
    $('dl-extend-close').addEventListener('click', () => closeScrim());
    $('dl-extend').addEventListener('submit', guard(async event => {
        event.preventDefault();
        const projetos = boxes().filter(box => box.checked).map(box => box.dataset.project);
        const novaData = toIso($('dl-extend-date').value), motivo = $('dl-extend-reason').value.trim();
        if (!projetos.length) { showError('Selecione pelo menos um aluno.'); return; }
        if (!novaData) { showError('Informe a nova data.'); return; }
        if (new Date(novaData) <= new Date(current.vence_em)) { showError('A nova data precisa ser depois do prazo geral.'); return; }
        if (motivo.length < 8) { showError('Escreva uma justificativa com pelo menos 8 caracteres.'); return; }
        const result = await request(`/api/deadlines/${encodeURIComponent(current.id)}/extensions`, { method: 'POST', body: { projetos, novaData, motivo } });
        $('dl-extend-reason').value = ''; $('dl-extend-date').value = '';
        closeScrim(false); await openOverview(current.id);
        status.textContent = `${result.concedidas} prorrogação(ões) nova(s), ${result.alteradas} alterada(s). Alunos e orientadores foram avisados.`;
    }));

    for (const format of ['csv', 'xlsx']) {
        $(format === 'csv' ? 'dl-export' : 'dl-export-xlsx').addEventListener('click', guard(async () => {
            const response = await request(`/api/deadlines/campaigns/${encodeURIComponent(campaign)}/extensions.${format}`, { raw: true });
            const url = URL.createObjectURL(await response.blob());
            const link = el('a', { href: url, download: `prorrogacoes.${format}` }); document.body.append(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            status.textContent = 'Relação baixada. Ela contém justificativas: guarde com cuidado.';
        }));
    }

    try {
        // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
        // A página não busca /api/config nem cria outro cliente. Quem decide o acesso é o servidor.
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { status.textContent = ''; return; }
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        const campaigns = await request('/api/deadlines/campaigns');
        if (!campaigns.length) { status.textContent = ''; showError('Sua conta não gerencia prazos de nenhuma campanha.'); return; }
        $('dl-campaign').replaceChildren(...campaigns.map(c => el('option', { value: c.id, text: `${c.nome} (${c.codigo})` })));
        campaign = campaigns[0].id;
        await loadDeadlines();
    } catch (e) {
        if (e.message === 'sessão') return;
        status.textContent = '';
        showError(e.status === 403 ? 'Sua conta não gerencia prazos.' : e.message);
    }
})();
