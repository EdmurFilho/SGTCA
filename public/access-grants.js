'use strict';
// 066: concessão e revogação de funções pelo gestor de permissões. Complementa a consulta de access-admin.js,
// que anuncia a pessoa selecionada pelo evento 'sgtca:access-person'. O servidor decide tudo; aqui só pedidos.
window.sgtcaAccessGrantsReady = (async function () {
    const $ = id => document.getElementById(`grant-${id}`);
    const REVOCABLE = new Set(['vigente', 'futura']);
    let client, owner = null, model = null, person = null, busy = false;

    function error(message) { $('error').textContent = message || ''; $('error').hidden = !message; if (message) $('error').focus?.(); }
    function node(tag, value, className) { const result = document.createElement(tag); result.textContent = value; if (className) result.className = className; return result; }
    async function token() {
        const result = await client.auth.getSession(), value = result.data?.session;
        if (result.error || !value?.access_token || (owner && owner !== value.user?.id)) { hideAll(); throw new Error('STALE'); }
        owner = value.user.id; return value.access_token;
    }
    async function api(path, body) {
        const headers = { Authorization: `Bearer ${await token()}` };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
        let payload = null; try { payload = await response.json(); } catch { /* sem corpo */ }
        if (response.status === 403 && (payload?.code === 'MFA_REQUIRED' || payload?.code === 'PASSWORD_CHANGE_REQUIRED')) {
            window.location.href = payload.code === 'MFA_REQUIRED' ? '/mfa' : '/password'; throw new Error('STALE');
        }
        if (!response.ok) {
            const failure = new Error(typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'O serviço está indisponível. Tente novamente.');
            failure.status = response.status; throw failure;
        }
        return payload?.data;
    }
    function hideAll() { model = null; person = null; $('panel').hidden = true; $('form').hidden = true; $('revocable').replaceChildren(); }
    function refreshAccess() { if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('sgtca:access-refresh')); }

    function scopeItems() {
        const type = $('scope-type').value, items = model?.escopos?.[type] || [];
        const show = type !== 'global';
        $('scope-item').hidden = $('scope-item-label').hidden = !show;
        $('scope-item').replaceChildren(...items.map(item => { const option = node('option', item.rotulo); option.value = item.id; return option; }));
        if (show && !items.length) $('scope-item').append(node('option', 'Nenhum item disponível'));
    }
    $('scope-type').addEventListener('change', scopeItems);

    function render() {
        $('revocable').replaceChildren();
        if (!person) { $('person').textContent = 'Selecione uma pessoa acima.'; $('form').hidden = true; $('revoke-title').hidden = true; $('reset-mfa').disabled = true; return; }
        $('person').textContent = `Pessoa selecionada: ${person.pessoa.nome}${person.pessoa.ativo ? '' : ' (conta inativa)'}`;
        $('form').hidden = !person.pessoa.ativo;
        $('reset-mfa').disabled = !person.pessoa.ativo;
        const rows = person.atribuicoes.filter(item => REVOCABLE.has(item.situacao));
        $('revoke-title').hidden = !rows.length;
        for (const item of rows) {
            const name = model.funcoes.find(entry => entry.codigo === item.funcao)?.nome || item.funcao;
            const row = document.createElement('tr'), button = node('button', 'Revogar', 'btn btn--danger-soft btn--sm');
            button.type = 'button';
            button.addEventListener('click', () => revoke(item, name));
            const cells = [['Função', node('strong', name)], ['Abrangência', node('span', item.escopo_rotulo)], ['Ação', button]];
            for (const [label, content] of cells) { const td = document.createElement('td'); td.setAttribute('data-label', label); if (label === 'Ação') td.className = 't-right'; td.append(content); row.append(td); }
            $('revocable').append(row);
        }
    }
    window.addEventListener?.('sgtca:access-person', event => {
        if (!model) return;
        const detail = event.detail;
        person = detail && detail.pessoa && Array.isArray(detail.atribuicoes) ? detail : null;
        error(''); $('status').textContent = ''; render();
    });

    $('form').addEventListener('submit', async event => {
        event.preventDefault();
        if (!person || busy) return;
        error('');
        const escopoTipo = $('scope-type').value, motivo = $('reason').value.trim(), end = $('end').value;
        const escopoId = escopoTipo === 'global' ? null : $('scope-item').value;
        if (escopoTipo !== 'global' && !(model.escopos[escopoTipo] || []).some(item => item.id === escopoId)) { error('Escolha o item da abrangência.'); return; }
        if (motivo.length < 8) { error('Escreva uma justificativa com pelo menos 8 caracteres.'); return; }
        let terminaEm = null;
        if (end) {
            const date = new Date(`${end}T23:59:59`);
            if (!Number.isFinite(date.getTime()) || date <= new Date()) { error('A data de término precisa ser futura.'); return; }
            terminaEm = date.toISOString();
        }
        busy = true; $('submit').disabled = true; $('status').textContent = 'Concedendo…';
        try {
            await api(`/api/access-admin/people/${encodeURIComponent(person.pessoa.id)}/grants`, { funcao: $('function').value, escopoTipo, escopoId, terminaEm, motivo });
            $('reason').value = ''; $('end').value = ''; $('status').textContent = 'Função concedida.';
            refreshAccess();
        } catch (failure) { $('status').textContent = ''; if (failure.message !== 'STALE') error(failure.message); }
        finally { busy = false; $('submit').disabled = false; }
    });

    // 070: perda do celular (conta de equipe só pelo gestor; o servidor confere).
    $('reset-mfa').addEventListener('click', async () => {
        if (busy || !person) return;
        if (!window.confirm?.(`Redefinir a verificação em duas etapas de ${person.pessoa.nome}? As sessões abertas serão encerradas.`)) return;
        busy = true; error(''); $('status').textContent = 'Redefinindo…';
        try { await api(`/api/accounts/${encodeURIComponent(person.pessoa.id)}/reset-mfa`, {}); $('status').textContent = 'Verificação redefinida.'; }
        catch (failure) { $('status').textContent = ''; if (failure.message !== 'STALE') error(failure.message); }
        finally { busy = false; }
    });

    async function revoke(item, name) {
        if (busy || !person) return;
        const motivo = window.prompt?.(`Justificativa para revogar "${name}" (${item.escopo_rotulo}) — 8 a 1000 caracteres:`);
        if (motivo == null) return;
        if (motivo.trim().length < 8) { error('Escreva uma justificativa com pelo menos 8 caracteres.'); return; }
        busy = true; error(''); $('status').textContent = 'Revogando…';
        try {
            await api(`/api/access-admin/grants/${encodeURIComponent(item.id)}/revoke`, { motivo: motivo.trim() });
            $('status').textContent = 'Função revogada.';
            refreshAccess();
        } catch (failure) { $('status').textContent = ''; if (failure.message !== 'STALE') error(failure.message); }
        finally { busy = false; }
    }

    try {
        // Dentro da <metis-shell>: o cliente é da moldura (window.metis). Sem cliente ou com "sem acesso", o painel simplesmente não aparece.
        if (!window.metis) return;
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: o servidor responde */ }
        if (ready?.semAcesso) return;
        client = window.metis.cliente;
        if (!client) return;
        client.auth.onAuthStateChange?.((event, auth) => { if (event === 'SIGNED_OUT' || (owner && auth?.user?.id !== owner)) hideAll(); });
        const data = await api('/api/access-admin/grant-model');
        if (!Array.isArray(data?.funcoes) || !data.funcoes.length || !data.escopos) return;
        model = data;
        $('function').replaceChildren(...data.funcoes.map(item => { const option = node('option', item.nome); option.value = item.codigo; return option; }));
        scopeItems(); $('panel').hidden = false; render();
    } catch (failure) {
        // 403: a conta não gerencia permissões; o painel simplesmente não aparece.
        if (failure.status && failure.status !== 403 && failure.message !== 'STALE') { $('panel').hidden = false; error(failure.message); }
    }
})();
