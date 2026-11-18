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
    const MONTH = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
    const WEEKDAY = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
    const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
    const pad = number => String(number).padStart(2, '0');
    // Dia e hora no fuso de Brasília, independente do fuso do navegador.
    function brasilia(date) {
        const out = {};
        for (const part of new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(date)) if (part.type !== 'literal') out[part.type] = Number(part.value);
        return { y: out.year, m: out.month, d: out.day, hh: out.hour, mm: out.minute, wd: new Date(Date.UTC(out.year, out.month - 1, out.day)).getUTCDay() };
    }
    const dayNumber = parts => Date.UTC(parts.y, parts.m - 1, parts.d) / 86400000;
    // Situação em palavra (nunca só cor): cumprido, encerrado, atrasado, vence hoje/amanhã/em N dias ou no prazo.
    function situation(item, now) {
        const { d, due } = item;
        if (d.situacao === 'cumprido') return { text: 'Cumprido', tone: 'chip--ok', done: true };
        if (d.situacao === 'cumprido_com_atraso') return { text: 'Cumprido com atraso', tone: 'chip--warn', done: true };
        if (d.situacao === 'encerrado') return { text: 'Encerrado', tone: 'chip--plain', done: true };
        if (!due) return { text: STATE[d.situacao] || d.situacao, tone: CHIP[d.situacao] || 'chip--plain', done: false };
        const days = dayNumber(brasilia(due)) - dayNumber(brasilia(now));
        if (d.situacao === 'atrasado' || now > due) return { text: days < 0 ? `Atrasado há ${-days} ${days === -1 ? 'dia' : 'dias'}` : 'Atrasado', tone: 'chip--danger', done: false };
        if (days === 0) return { text: 'Vence hoje', tone: 'chip--warn', done: false };
        if (days === 1) return { text: 'Vence amanhã', tone: 'chip--warn', done: false };
        if (days <= 7) return { text: `Vence em ${days} dias`, tone: 'chip--warn', done: false };
        return { text: 'No prazo', tone: 'chip--action', done: false };
    }
    function row(item, parts, now) {
        const { p, d } = item, state = situation(item, now);
        const day = el('p', { className: 'prazo__dia num', text: parts ? String(parts.d) : '—' }); if (parts) day.append(el('small', { text: MONTH[parts.m - 1].slice(0, 3) }));
        const who = papel === 'orientador' ? `${p.aluno} · ${p.titulo_projeto}` : p.titulo_projeto;
        const text = el('div', { className: 'prazo__txt' }, el('strong', { text: d.titulo }), el('p', { className: 'muted', text: `${TYPE[d.tipo] || d.tipo} · ${who}` }),
            el('p', { className: 'muted', text: parts ? `${capital(WEEKDAY[parts.wd])}, ${pad(parts.d)}/${pad(parts.m)}/${parts.y}, até ${pad(parts.hh)}h${pad(parts.mm)}` : 'Sem data definida' }));
        if (d.prorrogado) text.append(el('p', { className: 'muted', text: `O prazo foi prorrogado individualmente. O prazo geral era ${fmt(d.vence_geral)}.` }));
        return el('article', { className: `prazo${state.done ? ' is-feito' : ''}` }, day, text, el('span', { className: `chip ${state.tone} md-${d.situacao}`, text: state.text }));
    }
    const status = $('md-status'), error = $('md-error');
    let papel = null;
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
        const data = payload.data, box = $('md-projects'), filterBox = $('md-filter');
        papel = data.papel;
        if (data.papel === 'orientador') $('md-intro').textContent = 'Prazos dos seus orientandos: o prazo geral da campanha e, quando houver, a prorrogação individual de cada um.';
        const ids = new Set((ready?.itens || []).map(entry => entry?.id)), tabs = $('agenda-abas');
        if (tabs && ids.has('calendar') && ids.has('my-deadlines')) tabs.hidden = false;
        // Apresentação: todos os prazos numa lista cronológica por mês, com a situação em palavra. Só reorganiza o que a API já manda.
        const all = [];
        for (const p of data.projetos) for (const d of p.prazos) all.push({ p, d, due: d.vence_efetivo ? new Date(d.vence_efetivo) : null });
        all.sort((a, b) => (a.due && b.due ? a.due - b.due : a.due ? -1 : b.due ? 1 : 0));
        const isOpen = item => item.d.situacao === 'pendente' || item.d.situacao === 'atrasado';
        let view = null;
        function draw() {
            const open = all.filter(isOpen), closed = all.filter(item => !isOpen(item));
            if (view === null) view = open.length ? 'aberto' : 'todos';
            const shown = view === 'aberto' ? open : view === 'concluido' ? closed : all, now = new Date();
            if (filterBox) {
                filterBox.hidden = !all.length; filterBox.replaceChildren();
                for (const [key, label, total] of [['aberto', 'Em aberto', open.length], ['concluido', 'Concluídos', closed.length], ['todos', 'Todos', all.length]]) {
                    const button = el('button', { type: 'button', 'aria-pressed': String(view === key), text: `${label} ` }); button.append(el('span', { className: 'num', text: String(total) }));
                    button.addEventListener('click', () => { view = key; draw(); }); filterBox.append(button);
                }
            }
            box.replaceChildren();
            let month = null, section = null, counter = null, count = 0;
            for (const item of shown) {
                const parts = item.due ? brasilia(item.due) : null, key = parts ? `${parts.y}-${parts.m}` : 'sem-data';
                if (key !== month) {
                    month = key; count = 0; section = el('section', { className: 'agenda-mes card' }); counter = el('span', { className: 'conta' });
                    section.append(el('div', { className: 'card__head' }, el('h3', { className: 'h-sec', text: parts ? `${capital(MONTH[parts.m - 1])} de ${parts.y}` : 'Sem data definida' }), counter)); box.append(section);
                }
                count++; counter.textContent = `${count} ${count === 1 ? 'prazo' : 'prazos'}`; section.append(row(item, parts, now));
            }
            if (!all.length) {
                box.append(el('div', { className: 'empty' }, el('div', { className: 'empty__mark' }, el('i'), el('i'), el('i')), el('h3', { text: 'Nenhum prazo por enquanto' }), el('p', { text: data.projetos.length ? 'A coordenação ainda não definiu prazos para os seus projetos.' : 'Nenhum projeto com prazos.' })));
            } else if (!shown.length) box.append(el('p', { className: 'muted', text: view === 'aberto' ? 'Nenhum prazo em aberto. Tudo em dia.' : 'Nenhum prazo concluído ainda.' }));
        }
        draw();
        status.textContent = '';
    } catch (e) {
        status.textContent = ''; error.textContent = e.message;
    }
})();
