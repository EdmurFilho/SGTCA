'use strict';

(function () {
    // Apresentação dos avisos: tempo relativo ("há 2 h") e ícone por tipo. Só formatação, sem dados novos.
    const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const ICONS = { nova_mensagem: 'message-square', nova_versao: 'file-up', revisao_concluida: 'clipboard-check', sistema: 'info' };
    function relativeTime(value, now = new Date()) {
        const date = new Date(value);
        if (!Number.isFinite(date.getTime())) return '';
        const minutes = Math.floor((now.getTime() - date.getTime()) / 60000);
        if (minutes < 1) return 'agora';
        if (minutes < 60) return `há ${minutes} min`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `há ${hours} h`;
        const days = Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) / 86400000);
        if (days <= 1) return 'ontem';
        if (days < 7) return `há ${days} dias`;
        return `${date.getDate()} ${MONTHS[date.getMonth()]}${date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`}`;
    }
    function iconFor(item) {
        if (ICONS[item.tipo]) return ICONS[item.tipo];
        return typeof item.link === 'string' && item.link.startsWith('/calendar') ? 'calendar-clock' : 'bell';
    }

    // Shared by the home preview and the complete notification history.
    window.SgtcaNotifications = {
        relativeTime,
        async start(client) {
            const panel = document.getElementById('notifications-panel');
            const list = document.getElementById('notification-list');
            const count = document.getElementById('notification-count');
            const status = document.getElementById('notification-status');
            const error = document.getElementById('notification-error');
            const refresh = document.getElementById('notification-refresh');
            const more = document.getElementById('notification-more');
            const filter = document.getElementById('notification-filter');
            const limit = panel.dataset.preview === 'true' ? 10 : 20;
            let owner, busy = false, blocked = false, cursor = null, unread = 0, appliedFilter = 'false';
            let items = [];

            function node(tag, text, className) {
                const element = document.createElement(tag);
                if (text !== undefined) element.textContent = text;
                if (className) element.className = className;
                return element;
            }

            function destination(value) {
                if (typeof value !== 'string' || !/^\/(?:messages|project|teacher|review|archive-admin|my-published|calendar|campaigns)(?:[?#][a-z0-9_/?=&%#.-]*)?$/i.test(value)) return null;
                return value;
            }

            function block(message) {
                blocked = true; items = []; cursor = null;
                list.replaceChildren(); count.textContent = ''; status.textContent = '';
                error.textContent = message;
                controls();
            }

            async function request(path, method = 'GET') {
                const { data, error: sessionError } = await client.auth.getSession();
                const session = data?.session;
                if (sessionError || !session?.access_token || !session.user?.id || (owner && owner !== session.user.id)) {
                    block('Sua sessão mudou ou expirou. Entre novamente para consultar os avisos.');
                    throw new Error(error.textContent);
                }
                owner = session.user.id;
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 15000);
                try {
                    const response = await fetch(path, { method, headers: { Authorization: `Bearer ${session.access_token}` }, signal: controller.signal, cache: 'no-store' });
                    const payload = await response.json().catch(() => ({}));
                    if (response.status === 401 || response.status === 403) {
                        block(response.status === 401 ? 'Sua sessão expirou. Entre novamente.' : 'Sua conta não tem acesso aos avisos. Procure a coordenação.');
                        throw new Error(error.textContent);
                    }
                    if (!response.ok) throw new Error(payload.error || 'Não foi possível concluir a operação. Tente novamente.');
                    // Do not render data from a request started in another account.
                    const current = await client.auth.getSession();
                    if (blocked || current.error || current.data?.session?.user?.id !== owner) {
                        block('Sua sessão mudou. Entre novamente para consultar os avisos.');
                        throw new Error(error.textContent);
                    }
                    return payload.data;
                } catch (failure) {
                    if (failure.name === 'AbortError') throw new Error('A consulta demorou mais que o esperado. Tente novamente.');
                    if (failure.name === 'TypeError') throw new Error('Não foi possível conectar. Confira sua conexão e tente novamente.');
                    throw failure;
                } finally { clearTimeout(timer); }
            }

            function controls() {
                refresh.disabled = busy || blocked;
                if (filter) filter.disabled = busy || blocked;
                more.disabled = busy || blocked;
                more.hidden = !cursor || blocked || panel.dataset.preview === 'true';
                panel.setAttribute('aria-busy', String(busy));
                for (const button of list.querySelectorAll('button')) button.disabled = busy || blocked;
            }

            function render() {
                list.replaceChildren();
                count.textContent = `${unread} ${unread === 1 ? 'não lida' : 'não lidas'}`;
                if (!items.length) {
                    const empty = node('div', undefined, 'n-empty empty'), mark = node('div', undefined, 'empty__mark');
                    for (let i = 0; i < 3; i++) mark.append(node('i'));
                    empty.append(mark, node('h3', appliedFilter === 'true' ? 'Tudo em dia' : 'Nenhum aviso por enquanto'),
                        node('p', appliedFilter === 'true' ? 'Você não tem notificações não lidas.' : 'Os avisos do seu projeto aparecerão aqui: mensagens, versões e pareceres.'));
                    list.append(empty);
                }
                const now = new Date();
                for (const item of items) {
                    // Classes n-* (notifications.css, páginas antigas) + classes do metis.css (páginas na moldura).
                    const card = node('article', undefined, `n-card card card__body${item.lida_em ? '' : ' n-unread'}`);
                    card.setAttribute('tabindex', '-1');
                    const feedback = node('p', '', 'n-error field__error'); feedback.setAttribute('role', 'alert');
                    const icon = node('span', undefined, `feed__icon${item.lida_em ? '' : ' feed__icon--advance'}`);
                    icon.setAttribute('aria-hidden', 'true');
                    icon.innerHTML = `<svg class="i i--sm"><use href="/assets/metis-icons.svg#${iconFor(item)}"/></svg>`; // nome vindo de lista fixa
                    const heading = node('div', undefined, 'n-heading row row--between');
                    heading.append(node('h3', item.titulo, 'h-sub'), node('span', item.lida_em ? 'Lida' : 'Não lida', item.lida_em ? 'n-state chip' : 'n-state chip chip--advance'));
                    const time = node('time', relativeTime(item.criado_em, now), 'feed__time num');
                    time.dateTime = item.criado_em;
                    time.title = new Date(item.criado_em).toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'short' });
                    const actions = node('div', undefined, 'n-actions row row--wrap');
                    if (!item.lida_em) {
                        const button = node('button', 'Marcar como lida', 'n-button btn btn--sm'); button.type = 'button';
                        button.setAttribute('aria-label', `Marcar como lida: ${item.titulo}`);
                        button.addEventListener('click', () => markRead(item, feedback)); actions.append(button);
                    }
                    const href = destination(item.link);
                    if (href) { const link = node('a', 'Ver detalhes →', 'n-link btn btn--sm btn--ghost'); link.href = href; actions.append(link); }
                    const body = node('div', undefined, 'n-body stack stack--sm');
                    body.append(heading, node('p', item.corpo || '', 'ink-2'), actions, feedback);
                    const line = node('div', undefined, 'feed__item'); line.append(icon, body, time);
                    card.append(line); list.append(card);
                }
                status.textContent = `${items.length} ${items.length === 1 ? 'notificação exibida' : 'notificações exibidas'}.${cursor ? ' Há avisos mais antigos.' : ''}`;
                controls();
            }

            async function load(append = false) {
                if (busy || blocked) return;
                busy = true; error.textContent = ''; controls();
                const selected = filter?.value || 'false';
                try {
                    const params = new URLSearchParams({ limit: String(limit), unread: selected });
                    if (append && cursor) params.set('cursor', cursor);
                    const data = await request(`/api/notifications?${params}`);
                    if (!Array.isArray(data?.notificacoes) || !Number.isSafeInteger(data.naoLidas)
                        || data.naoLidas < 0 || !(data.proximoCursor === null || typeof data.proximoCursor === 'string')) throw new Error('A resposta dos avisos está incompleta. Tente atualizar.');
                    const combined = append ? [...items, ...data.notificacoes] : data.notificacoes;
                    items = [...new Map(combined.map(item => [item.id, item])).values()];
                    unread = data.naoLidas; cursor = data.proximoCursor; appliedFilter = selected;
                    render();
                } catch (failure) {
                    error.textContent = failure.message;
                    if (filter) filter.value = appliedFilter;
                    if (!blocked) status.textContent = items.length ? 'A lista anterior foi mantida. Tente atualizar novamente.' : 'Não foi possível carregar os avisos.';
                } finally { busy = false; controls(); }
            }

            async function markRead(item, feedback) {
                if (busy || blocked || item.lida_em) return;
                const position = items.indexOf(item);
                busy = true; error.textContent = ''; feedback.textContent = ''; controls();
                try {
                    const data = await request(`/api/notifications/${encodeURIComponent(item.id)}/read`, 'PATCH');
                    if (data?.notificacao?.id !== item.id || !data.notificacao.lida_em) throw new Error('Não foi possível confirmar a leitura. Tente novamente.');
                    item.lida_em = data.notificacao.lida_em;
                    unread = Math.max(0, unread - 1);
                    if (appliedFilter === 'true') items = items.filter(row => row.id !== item.id);
                    render(); status.textContent = 'Notificação marcada como lida.';
                    // Keep keyboard focus near the action, without jumping to the list footer.
                    const target = list.querySelectorAll('article')[Math.min(position, items.length - 1)] || status;
                    target.focus({ preventScroll: true });
                } catch (failure) { if (!blocked) feedback.textContent = `${failure.message} A leitura não foi confirmada; você pode tentar novamente.`; }
                finally { busy = false; controls(); }
            }

            refresh.addEventListener('click', () => load());
            more.addEventListener('click', () => load(true));
            if (filter) filter.addEventListener('change', () => load());
            client.auth.onAuthStateChange?.((_event, session) => {
                if (owner && session?.user?.id !== owner) block('Sua sessão mudou ou terminou. Entre novamente para consultar os avisos.');
            });
            await load();
        },
    };
})();
