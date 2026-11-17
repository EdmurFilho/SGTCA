'use strict';
// 067: prazos do aluno (próprio projeto) ou do orientador (orientandos). Somente consulta; sem justificativas.
window.sgtcaMyDeadlinesReady = (async function () {
    const $ = id => document.getElementById(id);
    const TYPE = { entrega_versao: 'Entrega de versão', versao_final: 'Versão final', informativo: 'Informativo' };
    const STATE = { pendente: 'Pendente', atrasado: 'Atrasado', cumprido: 'Cumprido', cumprido_com_atraso: 'Cumprido com atraso', encerrado: 'Encerrado' };
    const CHIP = { pendente: 'chip--warn', atrasado: 'chip--danger', cumprido: 'chip--ok', cumprido_com_atraso: 'chip--warn', encerrado: 'chip--plain' };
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
        // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). Quem decide o acesso é o servidor.
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { status.textContent = ''; return; }
        const client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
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
            const table = el('table', { className: 'table table--stack' }, el('thead', {}, el('tr', {}, ...['Prazo', 'Tipo', 'Prazo geral', 'Prazo efetivo', 'Situação'].map(t => el('th', { text: t })))));
            const body = el('tbody');
            for (const d of p.prazos) {
                const efetivo = el('td', { className: 'num', 'data-label': 'Prazo efetivo', text: fmt(d.vence_efetivo) });
                if (d.prorrogado) efetivo.append(el('div', { className: 'muted', text: 'prorrogado individualmente' }));
                body.append(el('tr', {}, el('td', { 'data-label': 'Prazo', text: d.titulo }), el('td', { 'data-label': 'Tipo', text: TYPE[d.tipo] || d.tipo }), el('td', { className: 'num', 'data-label': 'Prazo geral', text: fmt(d.vence_geral) }), efetivo,
                    el('td', { 'data-label': 'Situação' }, el('span', { className: `chip ${CHIP[d.situacao] || 'chip--plain'} md-${d.situacao}`, text: STATE[d.situacao] || d.situacao }))));
            }
            if (!p.prazos.length) body.append(el('tr', {}, el('td', { className: 'muted', colspan: '5', text: 'A coordenação ainda não definiu prazos.' })));
            table.append(body);
            box.append(el('section', { className: 'md-project card' }, el('div', { className: 'card__head' }, el('h2', { className: 'h-sec', text: data.papel === 'orientador' ? p.aluno : p.titulo_projeto }),
                data.papel === 'orientador' ? el('p', { className: 'muted', text: p.titulo_projeto }) : null), el('div', { className: 'table-wrap' }, table)));
        }
        status.textContent = '';
    } catch (e) {
        status.textContent = ''; error.textContent = e.message;
    }
})();
