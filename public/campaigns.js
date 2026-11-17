'use strict';

(function () {
    const POLL_MS = 20000;
    const REQUEST_MS = 15000;

    function textNode(tag, text, className) {
        const element = document.createElement(tag);
        if (text !== undefined) element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    function safeDate(value) {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    function dateLabel(value) {
        const date = safeDate(value);
        return date ? date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'Não informado';
    }

    function stateLabel(value) {
        return ({ rascunho: 'Em preparação', agendada: 'Agendada', aberta: 'Aberta', encerrada: 'Encerrada', cancelada: 'Cancelada' })[value] || 'Estado indisponível';
    }

    function stateChip(value) {
        return ({ aberta: 'chip--ok', agendada: 'chip--advance', cancelada: 'chip--danger', rascunho: 'chip--warn' })[value] || 'chip--plain';
    }

    function domainMessage(code, fallback) {
        const messages = {
            SGTCA_CAMPANHA_FECHADA: 'O período de inscrição desta campanha foi encerrado.',
            SGTCA_ALUNO_NAO_ELEGIVEL: 'Você não está elegível para esta campanha.',
            SGTCA_INSCRICAO_EXISTENTE: 'Já existe uma inscrição para você nesta campanha.',
            SGTCA_OFERTA_INVALIDA: 'Esta oferta não está mais disponível.',
            SGTCA_VAGAS_ESGOTADAS: 'A última vaga desta oferta acabou de ser preenchida. Escolha outra opção.',
            SGTCA_INSCRICAO_EM_TRANSICAO: 'As inscrições estão temporariamente indisponíveis. Atualize a campanha ou tente novamente mais tarde.',
            SGTCA_WORKSPACE_INDISPONIVEL: 'A intervenção está indisponível para esta inscrição. Procure a coordenação.',
        };
        return messages[code] || fallback || 'Não foi possível concluir a operação. Tente novamente.';
    }

    window.SgtcaCampaigns = {
        async start(client) {
            const browser = document.getElementById('campaign-browser');
            const list = document.getElementById('campaign-list');
            const detailPanel = document.getElementById('campaign-detail');
            const detailContent = document.getElementById('campaign-detail-content');
            const refresh = document.getElementById('campaign-refresh');
            const back = document.getElementById('campaign-back');
            const status = document.getElementById('campaign-status');
            const error = document.getElementById('campaign-error');
            let owner = null;
            let blocked = false;
            let busy = false;
            let activeCampaignId = null;
            let campaigns = [];
            let detail = null;
            let pendingAttempt = null;
            let pollTimer = null;
            let clockTimer = null;
            let serverOffset = null;
            let reviewOfferId = null;

            function syncClock(value) {
                const date = safeDate(value);
                serverOffset = date ? date.getTime() - Date.now() : null;
            }

            function canChoose() {
                const opens = safeDate(detail?.abre_em);
                const closes = safeDate(detail?.encerra_em);
                const now = serverOffset === null ? null : Date.now() + serverOffset;
                return detail?.acoes?.inscrever === true && detail.elegivel === true && detail.estado === 'aberta' && now !== null && opens && closes && now >= opens.getTime() && now < closes.getTime();
            }

            function updateCountdown() {
                if (clockTimer) clearTimeout(clockTimer);
                clockTimer = null;
                if (blocked || !detail) return;
                const node = document.getElementById('campaign-countdown');
                const target = safeDate(detail.estado === 'agendada' ? detail.abre_em : detail.encerra_em);
                if (node && target && serverOffset !== null && ['agendada', 'aberta'].includes(detail.estado)) {
                    const seconds = Math.max(0, Math.ceil((target.getTime() - Date.now() - serverOffset) / 1000));
                    const days = Math.floor(seconds / 86400);
                    const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
                    node.textContent = seconds ? `${detail.estado === 'agendada' ? 'Abertura em' : 'Encerra em'} ${days ? `${days}d ` : ''}${clock}` : 'Aguarde a atualização do período pelo servidor.';
                } else if (node) node.textContent = 'Consulte o período da campanha acima.';
                controls();
                clockTimer = setTimeout(updateCountdown, 1000);
            }

            function controls() {
                refresh.disabled = busy || blocked;
                back.disabled = busy || blocked;
                browser.setAttribute('aria-busy', String(busy));
                for (const button of list.querySelectorAll('button')) button.disabled = busy || blocked || button.dataset.allowed !== 'true';
                for (const button of detailContent.querySelectorAll('button')) button.disabled = busy || blocked || (button.dataset.requiresChoice === 'true' && !canChoose());
                for (const input of detailContent.querySelectorAll('input')) input.disabled = busy || blocked || Boolean(pendingAttempt && (pendingAttempt.campaignId !== detail?.id || pendingAttempt.offerId !== input.value)) || input.dataset.available === 'false' || !canChoose();
            }

            function clearPrivateState(message) {
                blocked = true;
                activeCampaignId = null;
                campaigns = [];
                detail = null;
                pendingAttempt = null;
                reviewOfferId = null;
                if (clockTimer) clearTimeout(clockTimer);
                clockTimer = null;
                list.replaceChildren();
                detailContent.replaceChildren();
                detailPanel.hidden = true;
                browser.hidden = false;
                status.textContent = '';
                error.textContent = message;
                if (pollTimer) clearTimeout(pollTimer);
                pollTimer = null;
                controls();
                error.focus?.();
            }

            async function request(path, options = {}) {
                const sessionResult = await client.auth.getSession();
                const session = sessionResult.data?.session;
                if (sessionResult.error || !session?.access_token || !session.user?.id || (owner && owner !== session.user.id)) {
                    clearPrivateState('Sua sessão mudou ou expirou. Entre novamente para consultar as campanhas.');
                    throw new Error(error.textContent);
                }
                owner = session.user.id;
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), REQUEST_MS);
                try {
                    const response = await fetch(path, {
                        method: options.method || 'GET',
                        headers: { Authorization: `Bearer ${session.access_token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
                        body: options.body ? JSON.stringify(options.body) : undefined,
                        signal: controller.signal,
                        cache: 'no-store',
                    });
                    const payload = await response.json().catch(() => ({}));
                    if (response.status === 401) {
                        await client.auth.signOut?.().catch?.(() => {});
                        clearPrivateState('Sua sessão expirou. Entre novamente.');
                        throw Object.assign(new Error(error.textContent), { handled: true });
                    }
                    if (response.status === 403) {
                        clearPrivateState('Sua conta não tem acesso a estas campanhas. Procure a coordenação.');
                        throw Object.assign(new Error(error.textContent), { handled: true });
                    }
                    const current = await client.auth.getSession();
                    if (blocked || current.error || current.data?.session?.user?.id !== owner) {
                        clearPrivateState('Sua sessão mudou. Entre novamente para consultar as campanhas.');
                        throw Object.assign(new Error(error.textContent), { handled: true });
                    }
                    if (!response.ok) throw Object.assign(new Error(domainMessage(payload.code, payload.error)), { code: payload.code, status: response.status });
                    return payload.data;
                } catch (failure) {
                    if (blocked) throw Object.assign(new Error(error.textContent), { handled: true });
                    const current = await client.auth.getSession();
                    if (blocked) throw Object.assign(new Error(error.textContent), { handled: true });
                    if (current.error || current.data?.session?.user?.id !== owner) {
                        clearPrivateState('Sua sessão mudou. Entre novamente para consultar as campanhas.');
                        throw Object.assign(new Error(error.textContent), { handled: true });
                    }
                    if (failure.name === 'AbortError') throw Object.assign(new Error('A solicitação demorou mais que o esperado. Tente novamente.'), { ambiguous: options.method === 'POST' });
                    if (failure.name === 'TypeError') throw Object.assign(new Error('Não foi possível confirmar a resposta do servidor. Confira sua conexão e tente novamente.'), { ambiguous: options.method === 'POST' });
                    if (options.method === 'POST' && failure.status >= 500) failure.ambiguous = true;
                    throw failure;
                } finally { clearTimeout(timeout); }
            }

            function timeSummary(item) {
                if (item.estado === 'aberta') return `Inscrições até ${dateLabel(item.encerra_em)} (horário do servidor).`;
                if (item.estado === 'agendada') return `Abertura em ${dateLabel(item.abre_em)} (horário do servidor).`;
                return `Período: ${dateLabel(item.abre_em)} a ${dateLabel(item.encerra_em)}.`;
            }

            function renderList() {
                list.replaceChildren();
                if (!campaigns.length) {
                    list.append(textNode('p', 'Nenhuma campanha está disponível para sua conta neste momento.', 'empty'));
                    status.textContent = 'Nenhuma campanha disponível.';
                    return;
                }
                for (const item of campaigns) {
                    const card = textNode('article', undefined, 'card card--item');
                    const heading = textNode('div', undefined, 'row row--between card-heading');
                    heading.append(textNode('h3', item.nome || item.codigo || 'Campanha acadêmica'), textNode('span', stateLabel(item.estado), `chip ${stateChip(item.estado)}`));
                    const button = textNode('button', 'Ver detalhes', 'btn btn--sm');
                    button.type = 'button';
                    button.dataset.allowed = String(item.acoes?.consultar === true);
                    button.disabled = busy || blocked || button.dataset.allowed !== 'true';
                    button.addEventListener('click', () => loadDetail(item.id));
                    card.append(heading, textNode('p', timeSummary(item)), button);
                    list.append(card);
                }
                status.textContent = `${campaigns.length} ${campaigns.length === 1 ? 'campanha disponível' : 'campanhas disponíveis'}.`;
            }

            function selectedOffer(offerId) {
                return detail?.ofertas?.find(offer => offer.id === offerId);
            }

            function renderDetail(options = {}) {
                detailContent.replaceChildren();
                if (!detail) return;
                if (reviewOfferId && (!selectedOffer(reviewOfferId) || !canChoose() || detail.elegivel === false)) reviewOfferId = null;
                const header = textNode('header', undefined, 'detail-header');
                header.append(textNode('span', stateLabel(detail.estado), `chip ${stateChip(detail.estado)}`), textNode('h2', detail.nome || 'Campanha acadêmica'));
                header.children?.[1]?.setAttribute?.('id', 'campaign-detail-title');
                header.append(textNode('p', timeSummary(detail), 'muted'));
                const countdown = textNode('p', '', 'num');
                countdown.setAttribute('id', 'campaign-countdown');
                header.append(countdown, textNode('p', detail.inscricao ? '3 · Inscrição' : reviewOfferId ? '2 · Revisar escolha' : '1 · Escolher orientador', 'label'));
                const grid = textNode('div', undefined, 'detail-grid');
                const offersSection = textNode('section');
                offersSection.hidden = Boolean(detail.inscricao) || Boolean(reviewOfferId) || !canChoose();
                if (offersSection.hidden) grid.className = 'detail-grid detail-grid-single';
                offersSection.append(textNode('h3', 'Escolha seu orientador'), textNode('p', 'Selecione um card para revisar sua escolha. As vagas são informativas até a confirmação.', 'field__hint'));
                const offers = textNode('div', undefined, 'offer-list');

                if (!Array.isArray(detail.ofertas) || !detail.ofertas.length) offers.append(textNode('p', 'Nenhuma oferta foi publicada nesta campanha.', 'empty'));
                else for (const offer of detail.ofertas) {
                    const label = textNode('label', undefined, 'card offer-card');
                    const radio = textNode('input');
                    radio.type = 'radio'; radio.name = 'campaign-offer'; radio.value = offer.id;
                    radio.checked = reviewOfferId === offer.id || (pendingAttempt?.campaignId === detail.id && pendingAttempt.offerId === offer.id);
                    const available = Number.isInteger(offer.vagas_restantes) && offer.vagas_restantes > 0;
                    radio.dataset.available = String(available);
                    radio.disabled = busy || blocked || !canChoose() || !available;
                    const body = textNode('span');
                    const offerHeading = textNode('span', undefined, 'offer-heading');
                    offerHeading.append(textNode('h3', offer.nome_professor || 'Professor não informado'), textNode('span', available ? `${offer.vagas_restantes} ${offer.vagas_restantes === 1 ? 'vaga' : 'vagas'}` : 'Sem vagas', `chip ${available ? 'chip--ok' : 'chip--danger'}`));
                    body.append(offerHeading, textNode('p', offer.nome_etapa || 'Etapa vinculada ao cadastro escolar'), textNode('p', offer.area_interesse || 'Área de interesse não informada.'));
                    radio.addEventListener('change', () => { if (!canChoose() || !available || (pendingAttempt && (pendingAttempt.campaignId !== detail.id || pendingAttempt.offerId !== offer.id))) return; reviewOfferId = offer.id; renderDetail({ focusConfirmation: true }); });
                    label.append(radio, body); offers.append(label);
                }
                offersSection.append(offers);
                const aside = textNode('aside');
                if (detail.inscricao) {
                    const enrolled = selectedOffer(detail.inscricao.id_oferta);
                    const card = textNode('div', undefined, 'card card__body enrollment-card');
                    const cancelled = detail.inscricao.estado === 'cancelada' || Boolean(detail.inscricao.cancelada_em);
                    card.append(
                        textNode('p', cancelled ? 'Inscrição cancelada' : 'Inscrição confirmada', 'label'),
                        textNode('h3', enrolled?.nome_professor || 'Oferta selecionada'),
                        textNode('p', cancelled ? `Cancelada em ${dateLabel(detail.inscricao.cancelada_em)}.` : `Confirmada em ${dateLabel(detail.inscricao.confirmada_em)}.`, 'muted'),
                    );
                    if (!cancelled) {
                        if (typeof detail.inscricao.id_projeto === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(detail.inscricao.id_projeto)) {
                            const openProject = textNode('a', 'Abrir Meu TCA', 'btn btn--primary');
                            openProject.href = `/project?project=${encodeURIComponent(detail.inscricao.id_projeto)}`;
                            card.append(openProject);
                        } else card.append(textNode('p', 'O acesso ao projeto está temporariamente indisponível. Atualize a campanha.', 'field__hint'));
                    }
                    aside.append(card);
                } else if (detail.acoes?.inscrever === true) {
                    const confirmation = textNode('div', 'Selecione uma oferta para revisar sua escolha.', 'card card__body');
                    confirmation.setAttribute('id', 'campaign-confirmation');
                    aside.append(confirmation);
                } else {
                    aside.append(textNode('p', detail.elegivel === false ? 'Sua turma não está elegível para esta campanha.' : detail.estado === 'agendada' ? 'Aguarde a abertura. Esta página consulta automaticamente o período e as vagas disponíveis.' : 'A inscrição não está disponível no momento.', 'empty'));
                }
                grid.append(offersSection, aside); detailContent.append(header, grid);
                if (pendingAttempt && !reviewOfferId && !detail.inscricao) aside.append(textNode('p', 'Uma tentativa anterior ainda precisa ser confirmada. Atualize a campanha antes de escolher outra oferta; nenhuma nova reserva será enviada.', 'field__hint'));
                if (reviewOfferId && !detail.inscricao) showConfirmation(reviewOfferId);
                updateCountdown();
                controls();
                if (options.focusConfirmation) document.getElementById('campaign-confirm-submit')?.focus();
            }

            function showConfirmation(offerId) {
                const offer = selectedOffer(offerId);
                const confirmation = document.getElementById('campaign-confirmation');
                if (!offer || !confirmation || detail?.acoes?.inscrever !== true) return;
                confirmation.replaceChildren(textNode('h3', 'Revise sua inscrição'), textNode('strong', offer.nome_professor || 'Oferta selecionada'), textNode('p', `Campanha: ${detail.nome || detail.codigo || 'Campanha acadêmica'}`), textNode('p', `Etapa: ${offer.nome_etapa || 'Vinculada ao cadastro escolar'}`), textNode('p', 'A inscrição reserva uma vaga nesta oferta. Confira antes de confirmar.', 'field__hint'));
                const button = textNode('button', 'Confirmar inscrição', 'btn btn--primary'); button.type = 'button';
                button.setAttribute('id', 'campaign-confirm-submit');
                button.dataset.requiresChoice = 'true';
                button.addEventListener('click', () => enroll(offer.id));
                const returnButton = textNode('button', '← Voltar aos orientadores', 'btn btn--ghost'); returnButton.type = 'button';
                returnButton.setAttribute('id', 'campaign-confirm-back');
                returnButton.addEventListener('click', () => { if (busy || blocked) return; reviewOfferId = null; renderDetail(); });
                confirmation.append(button, returnButton);
            }

            async function loadList(options = {}) {
                if (busy || blocked) return;
                busy = true; error.textContent = ''; controls();
                try {
                    const data = await request('/api/campaigns');
                    if (!data || !Array.isArray(data.campanhas)) throw new Error('A resposta das campanhas está incompleta. Tente atualizar.');
                    campaigns = data.campanhas;
                    syncClock(data.agora_servidor);
                    if (!options.background) renderList();
                    else renderList();
                } catch (failure) {
                    if (!failure.handled) {
                        error.textContent = failure.message;
                        status.textContent = campaigns.length ? 'A lista anterior foi mantida.' : 'Não foi possível carregar as campanhas.';
                        error.focus?.();
                    }
                } finally { busy = false; controls(); schedulePoll(); }
            }

            async function loadDetail(campaignId, options = {}) {
                if (busy || blocked || !campaignId) return;
                const previousFocus = document.activeElement;
                const reviewFocusId = ['campaign-confirm-submit', 'campaign-confirm-back'].includes(previousFocus?.id) ? previousFocus.id : null;
                busy = true; error.textContent = ''; controls();
                try {
                    const data = await request(`/api/campaigns/${encodeURIComponent(campaignId)}`);
                    if (!data || data.id !== campaignId || !Array.isArray(data.ofertas) || typeof data.acoes !== 'object') throw new Error('Os detalhes da campanha estão incompletos. Tente atualizar.');
                    activeCampaignId = campaignId; detail = data;
                    if (pendingAttempt?.campaignId === data.id && data.inscricao?.id_oferta === pendingAttempt.offerId && ['confirmada', 'cancelada'].includes(data.inscricao.estado)) pendingAttempt = null;
                    syncClock(data.agora_servidor);
                    browser.hidden = true; detailPanel.hidden = false;
                    renderDetail();
                    status.textContent = `Detalhes atualizados. Horário do servidor: ${dateLabel(data.agora_servidor)}.`;
                    if (!options.background) detailPanel.focus?.();
                } catch (failure) {
                    if (!failure.handled) { error.textContent = failure.message; error.focus?.(); }
                } finally {
                    busy = false; controls(); schedulePoll();
                    const currentFocus = document.activeElement;
                    if (options.background && reviewFocusId && (currentFocus === previousFocus || currentFocus === document.body)) {
                        const replacement = document.getElementById(reviewFocusId);
                        if (replacement && !replacement.disabled) replacement.focus();
                    }
                }
            }

            async function enroll(offerId) {
                if (busy || blocked || !canChoose() || (pendingAttempt && (pendingAttempt.campaignId !== detail.id || pendingAttempt.offerId !== offerId))) return;
                if (!pendingAttempt || pendingAttempt.campaignId !== detail.id || pendingAttempt.offerId !== offerId) pendingAttempt = { campaignId: detail.id, offerId, clientRequestId: crypto.randomUUID() };
                const attempt = pendingAttempt;
                busy = true; error.textContent = ''; status.textContent = 'Confirmando inscrição…'; controls();
                try {
                    const result = await request(`/api/campaigns/${encodeURIComponent(attempt.campaignId)}/enroll`, { method: 'POST', body: { offerId: attempt.offerId, clientRequestId: attempt.clientRequestId } });
                    if (!result?.id_inscricao || result.id_oferta !== attempt.offerId
                        || typeof result.id_projeto !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result.id_projeto)) throw Object.assign(new Error('O servidor respondeu sem confirmar o projeto. Atualize antes de tentar novamente.'), { ambiguous: true });
                    pendingAttempt = null;
                    detail = { ...detail, inscricao: { id:result.id_inscricao, id_oferta:result.id_oferta,
                        id_projeto:result.id_projeto, confirmada_em:result.confirmada_em, estado:'confirmada' },
                        acoes: { ...detail.acoes, inscrever:false } };
                    renderDetail();
                    const successMessage = result.replay ? 'Inscrição já confirmada anteriormente.' : 'Inscrição confirmada com sucesso.';
                    busy = false;
                    await loadDetail(attempt.campaignId, { background: true });
                    if (blocked) return;
                    status.textContent = successMessage;
                    status.focus?.();
                } catch (failure) {
                    if (!failure.handled) {
                        if (!failure.ambiguous) { pendingAttempt = null; reviewOfferId = null; }
                        status.textContent = 'A inscrição não foi confirmada nesta tentativa.';
                        error.textContent = failure.ambiguous ? `${failure.message} Use “Confirmar inscrição” novamente para consultar a mesma tentativa com segurança.` : failure.message;
                        error.focus?.();
                        if (failure.status === 409) {
                            const conflictMessage = error.textContent;
                            busy = false;
                            await loadDetail(attempt.campaignId, { background: true });
                            if (!blocked) {
                                error.textContent = conflictMessage;
                                error.focus?.();
                            }
                        }
                    }
                } finally { busy = false; controls(); schedulePoll(); }
            }

            function schedulePoll() {
                if (pollTimer) clearTimeout(pollTimer);
                pollTimer = null;
                if (blocked) return;
                pollTimer = setTimeout(async () => {
                    pollTimer = null;
                    if (document.visibilityState !== 'visible') return schedulePoll();
                    if (activeCampaignId) await loadDetail(activeCampaignId, { background: true });
                    else await loadList({ background: true });
                }, POLL_MS);
            }

            refresh.addEventListener('click', () => activeCampaignId ? loadDetail(activeCampaignId) : loadList());
            back.addEventListener('click', () => { activeCampaignId = null; detail = null; reviewOfferId = null; if (clockTimer) clearTimeout(clockTimer); clockTimer = null; detailPanel.hidden = true; browser.hidden = false; error.textContent = ''; renderList(); schedulePoll(); });
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible' && !busy && !blocked) activeCampaignId ? loadDetail(activeCampaignId, { background: true }) : loadList({ background: true });
                else schedulePoll();
            });
            client.auth.onAuthStateChange?.((_event, session) => { if (owner && session?.user?.id !== owner) clearPrivateState('Sua sessão mudou ou terminou. Entre novamente.'); });
            await loadList();
        },
    };

    async function boot() {
        const error = document.getElementById('campaign-error');
        const status = document.getElementById('campaign-status');
        try {
            // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
            // A página não busca /api/config nem cria outro cliente. Quem decide o acesso é o servidor.
            if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
            let ready = null;
            try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
            if (ready?.semAcesso) { status.textContent = ''; return; }
            const client = window.metis.cliente;
            if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
            await window.SgtcaCampaigns.start(client);
        } catch (failure) {
            error.textContent = failure.message;
            status.textContent = '';
            error.focus?.();
        }
    }

    if (document.getElementById('campaign-browser')) window.sgtcaCampaignsReady = boot();
})();
