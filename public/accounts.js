'use strict';
// 066: contas de usuários (secretaria). Todo o controle de permissão é do servidor; esta página só monta pedidos.
// Senhas temporárias são mostradas uma única vez e nunca são gravadas no navegador.
window.sgtcaAccountsReady = (async function () {
    const $ = id => document.getElementById(id);
    const TYPE_LABEL = { aluno: 'Aluno', professor: 'Professor', avaliador: 'Avaliador externo', admin: 'Equipe de gestão' };
    const error = $('acc-error'), status = $('acc-status');
    let client, owner, cursor = null, search = '', editing = null, reasonAction = null, importRows = [];
    let openDialogId = null, dialogOpener = null, confirmAnswer = null;

    // Diálogos (.scrim > .dialog, o id fica no .scrim): um por vez; Esc e clique no fundo cancelam;
    // Tab circula dentro; ao fechar, o foco volta para quem abriu.
    function openDialog(id, focusTarget) {
        if (openDialogId && openDialogId !== id) closeDialog(openDialogId, false);
        if (openDialogId !== id) dialogOpener = document.activeElement || null;
        openDialogId = id;
        const dialogError = $(`${id}-error`); if (dialogError) dialogError.textContent = '';
        $(id).hidden = false;
        (focusTarget || $(id).querySelector?.('.dialog'))?.focus?.();
    }
    function closeDialog(id, restoreFocus = true) {
        $(id).hidden = true;
        if (openDialogId !== id) return;
        openDialogId = null;
        const opener = dialogOpener; dialogOpener = null;
        if (restoreFocus && opener && opener.isConnected !== false) opener.focus?.();
    }
    function focusables(scrim) {
        return [...(scrim.querySelectorAll?.('button, input, select, textarea, a[href]') || [])].filter(node => !node.disabled && !node.hidden);
    }
    const cancelDialog = {
        'acc-edit': () => { editing = null; closeDialog('acc-edit'); },
        'acc-reason': () => { reasonAction = null; closeDialog('acc-reason'); },
        'acc-confirm': () => answerConfirm(false),
    };
    for (const id of Object.keys(cancelDialog)) {
        const scrim = $(id);
        scrim.addEventListener('click', event => { if (event.target === scrim) cancelDialog[id](); });
        scrim.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); cancelDialog[id](); return; }
            if (event.key !== 'Tab') return;
            const list = focusables(scrim); if (!list.length) return;
            const first = list[0], last = list[list.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        });
    }
    // Confirmação (substitui window.confirm): devolve true só com o botão de confirmar.
    function confirmAction(title, message, okLabel) {
        if (confirmAnswer) confirmAnswer(false);
        $('acc-confirm-title').textContent = title;
        $('acc-confirm-text').textContent = message;
        $('acc-confirm-ok').textContent = okLabel;
        return new Promise(resolve => { confirmAnswer = resolve; openDialog('acc-confirm', $('acc-confirm-cancel')); });
    }
    function answerConfirm(value) {
        const resolve = confirmAnswer; confirmAnswer = null;
        closeDialog('acc-confirm');
        if (resolve) resolve(value);
    }
    $('acc-confirm-ok').addEventListener('click', () => answerConfirm(true));
    $('acc-confirm-cancel').addEventListener('click', () => answerConfirm(false));

    // Com um diálogo aberto, o erro aparece dentro dele (o aviso da página fica atrás do fundo escurecido).
    function showError(message) {
        const target = (openDialogId && $(`${openDialogId}-error`)) || error;
        if (target !== error) error.textContent = '';
        target.textContent = message || ''; if (message) target.focus?.();
    }
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (key === 'className') node.className = value; else if (key === 'text') node.textContent = value; else node.setAttribute(key, value);
        }
        for (const child of children) if (child != null) node.append(child);
        return node;
    }
    async function session() {
        const result = await client.auth.getSession(), value = result.data?.session;
        if (result.error || !value?.access_token || (owner && owner !== value.user?.id)) { window.location.href = '/'; throw new Error('sessão'); }
        owner = value.user.id; return value;
    }
    async function api(path, { method = 'GET', body } = {}) {
        const auth = await session();
        const headers = { Authorization: `Bearer ${auth.access_token}` };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(path, { method, headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
        let payload = null; try { payload = await response.json(); } catch { /* sem corpo */ }
        if (response.status === 401) { window.location.href = '/'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'MFA_REQUIRED') { window.location.href = '/mfa'; throw new Error('sessão'); }
        if (!response.ok) {
            const message = typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'O serviço está indisponível. Tente novamente.';
            const failure = new Error(message); failure.status = response.status; throw failure;
        }
        return payload?.data;
    }
    function guard(task) {
        return async (...args) => {
            showError('');
            try { await task(...args); } catch (e) { if (e.message !== 'sessão') { status.textContent = ''; showError(e.message); } }
        };
    }

    // Senha temporária: exibida uma vez, apagada da tela quando a pessoa confirma.
    function showSecret(description, value) {
        $('acc-secret-text').textContent = description;
        $('acc-secret-value').textContent = value;
        $('acc-secret').hidden = false;
        $('acc-secret').scrollIntoView?.({ block: 'center' });
    }
    function hideSecret() { $('acc-secret-value').textContent = ''; $('acc-secret-text').textContent = ''; $('acc-secret').hidden = true; }
    $('acc-secret-hide').addEventListener('click', hideSecret);
    $('acc-secret-copy').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText($('acc-secret-value').textContent); status.textContent = 'Senha copiada.'; }
        catch { status.textContent = 'Não foi possível copiar; selecione e copie manualmente.'; }
    });

    // Lista
    // Uma linha da tabela por conta; estado sempre com ponto + palavra (.chip).
    function row(conta) {
        const badges = el('div', { className: 'chips chips--tight' },
            el('span', { className: 'chip chip--plain', text: TYPE_LABEL[conta.tipo] || conta.tipo }),
            el('span', { className: conta.ativo ? 'chip chip--ok' : 'chip chip--danger', text: conta.ativo ? 'Ativa' : 'Desativada' }),
            conta.trocaSenhaPendente ? el('span', { className: 'chip chip--warn', text: 'Senha temporária' }) : null,
            conta.privilegiada ? el('span', { className: 'chip chip--action', text: 'Conta de gestão' }) : null);
        const actions = el('div', { className: 'actions' });
        if (conta.gerenciavel) {
            const button = (label, handler, variant = '') => { const b = el('button', { className: `btn btn--sm${variant}`, type: 'button', text: label }); b.addEventListener('click', guard(handler)); actions.append(b); };
            button('Alterar nome/e-mail', () => openEdit(conta));
            if (conta.ativo) {
                button('Redefinir acesso', () => resetAccess(conta));
                button('Redefinir verificação em duas etapas', () => resetMfa(conta));
                button('Desativar', () => openReason(conta, false), ' btn--danger-soft');
            } else button('Reativar', () => openReason(conta, true));
        } else actions.append(el('span', { className: 'muted', text: 'Somente o gestor de permissões altera esta conta.' }));
        return el('tr', {},
            el('td', { 'data-label': 'Pessoa' }, el('strong', { text: conta.nome }), el('span', { className: 'acc-email', text: conta.email })),
            el('td', { 'data-label': 'Situação' }, badges),
            el('td', { 'data-label': 'Ações' }, actions));
    }
    async function load(reset) {
        if (reset) { cursor = null; $('acc-list').replaceChildren(); }
        status.textContent = 'Carregando…';
        const params = new URLSearchParams({ limit: '20' });
        if (search) params.set('search', search);
        if (cursor) params.set('cursor', cursor);
        const data = await api(`/api/accounts?${params}`);
        for (const conta of data.contas) $('acc-list').append(row(conta));
        if (reset && !data.contas.length) $('acc-list').append(el('tr', {}, el('td', { colspan: '3', className: 'muted', text: search ? 'Nenhuma conta encontrada para essa busca. Confira o nome ou o e-mail.' : 'Nenhuma conta encontrada.' })));
        cursor = data.proximoCursor; $('acc-more').hidden = !cursor;
        if (data.podeCriarEquipe && !$('acc-new-type').querySelector('option[value="admin"]')) {
            $('acc-new-type').append(el('option', { value: 'admin', text: TYPE_LABEL.admin }));
        }
        status.textContent = '';
    }
    $('acc-search-form').addEventListener('submit', guard(async event => { event.preventDefault(); search = $('acc-search').value.trim(); await load(true); }));
    $('acc-more').addEventListener('click', guard(() => load(false)));

    // Criação
    $('acc-new').addEventListener('submit', guard(async event => {
        event.preventDefault();
        const nome = $('acc-new-name').value.trim(), email = $('acc-new-email').value.trim(), tipo = $('acc-new-type').value;
        if (nome.length < 2 || !email.includes('@')) { showError('Informe nome e e-mail válidos.'); return; }
        $('acc-new-submit').disabled = true; status.textContent = 'Criando conta…';
        try {
            const data = await api('/api/accounts', { method: 'POST', body: { nome, email, tipo } });
            $('acc-new-name').value = ''; $('acc-new-email').value = '';
            showSecret(`Conta criada para ${data.conta.nome} (${data.conta.email}). Senha temporária:`, data.senhaTemporaria);
            await load(true);
        } finally { $('acc-new-submit').disabled = false; }
    }));

    // Importação CSV (nome;email;tipo). A leitura é local; o servidor revalida cada linha.
    function parseCsv(textValue) {
        const lines = textValue.replace(/^﻿/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const rows = [], problems = [];
        lines.forEach((line, index) => {
            const parts = line.split(/[;,]/).map(part => part.trim().replace(/^"(.*)"$/, '$1').trim());
            if (index === 0 && /^nome$/i.test(parts[0]) && /e-?mail/i.test(parts[1] || '')) return;
            const [nome, email, tipoRaw] = parts, tipo = (tipoRaw || '').toLowerCase();
            if (parts.length !== 3 || !nome || !email?.includes('@') || !['aluno', 'professor', 'avaliador'].includes(tipo)) problems.push(index + 1);
            else rows.push({ nome, email: email.toLowerCase(), tipo });
        });
        return { rows, problems };
    }
    $('acc-import-file').addEventListener('change', guard(async () => {
        importRows = []; $('acc-import-submit').disabled = true; $('acc-import-preview').textContent = '';
        const file = $('acc-import-file').files?.[0];
        if (!file) return;
        if (file.size > 256 * 1024) { showError('O arquivo é grande demais (máximo de 256 KB).'); return; }
        const { rows, problems } = parseCsv(await file.text());
        if (problems.length) { showError(`Linhas com problema no arquivo: ${problems.slice(0, 20).join(', ')}. Corrija e selecione de novo.`); return; }
        if (!rows.length || rows.length > 50) { showError('O arquivo precisa ter de 1 a 50 contas (divida arquivos maiores).'); return; }
        if (new Set(rows.map(item => item.email)).size !== rows.length) { showError('Há e-mails repetidos no arquivo.'); return; }
        importRows = rows; $('acc-import-preview').textContent = `${rows.length} conta(s) prontas para importar.`; $('acc-import-submit').disabled = false;
    }));
    function csvCell(value) { const v = String(value ?? ''); return /[";\n\r]/.test(v) || /^[=+\-@]/.test(v) ? `"${v.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : v; }
    $('acc-import').addEventListener('submit', guard(async event => {
        event.preventDefault();
        if (!importRows.length) return;
        $('acc-import-submit').disabled = true; status.textContent = 'Importando…';
        const data = await api('/api/accounts/import', { method: 'POST', body: { linhas: importRows } });
        const table = el('table', { className: 'table table--flow' }, el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Linha' }), el('th', { scope: 'col', text: 'Nome' }), el('th', { scope: 'col', text: 'Resultado' }))));
        const body = el('tbody'), csv = ['nome;email;tipo;senha_temporaria'];
        for (const item of data.resultados) {
            const origem = importRows[item.linha - 1];
            body.append(el('tr', {}, el('td', { className: 'num', text: String(item.linha) }), el('td', { text: origem?.nome || '' }),
                el('td', {}, item.ok ? el('span', { className: 'chip chip--ok', text: 'Criada' }) : el('span', { className: 'chip chip--danger', text: item.erro }))));
            if (item.ok) csv.push([item.conta.nome, item.conta.email, item.conta.tipo, item.senhaTemporaria].map(csvCell).join(';'));
        }
        table.append(body);
        const box = $('acc-import-results'); box.replaceChildren(el('p', { text: `${data.criadas} de ${data.resultados.length} conta(s) criadas.` }), el('div', { className: 'table-wrap' }, table));
        if (data.interrompida) box.append(el('p', { className: 'callout callout--danger', role: 'alert', text: 'A importação foi interrompida (sem permissão ou serviço indisponível). Baixe as senhas das contas já criadas e importe de novo só as linhas não processadas.' }));
        if (data.criadas) {
            const blob = new Blob(['﻿' + csv.join('\r\n')], { type: 'text/csv;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const link = el('a', { className: 'btn', href: url, download: 'senhas-temporarias.csv', text: 'Baixar senhas temporárias (CSV)' });
            link.addEventListener('click', () => setTimeout(() => URL.revokeObjectURL(url), 60000));
            box.append(el('p', { className: 'callout callout--warn', text: 'As senhas aparecem só neste arquivo e só agora. Guarde-o em local seguro e apague depois de entregar as senhas.' }), link);
        }
        importRows = []; $('acc-import-file').value = ''; $('acc-import-preview').textContent = '';
        await load(true);
    }));

    // Alteração de nome/e-mail
    function openEdit(conta) {
        editing = conta; $('acc-edit-name').value = conta.nome; $('acc-edit-email').value = conta.email;
        openDialog('acc-edit', $('acc-edit-name'));
    }
    $('acc-edit-cancel').addEventListener('click', cancelDialog['acc-edit']);
    $('acc-edit-form').addEventListener('submit', guard(async event => {
        event.preventDefault();
        if (!editing) return;
        status.textContent = 'Salvando…';
        await api(`/api/accounts/${encodeURIComponent(editing.id)}`, { method: 'PATCH', body: { nome: $('acc-edit-name').value.trim(), email: $('acc-edit-email').value.trim() } });
        editing = null; closeDialog('acc-edit'); status.textContent = 'Conta alterada.';
        await load(true); status.textContent = 'Conta alterada.';
    }));

    // Desativar / reativar (com justificativa)
    function openReason(conta, ativo) {
        reasonAction = { conta, ativo };
        $('acc-reason-title').textContent = `${ativo ? 'Reativar' : 'Desativar'} a conta de ${conta.nome}`;
        $('acc-reason-submit').textContent = ativo ? 'Reativar conta' : 'Desativar conta';
        $('acc-reason-text').value = ''; openDialog('acc-reason', $('acc-reason-text'));
    }
    $('acc-reason-cancel').addEventListener('click', cancelDialog['acc-reason']);
    $('acc-reason-form').addEventListener('submit', guard(async event => {
        event.preventDefault();
        if (!reasonAction) return;
        const motivo = $('acc-reason-text').value.trim();
        if (motivo.length < 8) { showError('Escreva uma justificativa com pelo menos 8 caracteres.'); return; }
        const { conta, ativo } = reasonAction;
        const data = await api(`/api/accounts/${encodeURIComponent(conta.id)}/${ativo ? 'reactivate' : 'deactivate'}`, { method: 'POST', body: { motivo } });
        reasonAction = null; closeDialog('acc-reason');
        await load(true);
        status.textContent = data.loginAtualizado ? `Conta ${ativo ? 'reativada' : 'desativada'}.`
            : `Conta ${ativo ? 'reativada' : 'desativada'} no METIS, mas o bloqueio de login não pôde ser atualizado agora. Repita a operação em alguns minutos.`;
    }));

    // 070: perda do celular — apaga a verificação; no próximo acesso a pessoa cadastra de novo.
    async function resetMfa(conta) {
        if (!await confirmAction('Redefinir a verificação em duas etapas', `Redefinir a verificação em duas etapas de ${conta.nome}? As sessões abertas dela serão encerradas e ela cadastrará o aplicativo de novo no próximo acesso.`, 'Redefinir verificação')) return;
        status.textContent = 'Redefinindo…';
        await api(`/api/accounts/${encodeURIComponent(conta.id)}/reset-mfa`, { method: 'POST', body: {} });
        status.textContent = 'Verificação redefinida. Se a senha também pode ter vazado, use "Redefinir acesso" antes de a pessoa entrar de novo.';
    }

    // Redefinir acesso: nova senha temporária, troca obrigatória no próximo login.
    async function resetAccess(conta) {
        if (!await confirmAction('Redefinir acesso', `Gerar uma nova senha temporária para ${conta.nome}? A senha atual deixará de valer.`, 'Gerar nova senha')) return;
        status.textContent = 'Redefinindo…';
        const data = await api(`/api/accounts/${encodeURIComponent(conta.id)}/reset-access`, { method: 'POST', body: {} });
        showSecret(`Nova senha temporária de ${conta.nome} (${conta.email}):`, data.senhaTemporaria);
        await load(true);
    }

    try {
        // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
        // A página não busca /api/config nem cria outro cliente Supabase. Quem decide o acesso é o servidor (403 abaixo).
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { status.textContent = ''; return; } // a moldura já mostra "sem acesso": não chama /api/accounts à toa
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        await load(true);
        $('acc-new-submit').disabled = false; $('acc-search-submit').disabled = false;
    } catch (e) {
        if (e.message === 'sessão') return;
        status.textContent = '';
        showError(e.status === 403 ? 'Sua conta não tem acesso à gestão de contas.' : e.message);
    }
})();
