        const API_BASE = window.location.origin;
        let supabase;
        let refreshing = false;
        let stopped = false;

        function renderItems(items) {
            const grid = document.getElementById('access-grid');
            grid.replaceChildren();
            const safeItems = (Array.isArray(items) ? items : []).filter((item) => item && (item.enabled === false || (typeof item.href === 'string' && /^\/(?!\/)[a-z0-9_./#-]+$/i.test(item.href))));
            grid.removeAttribute?.('aria-busy');
            if (!safeItems.length) {
                const empty = document.createElement('section');
                empty.className = 'card empty';
                const mark = document.createElement('div');
                mark.className = 'empty__mark';
                mark.setAttribute('aria-hidden', 'true');
                mark.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
                const heading = document.createElement('h3');
                heading.textContent = 'Nenhuma área liberada ainda';
                const text = document.createElement('p');
                text.textContent = 'Ainda não há áreas liberadas para esta função. Entre em contato com a coordenação se isso parecer incorreto.';
                empty.append(mark, heading, text);
                grid.appendChild(empty);
                return;
            }
            safeItems.forEach((item) => {
                const disabled = item.enabled === false;
                const card = document.createElement(disabled ? 'article' : 'a');
                card.className = `card card__body access-card${disabled ? ' access-card-disabled' : ''}`;
                if (disabled) card.setAttribute('aria-disabled', 'true');
                else card.href = item.href;
                const content = document.createElement('div');
                const title = document.createElement('h2');
                title.className = 'h-sec';
                title.textContent = item.label;
                const description = document.createElement('p');
                description.className = 'ink-2';
                description.textContent = item.description;
                const open = document.createElement('span');
                // Bloqueado: estado com ponto + palavra (.chip); liberado: o cartão inteiro é o link.
                open.className = disabled ? 'chip chip--warn' : 'access-card__open';
                open.textContent = disabled ? (item.state === 'locked' ? 'Aguardando inscrição' : 'Indisponível') : 'Abrir →';
                content.append(title, description);
                card.append(content, open);
                grid.appendChild(card);
            });
        }

        function showProfile(profile, items) {
            document.getElementById('welcome').textContent = `Olá, ${(profile.nome || 'usuário').split(' ')[0]}`;
            renderItems(items);
            document.getElementById('error').textContent = '';
        }

        async function start() {
            // Dentro da <metis-shell>: o cliente, a sessão, o menu da conta e o Sair são da moldura (window.metis).
            // A página não busca /api/config nem cria outro cliente Supabase.
            if (!window.metis) throw new Error('Não foi possível carregar a página. Atualize para tentar de novo.');
            let ready = null;
            try { ready = await window.metis.pronto; } catch { ready = null; } // menu indisponível: a página consulta por conta própria
            supabase = window.metis.cliente;
            if (!supabase) throw new Error('Não foi possível carregar a configuração. Atualize a página.');
            supabase.auth.onAuthStateChange((event) => {
                if (event === 'SIGNED_OUT' || event === 'USER_DELETED') {
                    stopped = true;
                    document.getElementById('access-grid').replaceChildren();
                    window.location.href = '/';
                }
            });
            // A moldura já consultou /api/navigation: a primeira lista sai dessa resposta; as atualizações seguem abaixo.
            if (ready && ready.perfil) showProfile(ready.perfil, ready.itens);
            else await refreshNavigation();
            if (stopped) return;
            await window.SgtcaNotifications.start(supabase);
            window.setInterval(() => { if (document.visibilityState === 'visible') refreshNavigation(); }, 30000);
            document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshNavigation(); });
            window.addEventListener('pageshow', (event) => { if (event.persisted) refreshNavigation(); });
        }

        async function refreshNavigation() {
            if (refreshing || stopped) return;
            refreshing = true;
            try {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token) { stopped = true; document.getElementById('access-grid').replaceChildren(); window.location.href = '/'; return; }
            const response = await fetch(`${API_BASE}/api/navigation`, { headers:{Authorization:`Bearer ${session.access_token}`} });
            const payload = await response.json().catch(() => ({}));
            const { data: { session: current } } = await supabase.auth.getSession();
            if (stopped || current?.access_token !== session.access_token || current?.user?.id !== session.user?.id) {
                document.getElementById('access-grid').replaceChildren();
                return;
            }
            if (response.ok && payload.data?.trocaSenhaPendente === true) { stopped = true; window.location.href = '/password'; return; }
            if (response.ok && payload.data?.mfaPendente === true) { stopped = true; window.location.href = '/mfa'; return; }
            if (!response.ok || !payload.data?.perfil) throw new Error(payload.error || 'Não foi possível consultar suas permissões.');
            showProfile(payload.data.perfil, payload.data.itens);
            } catch (error) {
                document.getElementById('access-grid').replaceChildren();
                document.getElementById('access-grid').removeAttribute?.('aria-busy');
                document.getElementById('error').textContent = 'Não foi possível atualizar os acessos. Tente atualizar a página.';
            } finally { refreshing = false; }
        }

        start().catch((error) => { document.getElementById('error').textContent = error.message; });

