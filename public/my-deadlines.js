'use strict';
// 067: prazos do aluno (próprio projeto) ou do orientador (orientandos). Somente consulta; sem justificativas.
window.sgtcaMyDeadlinesReady = (async function () {
    const $ = id => document.getElementById(id);
    const TYPE = { entrega_versao: 'Entrega de versão', versao_final: 'Versão final', informativo: 'Informativo' };
    const STATE = { pendente: 'Pendente', atrasado: 'Atrasado', cumprido: 'Cumprido', cumprido_com_atraso: 'Cumprido com atraso', encerrado: 'Encerrado' };
    const fmt = value => value ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '—';
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (key === 'className') node.className = value; else if (key === 'text') node.textContent = value; else node.setAttribute(key, value);
        }
        for (const child of children) if (child != null) node.append(child);
        return node;
    }
    const status = $('md-status'), error = $('md-error');
    try {
        const response = await fetch('/api/config', { cache: 'no-store' });
        if (!response.ok) throw new Error('Não foi possível iniciar a página.');
        const config = await response.json();
        const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
        const session = (await client.auth.getSession()).data?.session;
        if (!session?.access_token) { window.location.href = '/'; return; }
        const answer = await fetch('/api/deadlines/mine', { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store' });
        let payload = null; try { payload = await answer.json(); } catch { /* sem corpo */ }
        if (answer.status === 401) { window.location.href = '/'; return; }
        if (answer.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; return; }
        if (!answer.ok) throw new Error(answer.status < 500 && typeof payload?.error === 'string' ? payload.error : 'O serviço está indisponível. Tente novamente.');
        const data = payload.data, box = $('md-projects');
        if (data.papel === 'orientador') $('md-intro').textContent = 'Prazos dos seus orientandos: o prazo geral da campanha e, quando houver, a prorrogação individual de cada um.';
        if (!data.projetos.length) box.append(el('p', { className: 'muted', text: 'Nenhum projeto com prazos.' }));
        for (const p of data.projetos) {
            const table = el('table', {}, el('thead', {}, el('tr', {}, ...['Prazo', 'Tipo', 'Prazo geral', 'Prazo efetivo', 'Situação'].map(t => el('th', { text: t })))));
            const body = el('tbody');
            for (const d of p.prazos) {
                const efetivo = el('td', { text: fmt(d.vence_efetivo) });
                if (d.prorrogado) efetivo.append(el('div', { className: 'muted', text: 'prorrogado individualmente' }));
                body.append(el('tr', {}, el('td', { text: d.titulo }), el('td', { text: TYPE[d.tipo] || d.tipo }), el('td', { text: fmt(d.vence_geral) }), efetivo,
                    el('td', {}, el('span', { className: `md-badge md-${d.situacao}`, text: STATE[d.situacao] || d.situacao }))));
            }
            if (!p.prazos.length) body.append(el('tr', {}, el('td', { colspan: '5', text: 'A coordenação ainda não definiu prazos.' })));
            table.append(body);
            box.append(el('section', { className: 'md-project' }, el('h2', { text: data.papel === 'orientador' ? p.aluno : p.titulo_projeto }),
                data.papel === 'orientador' ? el('p', { className: 'muted', text: p.titulo_projeto }) : null, table));
        }
        status.textContent = '';
    } catch (e) {
        status.textContent = ''; error.textContent = e.message;
    }
})();
