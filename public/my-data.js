'use strict';
// 069: exportação dos próprios dados e (para a coordenação) política de retenção. Exibição só por textContent.
window.sgtcaMyDataReady = (async function () {
    const $ = id => document.getElementById(id);
    const LABEL = { avisos_lidos: 'Avisos já lidos', mensagens_projetos_arquivados: 'Mensagens de projetos arquivados',
        eventos_auditoria: 'Registros de auditoria', contas_inativas: 'Contas desativadas' };
    const error = $('md-error'), status = $('md-status');
    let client, owner, policy = [], busy = false;
    const fmt = v => v ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(v)) : '—';
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) { if (key === 'text') node.textContent = value; else node.setAttribute(key, value); }
        for (const child of children) if (child != null) node.append(child);
        return node;
    }
    function showError(message) { error.textContent = message || ''; if (message) error.focus?.(); }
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
        if (!response.ok) { const f = new Error(typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'O serviço está indisponível. Tente novamente.'); f.status = response.status; throw f; }
        return payload?.data;
    }
    function renderPolicy() {
        $('rt-rows').replaceChildren(...policy.map(p => el('tr', {}, el('td', { text: LABEL[p.categoria] || p.categoria }),
            el('td', { text: p.dias == null ? 'Indefinido' : `${p.dias} dias` }),
            el('td', { text: p.dias == null ? '—' : (p.atingidos_hoje == null ? 'prévia indisponível' : String(p.atingidos_hoje)) }),
            el('td', { text: p.atualizado_em ? `${fmt(p.atualizado_em)} por ${p.atualizado_por || '—'}` : '—' }))));
        const keep = $('rt-category').value;
        $('rt-category').replaceChildren(...policy.map(p => el('option', { value: p.categoria, text: LABEL[p.categoria] || p.categoria })));
        if (keep) $('rt-category').value = keep;
    }
    $('md-export').addEventListener('click', async () => {
        if (busy) return;
        busy = true; showError(''); status.textContent = 'Preparando o arquivo…';
        try {
            const response = await request('/api/my-data/export', { raw: true });
            const url = URL.createObjectURL(await response.blob());
            const link = el('a', { href: url, download: `meus-dados-sgtca-${new Date().toISOString().slice(0, 10)}.json` });
            document.body.append(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            status.textContent = 'Arquivo baixado. Guarde-o em local seguro: ele contém suas mensagens e seu histórico.';
        } catch (e) { if (e.message !== 'sessão') { status.textContent = ''; showError(e.message); } }
        finally { busy = false; }
    });
    $('rt-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return;
        const categoria = $('rt-category').value, current = policy.find(p => p.categoria === categoria);
        const raw = $('rt-days').value.trim(), motivo = $('rt-reason').value.trim();
        const dias = raw === '' ? null : Number(raw);
        if (dias !== null && (!Number.isInteger(dias) || dias < 30 || dias > 3650)) { showError('Use de 30 a 3650 dias, ou deixe vazio para indefinido.'); return; }
        if (motivo.length < 8) { showError('Escreva a justificativa ou a referência da aprovação (pelo menos 8 caracteres).'); return; }
        busy = true; showError('');
        try {
            await request(`/api/retention/${encodeURIComponent(categoria)}`, { method: 'PUT', body: { dias, versao: current.versao, motivo } });
            policy = await request('/api/retention'); renderPolicy();
            $('rt-days').value = ''; $('rt-reason').value = ''; status.textContent = 'Prazo salvo. Nada foi apagado.';
        } catch (e) { if (e.message !== 'sessão') showError(e.message); }
        finally { busy = false; }
    });
    try {
        // Dentro da <metis-shell>: cliente e sessão são da moldura (window.metis). Quem decide o acesso é o servidor.
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) return;
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        await token();
        $('md-export').disabled = false;
        try { policy = await request('/api/retention'); renderPolicy(); $('rt-panel').hidden = false; }
        catch (e) { if (e.status !== 403 && e.message !== 'sessão') showError(e.message); }
    } catch (e) { if (e.message !== 'sessão') showError(e.message); }
})();
