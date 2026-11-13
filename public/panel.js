'use strict';
// 071: painel administrativo. A sessão do painel é um segredo aleatório DESTE navegador; o servidor guarda só o hash.
// Ações de risco: confirmação do código TOTP (verificação recente) + digitação do nome da ação. Tudo como texto.
window.sgtcaPanelReady = (async function () {
    const $ = id => document.getElementById(id);
    const KEY = 'sgtca.painel.sessao';
    const LABEL = { backup_agora: 'Backup agora', verificar_backup: 'Verificar backup', aprovar_deploy: 'Aprovar deploy',
        reiniciar_api: 'Reiniciar API', reiniciar_worker: 'Reiniciar processador' };
    const STATE = { pendente: 'Na fila', executando: 'Executando', concluido: 'Concluído', falhou: 'Falhou', recusado: 'Recusado' };
    const SERVER = { api: 'API', worker: 'Processador de documentos', supabase: 'Banco e login', deploy_timer: 'Deploy automático',
        backup_timer: 'Backup automático', release: 'Versão publicada', deploy_pausado: 'Deploy aguardando aprovação',
        motivo_pausa: 'Motivo da pausa', ultimo_backup: 'Último backup', ultima_verificacao: 'Última verificação', disco_srv: 'Disco ocupado' };
    const error = $('pn-error'), status = $('pn-status');
    let client, session, busy = false, timer = null, current = null;
    const fmt = v => v ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(v)) : '—';
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) { if (k === 'text') node.textContent = v; else node.setAttribute(k, v); }
        for (const c of children) if (c != null) node.append(c);
        return node;
    }
    function showError(m) { error.textContent = m || ''; if (m) error.focus?.(); }
    function panelSecret() {
        let value = null;
        try { value = window.localStorage.getItem(KEY); } catch { /* sem armazenamento */ }
        if (!/^[A-Za-z0-9_-]{43}$/.test(value || '')) {
            const bytes = new Uint8Array(32); crypto.getRandomValues(bytes);
            value = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
            try { window.localStorage.setItem(KEY, value); } catch { /* fica só nesta aba */ }
        }
        return value;
    }
    async function token() {
        const s = (await client.auth.getSession()).data?.session;
        if (!s?.access_token) { window.location.href = '/'; throw new Error('sessão'); }
        return s.access_token;
    }
    async function api(path, body) {
        const headers = { Authorization: `Bearer ${await token()}`, 'X-SGTCA-Painel': session };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const r = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
        let p = null; try { p = await r.json(); } catch { /* sem corpo */ }
        if (r.status === 401) { window.location.href = '/'; throw new Error('sessão'); }
        if (r.status === 403 && p?.code === 'MFA_REQUIRED') { window.location.href = '/mfa'; throw new Error('sessão'); }
        if (r.status === 403 && p?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; throw new Error('sessão'); }
        if (!r.ok) { const f = new Error(typeof p?.error === 'string' && r.status < 500 ? p.error : 'O serviço está indisponível.'); f.code = p?.code; f.status = r.status; throw f; }
        return p?.data;
    }
    // Confirmação forte: código do aplicativo (renova a verificação recente) + nome da ação digitado.
    async function stepUp(acao) {
        const typed = window.prompt?.(`Para confirmar, digite exatamente: ${acao}`);
        if (typed !== acao) { showError('Confirmação não confere. Nada foi feito.'); return false; }
        const code = window.prompt?.('Código de 6 dígitos do aplicativo autenticador:');
        if (!/^\d{6}$/.test(code || '')) { showError('Código inválido.'); return false; }
        const factors = (await client.auth.mfa.listFactors()).data?.totp?.filter(f => f.status === 'verified') || [];
        if (!factors.length) { showError('Esta conta não tem verificação em duas etapas.'); return false; }
        const result = await client.auth.mfa.challengeAndVerify({ factorId: factors[0].id, code });
        if (result.error) { showError('Código incorreto ou expirado.'); return false; }
        return true;
    }
    function render(data) {
        current = data;
        $('pn-window').textContent = `Liberado até ${fmt(data.expira_em)}. ` + (data.risco_ate ? `Ações de risco ativas até ${fmt(data.risco_ate)}.` : 'Ações de risco desativadas.');
        const dados = data.servidor?.dados || {};
        $('pn-server').replaceChildren(...Object.entries(SERVER).map(([k, label]) => el('div', { class: 'pn-card' }, el('dt', { text: label }), el('dd', { text: String(dados[k] || '—') }))),
            el('div', { class: 'pn-card' }, el('dt', { text: 'Atualizado em' }), el('dd', { text: fmt(data.servidor?.atualizado_em) })));
        const pausado = /^[0-9a-f]{40}$/.test(dados.deploy_pausado || '') ? dados.deploy_pausado : null;
        $('pn-deploy').disabled = !pausado || dados.motivo_pausa !== 'migracao-nova';
        $('pn-deploy-note').textContent = !pausado ? 'Nenhum deploy aguardando aprovação.'
            : dados.motivo_pausa === 'migracao-nova' ? `Aguardando: ${pausado.slice(0, 12)} (migração nova).`
            : `Aguardando: ${pausado.slice(0, 12)} — envolve infraestrutura (${dados.motivo_pausa}); aprove pelo terminal.`;
        const t = el('table', {}, el('thead', {}, el('tr', {}, ...['Quando', 'Ação', 'Quem', 'Situação', 'Resultado'].map(x => el('th', { text: x })))));
        const tb = el('tbody');
        for (const p of data.pedidos) tb.append(el('tr', {}, el('td', { text: fmt(p.criado_em) }), el('td', { text: LABEL[p.acao] || p.acao }),
            el('td', { text: p.autor }), el('td', { text: STATE[p.estado] || p.estado }), el('td', { text: p.resultado || '' })));
        if (!data.pedidos.length) tb.append(el('tr', {}, el('td', { colspan: '5', text: 'Nenhum pedido ainda.' })));
        t.append(tb); $('pn-requests').replaceChildren(t);
    }
    async function refresh() {
        try { render(await api('/api/panel/state')); status.textContent = ''; $('pn-main').hidden = false; $('pn-activate').hidden = true; }
        catch (e) {
            if (e.message === 'sessão') return;
            clearInterval(timer); timer = null; $('pn-main').hidden = true;
            if (e.code === 'PAINEL_SEM_LIBERACAO') { $('pn-activate').hidden = false; status.textContent = 'Digite o código de ativação mostrado no terminal.'; }
            else { status.textContent = ''; showError(e.message); }
        }
    }
    function startPolling() { if (!timer) timer = setInterval(refresh, 10000); }

    $('pn-activate-form').addEventListener('submit', async ev => {
        ev.preventDefault(); if (busy) return; busy = true; showError('');
        try {
            const r = await api('/api/panel/activate', { codigo: $('pn-code').value.trim() });
            $('pn-code').value = '';
            if (!r.ativo) {
                const msg = r.erro === 'liberacao_cancelada' ? 'Código errado demais vezes: a liberação foi cancelada. Peça outra no terminal.'
                    : r.erro === 'em_uso' ? 'O painel desta conta já está aberto em outro dispositivo. Encerre lá ou peça uma nova liberação no terminal.'
                        : 'Código incorreto.';
                showError(msg); return;
            }
            await refresh(); startPolling();
        } catch (e) { if (e.message !== 'sessão') showError(e.message); } finally { busy = false; }
    });
    for (const b of document.querySelectorAll('[data-acao]')) {
        b.addEventListener('click', async () => {
            if (busy) return; busy = true; showError('');
            const acao = b.dataset.acao, risco = b.dataset.risco === '1';
            try {
                if (risco) { if (!(await stepUp(acao))) return; }
                else if (!window.confirm?.(`Pedir: ${LABEL[acao]}?`)) return;
                const parametro = acao === 'aprovar_deploy' ? current?.servidor?.dados?.deploy_pausado : null;
                await api('/api/panel/requests', { acao, parametro, confirmacao: acao });
                status.textContent = 'Pedido registrado; o servidor executa em instantes.'; await refresh();
            } catch (e) { if (e.message !== 'sessão') showError(e.message); } finally { busy = false; }
        });
    }
    $('pn-acc-form').addEventListener('submit', async ev => {
        ev.preventDefault(); if (busy) return; busy = true; showError('');
        try {
            const q = new URLSearchParams({ search: $('pn-acc-search').value.trim(), limit: '20' });
            const r = await fetch(`/api/access-admin/people?${q}`, { headers: { Authorization: `Bearer ${await token()}` }, cache: 'no-store' });
            const p = await r.json().catch(() => null);
            if (!r.ok) throw new Error(r.status === 403 ? 'Sua conta não pode consultar pessoas (gestor de permissões).' : 'Consulta indisponível.');
            const t = el('table', {}, el('thead', {}, el('tr', {}, ...['Pessoa', 'Situação', 'Ações'].map(x => el('th', { text: x })))));
            const tb = el('tbody');
            for (const person of p.data?.pessoas || []) {
                const acts = el('td', { class: 'pn-actions' });
                const end = el('button', { class: 'button secondary', type: 'button', text: 'Encerrar sessões' });
                end.addEventListener('click', async () => {
                    if (!window.confirm?.(`Encerrar todas as sessões de ${person.nome}?`)) return;
                    try { await api(`/api/panel/accounts/${encodeURIComponent(person.id)}/end-sessions`, {}); status.textContent = 'Sessões encerradas.'; }
                    catch (e) { if (e.message !== 'sessão') showError(e.message); }
                });
                const del = el('button', { class: 'button secondary pn-risk', type: 'button', text: '⚠ Excluir conta' });
                del.addEventListener('click', async () => {
                    try {
                        if (!window.confirm?.(`Excluir a conta de ${person.nome}? O login é apagado, as funções são revogadas e nome e e-mail são substituídos (pseudonimização); o histórico acadêmico e a auditoria continuam ligados ao identificador interno.`)) return;
                        if (!(await stepUp('excluir_conta'))) return;
                        const r2 = await api(`/api/panel/accounts/${encodeURIComponent(person.id)}/delete`, { confirmacao: 'excluir_conta' });
                        status.textContent = r2.loginRemovido ? 'Conta excluída.' : 'Conta anonimizada e desativada; o login não pôde ser apagado agora — repita mais tarde.';
                    } catch (e) { if (e.message !== 'sessão') showError(e.message); }
                });
                acts.append(end, del);
                tb.append(el('tr', {}, el('td', { text: person.nome }), el('td', { text: person.ativo ? 'Ativa' : 'Inativa' }), acts));
            }
            if (!tb.children.length) tb.append(el('tr', {}, el('td', { colspan: '3', text: 'Ninguém encontrado.' })));
            t.append(tb); $('pn-acc-list').replaceChildren(t);
        } catch (e) { if (e.message !== 'sessão') showError(e.message); } finally { busy = false; }
    });
    $('pn-close').addEventListener('click', async () => {
        if (!window.confirm?.('Encerrar o painel neste dispositivo? Para voltar será preciso uma nova liberação pelo terminal.')) return;
        try { await api('/api/panel/close', {}); } catch { /* segue */ }
        try { window.localStorage.removeItem(KEY); } catch { /* nada */ }
        window.location.href = '/home';
    });

    try {
        const r = await fetch('/api/config', { cache: 'no-store' });
        if (!r.ok) throw new Error('Não foi possível iniciar a página.');
        const config = await r.json();
        client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
        session = panelSecret();
        await token(); await refresh(); if (!$('pn-main').hidden) startPolling();
    } catch (e) { if (e.message !== 'sessão') { status.textContent = ''; showError(e.message); } }
})();
