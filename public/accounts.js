'use strict';
// 066: contas de usuários (secretaria). Todo o controle de permissão é do servidor; esta página só monta pedidos.
// Senhas temporárias são mostradas uma única vez e nunca são gravadas no navegador.
window.sgtcaAccountsReady = (async function () {
    const $ = id => document.getElementById(id);
    const TYPE_LABEL = { aluno: 'Aluno', professor: 'Professor', avaliador: 'Avaliador externo', admin: 'Equipe de gestão' };
    const error = $('acc-error'), status = $('acc-status');
    let client, owner, cursor = null, search = '', editing = null, reasonAction = null, importRows = [];

    function showError(message) { error.textContent = message || ''; if (message) error.focus?.(); }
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
    function row(conta) {
        const badges = el('p', {},
            el('span', { className: 'acc-badge', text: TYPE_LABEL[conta.tipo] || conta.tipo }),
            el('span', { className: 'acc-badge', text: conta.ativo ? 'Ativa' : 'Desativada' }),
            conta.trocaSenhaPendente ? el('span', { className: 'acc-badge', text: 'Senha temporária' }) : null,
            conta.privilegiada ? el('span', { className: 'acc-badge', text: 'Conta de gestão' }) : null);
        const actions = el('div', { className: 'acc-actions' });
        if (conta.gerenciavel) {
            const button = (label, handler) => { const b = el('button', { className: 'button secondary', type: 'button', text: label }); b.addEventListener('click', guard(handler)); actions.append(b); };
            button('Alterar nome/e-mail', () => openEdit(conta));
            if (conta.ativo) {
                button('Redefinir acesso', () => resetAccess(conta));
                button('Redefinir verificação em duas etapas', () => resetMfa(conta));
                button('Desativar', () => openReason(conta, false));
            } else button('Reativar', () => openReason(conta, true));
        } else actions.append(el('span', { className: 'muted', text: 'Somente o gestor de permissões altera esta conta.' }));
        return el('article', { className: 'acc-row' }, el('h3', { text: conta.nome }), el('p', { text: conta.email }), badges, actions);
    }
    async function load(reset) {
        if (reset) { cursor = null; $('acc-list').replaceChildren(); }
        status.textContent = 'Carregando…';
        const params = new URLSearchParams({ limit: '20' });
        if (search) params.set('search', search);
        if (cursor) params.set('cursor', cursor);
        const data = await api(`/api/accounts?${params}`);
        for (const conta of data.contas) $('acc-list').append(row(conta));
        if (reset && !data.contas.length) $('acc-list').append(el('p', { className: 'muted', text: 'Nenhuma conta encontrada.' }));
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
        const table = el('table', { className: 'acc-results' }, el('thead', {}, el('tr', {}, el('th', { text: 'Linha' }), el('th', { text: 'Nome' }), el('th', { text: 'Resultado' }))));
        const body = el('tbody'), csv = ['nome;email;tipo;senha_temporaria'];
        for (const item of data.resultados) {
            const origem = importRows[item.linha - 1];
            body.append(el('tr', {}, el('td', { text: String(item.linha) }), el('td', { text: origem?.nome || '' }), el('td', { text: item.ok ? 'Criada' : item.erro })));
            if (item.ok) csv.push([item.conta.nome, item.conta.email, item.conta.tipo, item.senhaTemporaria].map(csvCell).join(';'));
        }
        table.append(body);
        const box = $('acc-import-results'); box.replaceChildren(el('p', { text: `${data.criadas} de ${data.resultados.length} conta(s) criadas.` }), table);
        if (data.interrompida) box.append(el('p', { className: 'alert', text: 'A importação foi interrompida (sem permissão ou serviço indisponível). Baixe as senhas das contas já criadas e importe de novo só as linhas não processadas.' }));
        if (data.criadas) {
            const blob = new Blob(['﻿' + csv.join('\r\n')], { type: 'text/csv;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const link = el('a', { className: 'button', href: url, download: 'senhas-temporarias.csv', text: 'Baixar senhas temporárias (CSV)' });
            link.addEventListener('click', () => setTimeout(() => URL.revokeObjectURL(url), 60000));
            box.append(el('p', { className: 'muted', text: 'As senhas aparecem só neste arquivo e só agora. Guarde-o em local seguro e apague depois de entregar as senhas.' }), link);
        }
        importRows = []; $('acc-import-file').value = ''; $('acc-import-preview').textContent = '';
        await load(true);
    }));

    // Alteração de nome/e-mail
    function openEdit(conta) {
        editing = conta; $('acc-edit-name').value = conta.nome; $('acc-edit-email').value = conta.email;
        $('acc-reason').hidden = true; $('acc-edit').hidden = false; $('acc-edit-name').focus();
    }
    $('acc-edit-cancel').addEventListener('click', () => { editing = null; $('acc-edit').hidden = true; });
    $('acc-edit-form').addEventListener('submit', guard(async event => {
        event.preventDefault();
        if (!editing) return;
        status.textContent = 'Salvando…';
        await api(`/api/accounts/${encodeURIComponent(editing.id)}`, { method: 'PATCH', body: { nome: $('acc-edit-name').value.trim(), email: $('acc-edit-email').value.trim() } });
        editing = null; $('acc-edit').hidden = true; status.textContent = 'Conta alterada.';
        await load(true); status.textContent = 'Conta alterada.';
    }));

    // Desativar / reativar (com justificativa)
    function openReason(conta, ativo) {
        reasonAction = { conta, ativo };
        $('acc-reason-title').textContent = `${ativo ? 'Reativar' : 'Desativar'} a conta de ${conta.nome}`;
        $('acc-reason-text').value = ''; $('acc-edit').hidden = true; $('acc-reason').hidden = false; $('acc-reason-text').focus();
    }
    $('acc-reason-cancel').addEventListener('click', () => { reasonAction = null; $('acc-reason').hidden = true; });
    $('acc-reason-form').addEventListener('submit', guard(async event => {
        event.preventDefault();
        if (!reasonAction) return;
        const motivo = $('acc-reason-text').value.trim();
        if (motivo.length < 8) { showError('Escreva uma justificativa com pelo menos 8 caracteres.'); return; }
        const { conta, ativo } = reasonAction;
        const data = await api(`/api/accounts/${encodeURIComponent(conta.id)}/${ativo ? 'reactivate' : 'deactivate'}`, { method: 'POST', body: { motivo } });
        reasonAction = null; $('acc-reason').hidden = true;
        await load(true);
        status.textContent = data.loginAtualizado ? `Conta ${ativo ? 'reativada' : 'desativada'}.`
            : `Conta ${ativo ? 'reativada' : 'desativada'} no SGTCA, mas o bloqueio de login não pôde ser atualizado agora. Repita a operação em alguns minutos.`;
    }));

    // 070: perda do celular — apaga a verificação; no próximo acesso a pessoa cadastra de novo.
    async function resetMfa(conta) {
        if (!window.confirm(`Redefinir a verificação em duas etapas de ${conta.nome}? As sessões abertas dela serão encerradas e ela cadastrará o aplicativo de novo no próximo acesso.`)) return;
        status.textContent = 'Redefinindo…';
        await api(`/api/accounts/${encodeURIComponent(conta.id)}/reset-mfa`, { method: 'POST', body: {} });
        status.textContent = 'Verificação redefinida. Se a senha também pode ter vazado, use "Redefinir acesso" antes de a pessoa entrar de novo.';
    }

    // Redefinir acesso: nova senha temporária, troca obrigatória no próximo login.
    async function resetAccess(conta) {
        if (!window.confirm(`Gerar uma nova senha temporária para ${conta.nome}? A senha atual deixará de valer.`)) return;
        status.textContent = 'Redefinindo…';
        const data = await api(`/api/accounts/${encodeURIComponent(conta.id)}/reset-access`, { method: 'POST', body: {} });
        showSecret(`Nova senha temporária de ${conta.nome} (${conta.email}):`, data.senhaTemporaria);
        await load(true);
    }

    try {
        const response = await fetch('/api/config', { cache: 'no-store' });
        if (!response.ok) throw new Error('Não foi possível iniciar a página.');
        const config = await response.json();
        client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
        await load(true);
        $('acc-new-submit').disabled = false; $('acc-search-submit').disabled = false;
    } catch (e) {
        if (e.message === 'sessão') return;
        status.textContent = '';
        showError(e.status === 403 ? 'Sua conta não tem acesso à gestão de contas.' : e.message);
    }
})();
